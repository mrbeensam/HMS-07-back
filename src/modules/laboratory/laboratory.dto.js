import { toPatientBannerDto } from "../patient/patient.dto.js";
import { selectRange, exactAgeYears, rangeText } from "./labRanges.js";
import { STAGE_LABELS, turnaround as computeTurnaround } from "./labStages.js";

/**
 * Price is omitted unless the viewer may see charges.
 *
 * The role model's rule is "the doctor never sees the amount" — a test chosen
 * by what it costs rather than what it answers is a clinical decision made on
 * the wrong grounds. So it is not in the payload, not merely hidden.
 */
export function toLabTestDto(t, { showPrice = false } = {}) {
  return {
    id: String(t._id),
    code: t.code,
    name: t.name,
    category: t.category,
    sampleType: t.sampleType,
    container: t.container,
    preparation: t.preparation,
    targetMinutes: t.targetMinutes,
    duplicateWindowHours: t.duplicateWindowHours,
    isActive: t.isActive,
    parameters: (t.parameters || []).map((p) => ({
      code: p.code,
      name: p.name,
      unit: p.unit,
      type: p.type,
      required: p.required,
      decimals: p.decimals,
      ranges: p.ranges,
      criticalLow: p.criticalLow,
      criticalHigh: p.criticalHigh,
      deltaPercent: p.deltaPercent,
      deltaAbsolute: p.deltaAbsolute,
      choices: p.choices,
      abnormalValues: p.abnormalValues,
      criticalValues: p.criticalValues,
      normalText: p.normalText,
    })),
    ...(showPrice ? { price: t.price } : {}),
  };
}

function patientOf(order) {
  const p = order.patientId;
  return p && typeof p === "object" && p.patientId ? p : null;
}

/**
 * The entry form's parameters, each carrying the range for THIS patient.
 *
 * LB-04: "Result entry shows normal ranges." A generic "13–17" beside a
 * woman's haemoglobin is the wrong range shown with confidence; the form shows
 * the one the server will flag against, with the basis and any reason there is
 * none.
 */
function entryParameters(order) {
  const patient = patientOf(order);
  const ctx = patient
    ? {
        sex: patient.gender,
        ageYears: exactAgeYears(patient, order.sampleCollectedAt || order.requestedAt),
      }
    : { sex: null, ageYears: null };

  return (order.parameters || []).map((raw) => {
    const p = typeof raw.toObject === "function" ? raw.toObject() : raw;
    const { range, reason } = selectRange(p, ctx);
    return {
      code: p.code,
      name: p.name,
      unit: p.unit || "",
      type: p.type,
      required: p.required !== false,
      decimals: p.decimals ?? null,
      choices: p.choices || [],
      abnormalValues: p.abnormalValues || [],
      criticalValues: p.criticalValues || [],
      range: range
        ? { low: range.low, high: range.high, text: rangeText(range, p.unit), basis: range.basis }
        : p.normalText
          ? { low: null, high: null, text: p.normalText, basis: "all patients" }
          : null,
      rangeNote: reason,
      criticalLow: range?.criticalLow ?? p.criticalLow ?? null,
      criticalHigh: range?.criticalHigh ?? p.criticalHigh ?? null,
    };
  });
}

function toResultDto(r) {
  return {
    code: r.code,
    name: r.name,
    unit: r.unit,
    type: r.type,
    value: r.value,
    valueText: r.valueText,
    qualifier: r.qualifier,
    flag: r.flag,
    isCritical: r.isCritical,
    isAbnormal: r.isAbnormal,
    rangeText: r.rangeText,
    rangeBasis: r.rangeBasis,
    rangeNote: r.rangeNote,
    delta: r.delta?.previousValue !== null && r.delta?.previousValue !== undefined ? r.delta : null,
  };
}

export function toLabOrderDto(order, { turnaround, prior, showPrice = false, now } = {}) {
  const patient = patientOf(order);
  const critical = order.critical || {};

  return {
    id: String(order._id),
    orderNumber: order.orderNumber,
    groupNumber: order.groupNumber,
    patient: patient ? toPatientBannerDto(patient) : { id: String(order.patientId) },
    doctor: { id: String(order.doctorId), fullName: order.doctorName },
    consultationId: order.consultationId ? String(order.consultationId._id ?? order.consultationId) : null,
    admissionId: order.admissionId ? String(order.admissionId) : null,

    test: {
      id: String(order.testId),
      code: order.testCode,
      name: order.testName,
      category: order.category,
      sampleType: order.sampleType,
      container: order.container,
      preparation: order.preparation,
    },
    parameters: entryParameters(order),

    clinicalIndication: order.clinicalIndication,
    urgency: order.urgency,
    status: order.status,
    statusLabel: STAGE_LABELS[order.status],
    requestedAt: order.requestedAt,
    sampleCollectedAt: order.sampleCollectedAt,
    startedAt: order.startedAt,
    completedAt: order.completedAt,
    reportedAt: order.reportedAt,
    turnaround: turnaround ?? computeTurnaround(order, now),
    stageHistory: (order.stageHistory || []).map((s) => ({
      from: s.from,
      to: s.to,
      toLabel: STAGE_LABELS[s.to] || s.to,
      at: s.at,
      byName: s.byName,
      note: s.note,
    })),

    sampleId: order.sampleId,
    sampleCollectedByName: order.sampleCollectedByName,
    sampleRejections: (order.sampleRejections || []).map((r) => ({
      reason: r.reason,
      fromStatus: r.fromStatus,
      sampleId: r.sampleId,
      at: r.at,
      byName: r.byName,
    })),

    results: (order.results || []).map(toResultDto),
    labComment: order.labComment,
    hasCritical: order.hasCritical,
    abnormalCount: order.abnormalCount,
    significantDeltas: order.significantDeltas || [],
    resultsEnteredAt: order.resultsEnteredAt,
    performedByName: order.performedByName,
    reportedByName: order.reportedByName,

    critical: {
      status: critical.status || "none",
      raisedAt: critical.raisedAt || null,
      escalationLevel: critical.escalationLevel || 0,
      escalations: (critical.escalations || []).map((e) => ({
        level: e.level,
        at: e.at,
        notified: e.notified,
      })),
      communications: (critical.communications || []).map((c) => ({
        to: c.to,
        method: c.method,
        readBack: c.readBack,
        note: c.note,
        at: c.at,
        byName: c.byName,
      })),
      acknowledgedByName: critical.acknowledgedByName || "",
      acknowledgedAt: critical.acknowledgedAt || null,
      acknowledgementNote: critical.acknowledgementNote || "",
    },

    reviewedAt: order.reviewedAt,
    reviewedByName: order.reviewedByName,

    cancelledAt: order.cancelledAt,
    cancelledByName: order.cancelledByName,
    cancelReason: order.cancelReason,

    prior: (prior || []).map((p) => ({
      id: String(p._id),
      orderNumber: p.orderNumber,
      reportedAt: p.reportedAt,
      results: (p.results || []).map((r) => ({
        code: r.code,
        name: r.name,
        valueText: r.valueText,
        unit: r.unit,
        flag: r.flag,
        isCritical: r.isCritical,
      })),
    })),

    ...(showPrice ? { price: order.price, billed: order.billed } : {}),
  };
}

/** A queue row: enough to pick the next test, not the whole order. */
export function toQueueRowDto({ order, turnaround }) {
  const patient = patientOf(order);
  return {
    id: String(order._id),
    orderNumber: order.orderNumber,
    patient: patient ? toPatientBannerDto(patient) : { id: String(order.patientId) },
    testName: order.testName,
    testCode: order.testCode,
    sampleType: order.sampleType,
    urgency: order.urgency,
    status: order.status,
    statusLabel: STAGE_LABELS[order.status],
    sampleId: order.sampleId,
    requestedAt: order.requestedAt,
    doctorName: order.doctorName,
    hasCritical: order.hasCritical,
    rejections: (order.sampleRejections || []).length,
    turnaround,
  };
}
