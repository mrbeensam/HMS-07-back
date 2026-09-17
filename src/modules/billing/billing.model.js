import mongoose from "mongoose";
import { BILL_STATUSES, PAYMENT_METHODS } from "./billRules.js";

const ObjectId = mongoose.Schema.Types.ObjectId;

/** All money in this module is integer paise. See money.js. */

// ---- Configuration ----

/** Admin-priced procedures and services; billing picks from this list, never types amounts (section 7). */
const ServiceTariffSchema = new mongoose.Schema(
  {
    hospitalId: {
      type: ObjectId,
      ref: "Hospital",
      required: true,
      index: true,
    },
    code: { type: String, required: true, trim: true, uppercase: true },
    name: { type: String, required: true, trim: true },
    category: {
      type: String,
      enum: ["procedure", "service", "registration", "other"],
      default: "procedure",
    },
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
    hospitalId: {
      type: ObjectId,
      ref: "Hospital",
      required: true,
      unique: true,
    },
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

// ---- Bill ----
const BillLineSchema = new mongoose.Schema(
  {
    /**
     * Charge identity, e.g. "lab:<orderId>", "bed:<admissionId>:<movementId>". Uniquely indexed
     * across live bills so concurrent billing cannot charge twice.
     */
    sourceKey: { type: String, required: true },
    category: {
      type: String,
      enum: ["consultation", "room", "laboratory", "pharmacy", "procedure"],
      required: true,
    },
    sourceType: {
      type: String,
      enum: ["consultation", "bed", "lab", "dispensing", "service"],
      required: true,
    },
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
    hospitalId: {
      type: ObjectId,
      ref: "Hospital",
      required: true,
      index: true,
    },
    billNumber: { type: String, required: true },
    billType: { type: String, enum: ["opd", "ipd"], required: true },
    patientId: { type: ObjectId, ref: "Patient", required: true, index: true },
    admissionId: {
      type: ObjectId,
      ref: "Admission",
      default: null,
      index: true,
    },
    /** Admission's or consultation's department, stamped at generation for the billing report filter. */
    departmentId: { type: ObjectId, ref: "Department", default: null },

    status: {
      type: String,
      enum: BILL_STATUSES,
      default: "draft",
      index: true,
    },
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

    /** Section 6.6: discounts need recorded approval by someone other than the requester. */
    discount: {
      status: {
        type: String,
        enum: ["none", "pending", "approved", "rejected"],
        default: "none",
      },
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

    /**
     * Corrections to a finalised bill: its charges stay as they were, and an approved credit
     * note lowers what is owed. Requested by billing, decided by administration (as discounts).
     */
    creditNotes: {
      type: [
        {
          creditNoteNumber: { type: String, required: true },
          amountPaise: { type: Number, required: true, min: 1 },
          reason: { type: String, required: true },
          status: {
            type: String,
            enum: ["pending", "approved", "rejected"],
            default: "pending",
          },
          requestedBy: { type: ObjectId, ref: "User", required: true },
          requestedByName: { type: String, default: "" },
          requestedAt: { type: Date, default: Date.now },
          decidedBy: { type: ObjectId, ref: "User", default: null },
          decidedByName: { type: String, default: "" },
          decidedAt: { type: Date, default: null },
          decisionNote: { type: String, default: "" },
        },
      ],
      default: [],
    },
    creditedPaise: { type: Number, default: 0, min: 0 },
    refundedPaise: { type: Number, default: 0, min: 0 },
    /** Paid beyond the total after credit notes, not yet paid back. */
    refundDuePaise: { type: Number, default: 0, min: 0 },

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
BillSchema.index(
  { "lines.sourceKey": 1 },
  { unique: true, partialFilterExpression: { isVoid: false } },
);

/** Section 7 backstop: finalised bills accept payment, not charge edits. Payment fields may change. */
const CHARGE_PATHS = [
  "lines",
  "discount",
  "subtotalPaise",
  "discountPaise",
  "taxPaise",
  "totalPaise",
  "billType",
  "patientId",
  "admissionId",
];

BillSchema.post("init", function remember() {
  this.$locals.loadedStatus = this.status;
});
BillSchema.pre("save", function guard(next) {
  if (
    this.isNew ||
    this.$locals.loadedStatus === "draft" ||
    this.$locals.loadedStatus === undefined
  )
    return next();
  const changed = CHARGE_PATHS.filter((p) => this.isModified(p));
  if (changed.length) {
    return next(
      new Error(
        `A finalised bill accepts payment but not changes to its charges (${changed.join(", ")}).`,
      ),
    );
  }
  return next();
});
BillSchema.pre(
  ["deleteOne", "deleteMany", "findOneAndDelete"],
  function refuse(next) {
    next(
      new Error(
        "A bill cannot be deleted. A draft can be cancelled; a finalised bill stays.",
      ),
    );
  },
);

// ---- Payments ----

/** One payment and its receipt. Never deleted or edited, only voided with a reason. */
const PaymentSchema = new mongoose.Schema(
  {
    hospitalId: {
      type: ObjectId,
      ref: "Hospital",
      required: true,
      index: true,
    },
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
  const allowed = new Set([
    "isVoid",
    "voidedAt",
    "voidedByName",
    "voidReason",
    "updatedAt",
  ]);
  const changed = this.modifiedPaths().filter((p) => !allowed.has(p));
  if (changed.length)
    return next(
      new Error(
        `A payment record cannot be changed, only voided (${changed.join(", ")}).`,
      ),
    );
  return next();
});
PaymentSchema.pre(
  [
    "deleteOne",
    "deleteMany",
    "findOneAndDelete",
    "updateOne",
    "updateMany",
    "findOneAndUpdate",
    "replaceOne",
  ],
  function refuse(next) {
    next(
      new Error(
        "A payment record cannot be deleted or rewritten. Void it with a reason.",
      ),
    );
  },
);

// ---- Refunds ----

/** Money paid back against a bill's credit. Never edited or deleted. */
const RefundSchema = new mongoose.Schema(
  {
    hospitalId: {
      type: ObjectId,
      ref: "Hospital",
      required: true,
      index: true,
    },
    refundNumber: { type: String, required: true },
    billId: { type: ObjectId, ref: "Bill", required: true, index: true },
    billNumber: { type: String, required: true },
    patientId: { type: ObjectId, ref: "Patient", required: true, index: true },

    amountPaise: { type: Number, required: true, min: 1 },
    method: { type: String, enum: PAYMENT_METHODS, required: true },
    reference: { type: String, default: "" },
    reason: { type: String, required: true },

    paidOutAt: { type: Date, default: Date.now, index: true },
    paidOutBy: { type: ObjectId, ref: "User", required: true },
    paidOutByName: { type: String, default: "" },
  },
  { timestamps: true },
);
RefundSchema.index({ hospitalId: 1, refundNumber: 1 }, { unique: true });
RefundSchema.index({ hospitalId: 1, paidOutAt: 1 });
RefundSchema.pre(
  [
    "deleteOne",
    "deleteMany",
    "findOneAndDelete",
    "updateOne",
    "updateMany",
    "findOneAndUpdate",
    "replaceOne",
  ],
  function refuse(next) {
    next(new Error("A refund record cannot be deleted or rewritten."));
  },
);
RefundSchema.post("init", function remember() {
  this.$locals.loaded = true;
});
RefundSchema.pre("save", function guard(next) {
  if (this.isNew || !this.$locals.loaded) return next();
  return next(new Error("A refund record cannot be changed."));
});

const ServiceTariffModel = mongoose.model("ServiceTariff", ServiceTariffSchema);
const BillingSettingsModel = mongoose.model(
  "BillingSettings",
  BillingSettingsSchema,
);
const BillModel = mongoose.model("Bill", BillSchema);
const PaymentModel = mongoose.model("Payment", PaymentSchema);
const RefundModel = mongoose.model("Refund", RefundSchema);

export {
  ServiceTariffModel,
  BillingSettingsModel,
  BillModel,
  PaymentModel,
  RefundModel,
};
