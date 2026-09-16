import { BreakGlassGrantModel, BREAK_GLASS_MINUTES, BREAK_GLASS_CATEGORIES } from "./breakglass.model.js";
import { PatientModel } from "../patient/patient.model.js";
import { AdmissionModel } from "../admission/admission.model.js";
import { AppointmentModel } from "../appointment/appointment.model.js";
import { ConsultationModel } from "../consultation/consultation.model.js";
import { LabOrderModel } from "../laboratory/laboratory.model.js";
import { PrescriptionModel } from "../prescription/prescription.model.js";
import { EmergencyVisitModel } from "../emergency/emergency.model.js";
import { PERMISSIONS, userHasPermission } from "../../config/roles.js";
import { AppError } from "../../utils/AppError.js";
import { requireHospital, runPagedQuery } from "../common/shared-crud/resourceRepositoryHelpers.js";

/**
 * Restricted records and break-the-glass access.
 *
 * ---------------------------------------------------------------------------
 * Who is on the treating team
 * ---------------------------------------------------------------------------
 * A restricted record opens without friction to anyone with a CURRENT reason
 * to be in it, and to nobody else:
 *
 *  - a doctor who saw the patient recently, has them booked, is their
 *    consultant on the ward, or is treating them in the emergency department;
 *  - the nurse assigned to them on the ward, or who triaged them today;
 *  - laboratory staff with a test for them still in progress;
 *  - pharmacy staff with a prescription of theirs still to dispense.
 *
 * Everyone else with clinical access must break the glass. That is not a
 * judgement that they are snooping — the ED registrar called to a collapse in
 * the car park needs this record now — it is that the access is visible, has a
 * stated reason, and is looked at afterwards.
 */

const CONSULTATION_LOOKBACK_DAYS = 180;
const APPOINTMENT_WINDOW_DAYS = 30;
const ACTIVE_LAB = ["requested", "sample_collected", "in_progress", "completed"];
const ACTIVE_ED = ["expected", "waiting_triage", "triaged", "in_treatment"];

/** Any clinical scope at all. Receptionists, billing, store and administration have none. */
export function hasClinicalScope(user) {
  return [
    PERMISSIONS.RECORD_VIEW,
    PERMISSIONS.CONSULTATION_MANAGE,
    PERMISSIONS.VITALS_RECORD,
    PERMISSIONS.LAB_RESULTS_MANAGE,
    PERMISSIONS.PHARMACY_DISPENSE,
  ].some((p) => userHasPermission(user, p));
}

export async function careRelationship(user, patientId) {
  const hospitalId = user.hospitalId;
  const uid = user.id;
  const now = Date.now();
  const checks = [];

  if (userHasPermission(user, PERMISSIONS.CONSULTATION_MANAGE)) {
    checks.push(
      ConsultationModel.exists({
        hospitalId,
        patientId,
        doctorId: uid,
        createdAt: { $gte: new Date(now - CONSULTATION_LOOKBACK_DAYS * 86400000) },
      }).then((x) => x && "saw the patient in consultation recently"),
      AppointmentModel.exists({
        hospitalId,
        patientId,
        doctorId: uid,
        scheduledAt: {
          $gte: new Date(now - APPOINTMENT_WINDOW_DAYS * 86400000),
          $lte: new Date(now + APPOINTMENT_WINDOW_DAYS * 86400000),
        },
        status: { $ne: "cancelled" },
      }).then((x) => x && "has an appointment with the patient"),
      AdmissionModel.exists({ hospitalId, patientId, doctorId: uid, status: "admitted" }).then(
        (x) => x && "is the consultant for the current admission",
      ),
      EmergencyVisitModel.exists({ hospitalId, patientId, assignedDoctorId: uid, status: { $in: ACTIVE_ED } }).then(
        (x) => x && "is treating the patient in the emergency department",
      ),
    );
  }

  if (userHasPermission(user, PERMISSIONS.VITALS_RECORD)) {
    checks.push(
      AdmissionModel.exists({ hospitalId, patientId, assignedNurseId: uid, status: "admitted" }).then(
        (x) => x && "is the patient's assigned nurse",
      ),
      // US-23: a nurse allocated to a ward cares for everyone on it, not only
      // the patients allocated to them by name.
      ...(user.wardIds?.length
        ? [
            AdmissionModel.exists({
              hospitalId,
              patientId,
              wardId: { $in: user.wardIds },
              status: "admitted",
            }).then((x) => x && "works on the patient's ward"),
          ]
        : []),
      EmergencyVisitModel.exists({ hospitalId, patientId, "triage.triagedBy": uid, status: { $in: ACTIVE_ED } }).then(
        (x) => x && "triaged the patient in the emergency department",
      ),
    );
  }

  if (userHasPermission(user, PERMISSIONS.LAB_RESULTS_MANAGE)) {
    checks.push(
      LabOrderModel.exists({ hospitalId, patientId, status: { $in: ACTIVE_LAB }, isDeleted: false }).then(
        (x) => x && "has a test in progress for the patient",
      ),
    );
  }

  if (userHasPermission(user, PERMISSIONS.PHARMACY_DISPENSE)) {
    checks.push(
      PrescriptionModel.exists({
        hospitalId,
        patientId,
        status: { $in: ["pending_dispensing", "partially_dispensed"] },
        isDeleted: false,
      }).then((x) => x && "has a prescription of the patient's to dispense"),
    );
  }

  const results = await Promise.all(checks);
  const basis = results.find(Boolean);
  return { related: Boolean(basis), basis: basis || "" };
}

class BreakGlassService {
  /**
   * The gate on every read of a restricted record's clinical content.
   *
   * Returns how access was granted, so the caller can audit a break-the-glass
   * view differently from an ordinary one. Throws with a code the client uses
   * to offer the break-the-glass prompt — only to someone who could use it.
   */
  async checkRecordAccess(user, patient) {
    if (!patient?.accessRestricted) return { allowed: true, viaBreakGlass: false };

    const rel = await careRelationship(user, patient._id);
    if (rel.related) return { allowed: true, restricted: true, viaBreakGlass: false, basis: rel.basis };

    const grant = await BreakGlassGrantModel.findOneAndUpdate(
      { hospitalId: user.hospitalId, userId: user.id, patientId: patient._id, expiresAt: { $gt: new Date() } },
      { $inc: { viewCount: 1 } },
      { new: true, sort: { expiresAt: -1 } },
    );
    if (grant) return { allowed: true, restricted: true, viaBreakGlass: true, grant };

    throw new AppError(
      "This record is restricted to the patient's treating team. In an emergency you can break the glass: state a reason, and the access is logged and reviewed.",
      403,
      {
        code: "RECORD_RESTRICTED",
        details: {
          // Named, because a ward screen asks by admission: the prompt needs to
          // know whose record it is offering to open.
          patientId: String(patient._id),
          canBreakGlass: hasClinicalScope(user),
          categories: BREAK_GLASS_CATEGORIES,
          minutes: BREAK_GLASS_MINUTES,
        },
      },
    );
  }

  /**
   * The same gate for everything that reaches a patient through an admission
   * or a patient id instead of the record itself — the bedside chart,
   * observations, notes, the drug round, handovers, the admission.
   *
   * Without this a restriction held on the medical record and nowhere else: a
   * clinician refused the record could read the same patient's chart from the
   * ward. Writes are not gated here — a nurse must always be able to chart
   * vitals on the patient in front of her — only reads.
   *
   * Resolves quietly when the admission or patient is not in this hospital;
   * the handler's own lookup answers that with its 404, as it always has.
   */
  async assertCanReadClinical(user, { admissionId, patientId } = {}) {
    let pid = patientId;
    if (!pid && admissionId) {
      const admission = await AdmissionModel.findOne({ _id: admissionId, hospitalId: user.hospitalId })
        .select("patientId")
        .lean();
      pid = admission?.patientId;
    }
    if (!pid) return { allowed: true, viaBreakGlass: false };
    const patient = await PatientModel.findOne({ _id: pid, hospitalId: user.hospitalId }).select("accessRestricted").lean();
    if (!patient) return { allowed: true, viaBreakGlass: false };
    return this.checkRecordAccess(user, patient);
  }

  async breakGlass(user, patientId, { category, reason }) {
    const hospitalId = user.hospitalId;
    requireHospital(hospitalId, "breakGlassService.breakGlass");

    if (!hasClinicalScope(user)) {
      throw new AppError("Emergency access is for clinical staff. Your role has no access to clinical records.", 403, {
        code: "NO_CLINICAL_SCOPE",
      });
    }
    const patient = await PatientModel.findOne({ _id: patientId, hospitalId, isDeleted: false });
    if (!patient) throw new AppError("Patient not found", 404);
    if (!patient.accessRestricted) {
      throw new AppError("This record is not restricted. Open it normally — there is nothing to break.", 409, {
        code: "NOT_RESTRICTED",
      });
    }
    const rel = await careRelationship(user, patient._id);
    if (rel.related) {
      throw new AppError(`You already have access: you ${rel.basis}.`, 409, { code: "ALREADY_ON_TREATING_TEAM" });
    }
    if (String(reason || "").trim().length < 20) {
      throw new AppError("State the reason in a sentence. It is read by whoever reviews this access.", 400, {
        code: "REASON_REQUIRED",
      });
    }

    const existing = await BreakGlassGrantModel.findOne({
      hospitalId,
      userId: user.id,
      patientId: patient._id,
      expiresAt: { $gt: new Date() },
    });
    if (existing) return { grant: existing, patient, reused: true };

    const now = new Date();
    const grant = await BreakGlassGrantModel.create({
      hospitalId,
      userId: user.id,
      userName: user.name,
      userRole: user.role,
      patientId: patient._id,
      category,
      reason: reason.trim(),
      grantedAt: now,
      expiresAt: new Date(now.getTime() + BREAK_GLASS_MINUTES * 60000),
    });
    return { grant, patient, reused: false };
  }

  /** Mark a record restricted, or lift the restriction. Both are recorded with a reason. */
  async setRestriction(actor, patientId, { restricted, reason }) {
    const hospitalId = actor.hospitalId;
    const patient = await PatientModel.findOne({ _id: patientId, hospitalId, isDeleted: false });
    if (!patient) throw new AppError("Patient not found", 404);
    if (restricted && String(reason || "").trim().length < 10) {
      throw new AppError("Say why the record is being restricted.", 400, { code: "REASON_REQUIRED" });
    }
    patient.accessRestricted = Boolean(restricted);
    patient.restrictionReason = restricted ? reason.trim() : "";
    patient.restrictedAt = restricted ? new Date() : null;
    patient.restrictedByName = restricted ? actor.name : "";
    await patient.save();
    return patient;
  }

  async activeGrant(user, patientId) {
    // A patient this hospital does not have is a 404 here as on every other
    // patient route; `null` is reserved for "yours, but no grant".
    if (!(await PatientModel.exists({ _id: patientId, hospitalId: user.hospitalId, isDeleted: false }))) {
      throw new AppError("Patient not found", 404);
    }
    return await BreakGlassGrantModel.findOne({
      hospitalId: user.hospitalId,
      userId: user.id,
      patientId,
      expiresAt: { $gt: new Date() },
    });
  }

  /** The review queue: every grant, pending first. */
  async listGrants({ hospitalId, status, page, limit }) {
    requireHospital(hospitalId, "breakGlassService.listGrants");
    const query = { hospitalId };
    if (status) query["review.status"] = status;
    return await runPagedQuery({
      model: BreakGlassGrantModel,
      query,
      page,
      limit,
      sortBy: "grantedAt",
      sortDir: "desc",
      populate: [{ path: "patientId", select: "patientId firstName lastName" }],
    });
  }

  /** A reviewer decides whether the access was appropriate. Never the person who used it. */
  async review(actor, grantId, { outcome, note }) {
    const grant = await BreakGlassGrantModel.findOne({ _id: grantId, hospitalId: actor.hospitalId });
    if (!grant) throw new AppError("Grant not found", 404);
    if (String(grant.userId) === String(actor.id)) {
      throw new AppError("You cannot review your own emergency access.", 403, { code: "SELF_REVIEW" });
    }
    if (grant.review.status !== "pending") {
      throw new AppError(`Already reviewed by ${grant.review.reviewedByName}.`, 409, { code: "ALREADY_REVIEWED" });
    }
    if (outcome === "inappropriate" && String(note || "").trim().length < 10) {
      throw new AppError("Record why the access was inappropriate — it is the basis for any follow-up.", 400, {
        code: "NOTE_REQUIRED",
      });
    }
    grant.review = {
      status: outcome,
      reviewedBy: actor.id,
      reviewedByName: actor.name,
      reviewedAt: new Date(),
      note: (note || "").trim(),
    };
    await grant.save();
    return grant;
  }
}

export const breakGlassService = new BreakGlassService();
