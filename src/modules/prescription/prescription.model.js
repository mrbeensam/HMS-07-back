import mongoose from "mongoose";
import { softDeleteFields } from "../common/shared-crud/resourceRepositoryHelpers.js";

/** One prescribed medicine. Safety alerts are stored on the line, next to any override reason. */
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

    /** Safety engine output at prescribing time, frozen. */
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

    /** Required by the service when a critical alert was overridden. */
    overrideReason: { type: String, default: "" },
    overriddenBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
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

/** Prescription. States (section 7.2) are set on save, then advanced only by pharmacy. */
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
      enum: [
        "created",
        "pending_dispensing",
        "partially_dispensed",
        "dispensed",
        "cancelled",
      ],
      default: "pending_dispensing",
      index: true,
    },

    /** Urgency the pharmacy queue sorts on (PH-01). */
    urgency: {
      type: String,
      enum: ["routine", "urgent", "stat"],
      default: "routine",
    },

    /** Allergy list as it stood at prescribing time. */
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
PrescriptionSchema.index({
  hospitalId: 1,
  status: 1,
  urgency: 1,
  createdAt: 1,
});
// Index-only pharmacy waiting count (isDeleted must be in the key).
PrescriptionSchema.index({ hospitalId: 1, isDeleted: 1, status: 1 });
// The patient's medication history.
PrescriptionSchema.index({ hospitalId: 1, patientId: 1, createdAt: -1 });
// Prescriptions written in a date range: the pharmacy report.
PrescriptionSchema.index({ hospitalId: 1, createdAt: 1 });

PrescriptionSchema.pre("deleteOne", function refuse(next) {
  next(
    new Error(
      "Clinical history is append-only. A prescription cannot be deleted.",
    ),
  );
});
PrescriptionSchema.pre("findOneAndDelete", function refuse(next) {
  next(
    new Error(
      "Clinical history is append-only. A prescription cannot be deleted.",
    ),
  );
});

const PrescriptionModel = mongoose.model("Prescription", PrescriptionSchema);

export { PrescriptionModel };
