import mongoose from "mongoose";
import { softDeleteFields } from "../common/shared-crud/resourceRepositoryHelpers.js";

/**
 * The tenant root. Every other document in the system carries a `hospitalId`
 * pointing here, and every tenant-scoped query filters on it.
 */
const HospitalSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    /** Short code used in generated identifiers — "CGH" -> CGH/OPD-000123. */
    code: { type: String, required: true, trim: true, uppercase: true },

    registrationNumber: { type: String, default: "" },
    address: {
      line1: { type: String, default: "" },
      line2: { type: String, default: "" },
      city: { type: String, default: "" },
      state: { type: String, default: "" },
      pincode: { type: String, default: "" },
      country: { type: String, default: "India" },
    },
    phone: { type: String, default: "" },
    email: { type: String, default: "", lowercase: true, trim: true },
    website: { type: String, default: "" },
    logoUrl: { type: String, default: "" },

    /** Health Facility Registry id, when the hospital is ABDM-registered. */
    hfrId: { type: String, default: "" },
    gstin: { type: String, default: "" },

    timezone: { type: String, default: "Asia/Kolkata" },
    currency: { type: String, default: "INR" },

    /**
     * Minutes without activity before a signed-in screen signs itself out
     * (US-01 "session timeout"). A ward computer left open at the nursing
     * station is the commonest way one person's record access becomes
     * another's. The app enforces it on the screen; the API enforces it again
     * when a session that has sat unused asks for a fresh token.
     */
    sessionIdleMinutes: { type: Number, default: 30, min: 5, max: 480 },

    /**
     * A new hospital is not usable until the platform approves it. Staff
     * accounts can exist while pending; login is refused with a specific code so
     * the front end can say why rather than showing "wrong password".
     */
    approvalStatus: {
      type: String,
      enum: ["pending", "approved", "rejected"],
      default: "pending",
      index: true,
    },
    approvedAt: { type: Date, default: null },
    rejectionReason: { type: String, default: "" },

    subscription: {
      planId: { type: mongoose.Schema.Types.ObjectId, ref: "Plan", default: null },
      planCode: { type: String, default: "trial" },
      status: {
        type: String,
        enum: ["trial", "active", "past_due", "cancelled"],
        default: "trial",
      },
      trialEndsAt: { type: Date, default: null },
      currentPeriodEndsAt: { type: Date, default: null },
    },

    /** Per-hospital overrides that beat the plan and the platform default. */
    limits: {
      maxUsers: { type: Number, default: 0 },
      maxBeds: { type: Number, default: 0 },
      maxDevicesPerUser: { type: Number, default: 0 },
    },

    isActive: { type: Boolean, default: true, index: true },
    ...softDeleteFields,
  },
  { timestamps: true },
);

HospitalSchema.index(
  { code: 1 },
  { unique: true, partialFilterExpression: { isDeleted: false } },
);

const HospitalModel = mongoose.model("Hospital", HospitalSchema);

export { HospitalModel };
