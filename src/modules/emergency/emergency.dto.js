import { toPatientBannerDto } from "../patient/patient.dto.js";
import { ESI_LABELS, ESI_TARGET_MINUTES } from "./esi.js";

/**
 * An emergency attendance, shaped by who is looking.
 *
 * Reception runs the front of the department — arrivals, ambulances, who is
 * waiting — and sees the acuity level, because it decides who they call
 * forward. It does not see the triage reasoning, the vital signs or the
 * disposition note. Clinical staff see all of it.
 */
export function toVisitDto(v, { clinical, row = null } = {}) {
  const patient = v.patientId;
  const triage = v.triage;
  return {
    id: String(v._id),
    visitNumber: v.visitNumber,
    patient: patient?.patientId ? { ...toPatientBannerDto(patient), accessRestricted: Boolean(patient.accessRestricted) } : { id: String(patient) },
    unidentified: v.unidentified,
    arrivalMode: v.arrivalMode,
    arrivedAt: v.arrivedAt,
    expectedAt: v.expectedAt,
    broughtBy: v.broughtBy,
    ambulance: v.ambulance,
    referredFrom: v.referredFrom,
    chiefComplaint: v.chiefComplaint,
    isMlc: v.isMlc,
    status: v.status,

    esiLevel: triage?.esiLevel ?? null,
    esiLabel: triage ? ESI_LABELS[triage.esiLevel] : null,
    targetMinutes: triage ? ESI_TARGET_MINUTES[triage.esiLevel] : null,
    triagedAt: triage?.triagedAt ?? null,
    triagedByName: triage?.triagedByName ?? "",
    ...(clinical && triage
      ? {
          triage: {
            suggestedLevel: triage.suggestedLevel,
            overridden: triage.overridden,
            overrideReason: triage.overrideReason,
            decisionPoint: triage.decisionPoint,
            reasons: triage.reasons,
            answers: triage.answers,
            vitals: triage.vitals,
          },
          triageCount: v.triageHistory.length,
        }
      : {}),

    assignedDoctorName: v.assignedDoctorName,
    seenByDoctorAt: v.seenByDoctorAt,
    consultationId: v.consultationId ? String(v.consultationId) : null,
    disposition: v.disposition?.at
      ? {
          type: v.disposition.type,
          at: v.disposition.at,
          byName: v.disposition.byName,
          ...(clinical ? { note: v.disposition.note } : {}),
          admissionId: v.disposition.admissionId ? String(v.disposition.admissionId) : null,
        }
      : null,

    ...(row
      ? {
          waitMinutes: row.waitMinutes,
          overTarget: row.overTarget,
          doorToTriageMinutes: row.doorToTriageMinutes,
        }
      : {}),
    registeredByName: v.registeredByName,
  };
}
