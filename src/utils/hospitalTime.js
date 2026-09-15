/**
 * Wall-clock time in a hospital's own timezone.
 *
 * ---------------------------------------------------------------------------
 * Why this exists
 * ---------------------------------------------------------------------------
 * A clinic at "10:00 on Tuesday" is a wall-clock fact about a building, not an
 * instant. Treating it as an instant breaks the moment the server and the
 * hospital are in different zones — which is the normal case, because cloud
 * hosts run UTC and hospitals do not.
 *
 * Concretely, before this module existed: a receptionist in Bengaluru booked
 * 10:00, the UTC server stored 2026-09-15T10:00Z, and the ward screen showed
 * the patient at 3:30 pm. Nothing errored. The appointment was simply at the
 * wrong time, for everyone, forever.
 *
 * ---------------------------------------------------------------------------
 * The rule
 * ---------------------------------------------------------------------------
 * The wall-clock DATE and TIME are the source of truth and are stored as
 * strings — "2026-09-15" and "10:00". The UTC instant is DERIVED from them and
 * stored alongside, for sorting and range queries only.
 *
 * That ordering matters. Deriving the strings from an instant would mean a
 * hospital changing its configured timezone silently reinterpreting every
 * appointment already in the book. Deriving the instant from the strings means
 * the booking says what it always said.
 *
 * Uses `Intl`, which ships with Node and carries the full IANA database. No
 * dependency, and no hand-maintained DST table to go stale.
 */

/**
 * One formatter per zone and shape, reused.
 *
 * Building an Intl.DateTimeFormat loads locale and zone data and costs tens of
 * microseconds; formatting with an existing one costs almost nothing. A
 * 365-day report converts every record in the range to a calendar date, so
 * constructing one per call was most of what the report spent its time on.
 */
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
    // An unknown zone must not take a hospital offline. UTC is wrong but
    // consistent, and the misconfiguration is visible rather than silent.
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
 * "2026-09-15" + "10:00" in a zone → the UTC instant it refers to.
 *
 * The second offset lookup is not paranoia. Around a DST transition the offset
 * at the guessed instant differs from the offset at the real one, and using the
 * first would put the appointment an hour out on exactly the two days a year
 * when staff are least able to explain why.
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

  const firstGuess = naiveUtc - offsetMinutesAt(new Date(naiveUtc), timeZone) * 60000;
  const corrected = naiveUtc - offsetMinutesAt(new Date(firstGuess), timeZone) * 60000;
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
  // en-CA formats as YYYY-MM-DD, which is the shape wanted anyway.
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
 * Day of week for a calendar date. 0 = Sunday, matching the roster.
 *
 * Computed from the date PARTS via Date.UTC, never from a parsed local Date —
 * `new Date("2026-09-15")` is UTC midnight, which in any western zone is the
 * previous day, and the roster would then be looked up for the wrong weekday.
 */
export function dayOfWeekFor(dateStr) {
  const d = DATE_RE.exec(String(dateStr));
  if (!d) return null;
  return new Date(Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]))).getUTCDay();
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

/**
 * Normalises whatever a client sent into a calendar date in the hospital's zone.
 *
 * Accepts "2026-09-15" as-is. Anything else is treated as an instant and
 * converted — which is the lenient path for older clients, not the intended one.
 */
export function coerceCalendarDate(value, timeZone = "UTC") {
  if (isCalendarDate(value)) return String(value);
  const instant = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(instant.getTime())) return null;
  return toCalendarDate(instant, timeZone);
}
