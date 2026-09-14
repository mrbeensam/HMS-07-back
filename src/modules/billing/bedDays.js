import { toCalendarDate } from "../../utils/hospitalTime.js";
import { daysBetween } from "../inventory/stockRules.js";

/**
 * Room and bed charges from an admission's bed movements.
 *
 * ---------------------------------------------------------------------------
 * The rule, stated once
 * ---------------------------------------------------------------------------
 *  - A bed is charged for each CALENDAR DAY in the hospital's own timezone,
 *    from the day the patient moved in up to, but not including, the day they
 *    moved out.
 *  - So the day of admission is charged and the day of discharge is not.
 *  - A transfer day is charged once, to the bed the patient moved into — never
 *    to both beds.
 *  - A stay shorter than a calendar day is charged one day, on the bed the
 *    patient left from.
 *
 * ---------------------------------------------------------------------------
 * Why the hospital's calendar
 * ---------------------------------------------------------------------------
 * A patient admitted at 01:00 in Bengaluru on the 13th was admitted at 19:30
 * UTC on the 12th. Counting days from UTC dates charges them for the 12th — a
 * day they were at home. The same trap moved appointments by a day in phase 2;
 * it is not repeated here.
 */
export function bedDays({ movements = [], timeZone = "UTC", endedAt = null, now = new Date() }) {
  const sorted = [...movements].sort((a, b) => new Date(a.from) - new Date(b.from));
  const rows = sorted.map((m, i) => {
    const isLast = i === sorted.length - 1;
    const end = m.to ? new Date(m.to) : isLast ? new Date(endedAt ?? now) : new Date(sorted[i + 1].from);
    const fromDate = toCalendarDate(new Date(m.from), timeZone);
    const toDate = toCalendarDate(end, timeZone);
    return {
      movementId: String(m._id ?? m.id ?? i),
      bedId: m.bedId ? String(m.bedId) : null,
      bedNumber: m.bedNumber || "",
      wardName: m.wardName || "",
      roomNumber: m.roomNumber || "",
      fromDate,
      toDate,
      days: Math.max(0, daysBetween(fromDate, toDate)),
    };
  });

  const total = rows.reduce((n, r) => n + r.days, 0);
  if (rows.length && total === 0) {
    // Same-day stay: one day, on the bed they were discharged from.
    rows[rows.length - 1].days = 1;
  }
  return { rows, totalDays: Math.max(total, rows.length ? 1 : 0) };
}
