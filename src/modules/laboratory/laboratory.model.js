import mongoose from "mongoose";
import { softDeleteFields } from "../common/shared-crud/resourceRepositoryHelpers.js";
import { STAGES, CANCELLED } from "./labStages.js";

const ObjectId = mongoose.Schema.Types.ObjectId;

// ---------------------------------------------------------------------------
// The catalogue
// ---------------------------------------------------------------------------

const RangeSchema = new mongoose.Schema(
  {
    sex: { type: String, enum: ["any", "male", "female"], default: "any" },
    /** Half-open [min, max). Fractional years, so neonatal bands are expressible. */
    ageMinYears: { type: Number, default: 0 },
    ageMaxYears: { type: Number, default: null },
    low: { type: Number, default: null },
    high: { type: Number, default: null },
    /** A band may carry its own panic values — a neonate's are not an adult's. */
    criticalLow: { type: Number, default: null },
    criticalHigh: { type: Number, default: null },
    text: { type: String, default: "" },
  },
  { _id: false },
);

const ParameterSchema = new mongoose.Schema(
  {
    code: { type: String, required: true, trim: true, uppercase: true },
    name: { type: String, required: true, trim: true },
    unit: { type: String, default: "" },
    type: { type: String, enum: ["numeric", "choice", "text"], default: "numeric" },
    decimals: { type: Number, default: null },
    required: { type: Boolean, default: true },
    ranges: { type: [RangeSchema], default: [] },
    criticalLow: { type: Number, default: null },
    criticalHigh: { type: Number, default: null },
    deltaPercent: { type: Number, default: null },
    deltaAbsolute: { type: Number, default: null },
    physicalMin: { type: Number, default: null },
    choices: { type: [String], default: [] },
    abnormalValues: { type: [String], default: [] },
    criticalValues: { type: [String], default: [] },
    normalText: { type: String, default: "" },
  },
  { _id: false },
);

/**
 * A test the laboratory offers.
 *
 * Editable per hospital, because every laboratory validates its own reference
 * intervals against its own analysers. What an ORDER was run against is frozen
 * on the order itself — editing the catalogue tomorrow does not change what
 * yesterday's report meant.
 */
const LabTestSchema = new mongoose.Schema(
  {
    hospitalId: { type: ObjectId, ref: "Hospital", required: true, index: true },
    code: { type: String, required: true, trim: true, uppercase: true },
    name: { type: String, required: true, trim: true },
    category: { type: String, default: "General" },

    sampleType: { type: String, default: "" },
    container: { type: String, default: "" },
    /** Flow 3 step 3: the lab confirms preparation before collecting. */
    preparation: { type: String, default: "" },

    targetMinutes: {
      routine: { type: Number, default: 1440 },
      urgent: { type: Number, default: 240 },
      stat: { type: Number, default: 60 },
    },

    /**
     * Same test for the same patient inside this window triggers a duplicate
     * warning. Repeat haemoglobins are often right; repeat HbA1cs a day apart
     * almost never are — so it is per test, not global.
     */
    duplicateWindowHours: { type: Number, default: 24 },

    /** Charged to the patient. Snapshotted onto each order for billing (phase 7). */
    price: { type: Number, default: 0, min: 0 },

    parameters: { type: [ParameterSchema], default: [] },
    isActive: { type: Boolean, default: true, index: true },

    ...softDeleteFields,
  },
  { timestamps: true },
);

LabTestSchema.index(
  { hospitalId: 1, code: 1 },
  { unique: true, partialFilterExpression: { isDeleted: false } },
);
LabTestSchema.index({ hospitalId: 1, isActive: 1, category: 1, name: 1 });

// ---------------------------------------------------------------------------
// The order
// ---------------------------------------------------------------------------

const StageEventSchema = new mongoose.Schema(
  {
    from: { type: String, default: "" },
    to: { type: String, required: true },
    at: { type: Date, required: true },
    by: { type: ObjectId, ref: "User", default: null },
    byName: { type: String, default: "" },
    note: { type: String, default: "" },
  },
  { _id: false },
);

const ResultSchema = new mongoose.Schema(
  {
    code: { type: String, required: true },
    name: { type: String, required: true },
    unit: { type: String, default: "" },
    type: { type: String, default: "numeric" },
    value: { type: mongoose.Schema.Types.Mixed, default: null },
    valueText: { type: String, default: "" },
    qualifier: { type: String, default: "" },

    // Frozen at entry: the flag AND the range that produced it. A range edited
    // next month must not rewrite what this report said.
    flag: { type: String, default: "none" },
    isCritical: { type: Boolean, default: false },
    isAbnormal: { type: Boolean, default: false },
    rangeLow: { type: Number, default: null },
    rangeHigh: { type: Number, default: null },
    rangeText: { type: String, default: "" },
    rangeBasis: { type: String, default: "" },
    rangeNote: { type: String, default: "" },
    criticalLow: { type: Number, default: null },
    criticalHigh: { type: Number, default: null },

    delta: {
      previousValue: { type: mongoose.Schema.Types.Mixed, default: null },
      previousAt: { type: Date, default: null },
      change: { type: Number, default: null },
      percent: { type: Number, default: null },
      direction: { type: String, default: "" },
      significant: { type: Boolean, default: false },
    },
  },
  { _id: false },
);

const EscalationSchema = new mongoose.Schema(
  {
    level: { type: Number, required: true },
    at: { type: Date, required: true },
    /** Who was notified, by name and role — "Dr Rajesh (ordering doctor)". */
    notified: { type: [String], default: [] },
  },
  { _id: false },
);

const CommunicationSchema = new mongoose.Schema(
  {
    /** The person the result was given to. */
    to: { type: String, required: true },
    method: { type: String, enum: ["phone", "in_person", "system"], default: "phone" },
    /**
     * Whether the receiver read the value back. Read-back is what catches a
     * "6.5" heard as "5.6", and a critical call without it is not complete.
     */
    readBack: { type: Boolean, default: false },
    note: { type: String, default: "" },
    at: { type: Date, required: true },
    by: { type: ObjectId, ref: "User", default: null },
    byName: { type: String, default: "" },
  },
  { _id: false },
);

/**
 * One test for one patient.
 *
 * A doctor ordering "CBC, RFT and LFT" creates three orders sharing a
 * `groupNumber`. Each moves through its own stages — the CBC is often reported
 * while the LFT is still running, and one row per test is how the lab actually
 * works the queue.
 */
const LabOrderSchema = new mongoose.Schema(
  {
    hospitalId: { type: ObjectId, ref: "Hospital", required: true, index: true },
    orderNumber: { type: String, required: true },
    groupNumber: { type: String, required: true, index: true },

    // ---- LB-01: the request ------------------------------------------------
    patientId: { type: ObjectId, ref: "Patient", required: true, index: true },
    doctorId: { type: ObjectId, ref: "User", required: true, index: true },
    doctorName: { type: String, default: "" },
    departmentId: { type: ObjectId, ref: "Department", default: null },
    consultationId: { type: ObjectId, ref: "Consultation", default: null },
    admissionId: { type: ObjectId, ref: "Admission", default: null, index: true },

    testId: { type: ObjectId, ref: "LabTest", required: true },
    testCode: { type: String, required: true },
    testName: { type: String, required: true },
    category: { type: String, default: "" },
    sampleType: { type: String, default: "" },
    container: { type: String, default: "" },
    preparation: { type: String, default: "" },
    /** The test definition as ordered. The entry form and the flags use this. */
    parameters: { type: [ParameterSchema], default: [] },

    /**
     * Why. Required, because a result cannot be interpreted without the
     * question it answers — and MR-03 gives the lab exactly this, in place of
     * the diagnosis and treatment plan it does not get.
     */
    clinicalIndication: { type: String, required: true },
    urgency: { type: String, enum: ["routine", "urgent", "stat"], default: "routine", index: true },
    targetMinutes: { type: Number, default: null },
    /** Set when the doctor ordered despite a duplicate warning. */
    duplicateAcknowledged: { type: Boolean, default: false },

    price: { type: Number, default: 0 },
    billed: { type: Boolean, default: false },

    // ---- LB-03: the stages --------------------------------------------------
    status: {
      type: String,
      enum: [...STAGES, CANCELLED],
      default: "requested",
      index: true,
    },
    requestedAt: { type: Date, default: Date.now, index: true },
    sampleCollectedAt: { type: Date, default: null },
    startedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
    reportedAt: { type: Date, default: null, index: true },
    stageHistory: { type: [StageEventSchema], default: [] },

    /** Accession number, issued at collection. What goes on the tube. */
    sampleId: { type: String, default: "" },
    sampleCollectedByName: { type: String, default: "" },
    sampleRejections: {
      type: [
        {
          reason: { type: String, required: true },
          fromStatus: { type: String, required: true },
          sampleId: { type: String, default: "" },
          at: { type: Date, required: true },
          by: { type: ObjectId, ref: "User", default: null },
          byName: { type: String, default: "" },
          _id: false,
        },
      ],
      default: [],
    },

    // ---- LB-04: the results -------------------------------------------------
    results: { type: [ResultSchema], default: [] },
    /** The patient as the ranges saw them. The basis of every flag above. */
    patientSex: { type: String, default: "" },
    patientAgeYears: { type: Number, default: null },
    labComment: { type: String, default: "" },
    hasCritical: { type: Boolean, default: false, index: true },
    abnormalCount: { type: Number, default: 0 },
    significantDeltas: { type: [String], default: [] },

    resultsEnteredAt: { type: Date, default: null },
    /** Flow 3 step 6: the technician is recorded. */
    performedBy: { type: ObjectId, ref: "User", default: null },
    performedByName: { type: String, default: "" },
    reportedBy: { type: ObjectId, ref: "User", default: null },
    reportedByName: { type: String, default: "" },

    // ---- LB-05: critical results -------------------------------------------
    critical: {
      status: {
        type: String,
        enum: ["none", "unacknowledged", "acknowledged"],
        default: "none",
        index: true,
      },
      raisedAt: { type: Date, default: null },
      escalationLevel: { type: Number, default: 0 },
      lastEscalatedAt: { type: Date, default: null },
      escalations: { type: [EscalationSchema], default: [] },
      communications: { type: [CommunicationSchema], default: [] },
      acknowledgedBy: { type: ObjectId, ref: "User", default: null },
      acknowledgedByName: { type: String, default: "" },
      acknowledgedAt: { type: Date, default: null },
      acknowledgementNote: { type: String, default: "" },
    },

    // ---- Doctor-reviewed ----------------------------------------------------
    /** An abnormal (non-critical) result the ordering doctor has seen. */
    reviewedAt: { type: Date, default: null },
    reviewedByName: { type: String, default: "" },

    // ---- Cancellation -------------------------------------------------------
    cancelledAt: { type: Date, default: null },
    cancelledBy: { type: ObjectId, ref: "User", default: null },
    cancelledByName: { type: String, default: "" },
    cancelReason: { type: String, default: "" },

    ...softDeleteFields,
  },
  { timestamps: true },
);

LabOrderSchema.index(
  { hospitalId: 1, orderNumber: 1 },
  { unique: true, partialFilterExpression: { isDeleted: false } },
);
// LB-02: the queue.
LabOrderSchema.index({ hospitalId: 1, status: 1, urgency: 1, requestedAt: 1 });
// MR-03 / LB-05: prior results for the same test, and the record.
LabOrderSchema.index({ hospitalId: 1, patientId: 1, testCode: 1, reportedAt: -1 });
// The escalation sweep.
LabOrderSchema.index({ hospitalId: 1, "critical.status": 1, "critical.lastEscalatedAt": 1 });
// A doctor's own results.
LabOrderSchema.index({ hospitalId: 1, doctorId: 1, status: 1, reportedAt: -1 });
// A patient's tests by stage: what is still pending, on the record and the
// consultation screen.
LabOrderSchema.index({ hospitalId: 1, patientId: 1, status: 1, requestedAt: -1 });
// The doctor's inbox, newest request first, across every status.
LabOrderSchema.index({ hospitalId: 1, doctorId: 1, requestedAt: -1 });
// The laboratory report's range.
// isDeleted is in the key so the laboratory report's daily count reads the
// index alone rather than every order of the year.
LabOrderSchema.index({ hospitalId: 1, requestedAt: 1, isDeleted: 1 });
// A tube label scanned at the bench or the bedside. Partial: most orders have
// no sample yet, and an index full of empty strings would help nobody.
LabOrderSchema.index({ hospitalId: 1, sampleId: 1 }, { partialFilterExpression: { sampleId: { $gt: "" } } });

/**
 * Defence in depth for section 7.3.
 *
 * The service already refuses to change a reported order's results or status,
 * using conditional updates. This catches the path nobody thought of — a
 * script, a future endpoint, a well-meaning migration — at the model, where it
 * cannot be forgotten. Acknowledging a critical result is still allowed; it
 * adds to the order without changing what the report said.
 */
LabOrderSchema.post("init", function remember() {
  this.$locals.loadedStatus = this.status;
});

LabOrderSchema.pre("save", function guardReported(next) {
  if (this.isNew || this.$locals.loadedStatus !== "reported") return next();
  const frozen = ["results", "status", "parameters", "patientSex", "patientAgeYears", "labComment", "reportedAt"];
  const changed = frozen.filter((path) => this.isModified(path));
  if (changed.length > 0) {
    return next(
      new Error(`A reported result is final and cannot be changed (${changed.join(", ")}).`),
    );
  }
  return next();
});

for (const schema of [LabOrderSchema]) {
  schema.pre("deleteOne", function refuse(next) {
    next(new Error("Clinical history is append-only. A laboratory order cannot be deleted."));
  });
  schema.pre("findOneAndDelete", function refuse(next) {
    next(new Error("Clinical history is append-only. A laboratory order cannot be deleted."));
  });
}

const LabTestModel = mongoose.model("LabTest", LabTestSchema);
const LabOrderModel = mongoose.model("LabOrder", LabOrderSchema);

export { LabTestModel, LabOrderModel };
