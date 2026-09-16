import { toPatientBannerDto } from "../patient/patient.dto.js";

function doctorSummary(d) {
  if (!d || typeof d !== "object" || !d.firstName) return null;
  return {
    id: String(d._id),
    fullName: `${d.firstName} ${d.lastName || ""}`.trim(),
    designation: d.designation || "",
    specialization: d.specialization || "",
  };
}

function departmentSummary(d) {
  if (!d || typeof d !== "object" || !d.name) return null;
  return { id: String(d._id), name: d.name, code: d.code };
}

export function toAppointmentDto(a) {
  const patient = a.patientId;
  const populated = patient && typeof patient === "object" && patient.patientId;

  return {
    id: String(a._id),
    appointmentNumber: a.appointmentNumber,
    // The banner shape, so every screen showing an appointment can render the
    // identity band — including the allergy strip — without a second request.
    patient: populated ? toPatientBannerDto(patient) : { id: String(patient) },
    doctor: doctorSummary(a.doctorId) ?? { id: String(a.doctorId) },
    department: departmentSummary(a.departmentId),
    // The wall-clock pair is what a screen should show. `scheduledAt` is the
    // derived instant, sent only for clients that need to sort or diff.
    scheduledDate: a.scheduledDate,
    scheduledTime: a.scheduledTime,
    scheduledAt: a.scheduledAt,
    durationMinutes: a.durationMinutes,
    status: a.status,
    visitType: a.visitType,
    reason: a.reason || "",
    notes: a.notes || "",
    tokenNumber: a.tokenNumber,
    arrivedAt: a.arrivedAt || null,
    consultationStartedAt: a.consultationStartedAt || null,
    completedAt: a.completedAt || null,
    /** Minutes the patient has been waiting. Null until they arrive. */
    waitingMinutes:
      a.arrivedAt && !a.consultationStartedAt
        ? Math.max(
            0,
            Math.round((Date.now() - new Date(a.arrivedAt).getTime()) / 60000),
          )
        : null,
    bookedByName: a.bookedByName || "",
    cancelledByName: a.cancelledByName || "",
    cancelReason: a.cancelReason || "",
    rescheduledFromId: a.rescheduledFromId ? String(a.rescheduledFromId) : null,
    rescheduledToId: a.rescheduledToId ? String(a.rescheduledToId) : null,
    consultationId: a.consultationId ? String(a.consultationId) : null,
    createdAt: a.createdAt,
  };
}

export function toAppointmentListDto(list) {
  return list.map(toAppointmentDto);
}

export function toSlotDto(s) {
  return {
    time: s.time,
    endTime: s.endTime,
    durationMinutes: s.durationMinutes,
    capacity: s.capacity,
    booked: s.booked,
    remaining: s.remaining,
    location: s.location || "",
    isExtra: Boolean(s.isExtra),
    available: s.available,
    // Present on every unavailable slot. "11:15 is taken" lets the desk offer
    // 11:30; a slot silently missing from the list makes them wonder whether
    // the system is working.
    unavailableReason: s.unavailableReason,
  };
}

export function toAvailabilityDto(result) {
  return {
    doctor: doctorSummary(result.doctor),
    date: result.date,
    available: result.available,
    reason: result.reason,
    slots: (result.slots || []).map(toSlotDto),
    freeCount: (result.slots || []).filter((s) => s.available).length,
  };
}

export function toRosterRowDto(r) {
  const DAYS = [
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
  ];
  return {
    id: String(r._id),
    doctor: doctorSummary(r.doctorId) ?? { id: String(r.doctorId) },
    department: departmentSummary(r.departmentId),
    dayOfWeek: r.dayOfWeek,
    dayName: DAYS[r.dayOfWeek],
    startTime: r.startTime,
    endTime: r.endTime,
    slotMinutes: r.slotMinutes,
    slotCapacity: r.slotCapacity,
    location: r.location || "",
    effectiveFrom: r.effectiveFrom,
    effectiveTo: r.effectiveTo || null,
    isActive: Boolean(r.isActive),
  };
}

export function toRosterRowListDto(list) {
  return list.map(toRosterRowDto);
}

export function toRosterExceptionDto(e) {
  return {
    id: String(e._id),
    doctor: doctorSummary(e.doctorId) ?? { id: String(e.doctorId) },
    date: e.date,
    type: e.type,
    startTime: e.startTime || "",
    endTime: e.endTime || "",
    reason: e.reason || "",
    isWholeDay: !e.startTime && !e.endTime,
  };
}

export function toRosterExceptionListDto(list) {
  return list.map(toRosterExceptionDto);
}

export function toDoctorAvailabilityDto(entry) {
  return {
    doctor: doctorSummary(entry.doctor),
    available: entry.available,
    reason: entry.reason,
    freeSlots: entry.freeSlots,
    nextFreeTime: entry.nextFreeTime,
  };
}
