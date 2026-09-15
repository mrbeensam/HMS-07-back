import mongoose from "mongoose";
import { BILL_STATUSES, PAYMENT_METHODS } from "./billRules.js";

const ObjectId = mongoose.Schema.Types.ObjectId;

/** All money in this module is integer paise. See money.js. */

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

/**
 * Procedures and services with a set price.
 *
 * Section 7: "Billing staff enter payment, not clinical or pharmacy amounts."
 * So a dressing or an ECG reaches a bill by choosing it from this list, priced
 * by administration — never by typing an amount at the counter.
 */
const ServiceTariffSchema = new mongoose.Schema(
  {
    hospitalId: { type: ObjectId, ref: "Hospital", required: true, index: true },
    code: { type: String, required: true, trim: true, uppercase: true },
    name: { type: String, required: true, trim: true },
    category: { type: String, enum: ["procedure", "service", "registration", "other"], default: "procedure" },
    pricePaise: { type: Number, required: true, min: 0 },
    taxRate: { type: Number, default: 0, min: 0, max: 40 },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true },
);
ServiceTariffSchema.index({ hospitalId: 1, code: 1 }, { unique: true });

/** Tax by charge category, and what a receipt says at the bottom. */
const BillingSettingsSchema = new mongoose.Schema(
  {
    hospitalId: { type: ObjectId, ref: "Hospital", required: true, unique: true },
    taxRates: {
      consultation: { type: Number, default: 0, min: 0, max: 40 },
      room: { type: Number, default: 0, min: 0, max: 40 },
      laboratory: { type: Number, default: 0, min: 0, max: 40 },
      pharmacy: { type: Number, default: 0, min: 0, max: 40 },
      procedure: { type: Number, default: 0, min: 0, max: 40 },
    },
    receiptFooter: { type: String, default: "" },
  },
  { timestamps: true },
);

// ---------------------------------------------------------------------------
// The bill
// ---------------------------------------------------------------------------

const BillLineSchema = new mongoose.Schema(
  {
    /**
     * Identity of the charge in its source: "lab:<orderId>",
     * "dispense:<dispensingId>:<lineId>", "bed:<admissionId>:<movementId>".
     * A unique index across live bills means one charge is on at most one bill
     * — even when two clerks bill the same patient at the same moment.
     */
    sourceKey: { type: String, required: true },
    category: {
      type: String,
      enum: ["consultation", "room", "laboratory", "pharmacy", "procedure"],
      required: true,
    },
    sourceType: { type: String, enum: ["consultation", "bed", "lab", "dispensing", "service"], required: true },
    sourceId: { type: ObjectId, default: null },

    description: { type: String, required: true },
    detail: { type: String, default: "" },
    serviceDate: { type: String, default: "" },

    quantity: { type: Number, required: true, min: 0 },
    unit: { type: String, default: "" },
    /** Null when the source has no price. Such a line blocks finalisation. */
    unitPricePaise: { type: Number, default: null },
    amountPaise: { type: Number, required: true, default: 0 },
    taxRate: { type: Number, default: 0 },
    taxPaise: { type: Number, default: 0 },
    unpriced: { type: Boolean, default: false },
    addedByName: { type: String, default: "" },
  },
  { _id: true },
);

const BillSchema = new mongoose.Schema(
  {
    hospitalId: { type: ObjectId, ref: "Hospital", required: true, index: true },
    billNumber: { type: String, required: true },
    billType: { type: String, enum: ["opd", "ipd"], required: true },
    patientId: { type: ObjectId, ref: "Patient", required: true, index: true },
    admissionId: { type: ObjectId, ref: "Admission", default: null, index: true },
    /**
     * The admission's department, or else the consultation's — stamped when
     * the bill is generated (billDepartment.js). Only the department filter on
     * the billing report reads it; without it, that filter looked up an
     * admission and a consultation for every bill in the range.
     */
    departmentId: { type: ObjectId, ref: "Department", default: null },

    status: { type: String, enum: BILL_STATUSES, default: "draft", index: true },
    /** True only for a cancelled draft. Releases its charges for another bill. */
    isVoid: { type: Boolean, default: false },

    lines: { type: [BillLineSchema], default: [] },
    removedLines: {
      type: [
        {
          sourceKey: String,
          description: String,
          amountPaise: Number,
          reason: String,
          byName: String,
          at: Date,
          _id: false,
        },
      ],
      default: [],
    },

    /**
     * Section 6.6: "Apply a discount without recorded approval ✗".
     * Requested by billing, decided by someone else, both recorded.
     */
    discount: {
      status: { type: String, enum: ["none", "pending", "approved", "rejected"], default: "none" },
      amountPaise: { type: Number, default: 0 },
      reason: { type: String, default: "" },
      requestedBy: { type: ObjectId, ref: "User", default: null },
      requestedByName: { type: String, default: "" },
      requestedAt: { type: Date, default: null },
      decidedBy: { type: ObjectId, ref: "User", default: null },
      decidedByName: { type: String, default: "" },
      decidedAt: { type: Date, default: null },
      decisionNote: { type: String, default: "" },
    },

    subtotalPaise: { type: Number, default: 0 },
    discountPaise: { type: Number, default: 0 },
    taxPaise: { type: Number, default: 0 },
    totalPaise: { type: Number, default: 0 },
    amountPaidPaise: { type: Number, default: 0, min: 0 },
    balanceDuePaise: { type: Number, default: 0, min: 0 },

    notes: { type: String, default: "" },
    createdBy: { type: ObjectId, ref: "User", required: true },
    createdByName: { type: String, default: "" },
    finalisedAt: { type: Date, default: null, index: true },
    finalisedBy: { type: ObjectId, ref: "User", default: null },
    finalisedByName: { type: String, default: "" },
    paidAt: { type: Date, default: null },
    cancelledAt: { type: Date, default: null },
    cancelledByName: { type: String, default: "" },
    cancelReason: { type: String, default: "" },
  },
  { timestamps: true },
);

BillSchema.index({ hospitalId: 1, billNumber: 1 }, { unique: true });
BillSchema.index({ hospitalId: 1, status: 1, finalisedAt: 1 });
// The bills list, newest first — unfiltered, by status chip, and a patient's own.
BillSchema.index({ hospitalId: 1, createdAt: -1 });
BillSchema.index({ hospitalId: 1, status: 1, createdAt: -1 });
BillSchema.index({ hospitalId: 1, patientId: 1, createdAt: -1 });
// The billing report's range.
BillSchema.index({ hospitalId: 1, finalisedAt: 1 });
// The billing report for one department: an index range, not a lookup per bill.
BillSchema.index({ hospitalId: 1, departmentId: 1, finalisedAt: 1 });
BillSchema.index({ "lines.sourceKey": 1 }, { unique: true, partialFilterExpression: { isVoid: false } });

/**
 * Section 7 at the model: "Finalised bills accept payment, not edits."
 *
 * The service already refuses edits with conditional updates on `status:
 * draft`. This catches every other path — a script, a future endpoint — where it
 * cannot be forgotten. Payment fields and status may still change.
 */
const CHARGE_PATHS = ["lines", "discount", "subtotalPaise", "discountPaise", "taxPaise", "totalPaise", "billType", "patientId", "admissionId"];

BillSchema.post("init", function remember() {
  this.$locals.loadedStatus = this.status;
});
BillSchema.pre("save", function guard(next) {
  if (this.isNew || this.$locals.loadedStatus === "draft" || this.$locals.loadedStatus === undefined) return next();
  const changed = CHARGE_PATHS.filter((p) => this.isModified(p));
  if (changed.length) {
    return next(new Error(`A finalised bill accepts payment but not changes to its charges (${changed.join(", ")}).`));
  }
  return next();
});
BillSchema.pre(["deleteOne", "deleteMany", "findOneAndDelete"], function refuse(next) {
  next(new Error("A bill cannot be deleted. A draft can be cancelled; a finalised bill stays."));
});

// ---------------------------------------------------------------------------
// Payments
// ---------------------------------------------------------------------------

/**
 * One payment, and its receipt number.
 *
 * Never deleted. A bounced cheque or a mistaken entry is VOIDED with a reason;
 * the record stays, the bill's balance is restored, and the receipt is marked
 * void rather than disappearing.
 */
const PaymentSchema = new mongoose.Schema(
  {
    hospitalId: { type: ObjectId, ref: "Hospital", required: true, index: true },
    receiptNumber: { type: String, required: true },
    billId: { type: ObjectId, ref: "Bill", required: true, index: true },
    billNumber: { type: String, required: true },
    patientId: { type: ObjectId, ref: "Patient", required: true, index: true },

    amountPaise: { type: Number, required: true, min: 1 },
    method: { type: String, enum: PAYMENT_METHODS, required: true },
    reference: { type: String, default: "" },
    bankName: { type: String, default: "" },
    chequeDate: { type: String, default: "" },
    note: { type: String, default: "" },

    receivedAt: { type: Date, default: Date.now, index: true },
    receivedBy: { type: ObjectId, ref: "User", required: true },
    receivedByName: { type: String, default: "" },

    isVoid: { type: Boolean, default: false },
    voidedAt: { type: Date, default: null },
    voidedByName: { type: String, default: "" },
    voidReason: { type: String, default: "" },
  },
  { timestamps: true },
);
PaymentSchema.index({ hospitalId: 1, receiptNumber: 1 }, { unique: true });
// Collections in a date range: the billing report and the dashboard's "today".
PaymentSchema.index({ hospitalId: 1, receivedAt: 1 });

PaymentSchema.post("init", function remember() {
  this.$locals.loaded = true;
});
PaymentSchema.pre("save", function guard(next) {
  if (this.isNew || !this.$locals.loaded) return next();
  const allowed = new Set(["isVoid", "voidedAt", "voidedByName", "voidReason", "updatedAt"]);
  const changed = this.modifiedPaths().filter((p) => !allowed.has(p));
  if (changed.length) return next(new Error(`A payment record cannot be changed, only voided (${changed.join(", ")}).`));
  return next();
});
PaymentSchema.pre(["deleteOne", "deleteMany", "findOneAndDelete", "updateOne", "updateMany", "findOneAndUpdate", "replaceOne"], function refuse(next) {
  next(new Error("A payment record cannot be deleted or rewritten. Void it with a reason."));
});

const ServiceTariffModel = mongoose.model("ServiceTariff", ServiceTariffSchema);
const BillingSettingsModel = mongoose.model("BillingSettings", BillingSettingsSchema);
const BillModel = mongoose.model("Bill", BillSchema);
const PaymentModel = mongoose.model("Payment", PaymentSchema);

export { ServiceTariffModel, BillingSettingsModel, BillModel, PaymentModel };
