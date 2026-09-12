import test from "node:test";
import assert from "node:assert/strict";
import { dosesPerDay, courseQuantity } from "./prescription.service.js";

/**
 * Getting this wrong means the pharmacy short-supplies a course, or hands out a
 * month of a drug meant for five days. Both happen silently — the label just
 * says a number.
 */

test("the Indian morning-afternoon-night notation parses", () => {
  assert.equal(dosesPerDay("1-0-1"), 2);
  assert.equal(dosesPerDay("1-1-1"), 3);
  assert.equal(dosesPerDay("0-0-1"), 1);
  assert.equal(dosesPerDay("2-2-2"), 6);
  assert.equal(dosesPerDay("1-0-0"), 1);
});

test("half doses in that notation are counted as halves", () => {
  assert.equal(dosesPerDay("1/2-0-1/2"), 1);
  assert.equal(dosesPerDay("1/2-1/2-1/2"), 1.5);
});

test("a four-part notation including bedtime parses", () => {
  assert.equal(dosesPerDay("1-1-1-1"), 4);
});

test("the Latin abbreviations parse", () => {
  assert.equal(dosesPerDay("OD"), 1);
  assert.equal(dosesPerDay("od"), 1);
  assert.equal(dosesPerDay("BD"), 2);
  assert.equal(dosesPerDay("BID"), 2);
  assert.equal(dosesPerDay("TDS"), 3);
  assert.equal(dosesPerDay("TID"), 3);
  assert.equal(dosesPerDay("QDS"), 4);
  assert.equal(dosesPerDay("QID"), 4);
  assert.equal(dosesPerDay("HS"), 1);
});

test("plain English parses", () => {
  assert.equal(dosesPerDay("once a day"), 1);
  assert.equal(dosesPerDay("twice daily"), 2);
  assert.equal(dosesPerDay("three times a day"), 3);
  assert.equal(dosesPerDay("four times a day"), 4);
  assert.equal(dosesPerDay("at night"), 1);
});

/**
 * The ordering trap. Every one of these contains the word "daily", so a
 * once-a-day rule tested first claims all of them — dispensing a half, third or
 * quarter of the course with a label that looks perfectly correct.
 */
test("a multi-dose frequency is not swallowed by the word 'daily'", () => {
  assert.equal(dosesPerDay("twice daily"), 2);
  assert.equal(dosesPerDay("three times daily"), 3);
  assert.equal(dosesPerDay("four times daily"), 4);
  assert.equal(dosesPerDay("once daily"), 1);
  assert.equal(dosesPerDay("daily"), 1);
});

test("interval dosing parses", () => {
  assert.equal(dosesPerDay("q6h"), 4);
  assert.equal(dosesPerDay("q8h"), 3);
  assert.equal(dosesPerDay("q12h"), 2);
  assert.equal(dosesPerDay("q4h"), 6);
});

/**
 * The important negative case. "As needed" has no honest daily figure, and
 * inventing one would print a quantity on a label the prescriber never meant.
 */
test("as-needed dosing returns null rather than a guess", () => {
  assert.equal(dosesPerDay("SOS"), null);
  assert.equal(dosesPerDay("PRN"), null);
  assert.equal(dosesPerDay("as needed"), null);
  assert.equal(dosesPerDay("if required"), null);
});

test("an unrecognised frequency returns null rather than a guess", () => {
  assert.equal(dosesPerDay("whenever"), null);
  assert.equal(dosesPerDay(""), null);
  assert.equal(dosesPerDay(null), null);
  assert.equal(dosesPerDay(undefined), null);
});

test("a course quantity rounds UP, so nobody runs out a dose short", () => {
  assert.equal(courseQuantity({ frequency: "1-0-1", durationDays: 5 }), 10);
  assert.equal(courseQuantity({ frequency: "TDS", durationDays: 7 }), 21);
  assert.equal(courseQuantity({ frequency: "OD", durationDays: 30 }), 30);
  // 1.5/day over 5 days is 7.5 — dispensing 7 leaves the last day short.
  assert.equal(courseQuantity({ frequency: "1/2-1/2-1/2", durationDays: 5 }), 8);
});

test("no quantity is computed when the frequency or duration does not imply one", () => {
  assert.equal(courseQuantity({ frequency: "SOS", durationDays: 5 }), null);
  assert.equal(courseQuantity({ frequency: "OD", durationDays: null }), null);
  assert.equal(courseQuantity({ frequency: "OD", durationDays: 0 }), null);
  assert.equal(courseQuantity({ frequency: "", durationDays: 5 }), null);
});

test("a multi-unit dose multiplies the course", () => {
  // Two tablets, twice a day, five days.
  assert.equal(
    courseQuantity({ frequency: "BD", durationDays: 5, dosesPerAdministration: 2 }),
    20,
  );
});
