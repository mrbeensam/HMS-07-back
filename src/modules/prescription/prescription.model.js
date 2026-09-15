import mongoose from "mongoose";
import { softDeleteFields } from "../common/shared-crud/resourceRepositoryHelpers.js";

/**
 * One prescribed medicine.
 *
 * The safety findings are stored ON the line, not computed fresh when the
 * pharmacy opens it. Two reasons, both about accountability:
 *
 *   - the alert the doctor actually saw is what they decided against, and the
 *     catalogue may have changed since;
 *   - the override reason is only meaningful next to the alert it overrode.
 */
const PrescriptionLineSchema = new mongoose.Schema(
  {
    medicineId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Medicine",
      required: true,
    },
    /** Denormalised so an old prescription still reads correctly. */
    medicineName: { type: String, required: true },
    genericName: { type: String, default: "" },
    strength: { type: String, default: "" },
    form: { type: String, default: "" },

    // ---- 5.8: dosage, frequency, duration, instructions ------------------
    dose: { type: String, required: true },
    frequency: { type: String, required: true },
    durationDays: { type: Number, default: null },
    route: { type: String, default: "oral" },
    instructions: { type: String, default: "" },

    /** Total to dispense. Derived on save, but stored — pharmacy counts by it. */
    quantity: { type: Number, default: null },

    /**
     * What the safety engine said at the moment of prescribing.
     * Frozen, because it is evidence.
     */
    safetyAlerts: {
      type: [
        {
          type: { type: String },
          tier: { type: String },
          matchKind: { type: String },
          title: { type: String },
          message: { type: String },
          substance: { type: String },
          _id: false,
        },
      ],
      default: [],
    },

    /**
     * Why the clinician proceeded past a critical alert.
     *
     * Required by the service whenever a critical alert was raised. It goes
     * into the record with their name — both so the next clinician can see the
     * reasoning, and because being asked to write it down is itself the pause
     * that the alert exists to create.
     */
    overrideReason: { type: String, default: "" },
    overriddenBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    overriddenByName: { type: String, default: "" },

    // ---- Dispensing state (PH-05 advances this) --------------------------
    dispensedQuantity: { type: Number, default: 0 },
    status: {
      type: String,
      enum: ["pending", "partially_dispensed", "dispensed", "cancelled"],
      default: "pending",
    },
  },
  { _id: true },
);

/**
 * A prescription.
 *
 * States from section 7.2: Created → Pending Dispensing → Partially Dispensed
 * → Dispensed. Set by the doctor on save, then advanced only by pharmacy.
 */
const PrescriptionSchema = new mongoose.Schema(
  {
    hospitalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hospital",
      required: true,
      index: true,
    },
    prescriptionNumber: { type: String, required: true, index: true },

    patientId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },
    doctorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    consultationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Consultation",
      default: null,
      index: true,
    },
    admissionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Admission",
      default: null,
      index: true,
    },

    lines: { type: [PrescriptionLineSchema], default: [] },

    notes: { type: String, default: "" },

    status: {
      type: String,
      enum: ["created", "pending_dispensing", "partially_dispensed", "dispensed", "cancelled"],
      default: "pending_dispensing",
      index: true,
    },

    /** Urgency the pharmacy queue sorts on (PH-01). */
    urgency: {
      type: String,
      enum: ["routine", "urgent", "stat"],
      default: "routine",
    },

    /**
     * What the patient's allergy list said when this was written.
     *
     * A snapshot, because an allergy recorded tomorrow does not change what the
     * doctor was working from today — and the pharmacist needs to see both.
     */
    allergySnapshot: {
      type: [{ substance: String, severity: String, _id: false }],
      default: [],
    },
    allergiesWereRecorded: { type: Boolean, default: false },

    dispensedAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },
    cancelReason: { type: String, default: "" },

    ...softDeleteFields,
  },
  { timestamps: true },
);

PrescriptionSchema.index(
  { hospitalId: 1, prescriptionNumber: 1 },
  { unique: true, partialFilterExpression: { isDeleted: false } },
);
// The pharmacy queue: what is waiting, urgent first, oldest first.
PrescriptionSchema.index({ hospitalId: 1, status: 1, urgency: 1, createdAt: 1 });
// The pharmacy's waiting count, answered from the index alone. Without
// isDeleted in it, every waiting prescription was fetched just to be counted.
PrescriptionSchema.index({ hospitalId: 1, isDeleted: 1, status: 1 });
// The patient's medication history.
PrescriptionSchema.index({ hospitalId: 1, patientId: 1, createdAt: -1 });
// Prescriptions written in a date range: the pharmacy report.
PrescriptionSchema.index({ hospitalId: 1, createdAt: 1 });

PrescriptionSchema.pre("deleteOne", function refuse(next) {
  next(new Error("Clinical history is append-only. A prescription cannot be deleted."));
});
PrescriptionSchema.pre("findOneAndDelete", function refuse(next) {
  next(new Error("Clinical history is append-only. A prescription cannot be deleted."));
});

const PrescriptionModel = mongoose.model("Prescription", PrescriptionSchema);

export { PrescriptionModel };
