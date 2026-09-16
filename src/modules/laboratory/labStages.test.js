import test from "node:test";
import assert from "node:assert/strict";

import {
  STAGES,
  canAdvance,
  canCancel,
  canRejectSample,
  resultsEditable,
  nextStage,
  compareQueue,
  turnaround,
} from "./labStages.js";

test("each stage moves forward one step at a time", () => {
  for (let i = 0; i < STAGES.length - 1; i += 1) {
    assert.equal(
      canAdvance(STAGES[i], STAGES[i + 1]).ok,
      true,
      `${STAGES[i]} → ${STAGES[i + 1]}`,
    );
  }
});

test("section 7.3: a reported result cannot return to an earlier state", () => {
  for (const s of STAGES) {
    const r = canAdvance("reported", s);
    assert.equal(r.ok, false);
    assert.equal(r.code, "REPORTED_IS_FINAL");
  }
});

test("no stage moves backwards", () => {
  assert.equal(canAdvance("completed", "in_progress").code, "FORWARD_ONLY");
  assert.equal(canAdvance("in_progress", "requested").code, "FORWARD_ONLY");
});

/**
 * Forward-only is not enough. Requested straight to Completed would leave no
 * record that a sample was taken, by whom, or when — the chain of custody.
 */
test("a stage cannot be skipped", () => {
  const r = canAdvance("requested", "completed");
  assert.equal(r.ok, false);
  assert.equal(r.code, "STAGE_SKIPPED");
  assert.match(r.message, /sample collected first/);
});

test("the same stage twice is refused with its own code", () => {
  assert.equal(
    canAdvance("in_progress", "in_progress").code,
    "ALREADY_AT_STAGE",
  );
});

test("a cancelled test goes nowhere", () => {
  assert.equal(
    canAdvance("cancelled", "sample_collected").code,
    "ORDER_CANCELLED",
  );
});

test("an unknown stage is refused", () => {
  assert.equal(canAdvance("requested", "finished").code, "INVALID_STAGE");
});

test("a test can be cancelled until it has a result, and not after", () => {
  assert.equal(canCancel("requested"), true);
  assert.equal(canCancel("sample_collected"), true);
  assert.equal(canCancel("in_progress"), true);
  assert.equal(canCancel("completed"), false);
  assert.equal(canCancel("reported"), false);
  assert.equal(canCancel("cancelled"), false);
});

test("a sample can be rejected only while there is a sample and no result", () => {
  assert.equal(canRejectSample("requested"), false);
  assert.equal(canRejectSample("sample_collected"), true);
  assert.equal(canRejectSample("in_progress"), true);
  assert.equal(canRejectSample("completed"), false);
  assert.equal(canRejectSample("reported"), false);
});

test("results are editable only while the test is running", () => {
  assert.equal(resultsEditable("in_progress"), true);
  for (const s of [
    "requested",
    "sample_collected",
    "completed",
    "reported",
    "cancelled",
  ]) {
    assert.equal(resultsEditable(s), false, s);
  }
});

test("nextStage walks the sequence and stops at reported", () => {
  assert.equal(nextStage("requested"), "sample_collected");
  assert.equal(nextStage("completed"), "reported");
  assert.equal(nextStage("reported"), null);
  assert.equal(nextStage("cancelled"), null);
});

test("LB-02: stat before urgent before routine, then oldest first", () => {
  const rows = [
    {
      id: "routine-old",
      urgency: "routine",
      requestedAt: "2026-09-14T06:00:00Z",
    },
    {
      id: "urgent-new",
      urgency: "urgent",
      requestedAt: "2026-09-14T09:00:00Z",
    },
    { id: "stat", urgency: "stat", requestedAt: "2026-09-14T09:30:00Z" },
    {
      id: "urgent-old",
      urgency: "urgent",
      requestedAt: "2026-09-14T07:00:00Z",
    },
  ];
  assert.deepEqual(
    rows.sort(compareQueue).map((r) => r.id),
    ["stat", "urgent-old", "urgent-new", "routine-old"],
  );
});

test("turnaround is measured against the order's own target", () => {
  const now = new Date("2026-09-14T10:00:00Z");
  const late = turnaround(
    { urgency: "stat", requestedAt: "2026-09-14T08:30:00Z", targetMinutes: 45 },
    now,
  );
  assert.equal(late.ageMinutes, 90);
  assert.equal(late.overdue, true);

  const onTime = turnaround(
    { urgency: "routine", requestedAt: "2026-09-14T08:30:00Z" },
    now,
  );
  assert.equal(onTime.targetMinutes, 1440);
  assert.equal(onTime.overdue, false);
});

test("a reported order's turnaround stops at the report, not now", () => {
  const r = turnaround(
    {
      urgency: "urgent",
      requestedAt: "2026-09-14T08:00:00Z",
      reportedAt: "2026-09-14T09:00:00Z",
      targetMinutes: 90,
    },
    new Date("2026-09-15T08:00:00Z"),
  );
  assert.equal(r.ageMinutes, 60);
  assert.equal(r.overdue, false);
});
