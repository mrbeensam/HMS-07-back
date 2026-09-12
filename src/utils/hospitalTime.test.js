import test from "node:test";
import assert from "node:assert/strict";
import {
  toInstant,
  toCalendarDate,
  toWallTime,
  dayOfWeekFor,
  offsetMinutesAt,
  addDays,
  wallTimeToMinutes,
  minutesToWallTime,
  coerceCalendarDate,
  isCalendarDate,
  isWallTime,
} from "./hospitalTime.js";

const IST = "Asia/Kolkata";
const NY = "America/New_York";

test("offsets are read from the IANA database, not assumed", () => {
  assert.equal(offsetMinutesAt(new Date("2026-09-15T00:00:00Z"), IST), 330);
  assert.equal(offsetMinutesAt(new Date("2026-01-15T00:00:00Z"), IST), 330);
  // New York observes DST; India does not.
  assert.equal(offsetMinutesAt(new Date("2026-07-15T12:00:00Z"), NY), -240);
  assert.equal(offsetMinutesAt(new Date("2026-01-15T12:00:00Z"), NY), -300);
});

/**
 * The bug this module exists for.
 *
 * A receptionist in Bengaluru books 10:00. Before the fix the UTC server stored
 * 10:00Z and the ward saw 3:30 pm.
 */
test("10:00 in an IST hospital is 04:30 UTC, not 10:00 UTC", () => {
  const instant = toInstant("2026-09-15", "10:00", IST);
  assert.equal(instant.toISOString(), "2026-09-15T04:30:00.000Z");
  // And it reads back as 10:00 for the people in the building.
  assert.equal(toWallTime(instant, IST), "10:00");
  assert.equal(toCalendarDate(instant, IST), "2026-09-15");
});

test("a wall-clock time round-trips through the instant unchanged", () => {
  for (const tz of [IST, NY, "UTC", "Europe/London", "Australia/Sydney"]) {
    for (const time of ["00:00", "09:30", "13:45", "23:59"]) {
      const instant = toInstant("2026-06-15", time, tz);
      assert.equal(toWallTime(instant, tz), time, `${tz} ${time}`);
      assert.equal(toCalendarDate(instant, tz), "2026-06-15", `${tz} ${time}`);
    }
  }
});

/**
 * An early appointment in a positive-offset zone falls on the PREVIOUS UTC day.
 * Storing only the instant and re-deriving the date from it in UTC is how a
 * Tuesday clinic ends up on the Monday list.
 */
test("an early IST appointment lands on the previous UTC day and still reads as Tuesday", () => {
  const instant = toInstant("2026-09-15", "04:00", IST);
  assert.equal(instant.toISOString(), "2026-09-14T22:30:00.000Z");
  assert.equal(toCalendarDate(instant, IST), "2026-09-15");
  assert.equal(toCalendarDate(instant, "UTC"), "2026-09-14");
});

/** The mirror case, which bites every western deployment. */
test("a late New York appointment lands on the next UTC day", () => {
  const instant = toInstant("2026-09-15", "21:00", NY);
  assert.equal(toCalendarDate(instant, "UTC"), "2026-09-16");
  assert.equal(toCalendarDate(instant, NY), "2026-09-15");
  assert.equal(toWallTime(instant, NY), "21:00");
});

test("the weekday comes from the date parts, never from a UTC-parsed Date", () => {
  // `new Date("2026-09-15")` is UTC midnight, which is Monday evening in New
  // York — the roster would be looked up for the wrong day.
  assert.equal(dayOfWeekFor("2026-09-15"), 2); // Tuesday
  assert.equal(dayOfWeekFor("2026-09-13"), 0); // Sunday
  assert.equal(dayOfWeekFor("2026-09-19"), 6); // Saturday
  assert.equal(dayOfWeekFor("garbage"), null);
});

test("a DST spring-forward morning still resolves to the right wall time", () => {
  // New York springs forward on 8 March 2026 at 02:00.
  const before = toInstant("2026-03-08", "01:30", NY);
  const after = toInstant("2026-03-08", "03:30", NY);
  assert.equal(toWallTime(before, NY), "01:30");
  assert.equal(toWallTime(after, NY), "03:30");
  assert.equal(toCalendarDate(after, NY), "2026-03-08");
});

test("a DST autumn-back afternoon is unambiguous", () => {
  const instant = toInstant("2026-11-01", "14:00", NY);
  assert.equal(toWallTime(instant, NY), "14:00");
  assert.equal(toCalendarDate(instant, NY), "2026-11-01");
});

test("malformed input yields null rather than an Invalid Date", () => {
  assert.equal(toInstant("not-a-date", "10:00", IST), null);
  assert.equal(toInstant("2026-09-15", "25:00", IST), null);
  assert.equal(toInstant("2026-09-15", "nonsense", IST), null);
  assert.equal(wallTimeToMinutes("24:00"), null);
  assert.equal(wallTimeToMinutes(""), null);
});

test("an unknown timezone degrades to UTC rather than taking the hospital offline", () => {
  const instant = toInstant("2026-09-15", "10:00", "Mars/Olympus_Mons");
  assert.equal(instant.toISOString(), "2026-09-15T10:00:00.000Z");
});

test("date arithmetic stays on calendar dates", () => {
  assert.equal(addDays("2026-09-15", 1), "2026-09-16");
  assert.equal(addDays("2026-09-30", 1), "2026-10-01");
  assert.equal(addDays("2026-01-01", -1), "2025-12-31", "crossing a year boundary");
  assert.equal(addDays("2026-03-01", -1), "2026-02-28", "2026 is not a leap year");
  assert.equal(addDays("2028-03-01", -1), "2028-02-29", "2028 is");
  assert.equal(addDays("bad", 1), null);
});

test("minute conversion round-trips", () => {
  assert.equal(wallTimeToMinutes("10:00"), 600);
  assert.equal(wallTimeToMinutes("00:00"), 0);
  assert.equal(wallTimeToMinutes("23:59"), 1439);
  assert.equal(minutesToWallTime(600), "10:00");
  assert.equal(minutesToWallTime(0), "00:00");
  assert.equal(minutesToWallTime(1439), "23:59");
});

test("coercion accepts a calendar date untouched and converts an instant", () => {
  assert.equal(coerceCalendarDate("2026-09-15", IST), "2026-09-15");
  // An instant at 22:30 UTC is already the 15th in India.
  assert.equal(coerceCalendarDate(new Date("2026-09-14T22:30:00Z"), IST), "2026-09-15");
  assert.equal(coerceCalendarDate("rubbish", IST), null);
});

test("shape guards", () => {
  assert.equal(isCalendarDate("2026-09-15"), true);
  assert.equal(isCalendarDate("2026-9-5"), false);
  assert.equal(isCalendarDate(""), false);
  assert.equal(isWallTime("09:30"), true);
  assert.equal(isWallTime("9:30"), false);
  assert.equal(isWallTime("24:00"), false);
});
