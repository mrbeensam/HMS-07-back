import mongoose from "mongoose";
import { softDeleteFields } from "../common/shared-crud/resourceRepositoryHelpers.js";
import { clientOpField, clientOpIndex } from "../common/clientOp.js";

const tenant = {
  type: mongoose.Schema.Types.ObjectId,
  ref: "Hospital",
  required: true,
  index: true,
};

/**
 * A set of observations and its NEWS2 score. Score, band and scale are stored, not recomputed,
 * so the chart shows what staff saw when they decided whether to escalate.
 */
const ObservationSchema = new mongoose.Schema(
  {
    hospitalId: tenant,
    patientId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },
    /** Null for outpatient observations. */
    admissionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Admission",
      default: null,
      index: true,
    },

    // ---- What was measured ------------------------------------------------
    respiratoryRate: { type: Number, default: null },
    spo2: { type: Number, default: null },
    onOxygen: { type: Boolean, default: null },
    oxygenLitresPerMin: { type: Number, default: null },
    oxygenDevice: { type: String, default: "" },
    systolic: { type: Number, default: null },
    diastolic: { type: Number, default: null },
    pulse: { type: Number, default: null },
    consciousness: {
      type: String,
      enum: ["", "alert", "confusion", "voice", "pain", "unresponsive"],
      default: "",
    },
    temperatureC: { type: Number, default: null },

    // Recorded but not scored by NEWS2.
    painScore: { type: Number, default: null },
    bloodSugar: { type: Number, default: null },
    weightKg: { type: Number, default: null },
    urineOutputMl: { type: Number, default: null },
    /** Since the last set, so a day's sets add up to its intake. */
    oralIntakeMl: { type: Number, default: null },
    ivIntakeMl: { type: Number, default: null },

    // ---- The score, frozen ------------------------------------------------
    news2Total: { type: Number, default: null },
    news2Band: { type: String, default: "" },
    news2Scale: { type: Number, default: 1 },
    /** False when parameters were missing. A partial set is never a NEWS2 score. */
    news2Complete: { type: Boolean, default: false },
    news2Missing: { type: [String], default: [] },
    /** Per-parameter breakdown, so the chart can show WHICH value drove the score. */
    news2Parameters: { type: mongoose.Schema.Types.Mixed, default: {} },
    redFlagParameters: { type: [String], default: [] },

    /** Change since the previous complete score on this admission. */
    deltaFromPrevious: { type: Number, default: null },
    significantRise: { type: Boolean, default: false },

    // ---- NU-03: escalation ------------------------------------------------
    /** Set by the service from the score (medium band or above), never by the client. */
    escalationRequired: { type: Boolean, default: false, index: true },
    escalationReason: { type: String, default: "" },
    escalatedAt: { type: Date, default: null },
    acknowledgedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    acknowledgedByName: { type: String, default: "" },
    acknowledgedAt: { type: Date, default: null },
    acknowledgementNote: { type: String, default: "" },

    recordedAt: { type: Date, default: Date.now, index: true },
    recordedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    recordedByName: { type: String, default: "" },
    source: {
      type: String,
      enum: ["ward", "opd", "emergency", "theatre"],
      default: "ward",
    },

    // Set when the set was charted on a device and may be replayed; see offlineWrites.js.
    ...clientOpField,

    ...softDeleteFields,
  },
  { timestamps: true },
);

// The observation chart: one patient, newest first.
ObservationSchema.index({ hospitalId: 1, admissionId: 1, recordedAt: -1 });
ObservationSchema.index({ hospitalId: 1, patientId: 1, recordedAt: -1 });
// The escalation board: who is waiting for a review.
ObservationSchema.index({
  hospitalId: 1,
  escalationRequired: 1,
  acknowledgedAt: 1,
});
// A queued set replayed after a lost response is one observation, not two.
ObservationSchema.index(...clientOpIndex);

/** Nursing note. Append-only: corrections are new notes linked via `correctsNoteId`. */
const NursingNoteSchema = new mongoose.Schema(
  {
    hospitalId: tenant,
    patientId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },
    admissionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Admission",
      required: true,
      index: true,
    },
    category: {
      type: String,
      enum: [
        "general",
        "assessment",
        "intervention",
        "incident",
        "family",
        "escalation",
      ],
      default: "general",
    },
    note: { type: String, required: true },

    /** Set when this note corrects or clarifies an earlier one. */
    correctsNoteId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "NursingNote",
      default: null,
    },

    shift: {
      type: String,
      enum: ["", "morning", "evening", "night"],
      default: "",
    },
    recordedAt: { type: Date, default: Date.now, index: true },
    recordedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    recordedByName: { type: String, default: "" },
    recordedByRole: { type: String, default: "" },

    ...clientOpField,
    ...softDeleteFields,
  },
  { timestamps: true },
);

NursingNoteSchema.index({ hospitalId: 1, admissionId: 1, recordedAt: -1 });
NursingNoteSchema.index(...clientOpIndex);

/**
 * MAR entry: one administration (or recorded omission) of one prescribed dose slot.
 * The unique index on `dueAt` prevents double-dosing.
 */
const MedicationAdministrationSchema = new mongoose.Schema(
  {
    hospitalId: tenant,
    patientId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },
    admissionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Admission",
      required: true,
      index: true,
    },
    prescriptionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Prescription",
      required: true,
      index: true,
    },
    /** The specific line on that prescription. */
    prescriptionItemId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
    },

    // Denormalised so the MAR still reads correctly if a drug is later renamed.
    drugName: { type: String, required: true },
    dose: { type: String, default: "" },
    route: { type: String, default: "" },

    /** The scheduled slot. The identity of the dose, not the moment it was given. */
    dueAt: { type: Date, required: true, index: true },

    status: {
      type: String,
      enum: ["given", "omitted", "refused", "withheld", "self_administered"],
      required: true,
    },
    /** Required by the service for anything other than `given`. */
    reason: { type: String, default: "" },

    administeredAt: { type: Date, default: null },
    administeredBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    administeredByName: { type: String, default: "" },

    /** Second checker for high-risk drugs. */
    witnessedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    witnessedByName: { type: String, default: "" },

    note: { type: String, default: "" },

    ...softDeleteFields,
  },
  { timestamps: true },
);

/** Double-dose guard: one record per dose slot. A service check alone would lose the race. */
MedicationAdministrationSchema.index(
  { hospitalId: 1, prescriptionItemId: 1, dueAt: 1 },
  { unique: true, partialFilterExpression: { isDeleted: false } },
);
MedicationAdministrationSchema.index({
  hospitalId: 1,
  admissionId: 1,
  dueAt: -1,
});

/** SBAR shift handover; each part is a separate required field. */
const HandoverSchema = new mongoose.Schema(
  {
    hospitalId: tenant,
    admissionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Admission",
      required: true,
      index: true,
    },
    patientId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },

    fromShift: {
      type: String,
      enum: ["morning", "evening", "night"],
      required: true,
    },
    toShift: {
      type: String,
      enum: ["morning", "evening", "night"],
      required: true,
    },

    situation: { type: String, required: true },
    background: { type: String, required: true },
    assessment: { type: String, required: true },
    recommendation: { type: String, required: true },

    /** Kept structured so the board can highlight them. */
    outstandingTasks: { type: [String], default: [] },
    alerts: { type: [String], default: [] },

    /** Snapshot at handover, so the incoming shift sees where the patient was. */
    news2AtHandover: { type: Number, default: null },
    news2BandAtHandover: { type: String, default: "" },

    givenBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    givenByName: { type: String, default: "" },
    givenAt: { type: Date, default: Date.now, index: true },

    receivedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    receivedByName: { type: String, default: "" },
    receivedAt: { type: Date, default: null },

    ...softDeleteFields,
  },
  { timestamps: true },
);

HandoverSchema.index({ hospitalId: 1, admissionId: 1, givenAt: -1 });
HandoverSchema.index({ hospitalId: 1, receivedAt: 1, givenAt: -1 });

for (const schema of [
  ObservationSchema,
  NursingNoteSchema,
  MedicationAdministrationSchema,
]) {
  schema.pre("deleteOne", function refuse(next) {
    next(new Error("Clinical history is append-only and cannot be deleted."));
  });
  schema.pre("findOneAndDelete", function refuse(next) {
    next(new Error("Clinical history is append-only and cannot be deleted."));
  });
}

const ObservationModel = mongoose.model("Observation", ObservationSchema);
const NursingNoteModel = mongoose.model("NursingNote", NursingNoteSchema);
const MedicationAdministrationModel = mongoose.model(
  "MedicationAdministration",
  MedicationAdministrationSchema,
);
const HandoverModel = mongoose.model("Handover", HandoverSchema);

export {
  ObservationModel,
  NursingNoteModel,
  MedicationAdministrationModel,
  HandoverModel,
};
