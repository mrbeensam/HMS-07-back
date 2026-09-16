import test from "node:test";
import assert from "node:assert/strict";
import { bedDays } from "./bedDays.js";

const IST = "Asia/Kolkata";
// Instants written in IST for readability.
const ist = (s) => new Date(`${s}+05:30`);

test("admission day is charged, discharge day is not", () => {
  const r = bedDays({
    timeZone: IST,
    movements: [
      {
        _id: "m1",
        bedNumber: "A1",
        from: ist("2026-09-12T10:00:00"),
        to: ist("2026-09-15T11:00:00"),
      },
    ],
  });
  assert.equal(r.rows[0].days, 3);
  assert.equal(r.totalDays, 3);
});

test("a same-day stay is one day", () => {
  const r = bedDays({
    timeZone: IST,
    movements: [
      {
        _id: "m1",
        bedNumber: "A1",
        from: ist("2026-09-12T09:00:00"),
        to: ist("2026-09-12T18:00:00"),
      },
    ],
  });
  assert.equal(r.rows[0].days, 1);
  assert.equal(r.totalDays, 1);
});

/** A transfer day is charged once, to the bed moved into. */
test("a transfer day is charged to the new bed, never to both", () => {
  const r = bedDays({
    timeZone: IST,
    movements: [
      {
        _id: "ward",
        bedNumber: "A1",
        from: ist("2026-09-12T10:00:00"),
        to: ist("2026-09-14T15:00:00"),
      },
      {
        _id: "icu",
        bedNumber: "I1",
        from: ist("2026-09-14T15:00:00"),
        to: ist("2026-09-17T09:00:00"),
      },
    ],
  });
  assert.deepEqual(
    r.rows.map((x) => [x.bedNumber, x.days]),
    [
      ["A1", 2],
      ["I1", 3],
    ],
  );
  assert.equal(r.totalDays, 5);
});

test("a move on the day of admission charges that day to the second bed only", () => {
  const r = bedDays({
    timeZone: IST,
    movements: [
      {
        _id: "a",
        bedNumber: "A1",
        from: ist("2026-09-12T10:00:00"),
        to: ist("2026-09-12T15:00:00"),
      },
      {
        _id: "b",
        bedNumber: "B2",
        from: ist("2026-09-12T15:00:00"),
        to: ist("2026-09-15T09:00:00"),
      },
    ],
  });
  assert.deepEqual(
    r.rows.map((x) => x.days),
    [0, 3],
  );
});

/**
 * The timezone trap. Admitted at 01:00 IST on the 13th — 19:30 UTC on the 12th.
 * Counting in UTC charges a day the patient spent at home.
 */
test("a patient admitted after midnight is not charged for the day before", () => {
  const movements = [
    {
      _id: "m",
      bedNumber: "A1",
      from: ist("2026-09-13T01:00:00"),
      to: ist("2026-09-15T10:00:00"),
    },
  ];
  assert.equal(bedDays({ timeZone: IST, movements }).totalDays, 2);
  assert.equal(
    bedDays({ timeZone: "UTC", movements }).totalDays,
    3,
    "what a UTC count would have charged",
  );
});

test("an open movement runs to the end of the stay, or to now for an estimate", () => {
  const movements = [
    { _id: "m", bedNumber: "A1", from: ist("2026-09-12T10:00:00"), to: null },
  ];
  assert.equal(
    bedDays({ timeZone: IST, movements, endedAt: ist("2026-09-14T10:00:00") })
      .totalDays,
    2,
  );
  assert.equal(
    bedDays({ timeZone: IST, movements, now: ist("2026-09-16T08:00:00") })
      .totalDays,
    4,
  );
});

test("no movements, no days", () => {
  assert.deepEqual(bedDays({ movements: [] }), { rows: [], totalDays: 0 });
});
