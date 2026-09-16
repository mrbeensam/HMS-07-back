import { RosterModel, RosterExceptionModel } from "./roster.model.js";
import { AppointmentModel } from "../appointment/appointment.model.js";
import { UserModel } from "../user/user.model.js";
import { DepartmentModel } from "../department/department.model.js";
import { HospitalModel } from "../hospital/hospital.model.js";
import { AppError } from "../../utils/AppError.js";
import { buildDaySlots, findSlot } from "./slots.js";
import {
  dayOfWeekFor,
  todayIn,
  toWallTime,
  wallTimeToMinutes,
  toInstant,
  coerceCalendarDate,
} from "../../utils/hospitalTime.js";
import { requireHospital } from "../common/shared-crud/resourceRepositoryHelpers.js";

/** Statuses that still hold a slot. A cancellation frees it (AP-02). */
const HOLDS_SLOT = ["scheduled", "arrived", "in_consultation"];
/** A seen patient used their slot, so it is not free to rebook; a no-show frees it. */
const OCCUPIES_SLOT = [...HOLDS_SLOT, "completed"];

/** Hospital timezone cache; read on every availability call. */
const tzCache = new Map();

export async function hospitalTimezone(hospitalId) {
  const key = String(hospitalId);
  if (tzCache.has(key)) return tzCache.get(key);
  const hospital = await HospitalModel.findById(hospitalId)
    .select("timezone")
    .lean();
  const tz = hospital?.timezone || "Asia/Kolkata";
  tzCache.set(key, tz);
  return tz;
}

/** Called when a hospital's timezone changes, so the cache cannot go stale. */
export function forgetTimezone(hospitalId) {
  tzCache.delete(String(hospitalId));
}

class RosterService {
  async createRow(hospitalId, data) {
    requireHospital(hospitalId, "rosterService.createRow");

    const doctor = await UserModel.findOne({
      _id: data.doctorId,
      hospitalId,
      role: "doctor",
      isDeleted: false,
    });
    if (!doctor) throw new AppError("Doctor not found", 404);
    // Tenant-check: the department is populated on roster reads.
    if (
      data.departmentId &&
      !(await DepartmentModel.exists({
        _id: data.departmentId,
        hospitalId,
        isDeleted: false,
      }))
    ) {
      throw new AppError("Department not found", 404);
    }

    return await RosterModel.create({
      ...data,
      hospitalId,
      departmentId: data.departmentId || doctor.departmentId || null,
    });
  }

  async listRows({ hospitalId, doctorId, dayOfWeek }) {
    requireHospital(hospitalId, "rosterService.listRows");
    const query = { hospitalId, isDeleted: false };
    if (doctorId) query.doctorId = doctorId;
    if (dayOfWeek !== undefined) query.dayOfWeek = dayOfWeek;
    return await RosterModel.find(query)
      .populate("doctorId", "firstName lastName designation specialization")
      .populate("departmentId", "name code")
      .sort({ dayOfWeek: 1, startTime: 1 });
  }

  async updateRow(id, hospitalId, patch) {
    requireHospital(hospitalId, "rosterService.updateRow");
    const row = await RosterModel.findOneAndUpdate(
      { _id: id, hospitalId, isDeleted: false },
      patch,
      { new: true, runValidators: true },
    );
    if (!row) throw new AppError("Roster entry not found", 404);
    return row;
  }

  async removeRow(id, hospitalId) {
    requireHospital(hospitalId, "rosterService.removeRow");
    const row = await RosterModel.findOneAndUpdate(
      { _id: id, hospitalId, isDeleted: false },
      { isDeleted: true, deletedAt: new Date(), isActive: false },
      { new: true },
    );
    if (!row) throw new AppError("Roster entry not found", 404);
    return { message: "Removed from the roster" };
  }

  /**
   * Record leave, a block or an extra clinic. Existing appointments are not cancelled;
   * the affected count is returned for a human to act on.
   */
  async createException(actor, data) {
    const hospitalId = actor.hospitalId;
    requireHospital(hospitalId, "rosterService.createException");

    const doctor = await UserModel.findOne({
      _id: data.doctorId,
      hospitalId,
      role: "doctor",
      isDeleted: false,
    });
    if (!doctor) throw new AppError("Doctor not found", 404);

    const tz = await hospitalTimezone(hospitalId);
    const date = coerceCalendarDate(data.date, tz);
    if (!date) throw new AppError("Enter a valid date", 400);

    const exception = await RosterExceptionModel.create({
      ...data,
      date,
      hospitalId,
      createdBy: actor.id,
    });

    const affected = await AppointmentModel.countDocuments({
      hospitalId,
      doctorId: data.doctorId,
      scheduledDate: date,
      status: { $in: HOLDS_SLOT },
      isDeleted: false,
    });

    return { exception, affectedAppointments: affected };
  }

  async listExceptions({ hospitalId, doctorId, from, to }) {
    requireHospital(hospitalId, "rosterService.listExceptions");
    const tz = await hospitalTimezone(hospitalId);

    const query = { hospitalId, isDeleted: false };
    if (doctorId) query.doctorId = doctorId;
    if (from || to) {
      query.date = {};
      // String comparison is correct for YYYY-MM-DD.
      if (from) query.date.$gte = coerceCalendarDate(from, tz);
      if (to) query.date.$lte = coerceCalendarDate(to, tz);
    }
    return await RosterExceptionModel.find(query)
      .populate("doctorId", "firstName lastName")
      .sort({ date: 1 });
  }

  async removeException(id, hospitalId) {
    requireHospital(hospitalId, "rosterService.removeException");
    const ex = await RosterExceptionModel.findOneAndUpdate(
      { _id: id, hospitalId, isDeleted: false },
      { isDeleted: true, deletedAt: new Date() },
      { new: true },
    );
    if (!ex) throw new AppError("Entry not found", 404);
    return { message: "Removed" };
  }

  /**
   * AP-01: bookable slots for one doctor on one date; the single source of availability.
   * "Today" and "passed" are computed in the hospital's timezone, not the server's.
   */
  async availability({ hospitalId, doctorId, date, now = new Date() }) {
    requireHospital(hospitalId, "rosterService.availability");

    const tz = await hospitalTimezone(hospitalId);
    const calendarDate = coerceCalendarDate(date, tz);
    if (!calendarDate) throw new AppError("Enter a valid date", 400);

    const doctor = await UserModel.findOne({
      _id: doctorId,
      hospitalId,
      role: "doctor",
      isDeleted: false,
    }).select(
      "firstName lastName designation specialization departmentId isActive",
    );
    if (!doctor) throw new AppError("Doctor not found", 404);

    if (!doctor.isActive) {
      return {
        doctor,
        date: calendarDate,
        available: false,
        reason: "This doctor is no longer taking appointments",
        slots: [],
      };
    }

    const dow = dayOfWeekFor(calendarDate);
    const dayStartInstant = toInstant(calendarDate, "00:00", tz);

    const [rosterRows, exceptions, bookings] = await Promise.all([
      RosterModel.find({
        hospitalId,
        doctorId,
        dayOfWeek: dow,
        isDeleted: false,
        isActive: true,
        effectiveFrom: { $lte: dayStartInstant },
        $or: [
          { effectiveTo: null },
          { effectiveTo: { $gte: dayStartInstant } },
        ],
      }).lean(),

      RosterExceptionModel.find({
        hospitalId,
        doctorId,
        date: calendarDate,
        isDeleted: false,
      }).lean(),

      AppointmentModel.find({
        hospitalId,
        doctorId,
        scheduledDate: calendarDate,
        status: { $in: OCCUPIES_SLOT },
        isDeleted: false,
      })
        .select("scheduledTime durationMinutes")
        .lean(),
    ]);

    const result = buildDaySlots({
      date: calendarDate,
      rosterRows,
      exceptions,
      bookings: bookings.map((b) => ({
        startMinutes: wallTimeToMinutes(b.scheduledTime),
      })),
      todayDate: todayIn(tz, now),
      nowMinutes: wallTimeToMinutes(toWallTime(now, tz)) ?? 0,
    });

    return { doctor, date: calendarDate, ...result };
  }

  /** Throw unless this exact slot is bookable now. Re-derived server-side, not trusted from the client. */
  async assertSlotBookable({
    hospitalId,
    doctorId,
    date,
    time,
    now = new Date(),
  }) {
    const day = await this.availability({ hospitalId, doctorId, date, now });

    if (!day.available && day.slots.length === 0) {
      throw new AppError(day.reason || "No clinic on this day", 409, {
        code: "NO_CLINIC",
        details: { date: day.date, reason: day.reason },
      });
    }

    const slot = findSlot(day, time);
    if (!slot) {
      throw new AppError("That time is not on this doctor's roster", 409, {
        code: "SLOT_NOT_ON_ROSTER",
        details: {
          time,
          available: day.slots.filter((s) => s.available).map((s) => s.time),
        },
      });
    }
    if (!slot.available) {
      throw new AppError(
        `That slot is not available — ${slot.unavailableReason}`,
        409,
        {
          code: "SLOT_UNAVAILABLE",
          details: {
            time,
            reason: slot.unavailableReason,
            available: day.slots.filter((s) => s.available).map((s) => s.time),
          },
        },
      );
    }

    return { slot, date: day.date };
  }

  /** Free-slot summary per doctor on a date, in one call. */
  async doctorsWithAvailability({
    hospitalId,
    departmentId,
    date,
    now = new Date(),
  }) {
    requireHospital(hospitalId, "rosterService.doctorsWithAvailability");

    const query = {
      hospitalId,
      role: "doctor",
      isActive: true,
      isDeleted: false,
    };
    if (departmentId) query.departmentId = departmentId;

    const doctors = await UserModel.find(query)
      .select("firstName lastName designation specialization departmentId")
      .sort({ firstName: 1 });

    return await Promise.all(
      doctors.map(async (d) => {
        const day = await this.availability({
          hospitalId,
          doctorId: d._id,
          date,
          now,
        });
        const free = day.slots.filter((s) => s.available);
        return {
          doctor: d,
          available: day.available,
          reason: day.reason,
          freeSlots: free.length,
          nextFreeTime: free[0]?.time || null,
        };
      }),
    );
  }
}

export const rosterService = new RosterService();
export { HOLDS_SLOT };
