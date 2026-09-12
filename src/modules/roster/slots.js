/**
 * Slot arithmetic.
 *
 * Pure, and kept out of the service on purpose: "which slots exist on Tuesday
 * for a doctor who is on leave until noon and already has three bookings" is
 * the kind of question that is miserable to debug against a database and
 * trivial to test as a function.
 *
 * Everything here works in WALL-CLOCK terms — a calendar date "2026-09-15" and
 * times "HH:mm" — never in instants. A roster row says "10:00 on Tuesdays",
 * which is a fact about a building, and converting it to an instant anywhere
 * other than at the very edge of the system is how a 10:00 clinic becomes a
 * 15:30 one on a UTC server. See `utils/hospitalTime.js`.
 */

import { wallTimeToMinutes, minutesToWallTime, dayOfWeekFor } from "../../utils/hospitalTime.js";

export const toMinutes = wallTimeToMinutes;
export const toHHMM = minutesToWallTime;
export { dayOfWeekFor };

/**
 * Expand one session into its slots.
 *
 * The last slot must END by `endTime`, so a 10:00–11:00 session at 15 minutes
 * yields four slots and not five. Running a slot past the close of clinic is
 * how a doctor ends up with a patient booked after they have left.
 */
export function expandSession({ startTime, endTime, slotMinutes = 15, slotCapacity = 1 }) {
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
 * Every slot a doctor has on one date, with why each is unavailable.
 *
 * Unavailable slots are RETURNED, not filtered out. The reason is the same one
 * behind showing occupied beds: "11:15 is taken" lets reception offer 11:30,
 * whereas a list with 11:15 quietly missing makes them wonder whether the
 * system is working. It also means a patient asking "can I have 11:15?" gets an
 * answer rather than a blank look.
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

  // A whole-day leave removes the day outright. Stated once here rather than
  // checked per slot, so the answer to "why is there nothing on Thursday" is a
  // single reason rather than forty identical ones.
  const wholeDayLeave = exceptions.find(
    (e) => e.type === "leave" && !e.startTime && !e.endTime,
  );
  if (wholeDayLeave) {
    return { available: false, reason: wholeDayLeave.reason || "On leave", slots: [] };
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
    // An `extra` exception adds a session on a day the roster does not cover —
    // a Saturday clinic, a catch-up list after leave.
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
    .filter((e) => (e.type === "blocked" || e.type === "leave") && e.startTime && e.endTime)
    .map((e) => ({
      start: toMinutes(e.startTime),
      end: toMinutes(e.endTime),
      reason: e.reason || (e.type === "leave" ? "On leave" : "Not available"),
    }))
    .filter((b) => b.start !== null && b.end !== null);

  // Bookings are counted per slot start. Capacity is a property of the slot, so
  // a token clinic with capacity 4 shows "2 of 4 taken" rather than "taken".
  const bookedByMinute = new Map();
  for (const b of bookings) {
    bookedByMinute.set(b.startMinutes, (bookedByMinute.get(b.startMinutes) || 0) + 1);
  }

  const seen = new Set();
  const slots = [];

  for (const session of sessions) {
    for (const slot of expandSession(session)) {
      // Overlapping roster rows (a doctor listed in two clinics) must not
      // produce the same time twice.
      if (seen.has(slot.minutes)) continue;
      seen.add(slot.minutes);

      const slotEnd = slot.minutes + slot.durationMinutes;
      const block = partialBlocks.find((b) => overlaps(slot.minutes, slotEnd, b.start, b.end));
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

/**
 * Is this exact time bookable?
 *
 * The check the booking path runs. Deliberately re-derived from the same
 * function that produced the list rather than trusting what the client sends
 * back, because the list the client is looking at may be a minute old and
 * somebody else may have taken the slot in between.
 */
export function findSlot(daySlots, hhmm) {
  const minutes = toMinutes(hhmm);
  if (minutes === null) return null;
  return daySlots.slots.find((s) => s.startMinutes === minutes) || null;
}
