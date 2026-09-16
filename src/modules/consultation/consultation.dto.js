import { toPatientBannerDto } from "../patient/patient.dto.js";

function doctorSummary(d) {
  if (!d || typeof d !== "object" || !d.firstName) return null;
  return {
    id: String(d._id),
    fullName: `${d.firstName} ${d.lastName || ""}`.trim(),
    designation: d.designation || "",
    specialization: d.specialization || "",
    registrationNumber: d.registrationNumber || "",
  };
}

export function toConsultationDto(c) {
  const patient = c.patientId;
  const populated = patient && typeof patient === "object" && patient.patientId;

  return {
    id: String(c._id),
    consultationNumber: c.consultationNumber,
    patient: populated ? toPatientBannerDto(patient) : { id: String(patient) },
    doctor: doctorSummary(c.doctorId) ?? { id: String(c.doctorId) },
    department: c.departmentId?.name
      ? {
          id: String(c.departmentId._id),
          name: c.departmentId.name,
          code: c.departmentId.code,
        }
      : null,
    appointmentId: c.appointmentId ? String(c.appointmentId) : null,
    admissionId: c.admissionId ? String(c.admissionId) : null,
    type: c.type,

    chiefComplaint: c.chiefComplaint || "",
    historyOfPresentIllness: c.historyOfPresentIllness || "",
    examination: c.examination || "",
    vitals: c.vitals || {},
    diagnoses: (c.diagnoses || []).map((d) => ({
      id: String(d._id),
      code: d.code || "",
      description: d.description,
      type: d.type,
      isPrimary: Boolean(d.isPrimary),
    })),
    treatmentPlan: c.treatmentPlan || "",
    advice: c.advice || "",
    followUpDate: c.followUpDate || "",
    followUpNote: c.followUpNote || "",
    admissionRecommended: Boolean(c.admissionRecommended),
    admissionReason: c.admissionReason || "",

    /**
     * The client uses this to decide whether to render a form or a read-only
     * note. The server enforces it regardless — this is the hint, not the gate.
     */
    isSigned: Boolean(c.signedAt),
    signedAt: c.signedAt || null,
    signedByName: c.signedByName || "",

    addenda: (c.addenda || []).map((a) => ({
      id: String(a._id),
      text: a.text,
      reason: a.reason,
      authorName: a.authorName,
      createdAt: a.createdAt,
    })),

    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  };
}

export function toConsultationListDto(list) {
  return list.map(toConsultationDto);
}

/** The compact shape a doctor's draft list needs. */
export function toDraftDto(c) {
  const p = c.patientId;
  return {
    id: String(c._id),
    consultationNumber: c.consultationNumber,
    patientName:
      p && typeof p === "object" && p.firstName
        ? `${p.firstName} ${p.lastName || ""}`.trim()
        : "",
    patientId: p && typeof p === "object" ? p.patientId : "",
    chiefComplaint: c.chiefComplaint || "",
    startedAt: c.createdAt,
  };
}
