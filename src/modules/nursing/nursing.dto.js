import { RISK_BANDS } from "./news2.js";
import { lateMinutes } from "./offlineWrites.js";
import { toPatientBannerDto } from "../patient/patient.dto.js";

/**
 * An observation, as the chart shows it.
 *
 * The band object travels with the score rather than only its key, because the
 * escalation policy is the useful part. A row reading "7" asks the reader to
 * remember a chart; a row reading "High — emergency assessment by a team with
 * critical care competencies" does not.
 */
export function toObservationDto(o) {
  const band = o.news2Band ? RISK_BANDS[o.news2Band] : null;

  return {
    id: String(o._id),
    admissionId: o.admissionId ? String(o.admissionId._id || o.admissionId) : null,
    recordedAt: o.recordedAt,
    recordedBy: o.recordedByName || "",
    // Minutes between charting and the server receiving it. Non-zero only for
    // sets charted offline; the chart says so rather than passing them off as live.
    syncedLateMinutes: o.clientOpId ? lateMinutes(o.recordedAt, o.createdAt) : 0,

    vitals: {
      respiratoryRate: o.respiratoryRate,
      spo2: o.spo2,
      onOxygen: o.onOxygen,
      oxygenLitresPerMin: o.oxygenLitresPerMin,
      oxygenDevice: o.oxygenDevice || "",
      systolic: o.systolic,
      diastolic: o.diastolic,
      pulse: o.pulse,
      consciousness: o.consciousness || "",
      temperatureC: o.temperatureC,
      painScore: o.painScore,
      bloodSugar: o.bloodSugar,
      weightKg: o.weightKg,
      urineOutputMl: o.urineOutputMl,
    },

    news2: {
      /**
       * `complete: false` carries `total: null`, never a partial number.
       * A nurse reading "NEWS 2" cannot tell it was computed without a
       * respiratory rate, and would act on it as though it were complete.
       */
      complete: Boolean(o.news2Complete),
      total: o.news2Complete ? o.news2Total : null,
      scale: o.news2Scale || 1,
      missing: o.news2Missing || [],
      parameters: o.news2Parameters || {},
      redFlagParameters: o.redFlagParameters || [],
      band: band
        ? {
            key: band.key,
            label: band.label,
            tier: band.tier,
            monitoringFrequency: band.monitoringFrequency,
            response: band.response,
          }
        : null,
      delta: o.deltaFromPrevious,
      significantRise: Boolean(o.significantRise),
    },

    escalation: {
      required: Boolean(o.escalationRequired),
      reason: o.escalationReason || "",
      escalatedAt: o.escalatedAt,
      acknowledged: Boolean(o.acknowledgedAt),
      acknowledgedBy: o.acknowledgedByName || "",
      acknowledgedAt: o.acknowledgedAt,
      acknowledgementNote: o.acknowledgementNote || "",
    },
  };
}

/** An escalation row, which needs to say WHO and WHERE as well as what. */
export function toEscalationDto(o) {
  const base = toObservationDto(o);
  const patient = o.patientId;
  const admission = o.admissionId;

  return {
    ...base,
    patient:
      patient && typeof patient === "object" && patient.patientId
        ? toPatientBannerDto(patient)
        : { id: String(patient) },
    admissionNumber: admission?.admissionNumber || "",
    ward: admission?.wardId?.name || "",
    bed: admission?.bedId?.number || "",
    waitingMinutes: o.escalatedAt
      ? Math.max(0, Math.round((Date.now() - new Date(o.escalatedAt).getTime()) / 60000))
      : 0,
  };
}

export function toNursingNoteDto(n) {
  return {
    id: String(n._id),
    admissionId: String(n.admissionId),
    category: n.category,
    note: n.note,
    correctsNoteId: n.correctsNoteId ? String(n.correctsNoteId) : null,
    shift: n.shift || "",
    recordedAt: n.recordedAt,
    recordedBy: n.recordedByName || "",
    recordedByRole: n.recordedByRole || "",
    syncedLateMinutes: n.clientOpId ? lateMinutes(n.recordedAt, n.createdAt) : 0,
  };
}

export function toAdministrationDto(m) {
  return {
    id: String(m._id),
    prescriptionId: String(m.prescriptionId),
    prescriptionItemId: String(m.prescriptionItemId),
    drugName: m.drugName,
    dose: m.dose,
    route: m.route,
    dueAt: m.dueAt,
    status: m.status,
    reason: m.reason || "",
    administeredAt: m.administeredAt,
    administeredBy: m.administeredByName || "",
    witnessedBy: m.witnessedByName || "",
    note: m.note || "",
  };
}

export function toDrugRoundDto(round) {
  return {
    date: round.date,
    timezone: round.timezone,
    slots: round.slots.map((s) => ({
      prescriptionId: s.prescriptionId,
      prescriptionNumber: s.prescriptionNumber,
      prescriptionItemId: s.prescriptionItemId,
      drugName: s.drugName,
      strength: s.strength,
      dose: s.dose,
      route: s.route,
      frequency: s.frequency,
      instructions: s.instructions,
      /** Wall-clock, not an instant — the round time on this ward. */
      time: s.time,
      dueAt: s.dueAt,
      asNeeded: s.asNeeded,
      administration: s.administration,
      overdue: s.overdue,
      minutesLate: s.minutesLate,
    })),
  };
}

export function toHandoverDto(h) {
  const band = h.news2BandAtHandover ? RISK_BANDS[h.news2BandAtHandover] : null;
  return {
    id: String(h._id),
    admissionId: String(h.admissionId),
    fromShift: h.fromShift,
    toShift: h.toShift,
    situation: h.situation,
    background: h.background,
    assessment: h.assessment,
    recommendation: h.recommendation,
    outstandingTasks: h.outstandingTasks || [],
    alerts: h.alerts || [],
    news2AtHandover: h.news2AtHandover,
    bandAtHandover: band ? { key: band.key, label: band.label, tier: band.tier } : null,
    givenBy: h.givenByName || "",
    givenAt: h.givenAt,
    receivedBy: h.receivedByName || "",
    receivedAt: h.receivedAt,
    /** An unreceived handover is a handover that did not happen. */
    outstanding: !h.receivedAt,
  };
}
