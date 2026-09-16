import mongoose from "mongoose";
import { softDeleteFields } from "../common/shared-crud/resourceRepositoryHelpers.js";
import { clientOpField, clientOpIndex } from "../common/clientOp.js";

/**
 * An appointment, which is also its OPD queue entry once the patient arrives.
 * A walk-in is an appointment booked for now.
 */
const AppointmentSchema = new mongoose.Schema(
  {
    hospitalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hospital",
      required: true,
      index: true,
    },

    /** Human-readable number printed on the patient's slip. */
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

    /** Wall-clock date and time in the hospital's zone: the source of truth. */
    scheduledDate: { type: String, required: true, index: true },
    scheduledTime: { type: String, required: true },

    /** Derived from date, time and hospital timezone, for indexed ranges and sorting only. */
    scheduledAt: { type: Date, required: true, index: true },

    durationMinutes: { type: Number, default: 15, min: 5, max: 120 },

    /** Spec section 7.1. Transitions are enforced in the service. */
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

    /** Reason for visit in the patient's words, not a diagnosis. */
    reason: { type: String, default: "" },
    notes: { type: String, default: "" },

    /** Queue token, allocated on arrival (not booking) so no-shows leave no gaps. */
    tokenNumber: { type: Number, default: null },
    arrivedAt: { type: Date, default: null },
    consultationStartedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },

    bookedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    bookedByName: { type: String, default: "" },

    cancelledBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    cancelledByName: { type: String, default: "" },
    cancelledAt: { type: Date, default: null },
    cancelReason: { type: String, default: "" },

    /** A reschedule creates a linked new appointment; the original is cancelled, not edited. */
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
// Doctor's day and availability check, by calendar date (timezone-safe).
AppointmentSchema.index({
  hospitalId: 1,
  doctorId: 1,
  scheduledDate: 1,
  status: 1,
});
// The patient's history.
AppointmentSchema.index({ hospitalId: 1, patientId: 1, scheduledAt: -1 });
// The OPD queue board.
AppointmentSchema.index({ hospitalId: 1, scheduledDate: 1, status: 1 });
// Appointments in a date range: the OPD and registrations reports.
AppointmentSchema.index({ hospitalId: 1, scheduledAt: 1 });
AppointmentSchema.index(...clientOpIndex);

/** Allowed transitions. `completed`, `cancelled` and `no_show` are terminal. */
export const APPOINTMENT_TRANSITIONS = Object.freeze({
  scheduled: ["arrived", "cancelled", "no_show"],
  arrived: ["in_consultation", "cancelled", "no_show"],
  in_consultation: ["completed"],
  completed: [],
  cancelled: [],
  no_show: [],
});

/** Statuses that still occupy a slot. */
export const ACTIVE_STATUSES = Object.freeze([
  "scheduled",
  "arrived",
  "in_consultation",
]);

const AppointmentModel = mongoose.model("Appointment", AppointmentSchema);

export { AppointmentModel };
