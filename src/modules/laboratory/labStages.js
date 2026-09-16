/**
 * Lab test lifecycle (section 7.3): forward one stage at a time, no skipping (chain of custody).
 * Only a sample rejection may step back to Requested, and only before results exist.
 */

export const STAGES = Object.freeze([
  "requested",
  "sample_collected",
  "in_progress",
  "completed",
  "reported",
]);

export const CANCELLED = "cancelled";

export const STAGE_LABELS = Object.freeze({
  requested: "Requested",
  sample_collected: "Sample collected",
  in_progress: "In progress",
  completed: "Completed",
  reported: "Reported",
  cancelled: "Cancelled",
});

/** The stage-change timestamp each stage writes. */
export const STAGE_TIMESTAMP = Object.freeze({
  sample_collected: "sampleCollectedAt",
  in_progress: "startedAt",
  completed: "completedAt",
  reported: "reportedAt",
});

export function nextStage(status) {
  const i = STAGES.indexOf(status);
  return i >= 0 && i < STAGES.length - 1 ? STAGES[i + 1] : null;
}

/** May an order move from `from` to `to`? */
export function canAdvance(from, to) {
  if (from === CANCELLED) {
    return {
      ok: false,
      code: "ORDER_CANCELLED",
      message: "This test was cancelled.",
    };
  }
  if (from === "reported") {
    return {
      ok: false,
      code: "REPORTED_IS_FINAL",
      message:
        "A reported result is final. It cannot be returned to an earlier state or changed.",
    };
  }

  const fi = STAGES.indexOf(from);
  const ti = STAGES.indexOf(to);
  if (fi < 0 || ti < 0) {
    return {
      ok: false,
      code: "INVALID_STAGE",
      message: `"${to}" is not a stage.`,
    };
  }
  if (ti === fi) {
    return {
      ok: false,
      code: "ALREADY_AT_STAGE",
      message: `This test is already ${STAGE_LABELS[to].toLowerCase()}.`,
    };
  }
  if (ti < fi) {
    return {
      ok: false,
      code: "FORWARD_ONLY",
      message:
        "A test only moves forward. To take the sample again, reject it instead.",
    };
  }
  if (ti > fi + 1) {
    const needed = STAGES[fi + 1];
    return {
      ok: false,
      code: "STAGE_SKIPPED",
      message: `Mark it ${STAGE_LABELS[needed].toLowerCase()} first. Each stage records who did it and when.`,
    };
  }
  return { ok: true };
}

/** A test can be cancelled until it has a result. */
export function canCancel(status) {
  return (
    status === "requested" ||
    status === "sample_collected" ||
    status === "in_progress"
  );
}

/** The one step back — before any result exists. */
export function canRejectSample(status) {
  return status === "sample_collected" || status === "in_progress";
}

/** Results are entered while the test is running, and frozen on completion. */
export function resultsEditable(status) {
  return status === "in_progress";
}

// ---- The queue -------------------------------------------------------------
export const URGENCY_RANK = Object.freeze({ stat: 0, urgent: 1, routine: 2 });

/** Default turnaround targets in minutes from request to report. */
export const DEFAULT_TARGET_MINUTES = Object.freeze({
  stat: 60,
  urgent: 240,
  routine: 1440,
});

/** LB-02 queue order: by urgency, then oldest first. */
export function compareQueue(a, b) {
  const ua = URGENCY_RANK[a.urgency] ?? 9;
  const ub = URGENCY_RANK[b.urgency] ?? 9;
  if (ua !== ub) return ua - ub;
  return new Date(a.requestedAt).getTime() - new Date(b.requestedAt).getTime();
}

export function turnaround(order, now = new Date()) {
  const requestedAt = new Date(order.requestedAt).getTime();
  const end = order.reportedAt
    ? new Date(order.reportedAt).getTime()
    : now.getTime();
  const target =
    order.targetMinutes ??
    DEFAULT_TARGET_MINUTES[order.urgency] ??
    DEFAULT_TARGET_MINUTES.routine;
  const ageMinutes = Math.max(0, Math.round((end - requestedAt) / 60000));
  return {
    ageMinutes,
    targetMinutes: target,
    dueAt: new Date(requestedAt + target * 60000),
    overdue: ageMinutes > target,
  };
}
