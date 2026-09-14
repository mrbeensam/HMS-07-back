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
 * A set of observations, and the NEWS2 score it produced.
 *
 * ---------------------------------------------------------------------------
 * Why the score is STORED and not recomputed on read
 * ---------------------------------------------------------------------------
 * The score is the reason someone did, or did not, escalate. If a patient is
 * later moved to Scale 2, recomputing the old observations under the new scale
 * rewrites what the ward was looking at when they made that decision. An
 * investigation would then find a chart that never existed. So the score, the
 * band and the scale are frozen alongside the numbers that produced them.
 *
 * The raw values stay too — they are the clinical record. The score is an
 * interpretation of them, not a replacement.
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
    /** Null for an outpatient observation — not every set of vitals is inpatient. */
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

    // Recorded, not scored by NEWS2 — but a ward still needs them.
    painScore: { type: Number, default: null },
    bloodSugar: { type: Number, default: null },
    weightKg: { type: Number, default: null },
    urineOutputMl: { type: Number, default: null },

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
    /**
     * Set by the service, never by the client. A score in the medium band or
     * above is an escalation whether or not the nurse recording it ticked a box.
     */
    escalationRequired: { type: Boolean, default: false, index: true },
    escalationReason: { type: String, default: "" },
    escalatedAt: { type: Date, default: null },
    acknowledgedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    acknowledgedByName: { type: String, default: "" },
    acknowledgedAt: { type: Date, default: null },
    acknowledgementNote: { type: String, default: "" },

    recordedAt: { type: Date, default: Date.now, index: true },
    recordedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    recordedByName: { type: String, default: "" },
    source: { type: String, enum: ["ward", "opd", "emergency", "theatre"], default: "ward" },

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
ObservationSchema.index({ hospitalId: 1, escalationRequired: 1, acknowledgedAt: 1 });
// A queued set replayed after a lost response is one observation, not two.
ObservationSchema.index(...clientOpIndex);

/**
 * A nursing note.
 *
 * Append-only like the rest of the clinical record. A note that can be edited
 * after the fact is a note that cannot be relied on at an inquest — so
 * corrections are additional notes, and the original stays.
 */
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
      enum: ["general", "assessment", "intervention", "incident", "family", "escalation"],
      default: "general",
    },
    note: { type: String, required: true },

    /** Set when this note corrects or clarifies an earlier one. */
    correctsNoteId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "NursingNote",
      default: null,
    },

    shift: { type: String, enum: ["", "morning", "evening", "night"], default: "" },
    recordedAt: { type: Date, default: Date.now, index: true },
    recordedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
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
 * One administration of one prescribed dose — the MAR.
 *
 * ---------------------------------------------------------------------------
 * What this exists to prevent
 * ---------------------------------------------------------------------------
 * Double-dosing at shift change. The 08:00 dose is given, the nurse is pulled
 * away before signing, the next nurse sees an unsigned dose and gives it again.
 * The `dueAt` slot plus the unique index below make that a database error rather
 * than a second dose of a beta-blocker.
 *
 * An omission is recorded just as carefully as an administration. "Nothing
 * written" and "refused by the patient" are wildly different facts, and only one
 * of them is visible on a chart where omissions are simply absent.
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
    prescriptionItemId: { type: mongoose.Schema.Types.ObjectId, required: true },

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
    administeredBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    administeredByName: { type: String, default: "" },

    /**
     * Second checker for high-risk drugs. Carried as a name too, because the
     * point of a double-check is being able to say who did it.
     */
    witnessedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    witnessedByName: { type: String, default: "" },

    note: { type: String, default: "" },

    ...softDeleteFields,
  },
  { timestamps: true },
);

/**
 * One record per prescribed dose slot. This is the double-dose guard.
 *
 * A service check alone loses the race at shift change, which is exactly when
 * the mistake happens.
 */
MedicationAdministrationSchema.index(
  { hospitalId: 1, prescriptionItemId: 1, dueAt: 1 },
  { unique: true, partialFilterExpression: { isDeleted: false } },
);
MedicationAdministrationSchema.index({ hospitalId: 1, admissionId: 1, dueAt: -1 });

/**
 * SBAR shift handover.
 *
 * Situation, Background, Assessment, Recommendation. The structure is the point:
 * unstructured handover is where the important thing gets left out, and SBAR is
 * the format that has been shown to stop that. So each part is a separate
 * required field rather than one free-text box with a suggested layout.
 */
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

    fromShift: { type: String, enum: ["morning", "evening", "night"], required: true },
    toShift: { type: String, enum: ["morning", "evening", "night"], required: true },

    situation: { type: String, required: true },
    background: { type: String, required: true },
    assessment: { type: String, required: true },
    recommendation: { type: String, required: true },

    /**
     * The things that must not be lost at 8am. Kept structured rather than
     * buried in the assessment text, because a board can highlight them.
     */
    outstandingTasks: { type: [String], default: [] },
    alerts: { type: [String], default: [] },

    /** Snapshot at handover, so the incoming shift sees where the patient was. */
    news2AtHandover: { type: Number, default: null },
    news2BandAtHandover: { type: String, default: "" },

    givenBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    givenByName: { type: String, default: "" },
    givenAt: { type: Date, default: Date.now, index: true },

    /** A handover nobody received is a handover that did not happen. */
    receivedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    receivedByName: { type: String, default: "" },
    receivedAt: { type: Date, default: null },

    ...softDeleteFields,
  },
  { timestamps: true },
);

HandoverSchema.index({ hospitalId: 1, admissionId: 1, givenAt: -1 });
HandoverSchema.index({ hospitalId: 1, receivedAt: 1, givenAt: -1 });

for (const schema of [ObservationSchema, NursingNoteSchema, MedicationAdministrationSchema]) {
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
