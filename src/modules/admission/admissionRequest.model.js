import mongoose from "mongoose";

/**
 * Closure of an admission recommendation (US-17) without admitting; the recommendation
 * itself stays on the signed consultation.
 */
export const CLOSURE_OUTCOMES = Object.freeze([
  "patient_declined",
  "referred_elsewhere",
  "no_longer_needed",
  "duplicate",
]);

const AdmissionRequestClosureSchema = new mongoose.Schema(
  {
    hospitalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hospital",
      required: true,
    },
    consultationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Consultation",
      required: true,
    },
    patientId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
    },
    outcome: { type: String, enum: CLOSURE_OUTCOMES, required: true },
    note: { type: String, default: "" },
    closedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    closedByName: { type: String, default: "" },
  },
  { timestamps: true },
);

// One closure per recommendation; a second attempt is refused, not stacked.
AdmissionRequestClosureSchema.index(
  { hospitalId: 1, consultationId: 1 },
  { unique: true },
);

const AdmissionRequestClosureModel = mongoose.model(
  "AdmissionRequestClosure",
  AdmissionRequestClosureSchema,
);

export { AdmissionRequestClosureModel };
