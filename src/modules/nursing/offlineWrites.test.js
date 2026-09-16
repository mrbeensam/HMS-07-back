import test from "node:test";
import assert from "node:assert/strict";
import {
  resolveTakenAt,
  lateMinutes,
  lateSyncNote,
  MAX_OFFLINE_HOURS,
  CLOCK_SKEW_MS,
} from "./offlineWrites.js";

const now = new Date("2026-09-14T03:50:00Z");
const code = (fn) => {
  try {
    fn();
  } catch (err) {
    return err.code;
  }
  return null;
};

test("no takenAt files the write at the server's now", () => {
  assert.equal(resolveTakenAt(undefined, now).getTime(), now.getTime());
  assert.equal(resolveTakenAt(null, now).getTime(), now.getTime());
});

test("an offline reading keeps the time it was taken", () => {
  const taken = new Date("2026-09-14T03:10:00Z");
  assert.equal(
    resolveTakenAt(taken.toISOString(), now).getTime(),
    taken.getTime(),
  );
});

test("a device clock slightly ahead is pulled back to now, not stored in the future", () => {
  const ahead = new Date(now.getTime() + CLOCK_SKEW_MS - 1000);
  assert.equal(resolveTakenAt(ahead, now).getTime(), now.getTime());
});

test("a time beyond the skew allowance is refused", () => {
  assert.equal(
    code(() =>
      resolveTakenAt(new Date(now.getTime() + CLOCK_SKEW_MS + 1000), now),
    ),
    "TAKEN_AT_IN_FUTURE",
  );
});

test("a reading older than the offline window is refused", () => {
  const old = new Date(now.getTime() - (MAX_OFFLINE_HOURS * 3600 + 60) * 1000);
  assert.equal(
    code(() => resolveTakenAt(old, now)),
    "TAKEN_AT_TOO_OLD",
  );
});

test("a reading from before the admission is refused", () => {
  const admitted = new Date("2026-09-14T03:30:00Z");
  assert.equal(
    code(() => resolveTakenAt("2026-09-14T03:20:00Z", now, admitted)),
    "TAKEN_AT_BEFORE_ADMISSION",
  );
});

test("an unreadable time is refused", () => {
  assert.equal(
    code(() => resolveTakenAt("yesterday-ish", now)),
    "TAKEN_AT_INVALID",
  );
});

test("lateMinutes is whole minutes and never negative", () => {
  assert.equal(lateMinutes("2026-09-14T03:10:00Z", now), 40);
  assert.equal(lateMinutes(now, "2026-09-14T03:10:00Z"), 0);
  assert.equal(lateMinutes(null, now), 0);
});

test("the late note says how late and asks for reassessment", () => {
  assert.match(lateSyncNote(40), /40 min/);
  assert.match(lateSyncNote(40), /reassess/);
});
