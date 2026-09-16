import test from "node:test";
import assert from "node:assert/strict";
import {
  toMinutes,
  toHHMM,
  expandSession,
  buildDaySlots,
  findSlot,
  overlaps,
  dayOfWeekFor,
} from "./slots.js";

// A fixed Tuesday as a CALENDAR DATE, not an instant — slots are wall-clock
// facts and nothing here may depend on the server's timezone.
const TUESDAY = "2026-09-15";
const MORNING = {
  startTime: "10:00",
  endTime: "13:00",
  slotMinutes: 15,
  slotCapacity: 1,
};

test("time parsing round-trips and rejects nonsense", () => {
  assert.equal(toMinutes("10:00"), 600);
  assert.equal(toMinutes("09:30"), 570);
  assert.equal(toMinutes("00:00"), 0);
  assert.equal(toMinutes("23:59"), 1439);
  assert.equal(toMinutes("24:00"), null);
  assert.equal(toMinutes("10:60"), null);
  assert.equal(toMinutes("not a time"), null);
  assert.equal(toMinutes(""), null);
  assert.equal(toHHMM(600), "10:00");
  assert.equal(toHHMM(570), "09:30");
});

test("a session expands into whole slots that end by closing time", () => {
  const slots = expandSession({
    startTime: "10:00",
    endTime: "11:00",
    slotMinutes: 15,
  });
  assert.equal(slots.length, 4);
  assert.equal(slots[0].time, "10:00");
  assert.equal(slots[3].time, "10:45");
  assert.equal(slots[3].endTime, "11:00");
});

// A slot running past the close of clinic is a patient booked after the doctor
// has gone home.
test("a slot that would overrun the session is not created", () => {
  const slots = expandSession({
    startTime: "10:00",
    endTime: "10:50",
    slotMinutes: 15,
  });
  assert.equal(slots.length, 3);
  assert.equal(slots[2].endTime, "10:45");
});

test("a nonsensical session yields nothing rather than throwing", () => {
  assert.deepEqual(expandSession({ startTime: "13:00", endTime: "10:00" }), []);
  assert.deepEqual(expandSession({ startTime: "bad", endTime: "10:00" }), []);
  assert.deepEqual(
    expandSession({ startTime: "10:00", endTime: "11:00", slotMinutes: 0 }),
    [],
  );
});

test("a normal clinic day offers its slots", () => {
  const day = buildDaySlots({
    date: TUESDAY,
    rosterRows: [MORNING],
    todayDate: null,
  });
  assert.equal(day.available, true);
  assert.equal(day.slots.length, 12);
  assert.ok(day.slots.every((s) => s.available));
});

test("whole-day leave closes the day with one reason, not forty", () => {
  const day = buildDaySlots({
    date: TUESDAY,
    rosterRows: [MORNING],
    exceptions: [{ type: "leave", reason: "Annual leave" }],
    todayDate: null,
  });
  assert.equal(day.available, false);
  assert.equal(day.reason, "Annual leave");
  assert.deepEqual(day.slots, []);
});

test("a partial block removes only the slots it covers, and says why", () => {
  const day = buildDaySlots({
    date: TUESDAY,
    rosterRows: [MORNING],
    exceptions: [
      {
        type: "blocked",
        startTime: "11:00",
        endTime: "12:00",
        reason: "In theatre",
      },
    ],
    todayDate: null,
  });

  const blocked = day.slots.filter((s) => !s.available);
  assert.equal(blocked.length, 4, "11:00–12:00 at 15 minutes is four slots");
  assert.ok(blocked.every((s) => s.unavailableReason === "In theatre"));
  // The slot that ENDS exactly as the block begins is still fine.
  assert.equal(findSlot(day, "10:45").available, true);
  // And the one starting when the block ends.
  assert.equal(findSlot(day, "12:00").available, true);
  assert.equal(day.available, true);
});

test("a booked slot is shown as taken, not hidden", () => {
  const day = buildDaySlots({
    date: TUESDAY,
    rosterRows: [MORNING],
    bookings: [{ startMinutes: 630, durationMinutes: 15 }], // 10:30
    todayDate: null,
  });

  const slot = findSlot(day, "10:30");
  assert.ok(
    slot,
    "the booked slot was removed from the list instead of marked",
  );
  assert.equal(slot.available, false);
  assert.equal(slot.unavailableReason, "Fully booked");
  assert.equal(slot.booked, 1);
  assert.equal(slot.remaining, 0);
});

// Token clinics are the norm in Indian OPD: four patients given 10:00 and seen
// in order. Forcing 1:1 would understate real capacity.
test("a token clinic counts down its capacity", () => {
  const rows = [{ ...MORNING, slotCapacity: 4 }];
  const day = buildDaySlots({
    date: TUESDAY,
    rosterRows: rows,
    bookings: [
      { startMinutes: 600, durationMinutes: 15 },
      { startMinutes: 600, durationMinutes: 15 },
    ],
    todayDate: null,
  });

  const slot = findSlot(day, "10:00");
  assert.equal(slot.capacity, 4);
  assert.equal(slot.booked, 2);
  assert.equal(slot.remaining, 2);
  assert.equal(slot.available, true, "two of four taken is still bookable");
});

test("a full token slot closes", () => {
  const day = buildDaySlots({
    date: TUESDAY,
    rosterRows: [{ ...MORNING, slotCapacity: 2 }],
    bookings: [
      { startMinutes: 600, durationMinutes: 15 },
      { startMinutes: 600, durationMinutes: 15 },
    ],
    todayDate: null,
  });
  assert.equal(findSlot(day, "10:00").available, false);
  assert.equal(findSlot(day, "10:00").unavailableReason, "Fully booked");
});

test("slots already past are closed, but only today", () => {
  const today = buildDaySlots({
    date: TUESDAY,
    rosterRows: [MORNING],
    todayDate: TUESDAY,
    nowMinutes: 12 * 60,
  });
  assert.equal(findSlot(today, "10:00").available, false);
  assert.equal(findSlot(today, "10:00").unavailableReason, "Already passed");
  assert.equal(findSlot(today, "12:00").available, true);

  // The same wall-clock time next week is unaffected — "already passed" is
  // about today, not about the clock.
  const future = buildDaySlots({
    date: "2026-09-22",
    rosterRows: [MORNING],
    todayDate: TUESDAY,
    nowMinutes: 12 * 60,
  });
  assert.equal(findSlot(future, "10:00").available, true);
});

test("a day with no roster says so plainly", () => {
  const day = buildDaySlots({ date: TUESDAY, rosterRows: [], todayDate: null });
  assert.equal(day.available, false);
  assert.equal(day.reason, "No clinic on this day");
});

test("an extra clinic adds a session on a day with no roster", () => {
  const day = buildDaySlots({
    date: TUESDAY,
    rosterRows: [],
    exceptions: [
      {
        type: "extra",
        startTime: "17:00",
        endTime: "18:00",
        slotMinutes: 20,
        slotCapacity: 1,
      },
    ],
    todayDate: null,
  });
  assert.equal(day.available, true);
  assert.equal(day.slots.length, 3);
  assert.ok(day.slots.every((s) => s.isExtra));
});

test("two sessions in one day are merged in time order", () => {
  const day = buildDaySlots({
    date: TUESDAY,
    rosterRows: [
      {
        startTime: "10:00",
        endTime: "11:00",
        slotMinutes: 30,
        slotCapacity: 1,
      },
      {
        startTime: "17:00",
        endTime: "18:00",
        slotMinutes: 30,
        slotCapacity: 1,
      },
    ],
    todayDate: null,
  });
  assert.deepEqual(
    day.slots.map((s) => s.time),
    ["10:00", "10:30", "17:00", "17:30"],
  );
});

// A doctor listed in two overlapping clinics must not be offered twice at the
// same minute — that is a double-booking with extra steps.
test("overlapping roster rows do not produce a duplicate time", () => {
  const day = buildDaySlots({
    date: TUESDAY,
    rosterRows: [
      {
        startTime: "10:00",
        endTime: "11:00",
        slotMinutes: 30,
        slotCapacity: 1,
      },
      {
        startTime: "10:30",
        endTime: "11:30",
        slotMinutes: 30,
        slotCapacity: 1,
      },
    ],
    todayDate: null,
  });
  const times = day.slots.map((s) => s.time);
  assert.equal(
    new Set(times).size,
    times.length,
    `duplicate slot times: ${times}`,
  );
  assert.deepEqual(times, ["10:00", "10:30", "11:00"]);
});

test("a fully booked day reports itself unavailable", () => {
  const bookings = Array.from({ length: 12 }, (_, i) => ({
    startMinutes: 600 + i * 15,
    durationMinutes: 15,
  }));
  const day = buildDaySlots({
    date: TUESDAY,
    rosterRows: [MORNING],
    bookings,
    todayDate: null,
  });
  assert.equal(day.available, false);
  assert.equal(day.reason, "Fully booked");
  assert.equal(
    day.slots.length,
    12,
    "the slots are still listed, just not free",
  );
});

test("findSlot returns null for a time that is not on the roster", () => {
  const day = buildDaySlots({
    date: TUESDAY,
    rosterRows: [MORNING],
    todayDate: null,
  });
  assert.equal(findSlot(day, "09:07"), null);
  assert.equal(findSlot(day, "garbage"), null);
});

test("overlap arithmetic is half-open — touching ranges do not overlap", () => {
  assert.equal(overlaps(600, 615, 615, 630), false);
  assert.equal(overlaps(600, 615, 610, 630), true);
  assert.equal(overlaps(600, 630, 605, 610), true);
});

test("the weekday comes from the calendar date, not a parsed instant", () => {
  assert.equal(dayOfWeekFor(TUESDAY), 2);
  assert.equal(dayOfWeekFor("2026-09-13"), 0);
});
