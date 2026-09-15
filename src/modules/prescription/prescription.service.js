import { PrescriptionModel } from "./prescription.model.js";
import { MedicineModel } from "../medicine/medicine.model.js";
import { PatientModel } from "../patient/patient.model.js";
import { ConsultationModel } from "../consultation/consultation.model.js";
import { AdmissionModel } from "../admission/admission.model.js";
import { nextSequence } from "../common/counter.model.js";
import {
  checkPrescription,
  checkAllergyStatus,
} from "../safety/safetyEngine.js";
import { AppError } from "../../utils/AppError.js";
import {
  runPagedQuery,
  requireHospital,
} from "../common/shared-crud/resourceRepositoryHelpers.js";

/** Prescriptions still supplying the patient, for the duplicate check. */
const ACTIVE_STATUSES = ["pending_dispensing", "partially_dispensed", "dispensed"];

/** How long a course is assumed to keep counting as "active" without a duration. */
const DEFAULT_ACTIVE_DAYS = 30;

/**
 * Doses per day, from the frequency a doctor actually writes.
 *
 * Indian prescribing uses the "1-0-1" notation constantly — morning, afternoon,
 * night — alongside the Latin abbreviations. Both have to parse, or the
 * quantity to dispense is wrong and the pharmacy either short-supplies a course
 * or hands out a month of a drug meant for five days.
 */
export function dosesPerDay(frequency) {
  const f = String(frequency || "").toLowerCase().trim();
  if (!f) return null;

  // 1-0-1, 1-1-1, 0-0-1, and the half-dose form 1/2-0-1/2.
  const pattern = /^(\d+(?:\/\d+)?)\s*-\s*(\d+(?:\/\d+)?)\s*-\s*(\d+(?:\/\d+)?)(?:\s*-\s*(\d+(?:\/\d+)?))?$/;
  const m = pattern.exec(f);
  if (m) {
    const toNumber = (part) => {
      if (!part) return 0;
      if (part.includes("/")) {
        const [a, b] = part.split("/").map(Number);
        return b ? a / b : 0;
      }
      return Number(part);
    };
    return m.slice(1).reduce((sum, part) => sum + toNumber(part), 0);
  }

  // ORDER MATTERS. The multi-dose forms are tested first, because "twice
  // daily" contains "daily" and a once-a-day rule placed above would claim it —
  // dispensing exactly half the course, silently, with a label that looks right.
  if (/\bqds\b|\bqid\b|\bfour times\b/.test(f)) return 4;
  if (/\btds\b|\btid\b|\bthrice\b|\bthree times\b/.test(f)) return 3;
  if (/\bbd\b|\bbid\b|\btwice\b/.test(f)) return 2;
  if (/\bstat\b|\bonce only\b/.test(f)) return 1;
  if (/\bod\b|\bonce a day\b|\bonce daily\b|\bdaily\b|\bhs\b|\bat night\b/.test(f)) return 1;
  if (/\bq(\d+)h\b/.test(f)) {
    const hours = Number(/\bq(\d+)h\b/.exec(f)[1]);
    return hours > 0 ? 24 / hours : null;
  }
  // SOS / PRN is taken as needed — there is no honest number, and guessing one
  // would put a quantity on the label that the prescriber never intended.
  if (/\bsos\b|\bprn\b|\bas needed\b|\bif required\b/.test(f)) return null;

  return null;
}

/** Total units for a course, or null when the frequency does not imply one. */
export function courseQuantity({ frequency, durationDays, dosesPerAdministration = 1 }) {
  const perDay = dosesPerDay(frequency);
  if (!perDay || !durationDays || durationDays <= 0) return null;
  return Math.ceil(perDay * durationDays * dosesPerAdministration);
}

class PrescriptionService {
  /**
   * What the patient is currently taking, for the duplicate-therapy check.
   *
   * "Currently" is inferred from the course length, because nothing tells this
   * system when a patient actually stopped. Erring towards including a drug is
   * deliberate: a false duplicate warning costs a clinician two seconds, and a
   * missed one costs a double dose.
   */
  async activeMedicines(hospitalId, patientId, excludePrescriptionId = null) {
    requireHospital(hospitalId, "prescriptionService.activeMedicines");

    const cutoff = new Date(Date.now() - DEFAULT_ACTIVE_DAYS * 86400000);
    const query = {
      hospitalId,
      patientId,
      isDeleted: false,
      status: { $in: ACTIVE_STATUSES },
      createdAt: { $gte: cutoff },
    };
    if (excludePrescriptionId) query._id = { $ne: excludePrescriptionId };

    const prescriptions = await PrescriptionModel.find(query)
      .populate("doctorId", "firstName lastName")
      .sort({ createdAt: -1 })
      .lean();

    const active = [];
    for (const p of prescriptions) {
      for (const line of p.lines || []) {
        if (line.status === "cancelled") continue;

        // A finished course is not active. Where a duration was given, respect
        // it; where it was not, fall back to the window above.
        if (line.durationDays) {
          const endsAt = new Date(
            new Date(p.createdAt).getTime() + line.durationDays * 86400000,
          );
          if (endsAt < new Date()) continue;
        }

        active.push({
          name: line.medicineName,
          genericName: line.genericName,
          ingredients: [],
          prescribedOn: new Date(p.createdAt).toISOString().slice(0, 10),
          prescribedBy: p.doctorId
            ? `${p.doctorId.firstName} ${p.doctorId.lastName || ""}`.trim()
            : "",
        });
      }
    }
    return active;
  }

  /**
   * Run the safety check WITHOUT writing anything.
   *
   * The prescribing screen calls this as each line is added, so the alert
   * appears while the doctor is still choosing — which is the entire point of
   * moving the interception here from the dispensing screen.
   */
  async check(actor, { patientId, lines }) {
    const hospitalId = actor.hospitalId;
    requireHospital(hospitalId, "prescriptionService.check");

    const patient = await PatientModel.findOne({
      _id: patientId,
      hospitalId,
      isDeleted: false,
    });
    if (!patient) throw new AppError("Patient not found", 404);

    const medicines = await this.#resolveMedicines(hospitalId, lines);
    const activeMedicines = await this.activeMedicines(hospitalId, patientId);

    const result = checkPrescription({
      lines: lines.map((l, i) => ({ id: l.id ?? String(i), medicine: medicines[i] })),
      allergies: patient.allergies || [],
      activeMedicines,
    });

    // The gap alert. Raised alongside the drug findings rather than instead of
    // them, because "nobody asked about allergies" is true whatever is being
    // prescribed.
    const statusAlert = checkAllergyStatus({
      allergiesRecorded: patient.allergiesRecorded,
    });

    return {
      ...result,
      allergyStatusAlert: statusAlert,
      allergies: patient.allergies || [],
      allergiesRecorded: Boolean(patient.allergiesRecorded),
    };
  }

  async #resolveMedicines(hospitalId, lines) {
    const ids = lines.map((l) => l.medicineId);
    const docs = await MedicineModel.find({
      _id: { $in: ids },
      hospitalId,
      isDeleted: false,
    }).lean();

    const byId = new Map(docs.map((d) => [String(d._id), d]));
    return lines.map((l) => {
      const m = byId.get(String(l.medicineId));
      if (!m) {
        throw new AppError("That medicine is not in the formulary", 404, {
          code: "MEDICINE_NOT_FOUND",
          details: { medicineId: l.medicineId },
        });
      }
      return m;
    });
  }

  /**
   * Write the prescription.
   *
   * Re-runs the safety check server-side. The client's check is a convenience;
   * this is the control — and between the two a colleague may have recorded a
   * new allergy, which is precisely the case where the interception matters
   * most.
   *
   * A critical finding is REFUSED without a typed override reason. Not a
   * warning the client may ignore: the server will not write the line.
   */
  async create(actor, data) {
    const hospitalId = actor.hospitalId;
    requireHospital(hospitalId, "prescriptionService.create");

    const patient = await PatientModel.findOne({
      _id: data.patientId,
      hospitalId,
      isDeleted: false,
    });
    if (!patient) throw new AppError("Patient not found", 404);

    if (data.consultationId) {
      const consultation = await ConsultationModel.findOne({
        _id: data.consultationId,
        hospitalId,
        isDeleted: false,
      });
      if (!consultation) throw new AppError("Consultation not found", 404);
      if (String(consultation.patientId) !== String(data.patientId)) {
        // Would attach a prescription to the wrong patient's visit — exactly
        // the wrong-patient error the whole identity layer exists to prevent.
        throw new AppError("That consultation belongs to a different patient", 409, {
          code: "PATIENT_MISMATCH",
        });
      }
    }
    if (data.admissionId && !(await AdmissionModel.exists({ _id: data.admissionId, hospitalId, isDeleted: false }))) {
      throw new AppError("Admission not found", 404);
    }

    const medicines = await this.#resolveMedicines(hospitalId, data.lines);
    const activeMedicines = await this.activeMedicines(hospitalId, data.patientId);

    const safety = checkPrescription({
      lines: data.lines.map((l, i) => ({ id: String(i), medicine: medicines[i] })),
      allergies: patient.allergies || [],
      activeMedicines,
    });

    // Each critical line needs its OWN reason. One blanket "patient tolerates
    // it" across three different alerts is not a clinical justification.
    const missing = [];
    safety.lines.forEach((lineResult, i) => {
      if (!lineResult.requiresOverrideReason) return;
      const reason = String(data.lines[i].overrideReason || "").trim();
      if (reason.length < 10) {
        missing.push({
          medicine: lineResult.medicine,
          alerts: lineResult.alerts.map((a) => a.title),
        });
      }
    });

    if (missing.length > 0) {
      throw new AppError(
        "A serious allergy alert was raised. Record why you are prescribing anyway.",
        409,
        {
          code: "OVERRIDE_REASON_REQUIRED",
          details: { lines: missing, safety },
        },
      );
    }

    const seq = await nextSequence(hospitalId, "prescription");

    const lines = data.lines.map((line, i) => {
      const m = medicines[i];
      const lineSafety = safety.lines[i];
      const needsOverride = lineSafety.requiresOverrideReason;

      return {
        medicineId: m._id,
        medicineName: m.name,
        genericName: m.genericName || "",
        strength: m.strength || "",
        form: m.form || "",
        dose: line.dose,
        frequency: line.frequency,
        durationDays: line.durationDays ?? null,
        route: line.route || m.route || "oral",
        instructions: line.instructions || "",
        quantity:
          line.quantity ??
          courseQuantity({
            frequency: line.frequency,
            durationDays: line.durationDays,
          }),
        // Frozen as evidence of what the prescriber was shown.
        safetyAlerts: lineSafety.alerts.map((a) => ({
          type: a.type,
          tier: a.tier,
          matchKind: a.matchKind || "",
          title: a.title,
          message: a.message,
          substance: a.substance || "",
        })),
        overrideReason: needsOverride ? String(line.overrideReason).trim() : "",
        overriddenBy: needsOverride ? actor.id : null,
        overriddenByName: needsOverride ? actor.name : "",
        status: "pending",
      };
    });

    const prescription = await PrescriptionModel.create({
      hospitalId,
      prescriptionNumber: `RX${String(seq).padStart(6, "0")}`,
      patientId: data.patientId,
      doctorId: actor.id,
      consultationId: data.consultationId || null,
      admissionId: data.admissionId || null,
      lines,
      notes: data.notes || "",
      urgency: data.urgency || "routine",
      status: "pending_dispensing",
      // The allergy list as it stood when this was written. An allergy added
      // tomorrow does not change what the doctor was working from today, and
      // the pharmacist needs to see both.
      allergySnapshot: (patient.allergies || []).map((a) => ({
        substance: a.substance,
        severity: a.severity,
      })),
      allergiesWereRecorded: Boolean(patient.allergiesRecorded),
    });

    return { prescription, safety };
  }

  async getById(id, hospitalId) {
    requireHospital(hospitalId, "prescriptionService.getById");
    const prescription = await PrescriptionModel.findOne({
      _id: id,
      hospitalId,
      isDeleted: false,
    })
      .populate("patientId")
      .populate("doctorId", "firstName lastName designation registrationNumber")
      .populate("consultationId", "consultationNumber diagnoses");
    if (!prescription) throw new AppError("Prescription not found", 404);
    return prescription;
  }

  async list({ hospitalId, page, limit, patientId, doctorId, status, urgency }) {
    requireHospital(hospitalId, "prescriptionService.list");
    const query = { hospitalId, isDeleted: false };
    if (patientId) query.patientId = patientId;
    if (doctorId) query.doctorId = doctorId;
    if (status) query.status = status;
    if (urgency) query.urgency = urgency;

    return await runPagedQuery({
      model: PrescriptionModel,
      query,
      page,
      limit,
      sortBy: "createdAt",
      sortDir: "desc",
      populate: [
        {
          path: "patientId",
          select:
            "patientId firstName lastName gender dateOfBirth approximateAgeYears allergies allergiesRecorded bloodGroup status isMlc",
        },
        { path: "doctorId", select: "firstName lastName designation" },
      ],
    });
  }

  /**
   * Cancel a prescription.
   *
   * Not a delete — clinical history is append-only. The record stays, marked
   * cancelled, with a reason, because "this was prescribed and then stopped" is
   * itself clinically meaningful.
   */
  async cancel(actor, id, reason) {
    const hospitalId = actor.hospitalId;
    const prescription = await PrescriptionModel.findOne({
      _id: id,
      hospitalId,
      isDeleted: false,
    });
    if (!prescription) throw new AppError("Prescription not found", 404);

    if (prescription.status === "dispensed") {
      throw new AppError(
        "This has already been dispensed — the medicine has left the pharmacy.",
        409,
        { code: "ALREADY_DISPENSED" },
      );
    }
    if (prescription.status === "cancelled") {
      throw new AppError("This prescription is already cancelled", 409);
    }

    prescription.status = "cancelled";
    prescription.cancelledAt = new Date();
    prescription.cancelReason = reason || "";
    for (const line of prescription.lines) {
      if (line.status === "pending") line.status = "cancelled";
    }
    await prescription.save();

    return prescription;
  }
}

export const prescriptionService = new PrescriptionService();
export { ACTIVE_STATUSES, DEFAULT_ACTIVE_DAYS };
