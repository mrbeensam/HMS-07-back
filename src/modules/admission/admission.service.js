import mongoose from "mongoose";

import { AdmissionModel } from "./admission.model.js";
import { AdmissionRequestClosureModel } from "./admissionRequest.model.js";
import { PatientModel } from "../patient/patient.model.js";
import { UserModel } from "../user/user.model.js";
import { BedModel, WardModel, UNAVAILABLE_BED_STATUSES } from "../ward/ward.model.js";
import { DepartmentModel } from "../department/department.model.js";
import { ConsultationModel } from "../consultation/consultation.model.js";
import { patientService } from "../patient/patient.service.js";
import { nextSequence } from "../common/counter.model.js";
import { txSupported } from "../../config/db.js";
import { AppError } from "../../utils/AppError.js";
import {
  runPagedQuery,
  requireHospital,
} from "../common/shared-crud/resourceRepositoryHelpers.js";

/**
 * Admission, transfer and discharge.
 *
 * ---------------------------------------------------------------------------
 * The rule this module exists to keep
 * ---------------------------------------------------------------------------
 * IP-03: bed status is a CONSEQUENCE, not an input. Admission occupies a bed,
 * transfer moves it, discharge frees it — and nothing else ever writes a bed's
 * status while a patient is in it.
 *
 * Each of those three operations writes several documents that must move
 * together. A bed marked Occupied against an admission that failed to save is a
 * patient the ward cannot find; a bed left Occupied after a discharge is a bed
 * the hospital cannot admit into. So each runs in a transaction where the
 * deployment supports one, and with compensating cleanup where it does not.
 */

/**
 * How long a doctor's recommendation to admit waits at the desk before it
 * drops off the list. A fortnight-old recommendation for a patient who never
 * came back is not a request any more; it is still on the signed consultation.
 */
const REQUEST_WINDOW_DAYS = 14;

const REQUEST_PATIENT_FIELDS =
  "patientId firstName lastName gender dateOfBirth approximateAgeYears approximateAgeMonths allergies allergiesRecorded bloodGroup status isMlc accessRestricted";

/** A nurse's patients: allocated by name, or lying on one of their wards (US-23). */
function allocationFilter(actor) {
  const wardIds = actor.wardIds ?? [];
  return {
    $or: [{ assignedNurseId: actor.id }, ...(wardIds.length ? [{ wardId: { $in: wardIds } }] : [])],
  };
}

/** Claim a free bed. The findOneAndUpdate IS the lock. */
async function occupyBed({ bedId, hospitalId, patientId, admissionId, session }) {
  // Conditional on the bed still being available. Two admissions racing for the
  // last bed both read "available"; only one of these updates matches.
  const bed = await BedModel.findOneAndUpdate(
    { _id: bedId, hospitalId, isDeleted: false, isActive: true, status: "available" },
    { status: "occupied", currentPatientId: patientId, currentAdmissionId: admissionId },
    { new: true, ...(session ? { session } : {}) },
  );

  if (!bed) {
    // Work out WHY, so the ward is told something useful rather than "failed".
    const actual = await BedModel.findOne({ _id: bedId, hospitalId }).session(session ?? null);
    if (!actual) throw new AppError("Bed not found", 404);
    if (!actual.isActive || actual.isDeleted) {
      throw new AppError("That bed is not in service", 409, { code: "BED_NOT_IN_SERVICE" });
    }
    if (UNAVAILABLE_BED_STATUSES.includes(actual.status)) {
      throw new AppError(
        actual.status === "occupied"
          ? "Someone was admitted to that bed a moment ago. Choose another."
          : actual.status === "reserved"
            ? "That bed is reserved."
            : actual.maintenanceNote || "That bed is out of service.",
        409,
        { code: "BED_UNAVAILABLE", details: { status: actual.status } },
      );
    }
    throw new AppError("That bed could not be taken", 409, { code: "BED_UNAVAILABLE" });
  }

  return bed;
}

/** Release a bed. Only ever called by discharge or transfer. */
async function releaseBed({ bedId, hospitalId, session }) {
  return await BedModel.findOneAndUpdate(
    { _id: bedId, hospitalId },
    { status: "available", currentPatientId: null, currentAdmissionId: null },
    { new: true, ...(session ? { session } : {}) },
  );
}

class AdmissionService {
  /**
   * IP-01: admit a patient to a department, ward, room and bed.
   *
   * Everything below happens together or not at all: the bed is claimed, the
   * admission is written, and the patient's status changes. A partial result
   * here is a patient who is admitted somewhere nobody can find.
   */
  async admit(actor, data) {
    const hospitalId = actor.hospitalId;
    requireHospital(hospitalId, "admissionService.admit");

    const [patient, doctor, bed] = await Promise.all([
      PatientModel.findOne({ _id: data.patientId, hospitalId, isDeleted: false }),
      UserModel.findOne({
        _id: data.doctorId || actor.id,
        hospitalId,
        role: "doctor",
        isDeleted: false,
        isActive: true,
      }),
      BedModel.findOne({ _id: data.bedId, hospitalId, isDeleted: false })
        .populate("wardId", "name code type gender")
        .populate("roomId", "number"),
    ]);

    if (!patient) throw new AppError("Patient not found", 404);
    if (!doctor) throw new AppError("Admitting doctor not found", 404);
    if (!bed) throw new AppError("Bed not found", 404);
    // Stored on the admission and populated when it is read, so an unchecked id
    // from another hospital would show that hospital's department here.
    if (data.departmentId && !(await DepartmentModel.exists({ _id: data.departmentId, hospitalId, isDeleted: false }))) {
      throw new AppError("Department not found", 404);
    }
    if (data.consultationId && !(await ConsultationModel.exists({ _id: data.consultationId, hospitalId, isDeleted: false }))) {
      throw new AppError("Consultation not found", 404);
    }

    if (patient.status === "admitted") {
      const existing = await AdmissionModel.findOne({
        hospitalId,
        patientId: patient._id,
        status: "admitted",
        isDeleted: false,
      });
      throw new AppError("This patient is already admitted", 409, {
        code: "ALREADY_ADMITTED",
        details: { admissionNumber: existing?.admissionNumber },
      });
    }

    // A single-sex ward is a real constraint, not a preference. Caught here
    // with a clear reason rather than discovered by the ward at handover.
    const ward = bed.wardId;
    if (ward?.gender && ward.gender !== "mixed" && ward.gender !== patient.gender) {
      throw new AppError(
        `${ward.name} is a ${ward.gender} ward and this patient is ${patient.gender}.`,
        409,
        { code: "WARD_GENDER_MISMATCH" },
      );
    }

    const seq = await nextSequence(hospitalId, "admission");
    const admissionNumber = `IPD-${String(seq).padStart(6, "0")}`;
    const now = new Date();

    const build = (session) => async () => {
      const [admission] = await AdmissionModel.create(
        [
          {
            hospitalId,
            admissionNumber,
            patientId: patient._id,
            doctorId: doctor._id,
            departmentId: data.departmentId || doctor.departmentId || null,
            consultationId: data.consultationId || null,
            bedId: bed._id,
            wardId: bed.wardId?._id ?? bed.wardId,
            roomId: bed.roomId?._id ?? bed.roomId,
            bedMovements: [
              {
                bedId: bed._id,
                bedNumber: bed.number,
                wardId: bed.wardId?._id ?? bed.wardId,
                wardName: ward?.name || "",
                roomNumber: bed.roomId?.number || "",
                from: now,
                reason: "Admitted",
                movedBy: actor.id,
                movedByName: actor.name,
              },
            ],
            reason: data.reason,
            provisionalDiagnosis: data.provisionalDiagnosis || "",
            expectedStayDays: data.expectedStayDays ?? null,
            admissionType: data.admissionType || "planned",
            admittedAt: now,
            admittedBy: actor.id,
            admittedByName: actor.name,
            status: "admitted",
          },
        ],
        session ? { session } : {},
      );

      await occupyBed({
        bedId: bed._id,
        hospitalId,
        patientId: patient._id,
        admissionId: admission._id,
        session,
      });

      // Section 7.1: the patient becomes Admitted.
      await patientService.setStatus(patient._id, hospitalId, "admitted", session);

      return admission;
    };

    if (txSupported()) {
      const session = await mongoose.startSession();
      try {
        let result;
        await session.withTransaction(async () => {
          result = await build(session)();
        });
        return result;
      } finally {
        await session.endSession();
      }
    }

    // No transactions available. Claim the bed FIRST — it is the contended
    // resource — then write the admission, and hand the bed back if that fails.
    const tempId = new mongoose.Types.ObjectId();
    await occupyBed({
      bedId: bed._id,
      hospitalId,
      patientId: patient._id,
      admissionId: tempId,
      session: null,
    });
    try {
      const admission = await build(null)();
      return admission;
    } catch (err) {
      await releaseBed({ bedId: bed._id, hospitalId, session: null }).catch(() => {});
      throw err;
    }
  }

  /**
   * IP-03: transfer moves the bed.
   *
   * Two beds change together — the old one is freed and the new one taken. A
   * partial result leaves the hospital either one bed short or with a patient
   * apparently in two places.
   */
  async transfer(actor, admissionId, { bedId, reason }) {
    const hospitalId = actor.hospitalId;
    requireHospital(hospitalId, "admissionService.transfer");

    const admission = await AdmissionModel.findOne({
      _id: admissionId,
      hospitalId,
      isDeleted: false,
    });
    if (!admission) throw new AppError("Admission not found", 404);
    if (admission.status !== "admitted") {
      throw new AppError("This patient is no longer admitted", 409, {
        code: "NOT_ADMITTED",
        details: { status: admission.status },
      });
    }
    if (String(admission.bedId) === String(bedId)) {
      throw new AppError("The patient is already in that bed", 409, { code: "SAME_BED" });
    }

    const [patient, newBed] = await Promise.all([
      PatientModel.findOne({ _id: admission.patientId, hospitalId }),
      BedModel.findOne({ _id: bedId, hospitalId, isDeleted: false })
        .populate("wardId", "name code type gender")
        .populate("roomId", "number"),
    ]);
    if (!newBed) throw new AppError("Bed not found", 404);

    const ward = newBed.wardId;
    if (ward?.gender && ward.gender !== "mixed" && patient && ward.gender !== patient.gender) {
      throw new AppError(
        `${ward.name} is a ${ward.gender} ward and this patient is ${patient.gender}.`,
        409,
        { code: "WARD_GENDER_MISMATCH" },
      );
    }

    const oldBedId = admission.bedId;
    const now = new Date();

    const move = async (session) => {
      // Take the new bed FIRST. If it has gone, the patient stays where they
      // are rather than ending up with no bed at all.
      await occupyBed({
        bedId: newBed._id,
        hospitalId,
        patientId: admission.patientId,
        admissionId: admission._id,
        session,
      });

      if (oldBedId) await releaseBed({ bedId: oldBedId, hospitalId, session });

      const current = admission.bedMovements.find((m) => !m.to);
      if (current) current.to = now;

      admission.bedMovements.push({
        bedId: newBed._id,
        bedNumber: newBed.number,
        wardId: newBed.wardId?._id ?? newBed.wardId,
        wardName: ward?.name || "",
        roomNumber: newBed.roomId?.number || "",
        from: now,
        reason: reason || "Transferred",
        movedBy: actor.id,
        movedByName: actor.name,
      });

      admission.bedId = newBed._id;
      admission.wardId = newBed.wardId?._id ?? newBed.wardId;
      admission.roomId = newBed.roomId?._id ?? newBed.roomId;
      await admission.save(session ? { session } : {});

      return admission;
    };

    if (txSupported()) {
      const session = await mongoose.startSession();
      try {
        let result;
        await session.withTransaction(async () => {
          result = await move(session);
        });
        return result;
      } finally {
        await session.endSession();
      }
    }
    return await move(null);
  }

  /**
   * IP-05: discharge.
   *
   * Refuses without a summary, discharge medication and follow-up instructions.
   * That is the specification's rule and it is a good one — a discharge without
   * those three is a patient sent home with nothing the next clinician can read
   * and nothing the patient can follow.
   */
  async discharge(actor, admissionId, data) {
    const hospitalId = actor.hospitalId;
    requireHospital(hospitalId, "admissionService.discharge");

    const admission = await AdmissionModel.findOne({
      _id: admissionId,
      hospitalId,
      isDeleted: false,
    });
    if (!admission) throw new AppError("Admission not found", 404);
    if (admission.status !== "admitted") {
      throw new AppError("This patient has already been discharged", 409, {
        code: "NOT_ADMITTED",
        details: { status: admission.status, dischargedAt: admission.dischargedAt },
      });
    }

    const missing = [];
    if (!String(data.dischargeSummary || "").trim()) missing.push("discharge summary");
    if (!String(data.dischargeMedication || "").trim()) missing.push("discharge medication");
    if (!String(data.followUpInstructions || "").trim()) missing.push("follow-up instructions");

    if (missing.length > 0) {
      throw new AppError(
        `A discharge needs ${missing.join(", ")}. Without them the patient goes home with nothing the next clinician can read.`,
        400,
        { code: "DISCHARGE_INCOMPLETE", details: { missing } },
      );
    }

    const now = new Date();
    const bedId = admission.bedId;

    const complete = async (session) => {
      admission.status = data.dischargeType === "deceased" ? "deceased" : "discharged";
      admission.dischargeSummary = data.dischargeSummary.trim();
      admission.dischargeMedication = data.dischargeMedication.trim();
      admission.followUpInstructions = data.followUpInstructions.trim();
      admission.dischargeDiagnosis = data.dischargeDiagnosis || "";
      admission.dischargeType = data.dischargeType || "routine";
      admission.dischargedAt = now;
      admission.dischargedBy = actor.id;
      admission.dischargedByName = actor.name;
      admission.assignedNurseId = null;

      const current = admission.bedMovements.find((m) => !m.to);
      if (current) current.to = now;

      admission.bedId = null;
      await admission.save(session ? { session } : {});

      // IP-03: discharge frees the bed. Nobody types this.
      if (bedId) await releaseBed({ bedId, hospitalId, session });

      await patientService.setStatus(
        admission.patientId,
        hospitalId,
        "discharged",
        session,
      );

      return admission;
    };

    if (txSupported()) {
      const session = await mongoose.startSession();
      try {
        let result;
        await session.withTransaction(async () => {
          result = await complete(session);
        });
        return result;
      } finally {
        await session.endSession();
      }
    }
    return await complete(null);
  }

  async getById(id, hospitalId) {
    requireHospital(hospitalId, "admissionService.getById");
    const admission = await AdmissionModel.findOne({ _id: id, hospitalId, isDeleted: false })
      .populate("patientId")
      .populate("doctorId", "firstName lastName designation specialization")
      .populate("departmentId", "name code")
      .populate("wardId", "name code type")
      .populate("bedId", "number")
      .populate("assignedNurseId", "firstName lastName");
    if (!admission) throw new AppError("Admission not found", 404);
    return admission;
  }

  async list({
    hospitalId,
    page,
    limit,
    status,
    wardId,
    doctorId,
    nurseId,
    patientId,
    wardType,
    acuity,
    allocation,
  }) {
    requireHospital(hospitalId, "admissionService.list");
    const query = { hospitalId, isDeleted: false, ...(allocation ? allocationFilter(allocation) : {}) };
    if (status) query.status = status;
    if (wardId) query.wardId = wardId;
    if (doctorId) query.doctorId = doctorId;
    if (nurseId) query.assignedNurseId = nurseId;
    if (patientId) query.patientId = patientId;

    // The ICU workspace (IP-04) is a filtered view over wards of that type,
    // not a separate module — one bed model, one admission model. `acuity` is
    // the useful form: a unit's sickest patients are spread across its ICU and
    // its HDU, and the intensivist wants both on one board.
    const types = acuity === "critical" ? ["icu", "hdu"] : wardType ? [wardType] : null;
    if (types) {
      const wards = await WardModel.find({
        hospitalId,
        type: { $in: types },
        isDeleted: false,
      }).select("_id");
      query.wardId = { $in: wards.map((w) => w._id) };
    }

    return await runPagedQuery({
      model: AdmissionModel,
      query,
      page,
      limit: limit || 100,
      // Sickest first. A ward list ordered by admission date buries the patient
      // who is deteriorating behind four who are comfortable.
      sortBy: "latestNews2Score",
      sortDir: "desc",
      populate: [
        {
          path: "patientId",
          select:
            "patientId firstName lastName gender dateOfBirth approximateAgeYears approximateAgeMonths allergies allergiesRecorded bloodGroup status isMlc",
        },
        { path: "doctorId", select: "firstName lastName designation" },
        { path: "wardId", select: "name code type" },
        { path: "bedId", select: "number" },
        { path: "assignedNurseId", select: "firstName lastName" },
      ],
    });
  }

  /**
   * NU-01 / US-23: the patients allocated to this nurse for the shift, and
   * everyone admitted to a ward the nurse is allocated to.
   */
  async myPatients(actor) {
    return await this.list({
      hospitalId: actor.hospitalId,
      status: "admitted",
      allocation: actor,
    });
  }

  async myPatientsCount(actor) {
    requireHospital(actor.hospitalId, "admissionService.myPatientsCount");
    return await AdmissionModel.countDocuments({
      hospitalId: actor.hospitalId,
      isDeleted: false,
      status: "admitted",
      ...allocationFilter(actor),
    });
  }

  // ---- US-17: recommendations to admit, at the admission desk --------------

  /**
   * Signed consultations that recommended admission and have not become one.
   *
   * Open until one of: an admission is made from the consultation; the
   * patient is admitted by any route after the recommendation (or is in a bed
   * already); the desk closes it with a reason; or it passes the window. Only
   * the newest recommendation per patient is listed — two doctors recommending
   * the same patient is one bed to find, not two.
   */
  async #openRequests(hospitalId, { populate = false } = {}) {
    requireHospital(hospitalId, "admissionService.openRequests");
    const since = new Date(Date.now() - REQUEST_WINDOW_DAYS * 86400000);

    let query = ConsultationModel.find({
      hospitalId,
      admissionRecommended: true,
      signedAt: { $gte: since },
      isDeleted: false,
    })
      .select("patientId doctorId departmentId signedAt admissionReason diagnoses consultationNumber")
      .sort({ signedAt: -1 })
      .limit(500);
    if (populate) {
      query = query
        .populate("patientId", REQUEST_PATIENT_FIELDS)
        .populate("doctorId", "firstName lastName designation")
        .populate("departmentId", "name code");
    }
    const consultations = await query.lean();
    if (!consultations.length) return [];

    const ids = consultations.map((c) => c._id);
    const patientOf = (c) => String(c.patientId?._id ?? c.patientId);
    const patientIds = [...new Set(consultations.map(patientOf))];

    const [linked, closed, admissions] = await Promise.all([
      AdmissionModel.find({ hospitalId, consultationId: { $in: ids } }).select("consultationId").lean(),
      AdmissionRequestClosureModel.find({ hospitalId, consultationId: { $in: ids } })
        .select("consultationId")
        .lean(),
      AdmissionModel.find({
        hospitalId,
        patientId: { $in: patientIds },
        isDeleted: false,
        $or: [{ status: "admitted" }, { admittedAt: { $gte: since } }],
      })
        .select("patientId admittedAt status")
        .lean(),
    ]);

    const done = new Set([...linked, ...closed].map((x) => String(x.consultationId)));
    const seen = new Set();
    return consultations.filter((c) => {
      const patient = patientOf(c);
      if (seen.has(patient)) return false;
      seen.add(patient);
      if (done.has(String(c._id))) return false;
      return !admissions.some(
        (a) =>
          String(a.patientId) === patient &&
          (a.status === "admitted" || new Date(a.admittedAt) >= new Date(c.signedAt)),
      );
    });
  }

  async admissionRequests(actor) {
    return await this.#openRequests(actor.hospitalId, { populate: true });
  }

  async pendingRequestCount(hospitalId) {
    return (await this.#openRequests(hospitalId)).length;
  }

  async closeRequest(actor, consultationId, { outcome, note }) {
    const hospitalId = actor.hospitalId;
    requireHospital(hospitalId, "admissionService.closeRequest");

    const consultation = await ConsultationModel.findOne({
      _id: consultationId,
      hospitalId,
      admissionRecommended: true,
      signedAt: { $ne: null },
      isDeleted: false,
    })
      .select("patientId consultationNumber")
      .lean();
    if (!consultation) {
      throw new AppError("No recommendation to admit was found for that consultation", 404);
    }
    if (await AdmissionModel.exists({ hospitalId, consultationId })) {
      throw new AppError("This recommendation has already become an admission", 409, {
        code: "REQUEST_ALREADY_ADMITTED",
      });
    }

    try {
      await AdmissionRequestClosureModel.create({
        hospitalId,
        consultationId,
        patientId: consultation.patientId,
        outcome,
        note: note || "",
        closedBy: actor.id,
        closedByName: actor.name || "",
      });
    } catch (err) {
      if (err?.code === 11000) {
        throw new AppError("This recommendation has already been closed", 409, {
          code: "REQUEST_ALREADY_CLOSED",
        });
      }
      throw err;
    }
    return consultation;
  }

  async assignNurse(actor, admissionId, nurseId) {
    const hospitalId = actor.hospitalId;
    const nurse = await UserModel.findOne({
      _id: nurseId,
      hospitalId,
      role: "nurse",
      isDeleted: false,
      isActive: true,
    });
    if (!nurse) throw new AppError("Nurse not found", 404);

    const admission = await AdmissionModel.findOneAndUpdate(
      { _id: admissionId, hospitalId, status: "admitted", isDeleted: false },
      { assignedNurseId: nurseId },
      { new: true },
    );
    if (!admission) throw new AppError("Admission not found, or the patient is not admitted", 404);
    return admission;
  }

  /**
   * Scale 2 is a clinical order, not a setting.
   *
   * Restricted to prescribers because applying it to the wrong patient scores a
   * deteriorating one as well — see the NEWS2 module.
   */
  async setNews2Scale(actor, admissionId, useScale2) {
    const admission = await AdmissionModel.findOneAndUpdate(
      { _id: admissionId, hospitalId: actor.hospitalId, status: "admitted", isDeleted: false },
      { useNews2Scale2: Boolean(useScale2), scale2OrderedBy: actor.id },
      { new: true },
    );
    if (!admission) throw new AppError("Admission not found", 404);
    return admission;
  }
}

export const admissionService = new AdmissionService();
export { occupyBed, releaseBed };
