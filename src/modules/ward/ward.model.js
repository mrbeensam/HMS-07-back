import mongoose from "mongoose";
import { softDeleteFields } from "../common/shared-crud/resourceRepositoryHelpers.js";

/**
 * Ward → Room → Bed.
 *
 * Three collections rather than one nested document, because a bed is
 * referenced from an admission, a transfer and a charge, and each of those
 * needs a stable id it can point at. A bed buried inside a ward document has no
 * such identity and could not be queried for availability without loading every
 * ward in the hospital.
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

    /**
     * ICU is a ward TYPE, not a separate module. IP-04 asks for a dedicated
     * ICU workspace; that workspace is a filtered view over wards of this type,
     * which keeps one bed model instead of two that drift apart.
     */
    type: {
      type: String,
      enum: ["general", "icu", "hdu", "emergency", "maternity", "paediatric", "isolation", "private"],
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
     * IP-03: bed status is a CONSEQUENCE, not an input. Admission occupies,
     * transfer moves, discharge frees — all through `bedService`, which is the
     * only writer of this field during a stay. An administrator may move a bed
     * to or from `maintenance` while it is available, and nothing else.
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
