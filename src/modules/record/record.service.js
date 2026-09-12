import { PatientModel } from "../patient/patient.model.js";
import { ConsultationModel } from "../consultation/consultation.model.js";
import { PrescriptionModel } from "../prescription/prescription.model.js";
import { AppointmentModel } from "../appointment/appointment.model.js";
import { AppError } from "../../utils/AppError.js";
import { PERMISSIONS, userHasPermission } from "../../config/roles.js";
import { requireHospital } from "../common/shared-crud/resourceRepositoryHelpers.js";

/**
 * The electronic medical record.
 *
 * MR-01 asks for one record holding everything known about the patient. MR-02
 * to MR-04 then say that different roles see DIFFERENT parts of it — the nurse
 * sees care-relevant content and not billing, the lab sees what it needs to run
 * and interpret a test, the pharmacist sees allergies and prescriptions but not
 * diagnosis detail.
 *
 * That is implemented by assembling a different record per role, not by
 * fetching everything and hiding some of it. A field that reaches the device
 * has already left the server, and "the UI does not show it" is not a control.
 */

/** What each role's view of the record contains. */
const SCOPES = Object.freeze({
  /** MR-01 — the treating doctor sees everything. */
  full: {
    consultations: "full",
    prescriptions: "full",
    visits: true,
    conditions: true,
  },
  /** MR-02 — allergies, current medication, instructions. Not billing. */
  nursing: {
    consultations: "care",
    prescriptions: "full",
    visits: true,
    conditions: true,
  },
  /** MR-03 — identity, the request, the indication, prior results. */
  laboratory: {
    consultations: "indication",
    prescriptions: "none",
    visits: false,
    conditions: true,
  },
  /** MR-04 — allergies and prescriptions. NOT diagnosis detail. */
  pharmacy: {
    consultations: "none",
    prescriptions: "full",
    visits: false,
    conditions: false,
  },
});

/** Which scope this user gets. Most-privileged wins. */
export function scopeFor(user) {
  if (userHasPermission(user, PERMISSIONS.CONSULTATION_MANAGE)) return "full";
  if (userHasPermission(user, PERMISSIONS.VITALS_RECORD)) return "nursing";
  if (userHasPermission(user, PERMISSIONS.LAB_RESULTS_MANAGE)) return "laboratory";
  if (userHasPermission(user, PERMISSIONS.PHARMACY_DISPENSE)) return "pharmacy";
  if (userHasPermission(user, PERMISSIONS.RECORD_VIEW)) return "full";
  return null;
}

/**
 * A consultation, trimmed to what a scope may see.
 *
 * `indication` is the interesting one: the laboratory gets the clinical
 * question — why the test was ordered, which is necessary to interpret it —
 * and nothing else. MR-03 grants exactly that and no more.
 */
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
    return {
      ...base,
      chiefComplaint: c.chiefComplaint || "",
      diagnoses: (c.diagnoses || []).map((d) => ({ description: d.description })),
    };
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
      // The nurse needs the plan and the advice — those ARE the instructions
      // NU-04 asks for — but not the examination narrative.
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

function projectPrescription(p) {
  return {
    id: String(p._id),
    prescriptionNumber: p.prescriptionNumber,
    createdAt: p.createdAt,
    status: p.status,
    urgency: p.urgency,
    // Shaped like every other doctor reference in the API. It was a bare
    // string here and an object everywhere else, which meant one consumer had
    // to special-case the record.
    doctor: p.doctorId?.firstName
      ? {
          id: String(p.doctorId._id),
          fullName: `${p.doctorId.firstName} ${p.doctorId.lastName || ""}`.trim(),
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
      // Travels with the line so the pharmacist sees what the prescriber was
      // shown and what they said about it — the override reason is meaningless
      // without the alert it overrode.
      safetyAlerts: l.safetyAlerts || [],
      overrideReason: l.overrideReason || "",
      overriddenByName: l.overriddenByName || "",
    })),
  };
}

class RecordService {
  /**
   * MR-01: assemble the record.
   *
   * Everything is fetched in parallel — a clinician opening a chart during a
   * consultation is waiting, and serialising five queries is the difference
   * between a screen that feels instant and one they learn to open early
   * "because it takes a while", which is how the wrong chart ends up open.
   */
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

    const [consultations, prescriptions, visits] = await Promise.all([
      scope.consultations === "none"
        ? []
        : ConsultationModel.find({
            hospitalId,
            patientId,
            isDeleted: false,
            // SIGNED ONLY.
            //
            // A draft is a note in progress, attested by nobody. Putting one in
            // the medical record means a second clinician can read a
            // half-written thought — a differential the author was about to
            // rule out, a dose they had not finished checking — and act on it
            // as though it were a finding. An unsigned note belongs to its
            // author alone, and reaches them through `my-drafts`.
            signedAt: { $ne: null },
          })
            .populate("doctorId", "firstName lastName designation")
            .populate("departmentId", "name code")
            .sort({ createdAt: -1 })
            .limit(100)
            .lean(),

      scope.prescriptions === "none"
        ? []
        : PrescriptionModel.find({ hospitalId, patientId, isDeleted: false })
            .populate("doctorId", "firstName lastName")
            .sort({ createdAt: -1 })
            .limit(100)
            .lean(),

      scope.visits
        ? AppointmentModel.find({ hospitalId, patientId, isDeleted: false })
            .populate("doctorId", "firstName lastName designation")
            .populate("departmentId", "name code")
            .sort({ scheduledAt: -1 })
            .limit(50)
            .lean()
        : [],
    ]);

    return {
      scope: scopeName,
      patient,
      consultations: consultations.map((c) => projectConsultation(c, scope.consultations)),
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
      // Distilled from the consultations rather than stored separately, so it
      // cannot drift from the notes it came out of.
      diagnosisHistory: scope.conditions ? this.#diagnosisHistory(consultations) : [],
      chronicConditions: scope.conditions ? patient.chronicConditions || [] : [],
      // Always present, for every scope. The one piece of clinical data that
      // must reach everyone who touches the patient.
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
          if (c.createdAt < entry.firstRecorded) entry.firstRecorded = c.createdAt;
        }
      }
    }
    return [...seen.values()].sort(
      (a, b) => new Date(b.lastRecorded) - new Date(a.lastRecorded),
    );
  }

  /**
   * OP-01: the history a doctor needs IN FRONT OF THEM before starting.
   *
   * Deliberately a separate, smaller call from the full record. The
   * consultation screen loads this on open, and it must be fast enough that
   * nobody starts typing before it arrives.
   */
  async clinicalContext(user, patientId) {
    const hospitalId = user.hospitalId;
    requireHospital(hospitalId, "recordService.clinicalContext");

    const patient = await PatientModel.findOne({
      _id: patientId,
      hospitalId,
      isDeleted: false,
    });
    if (!patient) throw new AppError("Patient not found", 404);

    const [recentConsultations, recentPrescriptions] = await Promise.all([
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
    ]);

    return {
      patient,
      allergies: patient.allergies || [],
      allergiesRecorded: Boolean(patient.allergiesRecorded),
      chronicConditions: patient.chronicConditions || [],
      recentConsultations: recentConsultations.map((c) => projectConsultation(c, "full")),
      recentPrescriptions: recentPrescriptions.map(projectPrescription),
      diagnosisHistory: this.#diagnosisHistory(recentConsultations),
    };
  }
}

export const recordService = new RecordService();
export { SCOPES, projectConsultation, projectPrescription };
