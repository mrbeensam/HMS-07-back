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
    /** Frozen at dispensing. A price changed next week does not rewrite this bill line. */
    unitPrice: { type: Number, default: null },
    amount: { type: Number, default: 0 },
    unpriced: { type: Boolean, default: false },
  },
  { _id: true },
);

/**
 * One handover at the pharmacy counter.
 *
 * A prescription dispensed in two visits — half today because stock ran short,
 * the rest tomorrow — has two of these. Each records exactly what left, from
 * which batches, who handed it over, and what allergy information they
 * acknowledged at that moment.
 */
const DispensingSchema = new mongoose.Schema(
  {
    hospitalId: { type: ObjectId, ref: "Hospital", required: true, index: true },
    dispenseNumber: { type: String, required: true },
    prescriptionId: { type: ObjectId, ref: "Prescription", required: true, index: true },
    prescriptionNumber: { type: String, required: true },
    patientId: { type: ObjectId, ref: "Patient", required: true, index: true },

    lines: { type: [DispensedLineSchema], default: [] },
    totalAmount: { type: Number, default: 0 },

    /**
     * PH-03, as evidence.
     *
     * What the pharmacist was shown and confirmed: the allergy list as it stood
     * at that moment, whether allergies had been recorded at all, and the
     * prescriber's overrides they read. An acknowledgement without its content
     * proves only that a box was ticked.
     */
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

/**
 * Append-only, except the one field billing sets when it collects the charge.
 * Everything that describes what was handed over is fixed.
 */
DispensingSchema.pre(["deleteOne", "deleteMany", "findOneAndDelete", "replaceOne", "findOneAndReplace"], function refuse(next) {
  next(new Error("A dispensing record cannot be deleted or replaced. The medicine has left the pharmacy."));
});

DispensingSchema.post("init", function remember() {
  this.$locals.loaded = true;
});
DispensingSchema.pre("save", function guard(next) {
  if (this.isNew || !this.$locals.loaded) return next();
  const allowed = new Set(["billed", "billId", "updatedAt"]);
  const changed = this.modifiedPaths().filter((p) => !allowed.has(p));
  if (changed.length) {
    return next(new Error(`A dispensing record is final (${changed.join(", ")}).`));
  }
  return next();
});

const DispensingModel = mongoose.model("Dispensing", DispensingSchema);

export { DispensingModel };
