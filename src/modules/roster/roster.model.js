import mongoose from "mongoose";
import { softDeleteFields } from "../common/shared-crud/resourceRepositoryHelpers.js";

/**
 * Weekly doctor availability, from which AP-01 slots are derived (slots are never stored).
 */
const RosterSchema = new mongoose.Schema(
  {
    hospitalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hospital",
      required: true,
      index: true,
    },
    doctorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    departmentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Department",
      default: null,
    },

    /** 0 = Sunday, matching JavaScript's getDay(). */
    dayOfWeek: { type: Number, required: true, min: 0, max: 6, index: true },

    /** "HH:mm", local to the hospital's timezone. */
    startTime: { type: String, required: true },
    endTime: { type: String, required: true },

    /** Minutes per patient; determines how many slots a session yields. */
    slotMinutes: { type: Number, default: 15, min: 5, max: 120 },

    /** Patients per slot. More than one supports token-style OPDs. */
    slotCapacity: { type: Number, default: 1, min: 1, max: 20 },

    location: { type: String, default: "" },

    /** A roster change should not rewrite the past. */
    effectiveFrom: { type: Date, default: Date.now },
    effectiveTo: { type: Date, default: null },

    isActive: { type: Boolean, default: true, index: true },
    ...softDeleteFields,
  },
  { timestamps: true },
);

RosterSchema.index({ hospitalId: 1, doctorId: 1, dayOfWeek: 1, isDeleted: 1 });

/** A roster exception on one date: leave, a blocked period, or an extra clinic. */
const RosterExceptionSchema = new mongoose.Schema(
  {
    hospitalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hospital",
      required: true,
      index: true,
    },
    doctorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },

    /** Calendar date "YYYY-MM-DD" in the hospital's zone, not an instant. Sorts correctly as a string. */
    date: { type: String, required: true, index: true },

    type: {
      type: String,
      enum: ["leave", "blocked", "extra"],
      required: true,
    },

    /** Omitted on a whole-day exception. */
    startTime: { type: String, default: "" },
    endTime: { type: String, default: "" },
    slotMinutes: { type: Number, default: 15 },
    slotCapacity: { type: Number, default: 1 },

    /** Shown to reception when a slot is unavailable. */
    reason: { type: String, default: "" },

    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    ...softDeleteFields,
  },
  { timestamps: true },
);

RosterExceptionSchema.index({
  hospitalId: 1,
  doctorId: 1,
  date: 1,
  isDeleted: 1,
});

const RosterModel = mongoose.model("Roster", RosterSchema);
const RosterExceptionModel = mongoose.model(
  "RosterException",
  RosterExceptionSchema,
);

export { RosterModel, RosterExceptionModel };
