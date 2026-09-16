import mongoose from "mongoose";
import { softDeleteFields } from "../common/shared-crud/resourceRepositoryHelpers.js";

/**
 * Ward → Room → Bed models.
 * Separate collections so admissions, transfers and charges can reference a stable bed id.
 */
const WardSchema = new mongoose.Schema(
  {
    hospitalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hospital",
      required: true,
      index: true,
    },
    departmentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Department",
      default: null,
      index: true,
    },

    name: { type: String, required: true, trim: true },
    code: { type: String, required: true, trim: true, uppercase: true },

    /** ICU is a ward type; the IP-04 ICU workspace is a filtered view over it. */
    type: {
      type: String,
      enum: [
        "general",
        "icu",
        "hdu",
        "emergency",
        "maternity",
        "paediatric",
        "isolation",
        "private",
      ],
      default: "general",
      index: true,
    },

    gender: {
      type: String,
      enum: ["male", "female", "mixed"],
      default: "mixed",
    },

    floor: { type: String, default: "" },
    /** Per-day charge. Compiled into the bill; clinicians never see it. */
    dailyCharge: { type: Number, default: 0, min: 0 },

    isActive: { type: Boolean, default: true, index: true },
    ...softDeleteFields,
  },
  { timestamps: true },
);

WardSchema.index(
  { hospitalId: 1, code: 1 },
  { unique: true, partialFilterExpression: { isDeleted: false } },
);

const RoomSchema = new mongoose.Schema(
  {
    hospitalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hospital",
      required: true,
      index: true,
    },
    wardId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Ward",
      required: true,
      index: true,
    },

    number: { type: String, required: true, trim: true },
    type: {
      type: String,
      enum: ["general", "semi-private", "private", "deluxe", "icu"],
      default: "general",
    },
    dailyCharge: { type: Number, default: 0, min: 0 },

    isActive: { type: Boolean, default: true, index: true },
    ...softDeleteFields,
  },
  { timestamps: true },
);

RoomSchema.index(
  { hospitalId: 1, wardId: 1, number: 1 },
  { unique: true, partialFilterExpression: { isDeleted: false } },
);

const BedSchema = new mongoose.Schema(
  {
    hospitalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hospital",
      required: true,
      index: true,
    },
    wardId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Ward",
      required: true,
      index: true,
    },
    roomId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Room",
      required: true,
      index: true,
    },

    number: { type: String, required: true, trim: true },

    /**
     * IP-03: written only by bedService on admit/transfer/discharge.
     * Admins may only toggle `maintenance` on an available bed.
     */
    status: {
      type: String,
      enum: ["available", "occupied", "reserved", "maintenance"],
      default: "available",
      index: true,
    },

    /** Set by admission, cleared by discharge. Never written by hand. */
    currentPatientId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Patient",
      default: null,
      index: true,
    },
    currentAdmissionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Admission",
      default: null,
    },

    /** Why it is out of service, so the ward can see rather than ask. */
    maintenanceNote: { type: String, default: "" },

    dailyCharge: { type: Number, default: 0, min: 0 },
    hasOxygen: { type: Boolean, default: false },
    hasVentilator: { type: Boolean, default: false },
    hasMonitor: { type: Boolean, default: false },

    isActive: { type: Boolean, default: true, index: true },
    ...softDeleteFields,
  },
  { timestamps: true },
);

BedSchema.index(
  { hospitalId: 1, roomId: 1, number: 1 },
  { unique: true, partialFilterExpression: { isDeleted: false } },
);
// The ward board's query: every bed in a ward, by status.
BedSchema.index({ hospitalId: 1, wardId: 1, status: 1, isDeleted: 1 });

/** The three states that make a bed unusable for a new admission (IP-01). */
export const UNAVAILABLE_BED_STATUSES = Object.freeze([
  "occupied",
  "reserved",
  "maintenance",
]);

const WardModel = mongoose.model("Ward", WardSchema);
const RoomModel = mongoose.model("Room", RoomSchema);
const BedModel = mongoose.model("Bed", BedSchema);

export { WardModel, RoomModel, BedModel };
