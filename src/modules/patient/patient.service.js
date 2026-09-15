import { PatientModel, NAME_COLLATION, describeAge } from "./patient.model.js";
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

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------
//
// One box, three kinds of term — a name, a hospital number, a phone number —
// and every one of them answered from an index range. An unanchored regex
// ("contains") cannot use an index at all: on an 80,000-patient register each
// keystroke read every patient in the hospital.
//
// Names match from the start of the first or last name, case-insensitively.
// Numbers match from the start. Every piece of user text is escaped before it
// reaches a pattern.

/**
 * "Starts with", as a range under NAME_COLLATION.
 *
 * U+FFFF carries the highest primary weight in ICU collation, after every real
 * character, so [prefix, prefix + U+FFFF) holds exactly the names beginning
 * with the prefix — and, unlike a regex, it is a bound the collated index can
 * seek to.
 */
const startsWith = (prefix) => ({ $gte: prefix, $lt: `${prefix}￿` });

/** "PRF-P000123", or the start of one. Always contains the hyphen. */
const HOSPITAL_NUMBER = /^[A-Z0-9]+-P?\d*$/;

/**
 * The stored forms a mobile number beginning with these digits can take.
 *
 * `phoneSchema` keeps what the desk typed: ten digits, or a country code in
 * front with or without "+" and a separator. Each form is an anchored prefix —
 * a tight range on the mobile index — where an unanchored or suffix match reads
 * every key. The country code spelled out is 91, the one these hospitals see.
 */
function phonePrefixes(digits) {
  const national = digits.length > 10 && digits.startsWith("91") ? digits.slice(2) : digits;
  const forms = new Set([
    digits,
    `+${digits}`,
    national,
    `91${national}`,
    `+91${national}`,
    `91 ${national}`,
    `+91 ${national}`,
    `91-${national}`,
    `+91-${national}`,
  ]);
  return [...forms].map((form) => new RegExp(`^${escapeRegex(form)}`));
}

const compactTerm = (term) => term.replace(/\s+/g, "").toUpperCase();

function isNameTerm(term) {
  const compact = compactTerm(term);
  return /\p{L}/u.test(term) && !HOSPITAL_NUMBER.test(compact) && !/^P\d{1,6}$/.test(compact);
}

/** "Meera", "Gowda", "Meera Gowda", "Gowda Meera". Use with NAME_COLLATION. */
function nameBranches(term) {
  const tokens = term.split(/\s+/).filter(Boolean);
  if (tokens.length === 1) return [{ firstName: startsWith(tokens[0]) }, { lastName: startsWith(tokens[0]) }];
  const [first, ...rest] = tokens;
  const others = rest.join(" ");
  return [
    { firstName: startsWith(first), lastName: startsWith(others) },
    { lastName: startsWith(first), firstName: startsWith(others) },
  ];
}

async function hospitalCode(hospitalId) {
  const hospital = await HospitalModel.findById(hospitalId).select("code").lean();
  return hospital?.code || "HMS";
}

/** Hospital-number and phone branches for a term. Empty for a plain name. */
async function numberBranches(hospitalId, term) {
  const compact = compactTerm(term);
  const or = [];
  if (HOSPITAL_NUMBER.test(compact)) or.push({ patientId: new RegExp(`^${escapeRegex(compact)}`) });

  const digits = term.replace(/[\s()+-]/g, "");
  if (/^\d+$/.test(digits)) {
    if (digits.length >= 4) {
      for (const rx of phonePrefixes(digits)) or.push({ mobile: rx }, { alternatePhone: rx });
    }
    // The number off a wristband without its prefix: "40159" is PRF-P040159.
    if (digits.length <= 6) or.push({ patientId: `${await hospitalCode(hospitalId)}-P${digits.padStart(6, "0")}` });
  } else if (/^P\d{1,6}$/.test(compact)) {
    or.push({ patientId: `${await hospitalCode(hospitalId)}-P${compact.slice(1).padStart(6, "0")}` });
  }
  return or;
}

/**
 * Ids of the patients a search term finds, for other modules' search boxes —
 * the laboratory and pharmacy queues, the bills list — so every screen that
 * finds a patient finds the same ones, the same way.
 */
export async function findPatientIds(hospitalId, search, limit = 100) {
  requireHospital(hospitalId, "findPatientIds");
  const term = String(search ?? "").trim();
  if (!term) return [];
  const base = { hospitalId, isDeleted: false };
  const numbers = await numberBranches(hospitalId, term);
  const [byNumber, byName] = await Promise.all([
    numbers.length ? PatientModel.find({ ...base, $or: numbers }).select("_id").limit(limit).lean() : [],
    isNameTerm(term)
      ? PatientModel.find({ ...base, $or: nameBranches(term) }).collation(NAME_COLLATION).select("_id").limit(limit).lean()
      : [],
  ]);
  const ids = new Map([...byNumber, ...byName].map((p) => [String(p._id), p._id]));
  return [...ids.values()].slice(0, limit);
}

class PatientService {
  /**
   * Candidates worth scoring.
   *
   * Deliberately a wide net on indexed fields — phone, or either name — then
   * scored in memory. Scoring in the database would mean either a text index
   * that cannot express "similar name", or loading every patient in the
   * hospital, which on a 200,000-record register is not a query anyone wants
   * on the registration screen.
   *
   * Numbers and names are two queries. A name lookup needs the case-insensitive
   * collation and a phone lookup must not have it, and a single query mixing
   * the two can use neither index. Separate also means sixty people called
   * "Priya" cannot crowd out the one record with the same mobile number.
   */
  async #candidatesFor(hospitalId, details) {
    const base = { hospitalId, isDeleted: false };
    const phone = normalisePhone(details.mobile);

    const byNumber = [];
    // Every stored form of the number, so a record kept as +919876543210 is
    // still found when the desk types 9876543210.
    if (phone) for (const rx of phonePrefixes(phone)) byNumber.push({ mobile: rx }, { alternatePhone: rx });
    if (details.abhaNumber) byNumber.push({ abhaNumber: details.abhaNumber });

    const byName = [];
    if (details.firstName?.trim()) byName.push({ firstName: startsWith(details.firstName.trim()) });
    if (details.lastName?.trim()) byName.push({ lastName: startsWith(details.lastName.trim()) });

    const [numbers, names] = await Promise.all([
      byNumber.length ? PatientModel.find({ ...base, $or: byNumber }).limit(60).lean() : [],
      byName.length ? PatientModel.find({ ...base, $or: byName }).collation(NAME_COLLATION).limit(60).lean() : [],
    ]);
    const unique = new Map([...numbers, ...names].map((p) => [String(p._id), p]));
    return [...unique.values()].slice(0, 60);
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
   * front of them and does not want to choose a field first. See "Search"
   * above for how each kind of term is matched.
   */
  async list({ hospitalId, page, limit, search, status, gender, sortBy, sortDir }) {
    requireHospital(hospitalId, "patientService.list");
    const query = { hospitalId, isDeleted: false };

    if (status) query.status = status;
    if (gender) query.gender = gender;

    const term = String(search ?? "").trim();
    if (term && isNameTerm(term)) {
      const tokens = term.split(/\s+/).filter(Boolean);
      if (tokens.length === 1 && !sortBy) return await this.#listByNamePrefix({ query, prefix: tokens[0], page, limit });
      return await runPagedQuery({
        model: PatientModel,
        query: { ...query, $or: nameBranches(term) },
        page,
        limit,
        sortBy: sortBy || "firstName",
        sortDir: sortDir || "asc",
        collation: NAME_COLLATION,
      });
    }
    if (term) {
      const or = await numberBranches(hospitalId, term);
      // Nothing a number could match: no results, rather than every patient.
      query.$or = or.length ? or : [{ _id: null }];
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

  /**
   * One name, in alphabetical order: first-name matches, then surname matches.
   *
   * Two index-ordered reads rather than one "first OR last name" query sorted
   * by registration date. That query has to fetch and sort every match before
   * it can return twenty — a thousand documents for "Mee" on a full register —
   * where each of these reads exactly the page it returns.
   */
  async #listByNamePrefix({ query, prefix, page, limit }) {
    const safePage = Math.max(1, Number(page) || 1);
    const safeLimit = Math.min(200, Math.max(1, Number(limit) || 20));
    const skip = (safePage - 1) * safeLimit;

    const byFirst = { ...query, firstName: startsWith(prefix) };
    // Surname matches whose first name did not already match, so nobody is listed twice.
    const byLast = { ...query, lastName: startsWith(prefix), firstName: { $not: startsWith(prefix) } };
    const read = (filter, sort, from, n) =>
      PatientModel.find(filter).collation(NAME_COLLATION).sort(sort).skip(from).limit(n);

    const [firstCount, lastCount] = await Promise.all([
      PatientModel.countDocuments(byFirst).collation(NAME_COLLATION),
      PatientModel.countDocuments(byLast).collation(NAME_COLLATION),
    ]);
    const items = skip < firstCount ? await read(byFirst, { firstName: 1, lastName: 1 }, skip, safeLimit) : [];
    if (items.length < safeLimit && lastCount > 0) {
      items.push(...(await read(byLast, { lastName: 1, firstName: 1 }, Math.max(0, skip - firstCount), safeLimit - items.length)));
    }

    const total = firstCount + lastCount;
    return { items, total, page: safePage, limit: safeLimit, totalPages: Math.max(1, Math.ceil(total / safeLimit)) };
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
