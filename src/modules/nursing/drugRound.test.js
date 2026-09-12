import test from "node:test";
import assert from "node:assert/strict";

import { roundTimesFor, buildDayRound } from "./drugRound.js";

test("od is one morning dose", () => {
  assert.deepEqual(roundTimesFor("od"), ["08:00"]);
  assert.deepEqual(roundTimesFor("once daily"), ["08:00"]);
});

/**
 * The bug this suite exists for.
 *
 * "twice daily" contains "daily". A once-a-day rule placed above the bd rule
 * claims it and generates ONE slot for a drug that must be given twice — the
 * evening dose simply never appears on the round, and nobody is told.
 */
test("twice daily produces two rounds, not one", () => {
  assert.deepEqual(roundTimesFor("bd"), ["08:00", "20:00"]);
  assert.deepEqual(roundTimesFor("twice daily"), ["08:00", "20:00"]);
  assert.equal(roundTimesFor("twice daily").length, 2);
});

test("tds is the ward's three round times, not every eight hours", () => {
  // Every 8 hours from 08:00 would be 08:00, 16:00, 00:00 — two of which no
  // round exists to give.
  assert.deepEqual(roundTimesFor("tds"), ["08:00", "14:00", "22:00"]);
});

test("qds is four rounds", () => {
  assert.equal(roundTimesFor("qds").length, 4);
  assert.equal(roundTimesFor("four times a day").length, 4);
});

/**
 * The positional notation is positional.
 *
 * `1-1-0` and `1-0-1` both give two doses, but at different times. Treating
 * either as "bd" moves a lunchtime drug to bedtime — for a diuretic that is a
 * patient woken all night, for insulin it is a hypo.
 */
test("1-0-1 gives morning and night, 1-1-0 gives morning and afternoon", () => {
  assert.deepEqual(roundTimesFor("1-0-1"), ["08:00", "18:00"]);
  assert.deepEqual(roundTimesFor("1-1-0"), ["08:00", "14:00"]);
  assert.notDeepEqual(roundTimesFor("1-0-1"), roundTimesFor("1-1-0"));
});

test("a zero position produces no dose at that round", () => {
  assert.deepEqual(roundTimesFor("0-0-1"), ["18:00"]);
  assert.equal(roundTimesFor("0-0-1").length, 1);
});

test("1-1-1 is three positional rounds", () => {
  assert.deepEqual(roundTimesFor("1-1-1"), ["08:00", "14:00", "18:00"]);
});

test("the four-position form reaches the night round", () => {
  assert.deepEqual(roundTimesFor("1-1-1-1"), ["08:00", "14:00", "18:00", "22:00"]);
});

test("half doses still schedule a round", () => {
  assert.deepEqual(roundTimesFor("1/2-0-1/2"), ["08:00", "18:00"]);
});

/**
 * A sedative or a statin ordered "hs" is a bedtime drug. Scheduling it at 08:00
 * because it is once-daily gives a sleeping tablet with breakfast.
 */
test("hs is given at night, not on the morning round", () => {
  assert.deepEqual(roundTimesFor("hs"), ["22:00"]);
  assert.deepEqual(roundTimesFor("1 at night"), ["22:00"]);
});

test("q6h is genuinely every six hours", () => {
  assert.deepEqual(roundTimesFor("q6h"), ["00:00", "06:00", "12:00", "18:00"]);
});

test("q8h is three evenly spaced doses", () => {
  assert.equal(roundTimesFor("q8h").length, 3);
});

/**
 * PRN has no schedule and must not be given one.
 *
 * An invented slot for an as-needed analgesic shows as overdue on every round,
 * and a round full of false overdues is a round nobody reads.
 */
test("PRN produces no scheduled slots", () => {
  assert.deepEqual(roundTimesFor("prn"), []);
  assert.deepEqual(roundTimesFor("sos"), []);
  assert.deepEqual(roundTimesFor("as needed"), []);
  assert.deepEqual(roundTimesFor("1 tablet if required"), []);
});

test("stat is not a daily schedule", () => {
  assert.deepEqual(roundTimesFor("stat"), []);
});

test("an unrecognised frequency schedules nothing rather than guessing", () => {
  assert.deepEqual(roundTimesFor("as directed by the consultant"), []);
  assert.deepEqual(roundTimesFor(""), []);
  assert.deepEqual(roundTimesFor(null), []);
});

test("an out-of-range q-hourly is refused rather than looping", () => {
  assert.deepEqual(roundTimesFor("q0h"), []);
  assert.deepEqual(roundTimesFor("q48h"), []);
});

// ---- buildDayRound ---------------------------------------------------------

const prescription = {
  _id: "p1",
  prescriptionNumber: "RX-000001",
  lines: [
    {
      _id: "l1",
      medicineName: "Amoxicillin",
      strength: "500mg",
      dose: "1 cap",
      frequency: "tds",
      route: "oral",
      instructions: "After food",
      status: "pending",
    },
    {
      _id: "l2",
      medicineName: "Paracetamol",
      strength: "500mg",
      dose: "2 tab",
      frequency: "prn",
      route: "oral",
      status: "pending",
    },
    {
      _id: "l3",
      medicineName: "Enalapril",
      strength: "5mg",
      dose: "1 tab",
      frequency: "bd",
      route: "oral",
      status: "pending",
    },
  ],
};

test("the day round has one slot per scheduled dose", () => {
  const slots = buildDayRound({ prescriptions: [prescription], date: "2026-09-15" });
  const scheduled = slots.filter((s) => !s.asNeeded);
  // 3 for tds + 2 for bd.
  assert.equal(scheduled.length, 5);
});

test("as-needed drugs appear once, and last", () => {
  const slots = buildDayRound({ prescriptions: [prescription], date: "2026-09-15" });
  const prn = slots.filter((s) => s.asNeeded);
  assert.equal(prn.length, 1);
  assert.equal(prn[0].drugName, "Paracetamol");
  assert.equal(slots[slots.length - 1].asNeeded, true);
});

test("scheduled slots come out in time order", () => {
  const slots = buildDayRound({ prescriptions: [prescription], date: "2026-09-15" });
  const times = slots.filter((s) => !s.asNeeded).map((s) => s.time);
  assert.deepEqual(times, [...times].sort());
});

/**
 * A cancelled line must vanish from the round entirely.
 *
 * Leaving it visible so the nurse "knows it was stopped" is how a stopped drug
 * gets given — the row is there, it has a tick box, and it is 3am.
 */
test("a cancelled line is not on the round", () => {
  const withCancelled = {
    ...prescription,
    lines: [{ ...prescription.lines[0], status: "cancelled" }, prescription.lines[2]],
  };
  const slots = buildDayRound({ prescriptions: [withCancelled], date: "2026-09-15" });
  assert.equal(
    slots.some((s) => s.drugName === "Amoxicillin"),
    false,
  );
  assert.equal(slots.length, 2);
});

test("every slot carries the identity needed to sign for it", () => {
  const slots = buildDayRound({ prescriptions: [prescription], date: "2026-09-15" });
  for (const slot of slots) {
    assert.ok(slot.prescriptionId);
    assert.ok(slot.prescriptionItemId);
    assert.ok(slot.drugName);
    assert.equal(slot.date, "2026-09-15");
  }
});

test("no prescriptions is an empty round, not an error", () => {
  assert.deepEqual(buildDayRound({ prescriptions: [], date: "2026-09-15" }), []);
  assert.deepEqual(buildDayRound({ date: "2026-09-15" }), []);
});
