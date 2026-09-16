import {
  BreakGlassGrantModel,
  BREAK_GLASS_MINUTES,
  BREAK_GLASS_CATEGORIES,
} from "./breakglass.model.js";
import { PatientModel } from "../patient/patient.model.js";
import { AdmissionModel } from "../admission/admission.model.js";
import { AppointmentModel } from "../appointment/appointment.model.js";
import { ConsultationModel } from "../consultation/consultation.model.js";
import { LabOrderModel } from "../laboratory/laboratory.model.js";
import { PrescriptionModel } from "../prescription/prescription.model.js";
import { EmergencyVisitModel } from "../emergency/emergency.model.js";
import { PERMISSIONS, userHasPermission } from "../../config/roles.js";
import { AppError } from "../../utils/AppError.js";
import {
  requireHospital,
  runPagedQuery,
} from "../common/shared-crud/resourceRepositoryHelpers.js";

/**
 * Restricted records and break-the-glass access. The treating team (current care relationship)
 * opens them directly; other clinical staff must break the glass with a reviewed reason.
 */
const CONSULTATION_LOOKBACK_DAYS = 180;
const APPOINTMENT_WINDOW_DAYS = 30;
const ACTIVE_LAB = [
  "requested",
  "sample_collected",
  "in_progress",
  "completed",
];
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
        createdAt: {
          $gte: new Date(now - CONSULTATION_LOOKBACK_DAYS * 86400000),
        },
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
      AdmissionModel.exists({
        hospitalId,
        patientId,
        doctorId: uid,
        status: "admitted",
      }).then((x) => x && "is the consultant for the current admission"),
      EmergencyVisitModel.exists({
        hospitalId,
        patientId,
        assignedDoctorId: uid,
        status: { $in: ACTIVE_ED },
      }).then(
        (x) => x && "is treating the patient in the emergency department",
      ),
    );
  }

  if (userHasPermission(user, PERMISSIONS.VITALS_RECORD)) {
    checks.push(
      AdmissionModel.exists({
        hospitalId,
        patientId,
        assignedNurseId: uid,
        status: "admitted",
      }).then((x) => x && "is the patient's assigned nurse"),
      // US-23: a nurse allocated to a ward covers everyone on it.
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
      EmergencyVisitModel.exists({
        hospitalId,
        patientId,
        "triage.triagedBy": uid,
        status: { $in: ACTIVE_ED },
      }).then((x) => x && "triaged the patient in the emergency department"),
    );
  }

  if (userHasPermission(user, PERMISSIONS.LAB_RESULTS_MANAGE)) {
    checks.push(
      LabOrderModel.exists({
        hospitalId,
        patientId,
        status: { $in: ACTIVE_LAB },
        isDeleted: false,
      }).then((x) => x && "has a test in progress for the patient"),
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
   * Gate on reads of a restricted record. Returns how access was granted (for auditing);
   * throws RECORD_RESTRICTED, which the client uses to offer break-the-glass.
   */
  async checkRecordAccess(user, patient) {
    if (!patient?.accessRestricted)
      return { allowed: true, viaBreakGlass: false };

    const rel = await careRelationship(user, patient._id);
    if (rel.related)
      return {
        allowed: true,
        restricted: true,
        viaBreakGlass: false,
        basis: rel.basis,
      };

    const grant = await BreakGlassGrantModel.findOneAndUpdate(
      {
        hospitalId: user.hospitalId,
        userId: user.id,
        patientId: patient._id,
        expiresAt: { $gt: new Date() },
      },
      { $inc: { viewCount: 1 } },
      { new: true, sort: { expiresAt: -1 } },
    );
    if (grant)
      return { allowed: true, restricted: true, viaBreakGlass: true, grant };

    throw new AppError(
      "This record is restricted to the patient's treating team. In an emergency you can break the glass: state a reason, and the access is logged and reviewed.",
      403,
      {
        code: "RECORD_RESTRICTED",
        details: {
          // Ward screens ask by admission, so the prompt needs the patient id.
          patientId: String(patient._id),
          canBreakGlass: hasClinicalScope(user),
          categories: BREAK_GLASS_CATEGORIES,
          minutes: BREAK_GLASS_MINUTES,
        },
      },
    );
  }

  /**
   * The same gate for clinical reads reached by admission or patient id (chart, notes, round).
   * Reads only; unknown ids resolve quietly so the handler returns its own 404.
   */
  async assertCanReadClinical(user, { admissionId, patientId } = {}) {
    let pid = patientId;
    if (!pid && admissionId) {
      const admission = await AdmissionModel.findOne({
        _id: admissionId,
        hospitalId: user.hospitalId,
      })
        .select("patientId")
        .lean();
      pid = admission?.patientId;
    }
    if (!pid) return { allowed: true, viaBreakGlass: false };
    const patient = await PatientModel.findOne({
      _id: pid,
      hospitalId: user.hospitalId,
    })
      .select("accessRestricted")
      .lean();
    if (!patient) return { allowed: true, viaBreakGlass: false };
    return this.checkRecordAccess(user, patient);
  }

  async breakGlass(user, patientId, { category, reason }) {
    const hospitalId = user.hospitalId;
    requireHospital(hospitalId, "breakGlassService.breakGlass");

    if (!hasClinicalScope(user)) {
      throw new AppError(
        "Emergency access is for clinical staff. Your role has no access to clinical records.",
        403,
        {
          code: "NO_CLINICAL_SCOPE",
        },
      );
    }
    const patient = await PatientModel.findOne({
      _id: patientId,
      hospitalId,
      isDeleted: false,
    });
    if (!patient) throw new AppError("Patient not found", 404);
    if (!patient.accessRestricted) {
      throw new AppError(
        "This record is not restricted. Open it normally — there is nothing to break.",
        409,
        {
          code: "NOT_RESTRICTED",
        },
      );
    }
    const rel = await careRelationship(user, patient._id);
    if (rel.related) {
      throw new AppError(`You already have access: you ${rel.basis}.`, 409, {
        code: "ALREADY_ON_TREATING_TEAM",
      });
    }
    if (String(reason || "").trim().length < 20) {
      throw new AppError(
        "State the reason in a sentence. It is read by whoever reviews this access.",
        400,
        {
          code: "REASON_REQUIRED",
        },
      );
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
    const patient = await PatientModel.findOne({
      _id: patientId,
      hospitalId,
      isDeleted: false,
    });
    if (!patient) throw new AppError("Patient not found", 404);
    if (restricted && String(reason || "").trim().length < 10) {
      throw new AppError("Say why the record is being restricted.", 400, {
        code: "REASON_REQUIRED",
      });
    }
    patient.accessRestricted = Boolean(restricted);
    patient.restrictionReason = restricted ? reason.trim() : "";
    patient.restrictedAt = restricted ? new Date() : null;
    patient.restrictedByName = restricted ? actor.name : "";
    await patient.save();
    return patient;
  }

  async activeGrant(user, patientId) {
    // 404 for another hospital's patient; `null` means no active grant.
    if (
      !(await PatientModel.exists({
        _id: patientId,
        hospitalId: user.hospitalId,
        isDeleted: false,
      }))
    ) {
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

  /** Review whether an access was appropriate. Self-review is refused. */
  async review(actor, grantId, { outcome, note }) {
    const grant = await BreakGlassGrantModel.findOne({
      _id: grantId,
      hospitalId: actor.hospitalId,
    });
    if (!grant) throw new AppError("Grant not found", 404);
    if (String(grant.userId) === String(actor.id)) {
      throw new AppError("You cannot review your own emergency access.", 403, {
        code: "SELF_REVIEW",
      });
    }
    if (grant.review.status !== "pending") {
      throw new AppError(
        `Already reviewed by ${grant.review.reviewedByName}.`,
        409,
        { code: "ALREADY_REVIEWED" },
      );
    }
    if (outcome === "inappropriate" && String(note || "").trim().length < 10) {
      throw new AppError(
        "Record why the access was inappropriate — it is the basis for any follow-up.",
        400,
        {
          code: "NOTE_REQUIRED",
        },
      );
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
