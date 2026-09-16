import { toPatientBannerDto } from "../patient/patient.dto.js";
import { nameWithStrength } from "../medicine/medicineName.js";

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
    allergyGroups: m.allergyGroups || [],
    atcCode: m.atcCode || "",
    isActive: m.isActive !== false,
    /** Display label a prescriber recognises: "Amoxil 500mg tablet". */
    label: [nameWithStrength(m.name, m.strength), m.form]
      .filter(Boolean)
      .join(" "),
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
          fullName:
            `${p.doctorId.firstName} ${p.doctorId.lastName || ""}`.trim(),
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
      /** Sent to pharmacy on purpose: the pharmacist sees the prescriber's alert beside the override reason. */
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
 * Safety check result for the prescribing screen.
 * `blocked`/`requiresOverrideReason` match what the create endpoint enforces.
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
