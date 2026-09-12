import { toPatientBannerDto } from "../patient/patient.dto.js";

export function toMedicineDto(m) {
  return {
    id: String(m._id),
    name: m.name,
    genericName: m.genericName || "",
    ingredients: m.ingredients || [],
    form: m.form,
    strength: m.strength || "",
    route: m.route,
    drugClass: m.drugClass || "",
    schedule: m.schedule || "",
    isNarcotic: Boolean(m.isNarcotic),
    defaultDose: m.defaultDose || "",
    defaultFrequency: m.defaultFrequency || "",
    defaultDurationDays: m.defaultDurationDays ?? null,
    /** Shown beside the drug while prescribing — pregnancy, renal, paediatric. */
    cautionNote: m.cautionNote || "",
    /** Display label a prescriber recognises: "Amoxil 500mg tablet". */
    label: [m.name, m.strength, m.form].filter(Boolean).join(" "),
  };
}

export function toMedicineListDto(list) {
  return list.map(toMedicineDto);
}

export function toPrescriptionDto(p) {
  const patient = p.patientId;
  const populated = patient && typeof patient === "object" && patient.patientId;

  return {
    id: String(p._id),
    prescriptionNumber: p.prescriptionNumber,
    patient: populated ? toPatientBannerDto(patient) : { id: String(patient) },
    doctor: p.doctorId?.firstName
      ? {
          id: String(p.doctorId._id),
          fullName: `${p.doctorId.firstName} ${p.doctorId.lastName || ""}`.trim(),
          designation: p.doctorId.designation || "",
          registrationNumber: p.doctorId.registrationNumber || "",
        }
      : { id: String(p.doctorId) },
    consultationId: p.consultationId
      ? String(p.consultationId._id ?? p.consultationId)
      : null,
    admissionId: p.admissionId ? String(p.admissionId) : null,

    lines: (p.lines || []).map((l) => ({
      id: String(l._id),
      medicineId: String(l.medicineId),
      medicineName: l.medicineName,
      genericName: l.genericName || "",
      strength: l.strength || "",
      form: l.form || "",
      dose: l.dose,
      frequency: l.frequency,
      durationDays: l.durationDays ?? null,
      route: l.route,
      instructions: l.instructions || "",
      quantity: l.quantity ?? null,
      dispensedQuantity: l.dispensedQuantity || 0,
      status: l.status,
      /**
       * Travels to the pharmacy on purpose.
       *
       * PH-03 asks for allergies at the moment of dispensing; this is stronger
       * — the pharmacist sees the exact alert the prescriber was shown and the
       * reason they gave for proceeding. An override reason without the alert
       * beside it is not reviewable.
       */
      safetyAlerts: l.safetyAlerts || [],
      overrideReason: l.overrideReason || "",
      overriddenByName: l.overriddenByName || "",
    })),

    notes: p.notes || "",
    status: p.status,
    urgency: p.urgency,

    /** What the allergy list said when this was written. */
    allergySnapshot: p.allergySnapshot || [],
    allergiesWereRecorded: Boolean(p.allergiesWereRecorded),

    dispensedAt: p.dispensedAt || null,
    cancelledAt: p.cancelledAt || null,
    cancelReason: p.cancelReason || "",
    createdAt: p.createdAt,
  };
}

export function toPrescriptionListDto(list) {
  return list.map(toPrescriptionDto);
}

/**
 * The safety result, as the prescribing screen consumes it.
 *
 * `blocked` and `requiresOverrideReason` are the server's verdict, not a
 * suggestion — the create endpoint refuses on the same conditions. Sending them
 * means the client and server cannot disagree about what needs a reason.
 */
export function toSafetyDto(result) {
  return {
    highestTier: result.highestTier,
    blocked: result.blocked,
    requiresOverrideReason: result.requiresOverrideReason,
    alertCount: result.alertCount ?? 0,
    lines: (result.lines || []).map((l) => ({
      lineId: l.lineId ?? null,
      medicine: l.medicine,
      highestTier: l.highestTier,
      blocked: l.blocked,
      requiresOverrideReason: l.requiresOverrideReason,
      alerts: l.alerts,
    })),
    allergyStatusAlert: result.allergyStatusAlert ?? null,
    allergies: result.allergies ?? [],
    allergiesRecorded: Boolean(result.allergiesRecorded),
  };
}
