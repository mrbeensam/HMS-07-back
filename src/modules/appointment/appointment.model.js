import mongoose from "mongoose";
import { softDeleteFields } from "../common/shared-crud/resourceRepositoryHelpers.js";
import { clientOpField, clientOpIndex } from "../common/clientOp.js";

/**
 * An appointment, and the OPD queue entry it becomes.
 *
 * One collection rather than two. The queue is not a separate thing a patient
 * joins — it is what an appointment looks like once the patient has arrived,
 * and Flow 1 moves through both without a handoff. Splitting them would mean
 * keeping two records in step for one visit, and the failure mode of that is a
 * patient marked Arrived at the desk and absent from the doctor's list.
 *
 * A walk-in is an appointment booked for now. Same record, same states, same
 * queue — which is also why the doctor's list does not need to merge two
 * sources.
 */
const AppointmentSchema = new mongoose.Schema(
  {
    hospitalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hospital",
      required: true,
      index: true,
    },

    /** Human-quotable, printed on the slip the patient carries. */
    appointmentNumber: { type: String, required: true, index: true },

    patientId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Patient",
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
      index: true,
    },

    /**
     * The booking, as the hospital states it.
     *
     * These two ARE the appointment. "10:00 on the 15th" is a wall-clock fact
     * about a building, and storing only an instant means a server in a
     * different zone reinterprets it — a 10:00 clinic booked in IST displayed
     * as 15:30 once, which is the bug this shape exists to make impossible.
     */
    scheduledDate: { type: String, required: true, index: true },
    scheduledTime: { type: String, required: true },

    /**
     * DERIVED from the two above plus the hospital's timezone. Kept only so
     * ranges and ordering are one indexed comparison rather than string
     * arithmetic. Never the source of truth, and never written by hand.
     */
    scheduledAt: { type: Date, required: true, index: true },

    durationMinutes: { type: Number, default: 15, min: 5, max: 120 },

    /**
     * Spec section 7.1. Forward through the visit, with two terminal exits.
     * Transitions are enforced in the service, not here — a model-level guard
     * cannot see who is asking or why.
     */
    status: {
      type: String,
      enum: [
        "scheduled",
        "arrived",
        "in_consultation",
        "completed",
        "cancelled",
        "no_show",
      ],
      default: "scheduled",
      index: true,
    },

    visitType: {
      type: String,
      enum: ["new", "follow_up", "walk_in", "emergency"],
      default: "new",
    },

    /** Why they are here, in the patient's words. Not a diagnosis. */
    reason: { type: String, default: "" },
    notes: { type: String, default: "" },

    /**
     * Queue token. Allocated on arrival, not on booking — a patient who never
     * turns up must not consume a number, or the board skips and the waiting
     * room concludes it is broken.
     */
    tokenNumber: { type: Number, default: null },
    arrivedAt: { type: Date, default: null },
    consultationStartedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },

    bookedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    bookedByName: { type: String, default: "" },

    cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    cancelledByName: { type: String, default: "" },
    cancelledAt: { type: Date, default: null },
    cancelReason: { type: String, default: "" },

    /**
     * A reschedule is a new appointment linked to the old one, not an edit.
     * The original is cancelled and keeps its history, so "this was moved twice
     * and the patient still did not come" stays visible.
     */
    rescheduledFromId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Appointment",
      default: null,
    },
    rescheduledToId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Appointment",
      default: null,
    },

    /** Set once the consultation exists, so the queue can link straight to it. */
    consultationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Consultation",
      default: null,
    },

    ...clientOpField,
    ...softDeleteFields,
  },
  { timestamps: true },
);

AppointmentSchema.index(
  { hospitalId: 1, appointmentNumber: 1 },
  { unique: true, partialFilterExpression: { isDeleted: false } },
);
// The doctor's day, and the availability check — by calendar date, so a query
// for 'Tuesday' cannot drift across a timezone boundary.
AppointmentSchema.index({ hospitalId: 1, doctorId: 1, scheduledDate: 1, status: 1 });
// The patient's history.
AppointmentSchema.index({ hospitalId: 1, patientId: 1, scheduledAt: -1 });
// The OPD queue board.
AppointmentSchema.index({ hospitalId: 1, scheduledDate: 1, status: 1 });
// Appointments in a date range: the OPD and registrations reports.
AppointmentSchema.index({ hospitalId: 1, scheduledAt: 1 });
AppointmentSchema.index(...clientOpIndex);

/**
 * Allowed transitions.
 *
 * `completed`, `cancelled` and `no_show` are terminal on purpose. Re-opening a
 * completed visit would let a consultation be attached to it after the fact,
 * which is the same problem as editing a saved consultation — the record has to
 * say what happened, in the order it happened.
 */
export const APPOINTMENT_TRANSITIONS = Object.freeze({
  scheduled: ["arrived", "cancelled", "no_show"],
  arrived: ["in_consultation", "cancelled", "no_show"],
  in_consultation: ["completed"],
  completed: [],
  cancelled: [],
  no_show: [],
});

/** Statuses that still occupy a slot. */
export const ACTIVE_STATUSES = Object.freeze(["scheduled", "arrived", "in_consultation"]);

const AppointmentModel = mongoose.model("Appointment", AppointmentSchema);

export { AppointmentModel };
