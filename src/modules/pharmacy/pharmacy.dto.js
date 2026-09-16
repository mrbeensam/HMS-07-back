import { toPatientBannerDto } from "../patient/patient.dto.js";

const fullName = (u) =>
  u?.firstName ? `${u.firstName} ${u.lastName || ""}`.trim() : "";

function prescriptionHeader(rx) {
  return {
    id: String(rx._id),
    prescriptionNumber: rx.prescriptionNumber,
    status: rx.status,
    urgency: rx.urgency,
    createdAt: rx.createdAt,
    notes: rx.notes || "",
    doctor: {
      id: String(rx.doctorId?._id ?? rx.doctorId),
      fullName: fullName(rx.doctorId),
      designation: rx.doctorId?.designation || "",
      registrationNumber: rx.doctorId?.registrationNumber || "",
    },
    // No consultation, no diagnosis. MR-04: pharmacy sees allergies and
    // prescriptions, "not diagnosis detail".
    allergySnapshot: rx.allergySnapshot || [],
    allergiesWereRecorded: Boolean(rx.allergiesWereRecorded),
  };
}

export function toQueueRowDto({
  prescription: rx,
  stockStatus,
  lineStock,
  allergiesChangedSinceWritten,
}) {
  const patient = rx.patientId;
  return {
    ...prescriptionHeader(rx),
    patient: patient?.patientId
      ? toPatientBannerDto(patient)
      : { id: String(patient) },
    lineCount: rx.lines.filter((l) => l.status !== "cancelled").length,
    lineStock,
    stockStatus,
    allergiesChangedSinceWritten,
  };
}

export function toDispenseContextDto(ctx) {
  const rx = ctx.prescription;
  return {
    prescription: prescriptionHeader(rx),
    patient: ctx.patient ? toPatientBannerDto(ctx.patient) : null,
    today: ctx.today,
    dispensable: ctx.dispensable,
    allergyFingerprint: ctx.allergyFingerprint,
    allergiesChangedSinceWritten: ctx.allergiesChangedSinceWritten,
    allergyStatusAlert: ctx.allergyStatusAlert,
    conflicts: ctx.conflicts,
    lines: ctx.lines.map((l) => ({
      id: String(l.line._id),
      medicineId: String(l.line.medicineId),
      medicineName: l.line.medicineName,
      genericName: l.line.genericName || "",
      strength: l.line.strength || "",
      form: l.line.form || "",
      dose: l.line.dose,
      frequency: l.line.frequency,
      durationDays: l.line.durationDays ?? null,
      route: l.line.route,
      instructions: l.line.instructions || "",
      quantity: l.line.quantity ?? null,
      dispensedQuantity: l.line.dispensedQuantity || 0,
      remaining: l.remaining,
      status: l.line.status,
      // What the prescriber was shown, and why they went ahead.
      safetyAlerts: l.line.safetyAlerts || [],
      overrideReason: l.line.overrideReason || "",
      overriddenByName: l.line.overriddenByName || "",
      // What the allergy check says NOW.
      currentAlerts: l.currentAlerts,
      item: l.item
        ? {
            id: String(l.item._id),
            code: l.item.code,
            unit: l.item.unit,
            unitPrice: l.item.unitPrice ?? null,
          }
        : null,
      stock: l.stock,
      usableQuantity: l.usableQuantity,
      suggested: l.suggested,
      batches: l.batches.map((b) => ({
        id: String(b.batch._id),
        batchNumber: b.batch.batchNumber,
        expiryDate: b.batch.expiryDate,
        quantityOnHand: b.batch.quantityOnHand,
        expiryStatus: b.expiry.status,
        daysToExpiry: b.expiry.days,
        selectable: b.selectable,
        expiresBeforeCourseEnds: b.expiresBeforeCourseEnds,
      })),
    })),
  };
}

export function toDispensingDto(d) {
  return {
    id: String(d._id),
    dispenseNumber: d.dispenseNumber,
    prescriptionId: String(d.prescriptionId),
    prescriptionNumber: d.prescriptionNumber,
    lines: d.lines.map((l) => ({
      id: String(l._id),
      prescriptionLineId: String(l.prescriptionLineId),
      medicineName: l.medicineName,
      strength: l.strength,
      quantity: l.quantity,
      batches: l.batches.map((b) => ({
        batchNumber: b.batchNumber,
        expiryDate: b.expiryDate,
        quantity: b.quantity,
      })),
      unitPrice: l.unitPrice ?? null,
      amount: l.amount,
      unpriced: l.unpriced,
    })),
    totalAmount: d.totalAmount,
    allergyAcknowledgement: {
      acknowledgedAt: d.allergyAcknowledgement.acknowledgedAt,
      allergiesRecorded: d.allergyAcknowledgement.allergiesRecorded,
      allergies: d.allergyAcknowledgement.allergies,
      overridesShown: d.allergyAcknowledgement.overridesShown,
      note: d.allergyAcknowledgement.note,
    },
    billed: d.billed,
    dispensedByName: d.dispensedByName,
    dispensedAt: d.dispensedAt,
  };
}
