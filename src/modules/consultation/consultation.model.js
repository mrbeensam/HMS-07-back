import mongoose from "mongoose";
import { softDeleteFields } from "../common/shared-crud/resourceRepositoryHelpers.js";

/**
 * An addendum.
 *
 * OP-06: once saved, a consultation is immutable, and corrections are recorded
 * as a new note against the same consultation rather than by editing the
 * original. This is that note.
 *
 * It matters that the original stays visible. A record that can be edited after
 * the fact cannot answer the question anyone actually asks of it afterwards —
 * what did the clinician know, and when.
 */
const AddendumSchema = new mongoose.Schema(
  {
    text: { type: String, required: true },
    reason: {
      type: String,
      enum: ["correction", "clarification", "additional_finding", "late_result"],
      default: "clarification",
    },
    authorId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    authorName: { type: String, default: "" },
    createdAt: { type: Date, default: Date.now },
  },
  { _id: true },
);

/** A structured diagnosis. Free text is kept alongside, never instead. */
const DiagnosisSchema = new mongoose.Schema(
  {
    /** ICD-10 where the clinician picked one. Optional by design. */
    code: { type: String, default: "" },
    description: { type: String, required: true },
    type: {
      type: String,
      enum: ["provisional", "final", "differential", "comorbidity"],
      default: "provisional",
    },
    isPrimary: { type: Boolean, default: false },
  },
  { _id: true },
);

/** Vitals taken at the consultation, as distinct from nursing observations. */
const VitalsSchema = new mongoose.Schema(
  {
    temperatureC: { type: Number, default: null },
    pulse: { type: Number, default: null },
    systolic: { type: Number, default: null },
    diastolic: { type: Number, default: null },
    respiratoryRate: { type: Number, default: null },
    spo2: { type: Number, default: null },
    weightKg: { type: Number, default: null },
    heightCm: { type: Number, default: null },
    bloodSugar: { type: Number, default: null },
  },
  { _id: false },
);

const ConsultationSchema = new mongoose.Schema(
  {
    hospitalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hospital",
      required: true,
      index: true,
    },
    consultationNumber: { type: String, required: true, index: true },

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
    departmentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Department",
      default: null,
    },
    appointmentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Appointment",
      default: null,
      index: true,
    },
    /** Set when the consultation happens on a ward round rather than in OPD. */
    admissionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Admission",
      default: null,
      index: true,
    },

    type: {
      type: String,
      enum: ["opd", "follow_up", "ward_round", "emergency", "teleconsult"],
      default: "opd",
    },

    // ---- OP-02: what the patient said and what was found ------------------
    chiefComplaint: { type: String, default: "" },
    historyOfPresentIllness: { type: String, default: "" },
    examination: { type: String, default: "" },
    vitals: { type: VitalsSchema, default: () => ({}) },

    // ---- OP-03: diagnosis --------------------------------------------------
    diagnoses: { type: [DiagnosisSchema], default: [] },

    // ---- OP-05: plan and follow-up ----------------------------------------
    treatmentPlan: { type: String, default: "" },
    advice: { type: String, default: "" },
    followUpDate: { type: String, default: "" },
    followUpNote: { type: String, default: "" },

    /** OP-04: the doctor recommends admission from inside the consultation. */
    admissionRecommended: { type: Boolean, default: false },
    admissionReason: { type: String, default: "" },

    /**
     * The moment the record locks (OP-06).
     *
     * A consultation is a draft until it is signed. Drafts exist because a
     * doctor is interrupted mid-consultation constantly, and losing the
     * half-written note is worse than allowing a mutable window. Once signed,
     * nothing in this document changes except the addenda array.
     */
    signedAt: { type: Date, default: null, index: true },
    signedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    signedByName: { type: String, default: "" },

    /** OP-06. Append-only; the original text above is never touched. */
    addenda: { type: [AddendumSchema], default: [] },

    ...softDeleteFields,
  },
  { timestamps: true },
);

ConsultationSchema.index(
  { hospitalId: 1, consultationNumber: 1 },
  { unique: true, partialFilterExpression: { isDeleted: false } },
);
// The patient's clinical history, newest first.
ConsultationSchema.index({ hospitalId: 1, patientId: 1, createdAt: -1 });
// A doctor's own work.
ConsultationSchema.index({ hospitalId: 1, doctorId: 1, createdAt: -1 });
// Consultations signed in a date range: the OPD report.
ConsultationSchema.index({ hospitalId: 1, signedAt: 1 });
// Recommendations waiting at the admission desk (US-17). Partial: a hospital
// signs thousands of consultations and recommends admission from few of them.
ConsultationSchema.index(
  { hospitalId: 1, signedAt: -1 },
  { name: "admission_requests", partialFilterExpression: { admissionRecommended: true } },
);

ConsultationSchema.virtual("isSigned").get(function isSigned() {
  return Boolean(this.signedAt);
});

ConsultationSchema.set("toJSON", { virtuals: true });
ConsultationSchema.set("toObject", { virtuals: true });

/**
 * Refuses to change a signed consultation, whatever the caller intended.
 *
 * The service already guards this. The hook is here because the service is one
 * code path and a model is reachable from many — a future maintenance script
 * reaching for `updateOne` should hit a wall rather than quietly rewrite
 * clinical history.
 *
 * `$push` to `addenda` is the single permitted mutation, because that is the
 * mechanism OP-06 prescribes for corrections.
 */
function guardSigned(next) {
  const update = this.getUpdate() || {};
  const touchesOnlyAddenda =
    Object.keys(update).every((k) => k === "$push" || k === "$set") &&
    Object.keys(update.$push || {}).every((k) => k === "addenda") &&
    Object.keys(update.$set || {}).every((k) => k.startsWith("addenda"));

  if (touchesOnlyAddenda && Object.keys(update.$push || {}).length > 0) return next();

  this.model
    .findOne(this.getQuery())
    .select("signedAt")
    .then((doc) => {
      if (doc?.signedAt) {
        next(
          new Error(
            "This consultation is signed and cannot be changed. Add an addendum instead.",
          ),
        );
        return;
      }
      next();
    })
    .catch(next);
}

ConsultationSchema.pre("updateOne", guardSigned);
ConsultationSchema.pre("findOneAndUpdate", guardSigned);

ConsultationSchema.pre("deleteOne", function refuse(next) {
  next(new Error("Clinical history is append-only. A consultation cannot be deleted."));
});
ConsultationSchema.pre("findOneAndDelete", function refuse(next) {
  next(new Error("Clinical history is append-only. A consultation cannot be deleted."));
});
ConsultationSchema.pre("deleteMany", function refuse(next) {
  next(new Error("Clinical history is append-only. A consultation cannot be deleted."));
});

const ConsultationModel = mongoose.model("Consultation", ConsultationSchema);

export { ConsultationModel };
