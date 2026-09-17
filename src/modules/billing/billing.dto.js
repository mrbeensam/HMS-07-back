import { describeAge } from "../patient/patient.model.js";
import { fromPaise } from "./money.js";
import { PAYMENT_METHOD_LABELS, AGING_LABELS } from "./billRules.js";

const rupees = (paise) =>
  paise === null || paise === undefined ? null : fromPaise(paise);

/** Patient as billing sees them: identity and phone only, not the banner with allergies (section 2). */
export function toBillPatientDto(p) {
  if (!p || typeof p !== "object" || !p.patientId)
    return p ? { id: String(p) } : null;
  return {
    id: String(p._id),
    patientId: p.patientId,
    fullName: `${p.firstName} ${p.lastName || ""}`.trim(),
    age: describeAge(p),
    gender: p.gender,
    mobile: p.mobile || "",
  };
}

export function toChargeDto(l) {
  return {
    id: l._id ? String(l._id) : undefined,
    sourceKey: l.sourceKey,
    category: l.category,
    sourceType: l.sourceType,
    description: l.description,
    detail: l.detail,
    serviceDate: l.serviceDate,
    quantity: l.quantity,
    unit: l.unit,
    unitPrice: rupees(l.unitPricePaise),
    amount: rupees(l.amountPaise),
    taxRate: l.taxRate,
    tax: rupees(l.taxPaise),
    unpriced: Boolean(l.unpriced),
    addedByName: l.addedByName || "",
  };
}

export function toPaymentDto(p) {
  return {
    id: String(p._id),
    receiptNumber: p.receiptNumber,
    billId: String(p.billId),
    billNumber: p.billNumber,
    amount: rupees(p.amountPaise),
    method: p.method,
    methodLabel: PAYMENT_METHOD_LABELS[p.method],
    reference: p.reference,
    bankName: p.bankName,
    chequeDate: p.chequeDate,
    note: p.note,
    receivedAt: p.receivedAt,
    receivedByName: p.receivedByName,
    isVoid: p.isVoid,
    voidedAt: p.voidedAt,
    voidedByName: p.voidedByName,
    voidReason: p.voidReason,
  };
}

export function toRefundDto(r) {
  return {
    id: String(r._id),
    refundNumber: r.refundNumber,
    billId: String(r.billId),
    billNumber: r.billNumber,
    amount: rupees(r.amountPaise),
    method: r.method,
    methodLabel: PAYMENT_METHOD_LABELS[r.method],
    reference: r.reference,
    reason: r.reason,
    paidOutAt: r.paidOutAt,
    paidOutByName: r.paidOutByName,
  };
}

export function toBillDto(bill, { payments, refunds } = {}) {
  const categoryTotals = {};
  for (const l of bill.lines)
    categoryTotals[l.category] =
      (categoryTotals[l.category] ?? 0) + l.amountPaise;

  return {
    id: String(bill._id),
    billNumber: bill.billNumber,
    billType: bill.billType,
    patient: toBillPatientDto(bill.patientId),
    admissionId: bill.admissionId ? String(bill.admissionId) : null,
    status: bill.status,
    lines: bill.lines.map(toChargeDto),
    removedLines: (bill.removedLines || []).map((r) => ({
      description: r.description,
      amount: rupees(r.amountPaise),
      reason: r.reason,
      byName: r.byName,
      at: r.at,
    })),
    categoryTotals: Object.fromEntries(
      Object.entries(categoryTotals).map(([k, v]) => [k, rupees(v)]),
    ),
    discount: {
      status: bill.discount?.status ?? "none",
      amount: rupees(bill.discount?.amountPaise ?? 0),
      reason: bill.discount?.reason ?? "",
      requestedByName: bill.discount?.requestedByName ?? "",
      requestedAt: bill.discount?.requestedAt ?? null,
      decidedByName: bill.discount?.decidedByName ?? "",
      decidedAt: bill.discount?.decidedAt ?? null,
      decisionNote: bill.discount?.decisionNote ?? "",
    },
    subtotal: rupees(bill.subtotalPaise),
    discountAmount: rupees(bill.discountPaise),
    tax: rupees(bill.taxPaise),
    total: rupees(bill.totalPaise),
    creditNotes: (bill.creditNotes || []).map((c) => ({
      id: String(c._id),
      creditNoteNumber: c.creditNoteNumber,
      amount: rupees(c.amountPaise),
      reason: c.reason,
      status: c.status,
      requestedByName: c.requestedByName,
      requestedAt: c.requestedAt,
      decidedByName: c.decidedByName,
      decidedAt: c.decidedAt,
      decisionNote: c.decisionNote,
    })),
    credited: rupees(bill.creditedPaise ?? 0),
    /** What the patient owes in all after approved credit notes. */
    netTotal: rupees(Math.max(0, bill.totalPaise - (bill.creditedPaise ?? 0))),
    amountPaid: rupees(bill.amountPaidPaise),
    refunded: rupees(bill.refundedPaise ?? 0),
    refundDue: rupees(bill.refundDuePaise ?? 0),
    balanceDue: rupees(bill.balanceDuePaise),
    hasUnpriced: bill.lines.some((l) => l.unpriced),
    notes: bill.notes,
    createdByName: bill.createdByName,
    createdAt: bill.createdAt,
    finalisedAt: bill.finalisedAt,
    finalisedByName: bill.finalisedByName,
    paidAt: bill.paidAt,
    cancelledAt: bill.cancelledAt,
    cancelReason: bill.cancelReason,
    ...(payments ? { payments: payments.map(toPaymentDto) } : {}),
    ...(refunds ? { refunds: refunds.map(toRefundDto) } : {}),
  };
}

/** A list row — enough to find a bill, not the whole bill. */
export function toBillRowDto(bill) {
  return {
    id: String(bill._id),
    billNumber: bill.billNumber,
    billType: bill.billType,
    patient: toBillPatientDto(bill.patientId),
    status: bill.status,
    total: rupees(bill.totalPaise),
    amountPaid: rupees(bill.amountPaidPaise),
    balanceDue: rupees(bill.balanceDuePaise),
    lineCount: bill.lines.length,
    discountStatus: bill.discount?.status ?? "none",
    creditNotePending: (bill.creditNotes || []).some(
      (c) => c.status === "pending",
    ),
    refundDue: rupees(bill.refundDuePaise ?? 0),
    createdAt: bill.createdAt,
    finalisedAt: bill.finalisedAt,
  };
}

export function toPreviewDto({ patient, opd, ipd, drafts }) {
  const sum = (lines) =>
    rupees(lines.reduce((n, l) => n + l.amountPaise + l.taxPaise, 0));
  return {
    patient: toBillPatientDto(patient),
    opd: {
      lines: opd.lines.map(toChargeDto),
      total: sum(opd.lines),
      warnings: opd.warnings,
    },
    admissions: ipd.map((a) => ({
      id: String(a.admission._id),
      admissionNumber: a.admission.admissionNumber,
      status: a.admission.status,
      admittedAt: a.admission.admittedAt,
      dischargedAt: a.admission.dischargedAt,
      lines: a.lines.map(toChargeDto),
      total: sum(a.lines),
      warnings: a.warnings,
    })),
    drafts: drafts.map((d) => ({
      id: String(d._id),
      billNumber: d.billNumber,
      billType: d.billType,
      admissionId: d.admissionId ? String(d.admissionId) : null,
      total: rupees(d.totalPaise),
    })),
  };
}

export function toReceiptDto({
  payment,
  bill,
  patient,
  hospital,
  footer,
  amountInWords,
}) {
  const a = hospital?.address || {};
  return {
    hospital: {
      name: hospital?.name ?? "",
      address: [a.line1, a.line2, a.city, a.state, a.pincode]
        .filter(Boolean)
        .join(", "),
      phone: hospital?.phone ?? "",
      email: hospital?.email ?? "",
      gstin: hospital?.gstin ?? "",
      registrationNumber: hospital?.registrationNumber ?? "",
    },
    patient: toBillPatientDto(patient),
    payment: toPaymentDto(payment),
    amountInWords,
    bill: bill
      ? {
          id: String(bill._id),
          billNumber: bill.billNumber,
          billType: bill.billType,
          total: rupees(bill.totalPaise),
          amountPaid: rupees(bill.amountPaidPaise),
          balanceDue: rupees(bill.balanceDuePaise),
          status: bill.status,
        }
      : null,
    footer,
  };
}

export function toRefundReceiptDto({
  refund,
  bill,
  patient,
  hospital,
  footer,
  amountInWords,
}) {
  const a = hospital?.address || {};
  return {
    hospital: {
      name: hospital?.name ?? "",
      address: [a.line1, a.line2, a.city, a.state, a.pincode]
        .filter(Boolean)
        .join(", "),
      phone: hospital?.phone ?? "",
      email: hospital?.email ?? "",
      gstin: hospital?.gstin ?? "",
      registrationNumber: hospital?.registrationNumber ?? "",
    },
    patient: toBillPatientDto(patient),
    refund: toRefundDto(refund),
    amountInWords,
    bill: bill
      ? {
          id: String(bill._id),
          billNumber: bill.billNumber,
          billType: bill.billType,
          total: rupees(bill.totalPaise),
          credited: rupees(bill.creditedPaise ?? 0),
          amountPaid: rupees(bill.amountPaidPaise),
          refunded: rupees(bill.refundedPaise ?? 0),
          refundDue: rupees(bill.refundDuePaise ?? 0),
          status: bill.status,
        }
      : null,
    footer,
  };
}

export function toOutstandingDto({
  rows,
  totalPaise,
  buckets,
  billCount = rows.length,
  truncated = false,
}) {
  return {
    total: rupees(totalPaise),
    // The totals cover every outstanding bill; `rows` is the oldest of them.
    billCount,
    truncated,
    buckets: Object.fromEntries(
      Object.entries(buckets).map(([k, v]) => [
        k,
        { label: AGING_LABELS[k], amount: rupees(v) },
      ]),
    ),
    rows: rows.map((r) => ({
      ...toBillRowDto(r.bill),
      ageDays: r.ageDays,
      bucket: r.bucket,
      bucketLabel: AGING_LABELS[r.bucket],
    })),
  };
}

export function toTariffDto(t) {
  return {
    id: String(t._id),
    code: t.code,
    name: t.name,
    category: t.category,
    price: rupees(t.pricePaise),
    taxRate: t.taxRate,
    isActive: t.isActive,
  };
}

export function toSettingsDto(s) {
  return { taxRates: s.taxRates, receiptFooter: s.receiptFooter };
}
