import { toPatientBannerDto } from "../patient/patient.dto.js";
import { RISK_BANDS } from "../nursing/news2.js";

function person(u) {
  if (!u || typeof u !== "object" || !u.firstName) return null;
  return {
    id: String(u._id),
    fullName: `${u.firstName} ${u.lastName || ""}`.trim(),
    designation: u.designation || "",
    specialization: u.specialization || "",
  };
}

function location(a) {
  return {
    ward: a.wardId?.name
      ? { id: String(a.wardId._id), name: a.wardId.name, code: a.wardId.code, type: a.wardId.type }
      : a.wardId
        ? { id: String(a.wardId) }
        : null,
    bed: a.bedId?.number
      ? { id: String(a.bedId._id), number: a.bedId.number }
      : a.bedId
        ? { id: String(a.bedId) }
        : null,
  };
}

/**
 * The ward board's row.
 *
 * Deliberately carries the NEWS2 band alongside the score. A number on its own
 * asks every reader to remember the thresholds; the band carries the escalation
 * policy with it, so a nurse three hours into a night shift reads "High —
 * continuous monitoring" rather than "7" and a memory of a chart.
 */
function earlyWarning(a) {
  if (a.latestNews2Score === null || a.latestNews2Score === undefined) {
    return {
      score: null,
      band: null,
      label: "No observations",
      tier: "caution",
      recordedAt: null,
      // Not an omission the board should treat as calm. A patient with no
      // observations is a patient nobody has looked at.
      overdue: true,
    };
  }
  const band = RISK_BANDS[a.latestNews2Band] || null;
  const at = a.latestObservationAt ? new Date(a.latestObservationAt) : null;
  const hoursSince = at ? (Date.now() - at.getTime()) / 3600000 : null;

  return {
    score: a.latestNews2Score,
    band: a.latestNews2Band || null,
    label: band ? `${band.label} · NEWS ${a.latestNews2Score}` : `NEWS ${a.latestNews2Score}`,
    tier: band?.tier || "normal",
    monitoringFrequency: band?.monitoringFrequency || "",
    response: band?.response || "",
    recordedAt: at,
    /**
     * Overdue against the band's own frequency, not a fixed interval. A high
     * score needs continuous monitoring; four hours without an observation on
     * that patient is a different thing from four hours on a routine one.
     */
    overdue: hoursSince === null ? true : hoursSince > overdueAfterHours(a.latestNews2Band),
  };
}

function overdueAfterHours(bandKey) {
  switch (bandKey) {
    case "high":
      return 0.5;
    case "medium":
    case "lowMedium":
      return 1;
    case "low":
      return 6;
    default:
      return 12;
  }
}

export function toAdmissionListDto(a) {
  const patient = a.patientId;
  const populated = patient && typeof patient === "object" && patient.patientId;

  return {
    id: String(a._id),
    admissionNumber: a.admissionNumber,
    patient: populated ? toPatientBannerDto(patient) : { id: String(patient) },
    doctor: person(a.doctorId),
    nurse: person(a.assignedNurseId),
    ...location(a),
    reason: a.reason,
    admittedAt: a.admittedAt,
    status: a.status,
    lengthOfStayDays: typeof a.lengthOfStayDays === "function" ? a.lengthOfStayDays() : null,
    earlyWarning: earlyWarning(a),
    news2Scale: a.useNews2Scale2 ? 2 : 1,
  };
}

const CLOSURE_LABELS = {
  patient_declined: "Patient declined admission",
  referred_elsewhere: "Referred to another hospital",
  no_longer_needed: "Admission no longer needed",
  duplicate: "Duplicate recommendation",
};

export const closureLabel = (outcome) => CLOSURE_LABELS[outcome] || outcome;

/**
 * A recommendation to admit, as the admission desk sees it (US-17).
 *
 * The reason and diagnosis are clinical content. For a restricted record they
 * are left out — the name and allergies are not restricted, so the desk can
 * still find the patient a bed, and the doctor admitting opens the record
 * through the usual gate.
 */
export function toAdmissionRequestDto(c) {
  const p = c.patientId;
  const restricted = Boolean(p?.accessRestricted);
  const diagnoses = c.diagnoses || [];
  const primary = diagnoses.find((d) => d.isPrimary) ?? diagnoses[0];
  return {
    consultationId: String(c._id),
    consultationNumber: c.consultationNumber,
    recommendedAt: c.signedAt,
    patient: p && typeof p === "object" && p.patientId ? toPatientBannerDto(p) : { id: String(p) },
    restricted,
    reason: restricted ? "" : c.admissionReason || "",
    diagnosis: restricted ? "" : primary?.description || "",
    doctor: person(c.doctorId),
    department: c.departmentId?.name
      ? { id: String(c.departmentId._id), name: c.departmentId.name }
      : null,
  };
}

export function toAdmissionDto(a) {
  return {
    ...toAdmissionListDto(a),
    department: a.departmentId?.name
      ? { id: String(a.departmentId._id), name: a.departmentId.name, code: a.departmentId.code }
      : null,
    consultationId: a.consultationId ? String(a.consultationId) : null,
    provisionalDiagnosis: a.provisionalDiagnosis || "",
    expectedStayDays: a.expectedStayDays ?? null,
    admissionType: a.admissionType,
    admittedBy: a.admittedByName || "",

    bedMovements: (a.bedMovements || []).map((m) => ({
      id: String(m._id),
      bedNumber: m.bedNumber,
      wardName: m.wardName,
      roomNumber: m.roomNumber,
      from: m.from,
      to: m.to,
      reason: m.reason,
      movedBy: m.movedByName || "",
    })),

    dischargeSummary: a.dischargeSummary || "",
    dischargeMedication: a.dischargeMedication || "",
    followUpInstructions: a.followUpInstructions || "",
    dischargeDiagnosis: a.dischargeDiagnosis || "",
    dischargeType: a.dischargeType || "",
    dischargedAt: a.dischargedAt || null,
    dischargedBy: a.dischargedByName || "",
  };
}
