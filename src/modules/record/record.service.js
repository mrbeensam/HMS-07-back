import { PatientModel } from "../patient/patient.model.js";
import { ConsultationModel } from "../consultation/consultation.model.js";
import { PrescriptionModel } from "../prescription/prescription.model.js";
import { AppointmentModel } from "../appointment/appointment.model.js";
import { LabOrderModel } from "../laboratory/laboratory.model.js";
import { breakGlassService } from "../breakglass/breakglass.service.js";
import { AppError } from "../../utils/AppError.js";
import { PERMISSIONS, userHasPermission } from "../../config/roles.js";
import { requireHospital } from "../common/shared-crud/resourceRepositoryHelpers.js";

/**
 * The electronic medical record (MR-01 to MR-04).
 * Each role's view is assembled server-side; fields a role may not see are never sent.
 */

/** What each role's view of the record contains. */
const SCOPES = Object.freeze({
  /** MR-01 — the treating doctor sees everything. */
  full: {
    consultations: "full",
    prescriptions: "full",
    visits: true,
    conditions: true,
    labResults: true,
  },
  /** MR-02 — allergies, current medication, instructions. Not billing. */
  nursing: {
    consultations: "care",
    prescriptions: "full",
    visits: true,
    conditions: true,
    labResults: true,
  },
  /** MR-03 — prior results only. No diagnoses or treatment plans (section 6.4). */
  laboratory: {
    consultations: "none",
    prescriptions: "none",
    visits: false,
    conditions: false,
    labResults: true,
  },
  /** MR-04 — allergies and prescriptions. NOT diagnosis detail. */
  pharmacy: {
    consultations: "none",
    prescriptions: "full",
    visits: false,
    conditions: false,
    labResults: false,
  },
});

/** Which scope this user gets. Most-privileged wins. */
export function scopeFor(user) {
  if (userHasPermission(user, PERMISSIONS.CONSULTATION_MANAGE)) return "full";
  if (userHasPermission(user, PERMISSIONS.VITALS_RECORD)) return "nursing";
  if (userHasPermission(user, PERMISSIONS.LAB_RESULTS_MANAGE))
    return "laboratory";
  if (userHasPermission(user, PERMISSIONS.PHARMACY_DISPENSE)) return "pharmacy";
  if (userHasPermission(user, PERMISSIONS.RECORD_VIEW)) return "full";
  return null;
}

/** A consultation, trimmed to what a scope may see. */
function projectConsultation(c, level) {
  const base = {
    id: String(c._id),
    consultationNumber: c.consultationNumber,
    type: c.type,
    createdAt: c.createdAt,
    doctor: c.doctorId
      ? {
          id: String(c.doctorId._id ?? c.doctorId),
          name: c.doctorId.firstName
            ? `${c.doctorId.firstName} ${c.doctorId.lastName || ""}`.trim()
            : "",
          designation: c.doctorId.designation || "",
        }
      : null,
    department: c.departmentId?.name
      ? { id: String(c.departmentId._id), name: c.departmentId.name }
      : null,
    isSigned: Boolean(c.signedAt),
    signedAt: c.signedAt || null,
  };

  if (level === "indication") {
    // Presenting complaint only, never diagnoses.
    return { ...base, chiefComplaint: c.chiefComplaint || "" };
  }

  if (level === "care") {
    return {
      ...base,
      chiefComplaint: c.chiefComplaint || "",
      diagnoses: (c.diagnoses || []).map((d) => ({
        code: d.code || "",
        description: d.description,
        type: d.type,
        isPrimary: d.isPrimary,
      })),
      // Plan and advice (NU-04 instructions), but not the examination narrative.
      treatmentPlan: c.treatmentPlan || "",
      advice: c.advice || "",
      followUpDate: c.followUpDate || "",
      addenda: (c.addenda || []).map((a) => ({
        text: a.text,
        reason: a.reason,
        authorName: a.authorName,
        createdAt: a.createdAt,
      })),
    };
  }

  return {
    ...base,
    chiefComplaint: c.chiefComplaint || "",
    historyOfPresentIllness: c.historyOfPresentIllness || "",
    examination: c.examination || "",
    vitals: c.vitals || {},
    diagnoses: (c.diagnoses || []).map((d) => ({
      id: String(d._id),
      code: d.code || "",
      description: d.description,
      type: d.type,
      isPrimary: d.isPrimary,
    })),
    treatmentPlan: c.treatmentPlan || "",
    advice: c.advice || "",
    followUpDate: c.followUpDate || "",
    followUpNote: c.followUpNote || "",
    admissionRecommended: Boolean(c.admissionRecommended),
    admissionReason: c.admissionReason || "",
    addenda: (c.addenda || []).map((a) => ({
      id: String(a._id),
      text: a.text,
      reason: a.reason,
      authorName: a.authorName,
      createdAt: a.createdAt,
    })),
  };
}

/** LB-05: a reported lab result as the record shows it. Unreported values are never included. */
function projectLabResult(o) {
  return {
    id: String(o._id),
    orderNumber: o.orderNumber,
    testCode: o.testCode,
    testName: o.testName,
    category: o.category,
    urgency: o.urgency,
    clinicalIndication: o.clinicalIndication,
    doctorName: o.doctorName,
    requestedAt: o.requestedAt,
    reportedAt: o.reportedAt,
    reportedByName: o.reportedByName,
    performedByName: o.performedByName,
    labComment: o.labComment || "",
    hasCritical: Boolean(o.hasCritical),
    abnormalCount: o.abnormalCount || 0,
    criticalStatus: o.critical?.status || "none",
    acknowledgedByName: o.critical?.acknowledgedByName || "",
    results: (o.results || []).map((r) => ({
      code: r.code,
      name: r.name,
      valueText: r.valueText,
      unit: r.unit,
      flag: r.flag,
      isCritical: r.isCritical,
      isAbnormal: r.isAbnormal,
      rangeText: r.rangeText,
      rangeNote: r.rangeNote,
      delta:
        r.delta?.previousValue !== null && r.delta?.previousValue !== undefined
          ? r.delta
          : null,
    })),
  };
}

function projectPendingLab(o) {
  return {
    id: String(o._id),
    orderNumber: o.orderNumber,
    testName: o.testName,
    urgency: o.urgency,
    status: o.status,
    requestedAt: o.requestedAt,
    doctorName: o.doctorName,
  };
}

function projectPrescription(p) {
  return {
    id: String(p._id),
    prescriptionNumber: p.prescriptionNumber,
    createdAt: p.createdAt,
    status: p.status,
    urgency: p.urgency,
    doctor: p.doctorId?.firstName
      ? {
          id: String(p.doctorId._id),
          fullName:
            `${p.doctorId.firstName} ${p.doctorId.lastName || ""}`.trim(),
        }
      : { id: String(p.doctorId ?? ""), fullName: "" },
    notes: p.notes || "",
    lines: (p.lines || []).map((l) => ({
      id: String(l._id),
      medicineName: l.medicineName,
      genericName: l.genericName,
      strength: l.strength,
      form: l.form,
      dose: l.dose,
      frequency: l.frequency,
      durationDays: l.durationDays,
      route: l.route,
      instructions: l.instructions,
      quantity: l.quantity,
      status: l.status,
      // Alerts travel with the override reason so the pharmacist sees both.
      safetyAlerts: l.safetyAlerts || [],
      overrideReason: l.overrideReason || "",
      overriddenByName: l.overriddenByName || "",
    })),
  };
}

/** Per-section caps. Each list reads limit + 1 to report `truncated`. */
const RECORD_LIMITS = Object.freeze({
  consultations: 100,
  prescriptions: 100,
  visits: 50,
  labResults: 100,
  pendingLabOrders: 50,
});

const capped = (list, limit) => ({
  rows: list.slice(0, limit),
  more: list.length > limit,
});

class RecordService {
  /** MR-01: assemble the record for the user's scope. */
  async forPatient(user, patientId) {
    const hospitalId = user.hospitalId;
    requireHospital(hospitalId, "recordService.forPatient");

    const scopeName = scopeFor(user);
    if (!scopeName) {
      throw new AppError("You do not have access to clinical records", 403, {
        code: "PERMISSION_DENIED",
      });
    }
    const scope = SCOPES[scopeName];

    const patient = await PatientModel.findOne({
      _id: patientId,
      hospitalId,
      isDeleted: false,
    });
    if (!patient) throw new AppError("Patient not found", 404);

    // A restricted record opens to the treating team, or under break-the-glass.
    const access = await breakGlassService.checkRecordAccess(user, patient);

    const [
      consultationsRead,
      prescriptionsRead,
      visitsRead,
      labReportedRead,
      labPendingRead,
    ] = await Promise.all([
      scope.consultations === "none"
        ? []
        : ConsultationModel.find({
            hospitalId,
            patientId,
            isDeleted: false,
            // Signed only: drafts are visible to their author via `my-drafts`.
            signedAt: { $ne: null },
          })
            .populate("doctorId", "firstName lastName designation")
            .populate("departmentId", "name code")
            .sort({ createdAt: -1 })
            .limit(RECORD_LIMITS.consultations + 1)
            .lean(),

      scope.prescriptions === "none"
        ? []
        : PrescriptionModel.find({ hospitalId, patientId, isDeleted: false })
            .populate("doctorId", "firstName lastName")
            .sort({ createdAt: -1 })
            .limit(RECORD_LIMITS.prescriptions + 1)
            .lean(),

      scope.visits
        ? AppointmentModel.find({ hospitalId, patientId, isDeleted: false })
            .populate("doctorId", "firstName lastName designation")
            .populate("departmentId", "name code")
            .sort({ scheduledAt: -1 })
            .limit(RECORD_LIMITS.visits + 1)
            .lean()
        : [],

      scope.labResults
        ? LabOrderModel.find({
            hospitalId,
            patientId,
            status: "reported",
            isDeleted: false,
          })
            // The record shows results, not the entry form's frozen definition.
            .select("-parameters -stageHistory")
            .sort({ reportedAt: -1 })
            .limit(RECORD_LIMITS.labResults + 1)
            .lean()
        : [],

      // Pending orders, so clinicians do not re-order. The lab uses its own queue.
      scope.labResults && scopeName !== "laboratory"
        ? LabOrderModel.find({
            hospitalId,
            patientId,
            status: {
              $in: [
                "requested",
                "sample_collected",
                "in_progress",
                "completed",
              ],
            },
            isDeleted: false,
          })
            .select(
              "orderNumber testName urgency status requestedAt doctorName",
            )
            .sort({ requestedAt: -1 })
            .limit(RECORD_LIMITS.pendingLabOrders + 1)
            .lean()
        : [],
    ]);

    const consultationsCapped = capped(
      consultationsRead,
      RECORD_LIMITS.consultations,
    );
    const prescriptionsCapped = capped(
      prescriptionsRead,
      RECORD_LIMITS.prescriptions,
    );
    const visitsCapped = capped(visitsRead, RECORD_LIMITS.visits);
    const labReportedCapped = capped(labReportedRead, RECORD_LIMITS.labResults);
    const labPendingCapped = capped(
      labPendingRead,
      RECORD_LIMITS.pendingLabOrders,
    );
    const consultations = consultationsCapped.rows;
    const prescriptions = prescriptionsCapped.rows;
    const visits = visitsCapped.rows;
    const labReported = labReportedCapped.rows;
    const labPending = labPendingCapped.rows;

    return {
      scope: scopeName,
      truncated: {
        consultations: consultationsCapped.more,
        prescriptions: prescriptionsCapped.more,
        visits: visitsCapped.more,
        labResults: labReportedCapped.more,
        pendingLabOrders: labPendingCapped.more,
      },
      access,
      patient,
      consultations: consultations.map((c) =>
        projectConsultation(c, scope.consultations),
      ),
      prescriptions: prescriptions.map(projectPrescription),
      visits: visits.map((v) => ({
        id: String(v._id),
        appointmentNumber: v.appointmentNumber,
        date: v.scheduledDate,
        time: v.scheduledTime,
        status: v.status,
        visitType: v.visitType,
        reason: v.reason || "",
        doctor: v.doctorId?.firstName
          ? `${v.doctorId.firstName} ${v.doctorId.lastName || ""}`.trim()
          : "",
        department: v.departmentId?.name || "",
      })),
      labResults: labReported.map(projectLabResult),
      pendingLabOrders: labPending.map(projectPendingLab),
      // Derived from consultations so it cannot drift from the notes.
      diagnosisHistory: scope.conditions
        ? this.#diagnosisHistory(consultations)
        : [],
      chronicConditions: scope.conditions
        ? patient.chronicConditions || []
        : [],
      // Allergies are sent to every scope.
      allergies: patient.allergies || [],
      allergiesRecorded: Boolean(patient.allergiesRecorded),
    };
  }

  /** OP-03: every diagnosis ever recorded, newest first, deduplicated. */
  #diagnosisHistory(consultations) {
    const seen = new Map();
    for (const c of consultations) {
      for (const d of c.diagnoses || []) {
        const key = (d.code || d.description).toLowerCase();
        if (!seen.has(key)) {
          seen.set(key, {
            code: d.code || "",
            description: d.description,
            type: d.type,
            firstRecorded: c.createdAt,
            lastRecorded: c.createdAt,
            occurrences: 1,
          });
        } else {
          const entry = seen.get(key);
          entry.occurrences += 1;
          if (c.createdAt < entry.firstRecorded)
            entry.firstRecorded = c.createdAt;
        }
      }
    }
    return [...seen.values()].sort(
      (a, b) => new Date(b.lastRecorded) - new Date(a.lastRecorded),
    );
  }

  /** OP-01: compact history loaded when a consultation opens. Kept smaller than the full record. */
  async clinicalContext(user, patientId) {
    const hospitalId = user.hospitalId;
    requireHospital(hospitalId, "recordService.clinicalContext");

    const patient = await PatientModel.findOne({
      _id: patientId,
      hospitalId,
      isDeleted: false,
    });
    if (!patient) throw new AppError("Patient not found", 404);

    const access = await breakGlassService.checkRecordAccess(user, patient);

    const [recentConsultations, recentPrescriptions, recentLab, pendingLab] =
      await Promise.all([
        ConsultationModel.find({
          hospitalId,
          patientId,
          isDeleted: false,
          signedAt: { $ne: null },
        })
          .populate("doctorId", "firstName lastName designation")
          .sort({ createdAt: -1 })
          .limit(5)
          .lean(),

        PrescriptionModel.find({ hospitalId, patientId, isDeleted: false })
          .populate("doctorId", "firstName lastName")
          .sort({ createdAt: -1 })
          .limit(5)
          .lean(),

        LabOrderModel.find({
          hospitalId,
          patientId,
          status: "reported",
          isDeleted: false,
        })
          .sort({ reportedAt: -1 })
          .limit(10)
          .lean(),

        LabOrderModel.find({
          hospitalId,
          patientId,
          status: {
            $in: ["requested", "sample_collected", "in_progress", "completed"],
          },
          isDeleted: false,
        })
          .sort({ requestedAt: -1 })
          .limit(20)
          .lean(),
      ]);

    return {
      access,
      // OP-01 with LB-05: recent results and pending orders.
      recentLabResults: recentLab.map(projectLabResult),
      pendingLabOrders: pendingLab.map(projectPendingLab),
      patient,
      allergies: patient.allergies || [],
      allergiesRecorded: Boolean(patient.allergiesRecorded),
      chronicConditions: patient.chronicConditions || [],
      recentConsultations: recentConsultations.map((c) =>
        projectConsultation(c, "full"),
      ),
      recentPrescriptions: recentPrescriptions.map(projectPrescription),
      diagnosisHistory: this.#diagnosisHistory(recentConsultations),
    };
  }
}

export const recordService = new RecordService();
export { SCOPES, projectConsultation, projectPrescription, projectLabResult };
