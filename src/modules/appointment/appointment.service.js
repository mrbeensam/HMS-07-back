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
 * Everything below works in the HOSPITAL's calendar and clock.
 *
 * `scheduledDate` + `scheduledTime` are what the booking says; `scheduledAt` is
 * derived from them for ordering. Queries filter on the date STRING, so a query
 * for "Tuesday" cannot drift across a timezone boundary — which it did, once,
 * and turned a 10:00 clinic into a 15:30 one.
 */

class AppointmentService {
  /**
   * AP-01: book against a patient, department, doctor and a free slot.
   *
   * The slot check runs server-side against freshly derived availability, not
   * against whatever the client thought was free. Two receptionists clicking
   * the same slot a second apart both saw it green.
   */
  async book(actor, data) {
    const hospitalId = actor.hospitalId;
    requireHospital(hospitalId, "appointmentService.book");

    const patient = await PatientModel.findOne({
      _id: data.patientId,
      hospitalId,
      isDeleted: false,
    });
    // AP-01: "Patient must already be registered." Booking against a name typed
    // into a box is how a visit ends up attached to nobody.
    if (!patient) throw new AppError("Register the patient first", 404, {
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

    // The same patient twice with the same doctor on the same day is a
    // double-booking by mistake far more often than it is intentional.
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

      // Section 7.1: an appointment moves the patient to Scheduled — but only
      // from Registered. Someone currently admitted stays Admitted; a follow-up
      // booked from the ward must not take them off the inpatient list.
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

  /**
   * A walk-in.
   *
   * Registered as an appointment for now, bypassing the slot check — the
   * patient is physically present and the alternative is turning them away
   * because the roster is full. Flagged `walk_in` so the distinction survives
   * into reporting, and marked Arrived immediately because they are.
   */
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

  /**
   * Next queue token for the day. Resets each morning — in the HOSPITAL's
   * morning, not the server's, or a night shift gets yesterday's numbers.
   */
  async #nextToken(hospitalId, calendarDate) {
    return await nextSequence(hospitalId, `token:${calendarDate}`);
  }

  /** Populated on every appointment read; another hospital's id would show its name. */
  async #assertDepartment(hospitalId, departmentId) {
    if (departmentId && !(await DepartmentModel.exists({ _id: departmentId, hospitalId, isDeleted: false }))) {
      throw new AppError("Department not found", 404);
    }
  }

  /**
   * AP-02: reschedule.
   *
   * Cancels the original and creates a linked replacement rather than editing
   * the time in place. An edit would erase the fact that the patient was
   * originally offered Tuesday — which is exactly what someone asks about when
   * a complaint arrives.
   */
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
        { code: "APPOINTMENT_NOT_ACTIVE", details: { status: original.status } },
      );
    }

    const doctorId = data.doctorId || original.doctorId;
    await this.#assertDepartment(hospitalId, data.departmentId);
    const tz = await hospitalTimezone(hospitalId);
    const scheduledDate = coerceCalendarDate(data.date, tz);
    if (!scheduledDate) throw new AppError("Enter a valid date", 400);

    // Re-checked against live availability, so a reschedule cannot land on a
    // slot someone took while the receptionist was on the phone.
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

  /**
   * Put the patient back to a state their remaining appointments justify.
   *
   * Without this, cancelling the only appointment leaves the patient stuck at
   * Scheduled forever, and the front desk sees a status that describes nothing.
   */
  async #settlePatientStatus(patientId, hospitalId) {
    const patient = await PatientModel.findOne({ _id: patientId, hospitalId });
    // Admitted and discharged are owned by the IPD flow; an outpatient
    // cancellation has no business touching them.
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

  /**
   * Flow 1 step 4: mark the patient present and give them a token.
   *
   * The token is allocated here rather than at booking, so a no-show does not
   * burn a number and leave the waiting-room board skipping.
   */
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

    await patientService.setStatus(appointment.patientId, hospitalId, "arrived");
    return appointment;
  }

  /** Flow 1 step 5–6. Called when the doctor opens the consultation. */
  async startConsultation(actor, id, session = null) {
    const hospitalId = actor.hospitalId;
    const query = AppointmentModel.findOne({ _id: id, hospitalId, isDeleted: false });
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
    await patientService.recordVisit(appointment.patientId, hospitalId, session);

    return appointment;
  }

  async complete(actor, id, consultationId = null, session = null) {
    const hospitalId = actor.hospitalId;
    const query = AppointmentModel.findOne({ _id: id, hospitalId, isDeleted: false });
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

    // Filtered on the calendar date STRING. "Show me Tuesday" is a question
    // about the hospital's calendar, and an instant range would answer it
    // differently depending on where the server is.
    const tz = await hospitalTimezone(hospitalId);
    if (date) {
      query.scheduledDate = coerceCalendarDate(date, tz);
    } else if (from || to) {
      query.scheduledDate = {};
      if (from) query.scheduledDate.$gte = coerceCalendarDate(from, tz);
      if (to) query.scheduledDate.$lte = coerceCalendarDate(to, tz);
    }

    if (search) {
      // Escaped like every other search box. This one alone compiled the typed
      // text as a pattern, so "(a+)+$" from the booking screen was a ReDoS.
      query.appointmentNumber = new RegExp(escapeRegex(String(search).trim()), "i");
    }

    return await runPagedQuery({
      model: AppointmentModel,
      query,
      page,
      limit,
      sortBy: "scheduledAt",
      sortDir: "asc",
      populate: [
        { path: "patientId", select: "patientId firstName lastName mobile gender dateOfBirth approximateAgeYears approximateAgeMonths allergies allergiesRecorded status isMlc bloodGroup" },
        { path: "doctorId", select: "firstName lastName designation specialization" },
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

  /**
   * AP-03: today's queue.
   *
   * Ordered to match the waiting room: whoever is with the doctor, then the
   * people waiting in token order, then those expected later, then the closed
   * entries. See the RANK table below for why this is not a database sort.
   */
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

    /**
     * Order the board the way the waiting room is actually arranged.
     *
     * A plain `sort({ tokenNumber: 1 })` puts NULLS FIRST in Mongo, so every
     * patient who has not arrived yet floats above the people physically
     * sitting there waiting — which is the opposite of what the board is for.
     *
     * Sorted here rather than in the query because a day's queue is bounded
     * (a few hundred at most) and the rule is a readable list rather than an
     * aggregation pipeline nobody will want to change later.
     */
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
      { scheduled: 0, arrived: 0, in_consultation: 0, completed: 0, cancelled: 0, no_show: 0 },
    );

    return { items, counts, date: calendarDate };
  }

  /** AP-04: a doctor sees their own day, and nobody else's. */
  async mySchedule({ hospitalId, doctorId, date = null }) {
    return await this.queue({ hospitalId, doctorId, date });
  }

  /**
   * Appointments that never happened and were never closed off.
   *
   * A scheduled appointment whose day has passed is not "scheduled" in any
   * useful sense, and leaving it that way quietly inflates tomorrow's numbers.
   * Returned for review rather than auto-closed — a clerk deciding "they came
   * but we forgot to tick it" is a different outcome from a genuine no-show.
   */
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
