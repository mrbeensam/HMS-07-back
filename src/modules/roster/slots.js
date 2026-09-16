/**
 * Pure slot arithmetic in wall-clock terms ("YYYY-MM-DD", "HH:mm"), never instants.
 * See `utils/hospitalTime.js`.
 */

import {
  wallTimeToMinutes,
  minutesToWallTime,
  dayOfWeekFor,
} from "../../utils/hospitalTime.js";

export const toMinutes = wallTimeToMinutes;
export const toHHMM = minutesToWallTime;
export { dayOfWeekFor };

/** Expand one session into slots. The last slot must end by `endTime`. */
export function expandSession({
  startTime,
  endTime,
  slotMinutes = 15,
  slotCapacity = 1,
}) {
  const start = toMinutes(startTime);
  const end = toMinutes(endTime);
  if (start === null || end === null || end <= start) return [];
  if (!Number.isFinite(slotMinutes) || slotMinutes < 5) return [];

  const slots = [];
  for (let t = start; t + slotMinutes <= end; t += slotMinutes) {
    slots.push({
      time: toHHMM(t),
      endTime: toHHMM(t + slotMinutes),
      minutes: t,
      durationMinutes: slotMinutes,
      capacity: slotCapacity,
    });
  }
  return slots;
}

/** Do two [start,end) minute ranges overlap? */
export function overlaps(aStart, aEnd, bStart, bEnd) {
  return aStart < bEnd && bStart < aEnd;
}

/**
 * Every slot a doctor has on one date. Unavailable slots are returned with a reason.
 *
 * @param date        calendar date, "YYYY-MM-DD" in the hospital's zone
 * @param rosterRows  roster rows for this doctor on this weekday
 * @param exceptions  exception rows for this doctor on this date
 * @param bookings    existing appointments — `{ startMinutes }`
 * @param todayDate   today's calendar date in the hospital's zone
 * @param nowMinutes  minutes since midnight, hospital-local
 */
export function buildDaySlots({
  date,
  rosterRows = [],
  exceptions = [],
  bookings = [],
  todayDate = null,
  nowMinutes = 0,
}) {
  const isToday = todayDate !== null && date === todayDate;

  // Whole-day leave returns one reason for the day, not one per slot.
  const wholeDayLeave = exceptions.find(
    (e) => e.type === "leave" && !e.startTime && !e.endTime,
  );
  if (wholeDayLeave) {
    return {
      available: false,
      reason: wholeDayLeave.reason || "On leave",
      slots: [],
    };
  }

  const sessions = [
    ...rosterRows.map((r) => ({
      startTime: r.startTime,
      endTime: r.endTime,
      slotMinutes: r.slotMinutes,
      slotCapacity: r.slotCapacity,
      location: r.location || "",
      source: "roster",
    })),
    // `extra` exceptions add sessions outside the roster.
    ...exceptions
      .filter((e) => e.type === "extra" && e.startTime && e.endTime)
      .map((e) => ({
        startTime: e.startTime,
        endTime: e.endTime,
        slotMinutes: e.slotMinutes || 15,
        slotCapacity: e.slotCapacity || 1,
        location: "",
        source: "extra",
      })),
  ];

  if (sessions.length === 0) {
    return { available: false, reason: "No clinic on this day", slots: [] };
  }

  const partialBlocks = exceptions
    .filter(
      (e) =>
        (e.type === "blocked" || e.type === "leave") &&
        e.startTime &&
        e.endTime,
    )
    .map((e) => ({
      start: toMinutes(e.startTime),
      end: toMinutes(e.endTime),
      reason: e.reason || (e.type === "leave" ? "On leave" : "Not available"),
    }))
    .filter((b) => b.start !== null && b.end !== null);

  // Bookings counted per slot start, compared against slot capacity.
  const bookedByMinute = new Map();
  for (const b of bookings) {
    bookedByMinute.set(
      b.startMinutes,
      (bookedByMinute.get(b.startMinutes) || 0) + 1,
    );
  }

  const seen = new Set();
  const slots = [];

  for (const session of sessions) {
    for (const slot of expandSession(session)) {
      // Overlapping roster rows must not produce the same time twice.
      if (seen.has(slot.minutes)) continue;
      seen.add(slot.minutes);

      const slotEnd = slot.minutes + slot.durationMinutes;
      const block = partialBlocks.find((b) =>
        overlaps(slot.minutes, slotEnd, b.start, b.end),
      );
      const taken = bookedByMinute.get(slot.minutes) || 0;
      const inThePast = isToday && slotEnd <= nowMinutes;

      let unavailableReason = null;
      if (inThePast) unavailableReason = "Already passed";
      else if (block) unavailableReason = block.reason;
      else if (taken >= slot.capacity) unavailableReason = "Fully booked";

      slots.push({
        time: slot.time,
        endTime: slot.endTime,
        startMinutes: slot.minutes,
        durationMinutes: slot.durationMinutes,
        capacity: slot.capacity,
        booked: taken,
        remaining: Math.max(0, slot.capacity - taken),
        location: session.location,
        isExtra: session.source === "extra",
        available: unavailableReason === null,
        unavailableReason,
      });
    }
  }

  slots.sort((a, b) => a.startMinutes - b.startMinutes);

  const anyFree = slots.some((s) => s.available);
  return { available: anyFree, reason: anyFree ? null : "Fully booked", slots };
}

/** Find the slot at an exact time. Booking re-derives slots server-side; the client list may be stale. */
export function findSlot(daySlots, hhmm) {
  const minutes = toMinutes(hhmm);
  if (minutes === null) return null;
  return daySlots.slots.find((s) => s.startMinutes === minutes) || null;
}
