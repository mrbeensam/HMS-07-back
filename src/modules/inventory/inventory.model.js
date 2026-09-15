import mongoose from "mongoose";
import { softDeleteFields } from "../common/shared-crud/resourceRepositoryHelpers.js";

const ObjectId = mongoose.Schema.Types.ObjectId;

/**
 * Where stock physically is.
 *
 * Two places, deliberately. The main store receives from suppliers and issues
 * to departments; the pharmacy holds what can be dispensed to patients.
 * Dispensing draws only from the pharmacy. Stock moving from the store to the
 * pharmacy is a recorded transfer, so a box is never counted in both places.
 */
export const LOCATIONS = Object.freeze(["main_store", "pharmacy"]);
export const LOCATION_LABELS = Object.freeze({ main_store: "Main store", pharmacy: "Pharmacy" });

// ---------------------------------------------------------------------------

const SupplierSchema = new mongoose.Schema(
  {
    hospitalId: { type: ObjectId, ref: "Hospital", required: true, index: true },
    name: { type: String, required: true, trim: true },
    gstin: { type: String, default: "", trim: true, uppercase: true },
    contactName: { type: String, default: "" },
    phone: { type: String, default: "" },
    email: { type: String, default: "" },
    address: { type: String, default: "" },
    isActive: { type: Boolean, default: true },
    ...softDeleteFields,
  },
  { timestamps: true },
);
SupplierSchema.index(
  { hospitalId: 1, name: 1 },
  { unique: true, partialFilterExpression: { isDeleted: false } },
);

// ---------------------------------------------------------------------------

/**
 * Something the hospital stocks. A medicine, a syringe, a bag of saline.
 *
 * A medicine's item points at its formulary entry, which is how a prescription
 * line finds the stock it is dispensed from. There is at most one item per
 * medicine — two items for one drug is two stock counts that disagree.
 */
const InventoryItemSchema = new mongoose.Schema(
  {
    hospitalId: { type: ObjectId, ref: "Hospital", required: true, index: true },
    code: { type: String, required: true, trim: true, uppercase: true },
    name: { type: String, required: true, trim: true },
    category: {
      type: String,
      enum: ["medicine", "consumable", "surgical", "equipment", "other"],
      default: "consumable",
      index: true,
    },
    medicineId: { type: ObjectId, ref: "Medicine", default: null },
    /** The unit stock is counted and dispensed in — tablet, vial, piece. */
    unit: { type: String, default: "unit" },
    /** IN-03: at or below this, a low-stock alert. Across all locations. */
    reorderLevel: { type: Number, default: 0, min: 0 },
    /**
     * Price per unit charged to the patient. Null means NOT PRICED, which is
     * different from free and is surfaced to billing as such.
     *
     * Set by administration only. Sections 6.5 and 6.7: neither pharmacy nor
     * store staff may set prices.
     */
    unitPrice: { type: Number, default: null, min: 0 },
    isActive: { type: Boolean, default: true },
    ...softDeleteFields,
  },
  { timestamps: true },
);
InventoryItemSchema.index(
  { hospitalId: 1, code: 1 },
  { unique: true, partialFilterExpression: { isDeleted: false } },
);
InventoryItemSchema.index(
  { hospitalId: 1, medicineId: 1 },
  { unique: true, partialFilterExpression: { isDeleted: false, medicineId: { $type: "objectId" } } },
);
InventoryItemSchema.index({ hospitalId: 1, name: 1 });

// ---------------------------------------------------------------------------

/**
 * One batch of one item in one location.
 *
 * `quantityOnHand` is only ever changed by the inventory service, by an atomic
 * conditional update written together with a ledger entry. There is no route
 * that sets it — section 7: "there is no manual adjustment field."
 */
const StockBatchSchema = new mongoose.Schema(
  {
    hospitalId: { type: ObjectId, ref: "Hospital", required: true, index: true },
    itemId: { type: ObjectId, ref: "InventoryItem", required: true, index: true },
    location: { type: String, enum: LOCATIONS, required: true },
    batchNumber: { type: String, required: true, trim: true, uppercase: true },
    /** A calendar date, "YYYY-MM-DD". See stockRules.js for why not a Date. */
    expiryDate: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    quantityOnHand: { type: Number, required: true, min: 0, default: 0 },
    unitCost: { type: Number, default: null, min: 0 },
    supplierId: { type: ObjectId, ref: "Supplier", default: null },
    firstReceivedAt: { type: Date, default: Date.now },
    lastMovementAt: { type: Date, default: Date.now },
  },
  { timestamps: true },
);
StockBatchSchema.index({ hospitalId: 1, itemId: 1, location: 1, batchNumber: 1 }, { unique: true });
StockBatchSchema.index({ hospitalId: 1, location: 1, itemId: 1, expiryDate: 1 });
StockBatchSchema.index({ hospitalId: 1, expiryDate: 1, quantityOnHand: 1 });

// ---------------------------------------------------------------------------

/**
 * IN-04: every movement in and out, kept forever.
 *
 * The ledger is the truth; batch quantities are its running total. It is
 * append-only at the model — updates and deletes are refused whatever calls
 * them — because "where did forty vials of morphine go" is answered from this
 * collection, and a ledger that can be edited answers it with whatever someone
 * wanted it to say.
 */
const StockMovementSchema = new mongoose.Schema(
  {
    hospitalId: { type: ObjectId, ref: "Hospital", required: true, index: true },
    /** GRN-, ISS-, DSP-: the document this movement belongs to. */
    reference: { type: String, required: true, index: true },
    type: {
      type: String,
      enum: ["receipt", "issue", "transfer_out", "transfer_in", "dispense", "disposal"],
      required: true,
      index: true,
    },

    itemId: { type: ObjectId, ref: "InventoryItem", required: true, index: true },
    itemCode: { type: String, default: "" },
    itemName: { type: String, required: true },
    batchId: { type: ObjectId, ref: "StockBatch", required: true },
    batchNumber: { type: String, required: true },
    expiryDate: { type: String, required: true },
    location: { type: String, enum: LOCATIONS, required: true },

    /** Signed. Receipts are positive, everything that leaves is negative. */
    quantityChange: { type: Number, required: true },
    balanceAfter: { type: Number, required: true, min: 0 },
    unitCost: { type: Number, default: null },

    // Receipt
    supplierId: { type: ObjectId, ref: "Supplier", default: null },
    supplierName: { type: String, default: "" },
    invoiceNumber: { type: String, default: "" },
    invoiceDate: { type: String, default: "" },

    // Issue / transfer
    departmentId: { type: ObjectId, ref: "Department", default: null },
    departmentName: { type: String, default: "" },
    receivedByName: { type: String, default: "" },

    // Dispense
    prescriptionId: { type: ObjectId, ref: "Prescription", default: null },
    prescriptionNumber: { type: String, default: "" },
    patientId: { type: ObjectId, ref: "Patient", default: null },
    dispensingId: { type: ObjectId, ref: "Dispensing", default: null },

    reason: { type: String, default: "" },
    performedBy: { type: ObjectId, ref: "User", required: true },
    performedByName: { type: String, default: "" },
    at: { type: Date, default: Date.now, index: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
StockMovementSchema.index({ hospitalId: 1, itemId: 1, at: -1 });
StockMovementSchema.index({ hospitalId: 1, batchId: 1, at: -1 });
// The ledger unfiltered, and by movement type — newest first; also the
// inventory report's range. The single-field `at` index is not tenant-scoped
// and walked every hospital's movements to find one hospital's page.
StockMovementSchema.index({ hospitalId: 1, at: -1 });
StockMovementSchema.index({ hospitalId: 1, type: 1, at: -1 });
// Covers the inventory report's totals: a year of movements summed by type
// from the index, without fetching a document.
StockMovementSchema.index({ hospitalId: 1, at: 1, type: 1, quantityChange: 1, unitCost: 1 });

const APPEND_ONLY = [
  "updateOne",
  "updateMany",
  "findOneAndUpdate",
  "replaceOne",
  "findOneAndReplace",
  "deleteOne",
  "deleteMany",
  "findOneAndDelete",
];

StockMovementSchema.pre(APPEND_ONLY, function refuse(next) {
  next(new Error("The stock ledger is append-only. A movement cannot be changed or deleted."));
});
StockMovementSchema.pre("save", function refuseEdit(next) {
  if (!this.isNew) {
    return next(new Error("The stock ledger is append-only. A movement cannot be changed or deleted."));
  }
  return next();
});

// A batch is not deleted either: an empty batch still has a history.
StockBatchSchema.pre(["deleteOne", "deleteMany", "findOneAndDelete"], function refuse(next) {
  next(new Error("A stock batch cannot be deleted. Its movements are its history."));
});

const SupplierModel = mongoose.model("Supplier", SupplierSchema);
const InventoryItemModel = mongoose.model("InventoryItem", InventoryItemSchema);
const StockBatchModel = mongoose.model("StockBatch", StockBatchSchema);
const StockMovementModel = mongoose.model("StockMovement", StockMovementSchema);

export { SupplierModel, InventoryItemModel, StockBatchModel, StockMovementModel };
