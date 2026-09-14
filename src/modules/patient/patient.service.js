import { PatientModel, describeAge } from "./patient.model.js";
import { HospitalModel } from "../hospital/hospital.model.js";
import { LabOrderModel } from "../laboratory/laboratory.model.js";
import { parseScanCode, SCAN_REFUSAL_MESSAGES } from "./scanCode.js";
import { nextSequence } from "../common/counter.model.js";
import { findDuplicates, normalisePhone } from "./duplicateMatch.js";
import { AppError } from "../../utils/AppError.js";
import {
  runPagedQuery,
  escapeRegex,
  requireHospital,
} from "../common/shared-crud/resourceRepositoryHelpers.js";

/**
 * Fields the system owns. Stripped from every update payload rather than
 * trusted to be absent — RG-03 says the patient ID cannot be edited after it is
 * issued, and the only way to guarantee that is to make it unreachable.
 */
const IMMUTABLE = [
  "patientId",
  "hospitalId",
  "registeredBy",
  "registeredByName",
  "visitCount",
  "_id",
  "createdAt",
];

class PatientService {
  /**
   * Candidates worth scoring.
   *
   * Deliberately a wide net on indexed fields — phone, or either name — then
   * scored in memory. Scoring in the database would mean either a text index
   * that cannot express "similar name", or loading every patient in the
   * hospital, which on a 200,000-record register is not a query anyone wants
   * on the registration screen.
   */
  async #candidatesFor(hospitalId, details) {
    const phone = normalisePhone(details.mobile);
    const or = [];

    if (phone) {
      // Suffix match, so a record stored as +919876543210 is still found when
      // the desk types 9876543210.
      const phoneRx = new RegExp(`${escapeRegex(phone)}$`);
      or.push({ mobile: phoneRx }, { alternatePhone: phoneRx });
    }
    if (details.firstName) {
      or.push({ firstName: new RegExp(`^${escapeRegex(details.firstName)}`, "i") });
    }
    if (details.lastName) {
      or.push({ lastName: new RegExp(`^${escapeRegex(details.lastName)}`, "i") });
    }
    if (details.abhaNumber) {
      or.push({ abhaNumber: details.abhaNumber });
    }

    if (or.length === 0) return [];

    return await PatientModel.find({ hospitalId, isDeleted: false, $or: or })
      .limit(60)
      .lean();
  }

  /** RG-01: run before a record can be saved, and again inside `register`. */
  async checkDuplicates(hospitalId, details) {
    requireHospital(hospitalId, "patientService.checkDuplicates");
    const candidates = await this.#candidatesFor(hospitalId, details);
    return findDuplicates(details, candidates);
  }

  async register(actor, data) {
    const hospitalId = actor.hospitalId;
    requireHospital(hospitalId, "patientService.register");

    const { confirmedNotDuplicate, ...details } = data;

    // Re-run the check here even though the client was expected to call it
    // first. A client-side check is a convenience; this is the control. Two
    // desks registering the same walk-in twenty seconds apart would both have
    // seen a clean check.
    const dup = await this.checkDuplicates(hospitalId, details);
    if (dup.mustConfirm && !confirmedNotDuplicate) {
      throw new AppError(
        "This looks like someone already registered here. Check before creating a second record.",
        409,
        {
          code: "POSSIBLE_DUPLICATE",
          details: {
            matches: dup.blocking.map((m) => ({
              id: String(m.candidate._id),
              patientId: m.candidate.patientId,
              fullName: `${m.candidate.firstName} ${m.candidate.lastName || ""}`.trim(),
              mobile: m.candidate.mobile,
              age: describeAge(m.candidate),
              gender: m.candidate.gender,
              score: m.score,
              reasons: m.reasons,
            })),
          },
        },
      );
    }

    const hospital = await HospitalModel.findById(hospitalId).select("code");
    const seq = await nextSequence(hospitalId, "patient");
    const patientId = `${hospital?.code || "HMS"}-P${String(seq).padStart(6, "0")}`;

    // An allergy list supplied at registration is itself the act of asking, so
    // the tri-state flips. Omitting the field leaves it false — "nobody asked" —
    // which is what the banner will say.
    const allergies = (details.allergies || []).map((a) => ({
      ...a,
      notedBy: actor.id,
      notedByName: actor.name,
      notedAt: new Date(),
    }));
    const allergiesRecorded =
      details.allergiesRecorded === true || allergies.length > 0;

    const patient = await PatientModel.create({
      ...details,
      allergies,
      allergiesRecorded,
      allergiesRecordedAt: allergiesRecorded ? new Date() : null,
      hospitalId,
      patientId,
      status: "registered",
      registeredBy: actor.id,
      registeredByName: actor.name,
    });

    return patient;
  }

  /**
   * RG-04: one search returns the patient with enough to recognise them.
   *
   * Searches patient ID, name and phone in one box. Reception has a queue in
   * front of them and does not want to choose a field first.
   */
  async list({ hospitalId, page, limit, search, status, gender, sortBy, sortDir }) {
    requireHospital(hospitalId, "patientService.list");
    const query = { hospitalId, isDeleted: false };

    if (status) query.status = status;
    if (gender) query.gender = gender;

    if (search) {
      const term = String(search).trim();
      const rx = new RegExp(escapeRegex(term), "i");
      const digits = term.replace(/\D/g, "");
      const or = [{ firstName: rx }, { lastName: rx }, { patientId: rx }];
      if (digits.length >= 4) {
        const phoneRx = new RegExp(`${escapeRegex(digits)}`);
        or.push({ mobile: phoneRx }, { alternatePhone: phoneRx });
      }
      query.$or = or;
    }

    return await runPagedQuery({
      model: PatientModel,
      query,
      page,
      limit,
      sortBy: sortBy || "createdAt",
      sortDir: sortDir || "desc",
    });
  }

  async getById(id, hospitalId) {
    requireHospital(hospitalId, "patientService.getById");
    const patient = await PatientModel.findOne({ _id: id, hospitalId, isDeleted: false });
    if (!patient) throw new AppError("Patient not found", 404);
    return patient;
  }

  /** By the human-quotable identifier, for a wristband scan or a phone call. */
  async getByPatientId(patientId, hospitalId) {
    requireHospital(hospitalId, "patientService.getByPatientId");
    const patient = await PatientModel.findOne({
      patientId: String(patientId).toUpperCase().trim(),
      hospitalId,
      isDeleted: false,
    });
    if (!patient) throw new AppError("Patient not found", 404);
    return patient;
  }

  /**
   * A wristband or specimen label, scanned.
   *
   * A bare code is looked up as BOTH a patient number and a sample number, and
   * must match exactly one. Today the two formats cannot collide (`CGH-P000001`
   * against `SMP-000001`), but if a hospital code ever made them collide the
   * answer is a refusal asking for the 2D code — never whichever query happened
   * to come back first.
   *
   * A specimen matches on the order's CURRENT sample number only. A rejected
   * tube keeps its old label, and that label must not scan back to an order
   * whose results will come from a different tube.
   */
  async resolveScan(hospitalId, raw) {
    requireHospital(hospitalId, "patientService.resolveScan");

    const parsed = parseScanCode(raw);
    if (!parsed.ok) {
      throw new AppError(SCAN_REFUSAL_MESSAGES[parsed.reason], 400, { code: "SCAN_MALFORMED" });
    }

    const [patient, order] = await Promise.all([
      parsed.kind === "specimen"
        ? null
        : PatientModel.findOne({ hospitalId, patientId: parsed.id, isDeleted: false }),
      parsed.kind === "patient"
        ? null
        : LabOrderModel.findOne({ hospitalId, sampleId: parsed.id, isDeleted: false }).populate("patientId"),
    ]);

    if (patient && order) {
      throw new AppError("This code matches a patient and a specimen. Scan the square code instead.", 409, {
        code: "SCAN_AMBIGUOUS",
      });
    }
    if (patient) return { kind: "patient", id: parsed.id, patient };

    // The populated patient is re-checked against the tenant rather than
    // trusted because the order was: a reference is only as scoped as the
    // write that created it.
    const orderPatient = order?.patientId;
    if (orderPatient && !orderPatient.isDeleted && String(orderPatient.hospitalId) === String(hospitalId)) {
      return { kind: "specimen", id: parsed.id, patient: orderPatient, order };
    }

    throw new AppError("No patient matches this code", 404, { code: "SCAN_NOT_FOUND" });
  }

  async update(actor, id, patch) {
    const hospitalId = actor.hospitalId;
    requireHospital(hospitalId, "patientService.update");

    const safe = { ...patch };
    for (const field of IMMUTABLE) delete safe[field];
    // Status is a consequence of appointments, admissions and discharges, not
    // something reception sets by hand.
    delete safe.status;
    delete safe.allergies;
    delete safe.allergiesRecorded;

    if (Object.keys(safe).length === 0) {
      throw new AppError("Nothing to update", 400);
    }

    const patient = await PatientModel.findOneAndUpdate(
      { _id: id, hospitalId, isDeleted: false },
      safe,
      { new: true, runValidators: true },
    );
    if (!patient) throw new AppError("Patient not found", 404);
    return patient;
  }

  /**
   * Record the allergy history.
   *
   * Separate from `update` because it is a clinical act with a different grant:
   * reception may correct a misspelled address, but stating that a patient has
   * no known allergies is a clinical assertion that goes on the banner and into
   * the prescribing checks.
   *
   * `recorded: true` with an empty list is the meaningful case — it is how
   * "asked, and there are none" gets said.
   */
  async setAllergies(actor, id, { allergies, recorded }) {
    const hospitalId = actor.hospitalId;
    requireHospital(hospitalId, "patientService.setAllergies");

    const patient = await PatientModel.findOne({ _id: id, hospitalId, isDeleted: false });
    if (!patient) throw new AppError("Patient not found", 404);

    const existing = new Map(patient.allergies.map((a) => [a.substance.toLowerCase(), a]));

    patient.allergies = (allergies || []).map((a) => {
      const prior = existing.get(String(a.substance).toLowerCase());
      return {
        ...a,
        // Attribution follows the original entry. Editing a reaction
        // description should not silently reassign who first identified it.
        notedBy: prior?.notedBy || actor.id,
        notedByName: prior?.notedByName || actor.name,
        notedAt: prior?.notedAt || new Date(),
      };
    });

    patient.allergiesRecorded = recorded !== false;
    patient.allergiesRecordedAt = new Date();
    await patient.save();

    return patient;
  }

  /**
   * Move a patient through the states in section 7.1.
   *
   * Called by the appointment, admission and discharge services — never exposed
   * as a route, because the state is a consequence of those events rather than
   * a field anyone edits.
   */
  async setStatus(id, hospitalId, status, session = null) {
    requireHospital(hospitalId, "patientService.setStatus");
    const opts = { new: true };
    if (session) opts.session = session;
    return await PatientModel.findOneAndUpdate(
      { _id: id, hospitalId, isDeleted: false },
      { status },
      opts,
    );
  }

  /** Bumped when a visit actually starts, not when one is booked. */
  async recordVisit(id, hospitalId, session = null) {
    requireHospital(hospitalId, "patientService.recordVisit");
    const opts = { new: true };
    if (session) opts.session = session;
    return await PatientModel.findOneAndUpdate(
      { _id: id, hospitalId, isDeleted: false },
      { $inc: { visitCount: 1 }, $set: { lastVisitAt: new Date() } },
      opts,
    );
  }
}

export const patientService = new PatientService();
