import {
  AppointmentModel,
  APPOINTMENT_TRANSITIONS,
  ACTIVE_STATUSES,
} from "./appointment.model.js";
import { PatientModel } from "../patient/patient.model.js";
import { UserModel } from "../user/user.model.js";
import { DepartmentModel } from "../department/department.model.js";
import { rosterService, hospitalTimezone } from "../roster/roster.service.js";
import { patientService } from "../patient/patient.service.js";
import { nextSequence } from "../common/counter.model.js";
import {
  toInstant,
  todayIn,
  toWallTime,
  coerceCalendarDate,
} from "../../utils/hospitalTime.js";
import { AppError } from "../../utils/AppError.js";
import { isDuplicateClientOp } from "../common/clientOp.js";
import {
  runPagedQuery,
  requireHospital,
  escapeRegex,
} from "../common/shared-crud/resourceRepositoryHelpers.js";

/**
 * All dates are in the hospital's timezone. Queries filter on the `scheduledDate` string, not
 * `scheduledAt` (derived, for ordering), so days cannot drift across timezones.
 */
class AppointmentService {
  /** AP-01: book a free slot. Availability is re-derived server-side, not trusted from the client. */
  async book(actor, data) {
    const hospitalId = actor.hospitalId;
    requireHospital(hospitalId, "appointmentService.book");

    const patient = await PatientModel.findOne({
      _id: data.patientId,
      hospitalId,
      isDeleted: false,
    });
    // AP-01: the patient must already be registered.
    if (!patient)
      throw new AppError("Register the patient first", 404, {
        code: "PATIENT_NOT_FOUND",
      });

    const doctor = await UserModel.findOne({
      _id: data.doctorId,
      hospitalId,
      role: "doctor",
      isDeleted: false,
      isActive: true,
    });
    if (!doctor) throw new AppError("Doctor not found", 404);
    await this.#assertDepartment(hospitalId, data.departmentId);

    const tz = await hospitalTimezone(hospitalId);
    const scheduledDate = coerceCalendarDate(data.date, tz);
    if (!scheduledDate) throw new AppError("Enter a valid date", 400);

    const { slot } = await rosterService.assertSlotBookable({
      hospitalId,
      doctorId: data.doctorId,
      date: scheduledDate,
      time: data.time,
    });

    // Same patient, doctor and day is almost always an accidental double-booking.
    const sameDay = await AppointmentModel.findOne({
      hospitalId,
      patientId: data.patientId,
      doctorId: data.doctorId,
      scheduledDate,
      status: { $in: ACTIVE_STATUSES },
      isDeleted: false,
    });
    if (sameDay) {
      throw new AppError(
        "This patient already has an appointment with this doctor today",
        409,
        {
          code: "DUPLICATE_APPOINTMENT",
          details: {
            appointmentNumber: sameDay.appointmentNumber,
            scheduledAt: sameDay.scheduledAt,
          },
        },
      );
    }

    const seq = await nextSequence(hospitalId, "appointment");
    const appointmentNumber = `A${String(seq).padStart(6, "0")}`;

    try {
      const appointment = await AppointmentModel.create({
        hospitalId,
        appointmentNumber,
        patientId: data.patientId,
        doctorId: data.doctorId,
        departmentId: data.departmentId || doctor.departmentId || null,
        scheduledDate,
        scheduledTime: data.time,
        scheduledAt: toInstant(scheduledDate, data.time, tz),
        durationMinutes: slot.durationMinutes,
        visitType: data.visitType || "new",
        reason: data.reason || "",
        notes: data.notes || "",
        status: "scheduled",
        bookedBy: actor.id,
        bookedByName: actor.name,
        clientOpId: data.clientOpId || null,
      });

      // Section 7.1: only Registered moves to Scheduled; an admitted patient stays Admitted.
      if (patient.status === "registered") {
        await patientService.setStatus(patient._id, hospitalId, "scheduled");
      }

      return appointment;
    } catch (err) {
      // A queued booking replayed after a network failure is the same booking.
      if (isDuplicateClientOp(err)) {
        const existing = await AppointmentModel.findOne({
          hospitalId,
          clientOpId: data.clientOpId,
        });
        if (existing) return existing;
      }
      throw err;
    }
  }

  /** Walk-in: skips the slot check, flagged `walk_in` for reporting, and marked Arrived at once. */
  async walkIn(actor, data) {
    const hospitalId = actor.hospitalId;
    requireHospital(hospitalId, "appointmentService.walkIn");

    const patient = await PatientModel.findOne({
      _id: data.patientId,
      hospitalId,
      isDeleted: false,
    });
    if (!patient) throw new AppError("Register the patient first", 404);

    const doctor = await UserModel.findOne({
      _id: data.doctorId,
      hospitalId,
      role: "doctor",
      isDeleted: false,
      isActive: true,
    });
    if (!doctor) throw new AppError("Doctor not found", 404);
    await this.#assertDepartment(hospitalId, data.departmentId);

    const now = new Date();
    const tz = await hospitalTimezone(hospitalId);
    const scheduledDate = todayIn(tz, now);
    const scheduledTime = toWallTime(now, tz);

    const seq = await nextSequence(hospitalId, "appointment");
    const token = await this.#nextToken(hospitalId, scheduledDate);

    const appointment = await AppointmentModel.create({
      hospitalId,
      appointmentNumber: `A${String(seq).padStart(6, "0")}`,
      patientId: data.patientId,
      doctorId: data.doctorId,
      departmentId: data.departmentId || doctor.departmentId || null,
      scheduledDate,
      scheduledTime,
      scheduledAt: now,
      durationMinutes: 15,
      visitType: data.visitType === "emergency" ? "emergency" : "walk_in",
      reason: data.reason || "",
      status: "arrived",
      tokenNumber: token,
      arrivedAt: now,
      bookedBy: actor.id,
      bookedByName: actor.name,
    });

    await patientService.setStatus(patient._id, hospitalId, "arrived");
    return appointment;
  }

  /** Next queue token; resets daily by the hospital's calendar date, not the server's. */
  async #nextToken(hospitalId, calendarDate) {
    return await nextSequence(hospitalId, `token:${calendarDate}`);
  }

  /** Tenant check: the department is populated on reads, so a foreign id would leak its name. */
  async #assertDepartment(hospitalId, departmentId) {
    if (
      departmentId &&
      !(await DepartmentModel.exists({
        _id: departmentId,
        hospitalId,
        isDeleted: false,
      }))
    ) {
      throw new AppError("Department not found", 404);
    }
  }

  /** AP-02: cancel the original and create a linked replacement, preserving the history. */
  async reschedule(actor, id, data) {
    const hospitalId = actor.hospitalId;
    requireHospital(hospitalId, "appointmentService.reschedule");

    const original = await AppointmentModel.findOne({
      _id: id,
      hospitalId,
      isDeleted: false,
    });
    if (!original) throw new AppError("Appointment not found", 404);

    if (!ACTIVE_STATUSES.includes(original.status)) {
      throw new AppError(
        `This appointment is already ${original.status.replace("_", " ")} and cannot be moved`,
        409,
        {
          code: "APPOINTMENT_NOT_ACTIVE",
          details: { status: original.status },
        },
      );
    }

    const doctorId = data.doctorId || original.doctorId;
    await this.#assertDepartment(hospitalId, data.departmentId);
    const tz = await hospitalTimezone(hospitalId);
    const scheduledDate = coerceCalendarDate(data.date, tz);
    if (!scheduledDate) throw new AppError("Enter a valid date", 400);

    const { slot } = await rosterService.assertSlotBookable({
      hospitalId,
      doctorId,
      date: scheduledDate,
      time: data.time,
    });

    const seq = await nextSequence(hospitalId, "appointment");
    const replacement = await AppointmentModel.create({
      hospitalId,
      appointmentNumber: `A${String(seq).padStart(6, "0")}`,
      patientId: original.patientId,
      doctorId,
      departmentId: data.departmentId || original.departmentId,
      scheduledDate,
      scheduledTime: data.time,
      scheduledAt: toInstant(scheduledDate, data.time, tz),
      durationMinutes: slot.durationMinutes,
      visitType: original.visitType,
      reason: original.reason,
      notes: original.notes,
      status: "scheduled",
      bookedBy: actor.id,
      bookedByName: actor.name,
      rescheduledFromId: original._id,
    });

    original.status = "cancelled";
    original.cancelledBy = actor.id;
    original.cancelledByName = actor.name;
    original.cancelledAt = new Date();
    original.cancelReason = data.reason || "Rescheduled";
    original.rescheduledToId = replacement._id;
    await original.save();

    return { original, replacement };
  }

  /** AP-02: cancelling frees the slot, because the slot check ignores it. */
  async cancel(actor, id, reason) {
    const hospitalId = actor.hospitalId;
    requireHospital(hospitalId, "appointmentService.cancel");

    const appointment = await AppointmentModel.findOne({
      _id: id,
      hospitalId,
      isDeleted: false,
    });
    if (!appointment) throw new AppError("Appointment not found", 404);

    this.#assertTransition(appointment.status, "cancelled");

    appointment.status = "cancelled";
    appointment.cancelledBy = actor.id;
    appointment.cancelledByName = actor.name;
    appointment.cancelledAt = new Date();
    appointment.cancelReason = reason || "";
    await appointment.save();

    await this.#settlePatientStatus(appointment.patientId, hospitalId);
    return appointment;
  }

  #assertTransition(from, to) {
    const allowed = APPOINTMENT_TRANSITIONS[from] || [];
    if (!allowed.includes(to)) {
      throw new AppError(
        `An appointment cannot go from ${from.replace("_", " ")} to ${to.replace("_", " ")}`,
        409,
        { code: "INVALID_TRANSITION", details: { from, to, allowed } },
      );
    }
  }

  /** Reset patient status to Scheduled or Registered based on remaining active appointments. */
  async #settlePatientStatus(patientId, hospitalId) {
    const patient = await PatientModel.findOne({ _id: patientId, hospitalId });
    // Admitted/discharged are owned by the IPD flow.
    if (!patient || ["admitted", "discharged"].includes(patient.status)) return;

    const stillActive = await AppointmentModel.countDocuments({
      hospitalId,
      patientId,
      status: { $in: ACTIVE_STATUSES },
      isDeleted: false,
    });

    await patientService.setStatus(
      patientId,
      hospitalId,
      stillActive > 0 ? "scheduled" : "registered",
    );
  }

  /** Flow 1 step 4: mark arrived and allocate a token (not at booking, so no-shows skip no numbers). */
  async markArrived(actor, id) {
    const hospitalId = actor.hospitalId;
    const appointment = await AppointmentModel.findOne({
      _id: id,
      hospitalId,
      isDeleted: false,
    });
    if (!appointment) throw new AppError("Appointment not found", 404);

    this.#assertTransition(appointment.status, "arrived");

    appointment.status = "arrived";
    appointment.arrivedAt = new Date();
    if (!appointment.tokenNumber) {
      const tz = await hospitalTimezone(hospitalId);
      appointment.tokenNumber = await this.#nextToken(hospitalId, todayIn(tz));
    }
    await appointment.save();

    await patientService.setStatus(
      appointment.patientId,
      hospitalId,
      "arrived",
    );
    return appointment;
  }

  /** Flow 1 step 5–6. Called when the doctor opens the consultation. */
  async startConsultation(actor, id, session = null) {
    const hospitalId = actor.hospitalId;
    const query = AppointmentModel.findOne({
      _id: id,
      hospitalId,
      isDeleted: false,
    });
    if (session) query.session(session);
    const appointment = await query;
    if (!appointment) throw new AppError("Appointment not found", 404);

    this.#assertTransition(appointment.status, "in_consultation");

    appointment.status = "in_consultation";
    appointment.consultationStartedAt = new Date();
    await appointment.save({ session });

    await patientService.setStatus(
      appointment.patientId,
      hospitalId,
      "in_consultation",
      session,
    );
    await patientService.recordVisit(
      appointment.patientId,
      hospitalId,
      session,
    );

    return appointment;
  }

  async complete(actor, id, consultationId = null, session = null) {
    const hospitalId = actor.hospitalId;
    const query = AppointmentModel.findOne({
      _id: id,
      hospitalId,
      isDeleted: false,
    });
    if (session) query.session(session);
    const appointment = await query;
    if (!appointment) throw new AppError("Appointment not found", 404);

    this.#assertTransition(appointment.status, "completed");

    appointment.status = "completed";
    appointment.completedAt = new Date();
    if (consultationId) appointment.consultationId = consultationId;
    await appointment.save({ session });

    await this.#settlePatientStatus(appointment.patientId, hospitalId);
    return appointment;
  }

  async markNoShow(actor, id) {
    const hospitalId = actor.hospitalId;
    const appointment = await AppointmentModel.findOne({
      _id: id,
      hospitalId,
      isDeleted: false,
    });
    if (!appointment) throw new AppError("Appointment not found", 404);

    this.#assertTransition(appointment.status, "no_show");

    appointment.status = "no_show";
    await appointment.save();

    await this.#settlePatientStatus(appointment.patientId, hospitalId);
    return appointment;
  }

  async list({
    hospitalId,
    page,
    limit,
    patientId,
    doctorId,
    departmentId,
    status,
    date,
    from,
    to,
    search,
  }) {
    requireHospital(hospitalId, "appointmentService.list");
    const query = { hospitalId, isDeleted: false };

    if (patientId) query.patientId = patientId;
    if (doctorId) query.doctorId = doctorId;
    if (departmentId) query.departmentId = departmentId;
    if (status) query.status = Array.isArray(status) ? { $in: status } : status;

    // Filter on the calendar date string so results do not depend on the server's timezone.
    const tz = await hospitalTimezone(hospitalId);
    if (date) {
      query.scheduledDate = coerceCalendarDate(date, tz);
    } else if (from || to) {
      query.scheduledDate = {};
      if (from) query.scheduledDate.$gte = coerceCalendarDate(from, tz);
      if (to) query.scheduledDate.$lte = coerceCalendarDate(to, tz);
    }

    if (search) {
      // Escaped to prevent ReDoS from user-typed patterns.
      query.appointmentNumber = new RegExp(
        escapeRegex(String(search).trim()),
        "i",
      );
    }

    return await runPagedQuery({
      model: AppointmentModel,
      query,
      page,
      limit,
      sortBy: "scheduledAt",
      sortDir: "asc",
      populate: [
        {
          path: "patientId",
          select:
            "patientId firstName lastName mobile gender dateOfBirth approximateAgeYears approximateAgeMonths allergies allergiesRecorded status isMlc bloodGroup",
        },
        {
          path: "doctorId",
          select: "firstName lastName designation specialization",
        },
        { path: "departmentId", select: "name code" },
      ],
    });
  }

  async getById(id, hospitalId) {
    requireHospital(hospitalId, "appointmentService.getById");
    const appointment = await AppointmentModel.findOne({
      _id: id,
      hospitalId,
      isDeleted: false,
    })
      .populate("patientId")
      .populate("doctorId", "firstName lastName designation specialization")
      .populate("departmentId", "name code");
    if (!appointment) throw new AppError("Appointment not found", 404);
    return appointment;
  }

  /** AP-03: the day's queue, ordered as the waiting room: in consultation, arrived, scheduled, closed. */
  async queue({ hospitalId, doctorId, departmentId, date = null }) {
    requireHospital(hospitalId, "appointmentService.queue");

    const tz = await hospitalTimezone(hospitalId);
    const calendarDate = date ? coerceCalendarDate(date, tz) : todayIn(tz);

    const query = { hospitalId, isDeleted: false, scheduledDate: calendarDate };
    if (doctorId) query.doctorId = doctorId;
    if (departmentId) query.departmentId = departmentId;

    const items = await AppointmentModel.find(query)
      .populate(
        "patientId",
        "patientId firstName lastName mobile gender dateOfBirth approximateAgeYears approximateAgeMonths allergies allergiesRecorded status isMlc bloodGroup",
      )
      .populate("doctorId", "firstName lastName designation")
      .populate("departmentId", "name code")
      .lean({ virtuals: false });

    // Sorted in memory: Mongo sorts null tokenNumber first, which would put not-yet-arrived on top.
    const RANK = {
      in_consultation: 0, // with the doctor now — top of the board
      arrived: 1, // waiting, in token order
      scheduled: 2, // expected later today
      completed: 3,
      no_show: 4,
      cancelled: 5,
    };

    items.sort((a, b) => {
      const rank = (RANK[a.status] ?? 9) - (RANK[b.status] ?? 9);
      if (rank !== 0) return rank;
      if (a.tokenNumber != null && b.tokenNumber != null) {
        return a.tokenNumber - b.tokenNumber;
      }
      if (a.tokenNumber != null) return -1;
      if (b.tokenNumber != null) return 1;
      return String(a.scheduledTime).localeCompare(String(b.scheduledTime));
    });

    const counts = items.reduce(
      (acc, a) => {
        acc[a.status] = (acc[a.status] || 0) + 1;
        return acc;
      },
      {
        scheduled: 0,
        arrived: 0,
        in_consultation: 0,
        completed: 0,
        cancelled: 0,
        no_show: 0,
      },
    );

    return { items, counts, date: calendarDate };
  }

  /** AP-04: a doctor sees their own day, and nobody else's. */
  async mySchedule({ hospitalId, doctorId, date = null }) {
    return await this.queue({ hospitalId, doctorId, date });
  }

  /** Past appointments still marked scheduled, returned for manual review rather than auto-closed. */
  async staleScheduled(hospitalId, before = null) {
    requireHospital(hospitalId, "appointmentService.staleScheduled");
    const tz = await hospitalTimezone(hospitalId);
    const cutoff = before ? coerceCalendarDate(before, tz) : todayIn(tz);
    return await AppointmentModel.find({
      hospitalId,
      isDeleted: false,
      status: "scheduled",
      scheduledDate: { $lt: cutoff },
    })
      .populate("patientId", "patientId firstName lastName mobile")
      .populate("doctorId", "firstName lastName")
      .sort({ scheduledAt: 1 })
      .limit(200);
  }
}

export const appointmentService = new AppointmentService();
