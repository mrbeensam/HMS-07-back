import mongoose from "mongoose";

const ObjectId = mongoose.Schema.Types.ObjectId;

const DispensedBatchSchema = new mongoose.Schema(
  {
    batchId: { type: ObjectId, ref: "StockBatch", required: true },
    batchNumber: { type: String, required: true },
    /** PH-04: batch and expiry recorded against what the patient took home. */
    expiryDate: { type: String, required: true },
    quantity: { type: Number, required: true, min: 1 },
  },
  { _id: false },
);

const DispensedLineSchema = new mongoose.Schema(
  {
    prescriptionLineId: { type: ObjectId, required: true },
    medicineId: { type: ObjectId, ref: "Medicine", required: true },
    itemId: { type: ObjectId, ref: "InventoryItem", required: true },
    medicineName: { type: String, required: true },
    strength: { type: String, default: "" },
    quantity: { type: Number, required: true, min: 1 },
    batches: { type: [DispensedBatchSchema], default: [] },
    /** Frozen at dispensing so later price changes do not alter the bill. */
    unitPrice: { type: Number, default: null },
    amount: { type: Number, default: 0 },
    unpriced: { type: Boolean, default: false },
  },
  { _id: true },
);

/** One handover at the pharmacy counter; a partial dispense produces several per prescription. */
const DispensingSchema = new mongoose.Schema(
  {
    hospitalId: {
      type: ObjectId,
      ref: "Hospital",
      required: true,
      index: true,
    },
    dispenseNumber: { type: String, required: true },
    prescriptionId: {
      type: ObjectId,
      ref: "Prescription",
      required: true,
      index: true,
    },
    prescriptionNumber: { type: String, required: true },
    patientId: { type: ObjectId, ref: "Patient", required: true, index: true },

    lines: { type: [DispensedLineSchema], default: [] },
    totalAmount: { type: Number, default: 0 },

    /** PH-03 evidence: the allergy list and overrides the pharmacist actually saw and confirmed. */
    allergyAcknowledgement: {
      acknowledgedAt: { type: Date, required: true },
      fingerprint: { type: String, required: true },
      allergiesRecorded: { type: Boolean, required: true },
      allergies: {
        type: [{ substance: String, severity: String, _id: false }],
        default: [],
      },
      overridesShown: {
        type: [
          {
            medicineName: String,
            substance: String,
            overrideReason: String,
            overriddenByName: String,
            _id: false,
          },
        ],
        default: [],
      },
      note: { type: String, default: "" },
    },

    /** PH-06: posts to the patient's pharmacy charges. Collected by billing. */
    billed: { type: Boolean, default: false, index: true },
    billId: { type: ObjectId, ref: "Bill", default: null },

    dispensedBy: { type: ObjectId, ref: "User", required: true },
    dispensedByName: { type: String, default: "" },
    dispensedAt: { type: Date, default: Date.now, index: true },
  },
  { timestamps: true },
);

DispensingSchema.index({ hospitalId: 1, dispenseNumber: 1 }, { unique: true });
DispensingSchema.index({ hospitalId: 1, patientId: 1, dispensedAt: -1 });
// Dispensings in a date range: the pharmacy report.
DispensingSchema.index({ hospitalId: 1, dispensedAt: 1 });

/** Append-only; only billing fields may change after creation. */
DispensingSchema.pre(
  [
    "deleteOne",
    "deleteMany",
    "findOneAndDelete",
    "replaceOne",
    "findOneAndReplace",
  ],
  function refuse(next) {
    next(
      new Error(
        "A dispensing record cannot be deleted or replaced. The medicine has left the pharmacy.",
      ),
    );
  },
);

DispensingSchema.post("init", function remember() {
  this.$locals.loaded = true;
});
DispensingSchema.pre("save", function guard(next) {
  if (this.isNew || !this.$locals.loaded) return next();
  const allowed = new Set(["billed", "billId", "updatedAt"]);
  const changed = this.modifiedPaths().filter((p) => !allowed.has(p));
  if (changed.length) {
    return next(
      new Error(`A dispensing record is final (${changed.join(", ")}).`),
    );
  }
  return next();
});

const DispensingModel = mongoose.model("Dispensing", DispensingSchema);

export { DispensingModel };
