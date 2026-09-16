/**
 * Wall-clock time in a hospital's timezone, via Intl. Date/time strings are the source
 * of truth; UTC instants are derived from them for sorting and range queries only.
 */

/** Cached Intl.DateTimeFormat per locale and options; construction is expensive in hot loops. */

const formatters = new Map();
function formatter(locale, options) {
  const key = `${locale}|${JSON.stringify(options)}`;
  let dtf = formatters.get(key);
  if (!dtf) {
    dtf = new Intl.DateTimeFormat(locale, options);
    formatters.set(key, dtf);
  }
  return dtf;
}

/** Minutes that `timeZone` is ahead of UTC at this instant. IST → +330. */
export function offsetMinutesAt(instant, timeZone) {
  try {
    const dtf = formatter("en-US", {
      timeZone,
      hour12: false,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    const parts = dtf.formatToParts(instant).reduce((acc, p) => {
      acc[p.type] = p.value;
      return acc;
    }, {});
    const asIfUtc = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      // Intl reports midnight as "24" in some locales/engines.
      Number(parts.hour) % 24,
      Number(parts.minute),
      Number(parts.second),
    );
    return (asIfUtc - instant.getTime()) / 60000;
  } catch {
    // Unknown zone: fall back to UTC rather than fail.
    return 0;
  }
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isCalendarDate(value) {
  return DATE_RE.test(String(value || ""));
}

export function isWallTime(value) {
  return TIME_RE.test(String(value || ""));
}

/**
 * "2026-09-15" + "10:00" in a zone → the UTC instant.
 * The offset is looked up twice so DST transition days are not an hour out.
 */
export function toInstant(dateStr, timeStr, timeZone = "UTC") {
  const d = DATE_RE.exec(String(dateStr));
  const t = TIME_RE.exec(String(timeStr || "00:00"));
  if (!d || !t) return null;

  const naiveUtc = Date.UTC(
    Number(d[1]),
    Number(d[2]) - 1,
    Number(d[3]),
    Number(t[1]),
    Number(t[2]),
  );

  const firstGuess =
    naiveUtc - offsetMinutesAt(new Date(naiveUtc), timeZone) * 60000;
  const corrected =
    naiveUtc - offsetMinutesAt(new Date(firstGuess), timeZone) * 60000;
  return new Date(corrected);
}

/** The calendar date an instant falls on, in the hospital's zone. */
export function toCalendarDate(instant, timeZone = "UTC") {
  const dtf = formatter("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  // en-CA formats as YYYY-MM-DD.
  return dtf.format(instant);
}

/** The wall-clock time an instant falls at, in the hospital's zone. */
export function toWallTime(instant, timeZone = "UTC") {
  const dtf = formatter("en-GB", {
    timeZone,
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
  });
  return dtf.format(instant).replace("24:", "00:");
}

/** Today's calendar date in the hospital's zone. */
export function todayIn(timeZone = "UTC", now = new Date()) {
  return toCalendarDate(now, timeZone);
}

/**
 * Day of week for a calendar date, 0 = Sunday. Built from date parts via Date.UTC;
 * a parsed local Date can land on the previous day.
 */
export function dayOfWeekFor(dateStr) {
  const d = DATE_RE.exec(String(dateStr));
  if (!d) return null;
  return new Date(
    Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3])),
  ).getUTCDay();
}

/** Minutes since midnight for "HH:mm". */
export function wallTimeToMinutes(timeStr) {
  const t = TIME_RE.exec(String(timeStr || ""));
  if (!t) return null;
  return Number(t[1]) * 60 + Number(t[2]);
}

export function minutesToWallTime(minutes) {
  const m = ((Math.round(minutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** Shift a calendar date by whole days, staying a calendar date. */
export function addDays(dateStr, days) {
  const d = DATE_RE.exec(String(dateStr));
  if (!d) return null;
  const shifted = new Date(
    Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]) + Number(days)),
  );
  return shifted.toISOString().slice(0, 10);
}

/** Coerce client input to a calendar date. Non-date strings are parsed as instants (legacy clients). */
export function coerceCalendarDate(value, timeZone = "UTC") {
  if (isCalendarDate(value)) return String(value);
  const instant = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(instant.getTime())) return null;
  return toCalendarDate(instant, timeZone);
}
