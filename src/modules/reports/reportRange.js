import { toInstant, todayIn, addDays } from "../../utils/hospitalTime.js";
import { daysBetween } from "../inventory/stockRules.js";
import { AppError } from "../../utils/AppError.js";

/**
 * Report ranges, statistics and CSV.
 *
 * ---------------------------------------------------------------------------
 * A range is calendar days in the hospital's calendar
 * ---------------------------------------------------------------------------
 * "Admissions from 1 to 30 September" means from midnight on the 1st to the end
 * of the 30th in Bengaluru — not in UTC, where the report would silently drop
 * admissions after 18:30 on the 30th and include the evening of 31 August.
 */

export const MAX_RANGE_DAYS = 366;

export function parseRange({ from, to, timeZone = "UTC", now = new Date(), defaultDays = 30 }) {
  const today = todayIn(timeZone, now);
  const toDate = to || today;
  const fromDate = from || addDays(toDate, -(defaultDays - 1));

  const span = daysBetween(fromDate, toDate);
  if (span < 0) {
    throw new AppError("The start date is after the end date.", 400, { code: "INVALID_RANGE" });
  }
  if (span + 1 > MAX_RANGE_DAYS) {
    throw new AppError(`A report covers at most ${MAX_RANGE_DAYS} days.`, 400, { code: "RANGE_TOO_LONG" });
  }

  return {
    fromDate,
    toDate,
    days: span + 1,
    fromInstant: toInstant(fromDate, "00:00", timeZone),
    // Exclusive: midnight at the start of the day AFTER the last day.
    toInstantExclusive: toInstant(addDays(toDate, 1), "00:00", timeZone),
  };
}

/** Every calendar date in the range, for day-by-day series with no gaps. */
export function dayKeys(fromDate, toDate) {
  const out = [];
  for (let d = fromDate; d <= toDate; d = addDays(d, 1)) out.push(d);
  return out;
}

export function median(values) {
  return percentile(values, 50);
}

/** Nearest-rank percentile. Null for no values — not zero, which would read as instant. */
export function percentile(values, p) {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1];
}

export const pct = (part, whole) => (whole ? Math.round((part / whole) * 1000) / 10 : null);

/**
 * CSV, safe to open in a spreadsheet.
 *
 * A cell beginning with =, +, - or @ is executed as a formula by Excel. A
 * department or supplier name typed as "=HYPERLINK(...)" would otherwise run on
 * the administrator's machine when they open the export. Such cells are
 * prefixed with an apostrophe, which spreadsheets read as "this is text".
 *
 * The full-width forms are included because some spreadsheet imports normalise
 * them to their ASCII equivalents before evaluating. A real number is left
 * alone: -3 is a value, not a formula, and "'-3" would stop the column summing.
 */
const FORMULA_START = /^[=+\-@\t\r＝＋－＠]/;

export function toCsv(rows, columns) {
  const escape = (value) => {
    if (value === null || value === undefined) return "";
    let s = String(value);
    if (typeof value !== "number" && FORMULA_START.test(s)) s = `'${s}`;
    if (/[",\n\r]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  const header = columns.map((c) => escape(c.label)).join(",");
  const body = rows.map((r) => columns.map((c) => escape(typeof c.value === "function" ? c.value(r) : r[c.key])).join(","));
  return [header, ...body].join("\r\n");
}
