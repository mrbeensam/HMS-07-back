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

/** System-owned fields, stripped from every update (RG-03: patient ID is never editable). */
const IMMUTABLE = [
  "patientId",
  "hospitalId",
  "registeredBy",
  "registeredByName",
  "visitCount",
  "_id",
  "createdAt",
];

// ---- Search ----
// Names, hospital numbers and phones all match as escaped, anchored prefixes so indexes are used.

/** "Starts with" as an index range under NAME_COLLATION (U+FFFF sorts after every character). */
const startsWith = (prefix) => ({ $gte: prefix, $lt: `${prefix}￿` });

/** "PRF-P000123", or the start of one. Always contains the hyphen. */
const HOSPITAL_NUMBER = /^[A-Z0-9]+-P?\d*$/;

/** Anchored prefixes for each stored form of a mobile number (with or without +91 and separator). */
function phonePrefixes(digits) {
  const national =
    digits.length > 10 && digits.startsWith("91") ? digits.slice(2) : digits;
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
  return (
    /\p{L}/u.test(term) &&
    !HOSPITAL_NUMBER.test(compact) &&
    !/^P\d{1,6}$/.test(compact)
  );
}

/** "Meera", "Gowda", "Meera Gowda", "Gowda Meera". Use with NAME_COLLATION. */
function nameBranches(term) {
  const tokens = term.split(/\s+/).filter(Boolean);
  if (tokens.length === 1)
    return [
      { firstName: startsWith(tokens[0]) },
      { lastName: startsWith(tokens[0]) },
    ];
  const [first, ...rest] = tokens;
  const others = rest.join(" ");
  return [
    { firstName: startsWith(first), lastName: startsWith(others) },
    { lastName: startsWith(first), firstName: startsWith(others) },
  ];
}

async function hospitalCode(hospitalId) {
  const hospital = await HospitalModel.findById(hospitalId)
    .select("code")
    .lean();
  return hospital?.code || "HMS";
}

/** Hospital-number and phone branches for a term. Empty for a plain name. */
async function numberBranches(hospitalId, term) {
  const compact = compactTerm(term);
  const or = [];
  if (HOSPITAL_NUMBER.test(compact))
    or.push({ patientId: new RegExp(`^${escapeRegex(compact)}`) });

  const digits = term.replace(/[\s()+-]/g, "");
  if (/^\d+$/.test(digits)) {
    if (digits.length >= 4) {
      for (const rx of phonePrefixes(digits))
        or.push({ mobile: rx }, { alternatePhone: rx });
    }
    // The number off a wristband without its prefix: "40159" is PRF-P040159.
    if (digits.length <= 6)
      or.push({
        patientId: `${await hospitalCode(hospitalId)}-P${digits.padStart(6, "0")}`,
      });
  } else if (/^P\d{1,6}$/.test(compact)) {
    or.push({
      patientId: `${await hospitalCode(hospitalId)}-P${compact.slice(1).padStart(6, "0")}`,
    });
  }
  return or;
}

/** Patient ids matching a search term, shared by other modules' search boxes (lab, pharmacy, bills). */
export async function findPatientIds(hospitalId, search, limit = 100) {
  requireHospital(hospitalId, "findPatientIds");
  const term = String(search ?? "").trim();
  if (!term) return [];
  const base = { hospitalId, isDeleted: false };
  const numbers = await numberBranches(hospitalId, term);
  const [byNumber, byName] = await Promise.all([
    numbers.length
      ? PatientModel.find({ ...base, $or: numbers })
          .select("_id")
          .limit(limit)
          .lean()
      : [],
    isNameTerm(term)
      ? PatientModel.find({ ...base, $or: nameBranches(term) })
          .collation(NAME_COLLATION)
          .select("_id")
          .limit(limit)
          .lean()
      : [],
  ]);
  const ids = new Map(
    [...byNumber, ...byName].map((p) => [String(p._id), p._id]),
  );
  return [...ids.values()].slice(0, limit);
}

class PatientService {
  /**
   * Duplicate candidates via indexed fields, scored in memory. Numbers and names are separate
   * queries: only names use the collation, and common names cannot crowd out a phone match.
   */
  async #candidatesFor(hospitalId, details) {
    const base = { hospitalId, isDeleted: false };
    const phone = normalisePhone(details.mobile);

    const byNumber = [];
    // Every stored form, so +919876543210 is found from 9876543210.
    if (phone)
      for (const rx of phonePrefixes(phone))
        byNumber.push({ mobile: rx }, { alternatePhone: rx });
    if (details.abhaNumber) byNumber.push({ abhaNumber: details.abhaNumber });

    const byName = [];
    if (details.firstName?.trim())
      byName.push({ firstName: startsWith(details.firstName.trim()) });
    if (details.lastName?.trim())
      byName.push({ lastName: startsWith(details.lastName.trim()) });

    const [numbers, names] = await Promise.all([
      byNumber.length
        ? PatientModel.find({ ...base, $or: byNumber })
            .limit(60)
            .lean()
        : [],
      byName.length
        ? PatientModel.find({ ...base, $or: byName })
            .collation(NAME_COLLATION)
            .limit(60)
            .lean()
        : [],
    ]);
    const unique = new Map(
      [...numbers, ...names].map((p) => [String(p._id), p]),
    );
    return [...unique.values()].slice(0, 60);
  }

  /** RG-01: run before a record can be saved, and again inside `register`. */
  async checkDuplicates(hospitalId, details, { excludeId = null } = {}) {
    requireHospital(hospitalId, "patientService.checkDuplicates");
    const candidates = (await this.#candidatesFor(hospitalId, details)).filter(
      (c) => !excludeId || String(c._id) !== String(excludeId),
    );
    return findDuplicates(details, candidates);
  }

  #refuseDuplicate(dup) {
    return new AppError(
      "This looks like someone already registered here. Check before creating a second record.",
      409,
      {
        code: "POSSIBLE_DUPLICATE",
        details: {
          matches: dup.blocking.map((m) => ({
            id: String(m.candidate._id),
            patientId: m.candidate.patientId,
            fullName:
              `${m.candidate.firstName} ${m.candidate.lastName || ""}`.trim(),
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

  async register(actor, data) {
    const hospitalId = actor.hospitalId;
    requireHospital(hospitalId, "patientService.register");

    const { confirmedNotDuplicate, ...details } = data;

    // Re-checked server-side: two desks may register the same walk-in after clean client checks.
    const dup = await this.checkDuplicates(hospitalId, details);
    if (dup.mustConfirm && !confirmedNotDuplicate) throw this.#refuseDuplicate(dup);

    const hospital = await HospitalModel.findById(hospitalId).select("code");
    const seq = await nextSequence(hospitalId, "patient");
    const patientId = `${hospital?.code || "HMS"}-P${String(seq).padStart(6, "0")}`;

    // Supplying allergies counts as having asked; omitting them leaves "not asked".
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

  /** RG-04: one search box over patient ID, name and phone. */
  async list({
    hospitalId,
    page,
    limit,
    search,
    status,
    gender,
    sortBy,
    sortDir,
  }) {
    requireHospital(hospitalId, "patientService.list");
    const query = { hospitalId, isDeleted: false };

    if (status) query.status = status;
    if (gender) query.gender = gender;

    const term = String(search ?? "").trim();
    if (term && isNameTerm(term)) {
      const tokens = term.split(/\s+/).filter(Boolean);
      if (tokens.length === 1 && !sortBy)
        return await this.#listByNamePrefix({
          query,
          prefix: tokens[0],
          page,
          limit,
        });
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
   * First-name matches, then surname matches, alphabetically. Two index-ordered reads so only
   * the returned page is fetched, not every match.
   */
  async #listByNamePrefix({ query, prefix, page, limit }) {
    const safePage = Math.max(1, Number(page) || 1);
    const safeLimit = Math.min(200, Math.max(1, Number(limit) || 20));
    const skip = (safePage - 1) * safeLimit;

    const byFirst = { ...query, firstName: startsWith(prefix) };
    // Surname matches whose first name did not already match, so nobody is listed twice.
    const byLast = {
      ...query,
      lastName: startsWith(prefix),
      firstName: { $not: startsWith(prefix) },
    };
    const read = (filter, sort, from, n) =>
      PatientModel.find(filter)
        .collation(NAME_COLLATION)
        .sort(sort)
        .skip(from)
        .limit(n);

    const [firstCount, lastCount] = await Promise.all([
      PatientModel.countDocuments(byFirst).collation(NAME_COLLATION),
      PatientModel.countDocuments(byLast).collation(NAME_COLLATION),
    ]);
    const items =
      skip < firstCount
        ? await read(byFirst, { firstName: 1, lastName: 1 }, skip, safeLimit)
        : [];
    if (items.length < safeLimit && lastCount > 0) {
      items.push(
        ...(await read(
          byLast,
          { lastName: 1, firstName: 1 },
          Math.max(0, skip - firstCount),
          safeLimit - items.length,
        )),
      );
    }

    const total = firstCount + lastCount;
    return {
      items,
      total,
      page: safePage,
      limit: safeLimit,
      totalPages: Math.max(1, Math.ceil(total / safeLimit)),
    };
  }

  async getById(id, hospitalId) {
    requireHospital(hospitalId, "patientService.getById");
    const patient = await PatientModel.findOne({
      _id: id,
      hospitalId,
      isDeleted: false,
    });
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
   * Resolve a scanned wristband or specimen label. A bare code must match exactly one of patient
   * or sample. Only the current sample number matches, so a rejected tube's label does not.
   */
  async resolveScan(hospitalId, raw) {
    requireHospital(hospitalId, "patientService.resolveScan");

    const parsed = parseScanCode(raw);
    if (!parsed.ok) {
      throw new AppError(SCAN_REFUSAL_MESSAGES[parsed.reason], 400, {
        code: "SCAN_MALFORMED",
      });
    }

    const [patient, order] = await Promise.all([
      parsed.kind === "specimen"
        ? null
        : PatientModel.findOne({
            hospitalId,
            patientId: parsed.id,
            isDeleted: false,
          }),
      parsed.kind === "patient"
        ? null
        : LabOrderModel.findOne({
            hospitalId,
            sampleId: parsed.id,
            isDeleted: false,
          }).populate("patientId"),
    ]);

    if (patient && order) {
      throw new AppError(
        "This code matches a patient and a specimen. Scan the square code instead.",
        409,
        {
          code: "SCAN_AMBIGUOUS",
        },
      );
    }
    if (patient) return { kind: "patient", id: parsed.id, patient };

    // Re-check the populated patient's tenant; a reference is not trusted just because the order is.
    const orderPatient = order?.patientId;
    if (
      orderPatient &&
      !orderPatient.isDeleted &&
      String(orderPatient.hospitalId) === String(hospitalId)
    ) {
      return { kind: "specimen", id: parsed.id, patient: orderPatient, order };
    }

    throw new AppError("No patient matches this code", 404, {
      code: "SCAN_NOT_FOUND",
    });
  }

  async update(actor, id, patch) {
    const hospitalId = actor.hospitalId;
    requireHospital(hospitalId, "patientService.update");

    const { confirmedNotDuplicate, ...safe } = patch;
    for (const field of IMMUTABLE) delete safe[field];
    // Status follows appointments/admissions; allergies have their own clinical endpoint.
    delete safe.status;
    delete safe.allergies;
    delete safe.allergiesRecorded;

    if (Object.keys(safe).length === 0) {
      throw new AppError("Nothing to update", 400);
    }

    // Correcting a name or number can turn one record into a copy of another (RG-01 again).
    const IDENTITY = ["firstName", "lastName", "mobile", "dateOfBirth", "abhaNumber"];
    if (IDENTITY.some((f) => safe[f] !== undefined)) {
      const current = await PatientModel.findOne({
        _id: id,
        hospitalId,
        isDeleted: false,
      }).lean();
      if (!current) throw new AppError("Patient not found", 404);
      const details = Object.fromEntries(
        [...IDENTITY, "gender"].map((f) => [f, safe[f] ?? current[f]]),
      );
      const dup = await this.checkDuplicates(hospitalId, details, {
        excludeId: id,
      });
      if (dup.mustConfirm && !confirmedNotDuplicate)
        throw this.#refuseDuplicate(dup);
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
   * Record allergy history: a clinical act, separate from `update`.
   * `recorded: true` with an empty list means "asked, none known".
   */
  async setAllergies(actor, id, { allergies, recorded }) {
    const hospitalId = actor.hospitalId;
    requireHospital(hospitalId, "patientService.setAllergies");

    const patient = await PatientModel.findOne({
      _id: id,
      hospitalId,
      isDeleted: false,
    });
    if (!patient) throw new AppError("Patient not found", 404);

    const existing = new Map(
      patient.allergies.map((a) => [a.substance.toLowerCase(), a]),
    );

    patient.allergies = (allergies || []).map((a) => {
      const prior = existing.get(String(a.substance).toLowerCase());
      return {
        ...a,
        // Keep the original attribution when an existing entry is edited.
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

  /** Patient state change (section 7.1). Internal to other services; never a route. */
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
