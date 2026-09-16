import { toCalendarDate } from "../../utils/hospitalTime.js";
import { daysBetween } from "../inventory/stockRules.js";

/**
 * counts calendar days in the hospital's timezone, not UTC: admission day charged, discharge day not.
 * a transfer day is charged once, to the bed moved into.
 */
export function bedDays({
  movements = [],
  timeZone = "UTC",
  endedAt = null,
  now = new Date(),
}) {
  const sorted = [...movements].sort(
    (a, b) => new Date(a.from) - new Date(b.from),
  );
  const rows = sorted.map((m, i) => {
    const isLast = i === sorted.length - 1;
    const end = m.to
      ? new Date(m.to)
      : isLast
        ? new Date(endedAt ?? now)
        : new Date(sorted[i + 1].from);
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
