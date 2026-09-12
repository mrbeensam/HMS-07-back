import mongoose from "mongoose";
import { softDeleteFields } from "../common/shared-crud/resourceRepositoryHelpers.js";

/**
 * When a doctor is available, and therefore what slots exist.
 *
 * This module is not in the source specification. It has to exist anyway,
 * because AP-01 says "only free slots are selectable" without ever saying where
 * a slot comes from. Without a roster there are two options and both are wrong:
 * offer every half-hour of every day, so reception books a consultant who is
 * operating; or let reception type any time, which makes "free slot" meaningless.
 *
 * A slot is derived, never stored. Storing slots would mean generating rows for
 * every doctor for every day into the future, then reconciling them whenever a
 * roster changed — and a stale generated slot is exactly the bug that lets two
 * patients be booked into one minute.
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

    /**
     * Minutes per patient. Drives how many slots a session yields.
     * Fifteen is the usual OPD figure; specialities that need longer set more.
     */
    slotMinutes: { type: Number, default: 15, min: 5, max: 120 },

    /**
     * How many patients may hold the same slot.
     *
     * Greater than one is deliberate and common: many Indian OPDs run a
     * token system where four patients are given the same nominal time and
     * seen in order. Forcing 1:1 would either understate real capacity or
     * push reception into booking fictional times.
     */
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

/**
 * A day the roster does not apply — leave, conference, surgery list, or an
 * extra clinic on a day the doctor does not normally sit.
 *
 * Held apart from the roster because it is an exception to a rule, not a
 * variant of it. Encoding leave as "a roster row with zero capacity" would make
 * every availability query carry a special case, and it would lose the reason.
 */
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

    /**
     * Calendar date "YYYY-MM-DD" in the hospital's zone, not an instant.
     *
     * A day off is a fact about a calendar, and storing it as a Date makes
     * "Tuesday" mean different days to a server in a different zone. Strings
     * in this format also sort and range-compare correctly, so nothing is lost.
     */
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

    /**
     * Shown to reception when a slot is unavailable. "On leave" and "In
     * theatre" call for different answers to the patient standing at the desk.
     */
    reason: { type: String, default: "" },

    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    ...softDeleteFields,
  },
  { timestamps: true },
);

RosterExceptionSchema.index({ hospitalId: 1, doctorId: 1, date: 1, isDeleted: 1 });

const RosterModel = mongoose.model("Roster", RosterSchema);
const RosterExceptionModel = mongoose.model("RosterException", RosterExceptionSchema);

export { RosterModel, RosterExceptionModel };
