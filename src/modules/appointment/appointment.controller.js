import { appointmentService } from "./appointment.service.js";
import { rosterService } from "../roster/roster.service.js";
import {
  toAppointmentDto,
  toAppointmentListDto,
  toAvailabilityDto,
  toRosterRowDto,
  toRosterRowListDto,
  toRosterExceptionDto,
  toRosterExceptionListDto,
  toDoctorAvailabilityDto,
} from "./appointment.dto.js";
import { auditService } from "../audit/audit.service.js";
import { sendSuccess } from "../../utils/response.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { emitToRole, emitToUser } from "../../config/socket.js";

const paged = (r) => ({ total: r.total, pages: r.totalPages, page: r.page });

const appointmentController = {
  // ---- Availability -------------------------------------------------------
  availability: asyncHandler(async (req, res) => {
    const result = await rosterService.availability({
      hospitalId: req.user.hospitalId,
      ...req.validated.query,
    });
    sendSuccess(res, { data: toAvailabilityDto(result) });
  }),

  /** Reception's real question: who can see this patient today? */
  doctorsAvailable: asyncHandler(async (req, res) => {
    const results = await rosterService.doctorsWithAvailability({
      hospitalId: req.user.hospitalId,
      ...req.validated.query,
    });
    sendSuccess(res, { data: results.map(toDoctorAvailabilityDto) });
  }),

  // ---- Booking ------------------------------------------------------------
  book: asyncHandler(async (req, res) => {
    const appointment = await appointmentService.book(
      req.user,
      req.validated.body,
    );
    const full = await appointmentService.getById(
      appointment._id,
      req.user.hospitalId,
    );

    auditService.record(req, {
      action: "appointment.book",
      entityType: "Appointment",
      entityId: appointment._id,
      patientId: appointment.patientId,
      description: `Booked ${appointment.appointmentNumber} for ${full.scheduledAt.toISOString()}`,
    });

    // The doctor's own schedule updates without a refresh.
    emitToUser(String(appointment.doctorId), "appointment:booked", {
      appointmentId: String(appointment._id),
    });

    sendSuccess(res, { statusCode: 201, data: toAppointmentDto(full) });
  }),

  walkIn: asyncHandler(async (req, res) => {
    const appointment = await appointmentService.walkIn(
      req.user,
      req.validated.body,
    );
    const full = await appointmentService.getById(
      appointment._id,
      req.user.hospitalId,
    );

    auditService.record(req, {
      action: "appointment.walkin",
      entityType: "Appointment",
      entityId: appointment._id,
      patientId: appointment.patientId,
      description: `Walk-in registered as ${appointment.appointmentNumber}, token ${appointment.tokenNumber}`,
    });

    emitToUser(String(appointment.doctorId), "queue:changed", {});
    sendSuccess(res, { statusCode: 201, data: toAppointmentDto(full) });
  }),

  reschedule: asyncHandler(async (req, res) => {
    const { original, replacement } = await appointmentService.reschedule(
      req.user,
      req.validated.params.id,
      req.validated.body,
    );
    const full = await appointmentService.getById(
      replacement._id,
      req.user.hospitalId,
    );

    auditService.record(req, {
      action: "appointment.reschedule",
      entityType: "Appointment",
      entityId: replacement._id,
      patientId: replacement.patientId,
      description: `Moved ${original.appointmentNumber} to ${replacement.appointmentNumber}`,
      metadata: {
        from: original.scheduledAt,
        to: replacement.scheduledAt,
        reason: req.validated.body.reason || "",
      },
    });

    emitToUser(String(replacement.doctorId), "appointment:booked", {});
    sendSuccess(res, { data: toAppointmentDto(full) });
  }),

  cancel: asyncHandler(async (req, res) => {
    const appointment = await appointmentService.cancel(
      req.user,
      req.validated.params.id,
      req.validated.body.reason,
    );

    auditService.record(req, {
      action: "appointment.cancel",
      entityType: "Appointment",
      entityId: appointment._id,
      patientId: appointment.patientId,
      description: `Cancelled ${appointment.appointmentNumber}`,
      metadata: { reason: appointment.cancelReason },
    });

    emitToUser(String(appointment.doctorId), "queue:changed", {});
    sendSuccess(res, { data: toAppointmentDto(appointment) });
  }),

  // ---- Queue --------------------------------------------------------------
  markArrived: asyncHandler(async (req, res) => {
    const appointment = await appointmentService.markArrived(
      req.user,
      req.validated.params.id,
    );
    const full = await appointmentService.getById(
      appointment._id,
      req.user.hospitalId,
    );

    auditService.record(req, {
      action: "appointment.arrived",
      entityType: "Appointment",
      entityId: appointment._id,
      patientId: appointment.patientId,
      description: `${appointment.appointmentNumber} arrived, token ${appointment.tokenNumber}`,
    });

    emitToUser(String(appointment.doctorId), "queue:changed", {});
    sendSuccess(res, { data: toAppointmentDto(full) });
  }),

  markNoShow: asyncHandler(async (req, res) => {
    const appointment = await appointmentService.markNoShow(
      req.user,
      req.validated.params.id,
    );
    auditService.record(req, {
      action: "appointment.no_show",
      entityType: "Appointment",
      entityId: appointment._id,
      patientId: appointment.patientId,
      description: `${appointment.appointmentNumber} did not attend`,
    });
    sendSuccess(res, { data: toAppointmentDto(appointment) });
  }),

  queue: asyncHandler(async (req, res) => {
    const result = await appointmentService.queue({
      hospitalId: req.user.hospitalId,
      ...req.validated.query,
    });
    sendSuccess(res, {
      data: toAppointmentListDto(result.items),
      meta: { counts: result.counts, date: result.date },
    });
  }),

  /** AP-04: a doctor's own day, scoped to them by the token, not by a filter. */
  mySchedule: asyncHandler(async (req, res) => {
    const result = await appointmentService.mySchedule({
      hospitalId: req.user.hospitalId,
      doctorId: req.user.id,
      date: req.validated.query.date,
    });
    sendSuccess(res, {
      data: toAppointmentListDto(result.items),
      meta: { counts: result.counts, date: result.date },
    });
  }),

  // ---- Listing ------------------------------------------------------------
  list: asyncHandler(async (req, res) => {
    const result = await appointmentService.list({
      hospitalId: req.user.hospitalId,
      ...req.validated.query,
    });
    sendSuccess(res, {
      data: toAppointmentListDto(result.items),
      meta: paged(result),
    });
  }),

  getById: asyncHandler(async (req, res) => {
    const appointment = await appointmentService.getById(
      req.validated.params.id,
      req.user.hospitalId,
    );
    sendSuccess(res, { data: toAppointmentDto(appointment) });
  }),

  stale: asyncHandler(async (req, res) => {
    const items = await appointmentService.staleScheduled(req.user.hospitalId);
    sendSuccess(res, { data: toAppointmentListDto(items) });
  }),

  // ---- Roster -------------------------------------------------------------
  listRoster: asyncHandler(async (req, res) => {
    const rows = await rosterService.listRows({
      hospitalId: req.user.hospitalId,
      ...req.validated.query,
    });
    sendSuccess(res, { data: toRosterRowListDto(rows) });
  }),

  createRosterRow: asyncHandler(async (req, res) => {
    const row = await rosterService.createRow(
      req.user.hospitalId,
      req.validated.body,
    );
    auditService.record(req, {
      action: "roster.create",
      entityType: "Roster",
      entityId: row._id,
      description: `Added a clinic session for day ${row.dayOfWeek}, ${row.startTime}–${row.endTime}`,
    });
    sendSuccess(res, { statusCode: 201, data: toRosterRowDto(row) });
  }),

  updateRosterRow: asyncHandler(async (req, res) => {
    const row = await rosterService.updateRow(
      req.validated.params.id,
      req.user.hospitalId,
      req.validated.body,
    );
    auditService.record(req, {
      action: "roster.update",
      entityType: "Roster",
      entityId: row._id,
      description: "Updated a clinic session",
    });
    sendSuccess(res, { data: toRosterRowDto(row) });
  }),

  removeRosterRow: asyncHandler(async (req, res) => {
    const result = await rosterService.removeRow(
      req.validated.params.id,
      req.user.hospitalId,
    );
    auditService.record(req, {
      action: "roster.remove",
      entityType: "Roster",
      entityId: req.validated.params.id,
      description: "Removed a clinic session",
    });
    sendSuccess(res, { data: result });
  }),

  createException: asyncHandler(async (req, res) => {
    const { exception, affectedAppointments } =
      await rosterService.createException(req.user, req.validated.body);

    auditService.record(req, {
      action: "roster.exception.create",
      entityType: "RosterException",
      entityId: exception._id,
      // `date` is a calendar-date string now, not a Date — it is a fact about
      // the hospital's calendar, so it never needed to be an instant.
      description: `Recorded ${exception.type} on ${exception.date}`,
      metadata: { affectedAppointments },
    });

    // Existing bookings are NOT cancelled — a doctor going on leave with
    // patients booked needs a human decision, not a silent purge. The count
    // tells the caller there is something to deal with.
    if (affectedAppointments > 0) {
      emitToRole(req.user.hospitalId, "receptionist", "roster:conflict", {
        doctorId: String(exception.doctorId),
        date: exception.date,
        affectedAppointments,
      });
    }

    sendSuccess(res, {
      statusCode: 201,
      data: { ...toRosterExceptionDto(exception), affectedAppointments },
    });
  }),

  listExceptions: asyncHandler(async (req, res) => {
    const rows = await rosterService.listExceptions({
      hospitalId: req.user.hospitalId,
      ...req.validated.query,
    });
    sendSuccess(res, { data: toRosterExceptionListDto(rows) });
  }),

  removeException: asyncHandler(async (req, res) => {
    const result = await rosterService.removeException(
      req.validated.params.id,
      req.user.hospitalId,
    );
    sendSuccess(res, { data: result });
  }),
};

export { appointmentController };
