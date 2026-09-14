/**
 * The lab test lifecycle — section 7.3.
 *
 *   Requested → Sample Collected → In Progress → Completed → Reported
 *
 * "Forward only. A reported result cannot be returned to an earlier state."
 *
 * ---------------------------------------------------------------------------
 * Two things beyond the letter of the rule, both deliberate
 * ---------------------------------------------------------------------------
 *
 * 1. NO SKIPPING. Forward only is not enough on its own: a test marked
 *    Completed straight from Requested has no record that a sample was ever
 *    taken, by whom, or when. That missing link is the chain of custody, and it
 *    is the first thing asked after a wrong-blood-in-tube incident. So each step
 *    is one stage at a time.
 *
 * 2. ONE SANCTIONED STEP BACK, BEFORE ANY RESULT EXISTS. A haemolysed or
 *    clotted sample has to be taken again. Refusing that would push the lab to
 *    run a bad sample, or to cancel and re-order, which loses the clinical
 *    indication and restarts the turnaround clock. So a sample may be REJECTED
 *    from Sample Collected or In Progress, back to Requested, with a reason that
 *    stays on the order. Completed and Reported can never go back.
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
    return { ok: false, code: "ORDER_CANCELLED", message: "This test was cancelled." };
  }
  if (from === "reported") {
    return {
      ok: false,
      code: "REPORTED_IS_FINAL",
      message: "A reported result is final. It cannot be returned to an earlier state or changed.",
    };
  }

  const fi = STAGES.indexOf(from);
  const ti = STAGES.indexOf(to);
  if (fi < 0 || ti < 0) {
    return { ok: false, code: "INVALID_STAGE", message: `"${to}" is not a stage.` };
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
      message: "A test only moves forward. To take the sample again, reject it instead.",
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
  return status === "requested" || status === "sample_collected" || status === "in_progress";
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

/**
 * Turnaround targets when a test does not set its own, in minutes from request
 * to report. The queue uses these to show what is late, not just what is old.
 */
export const DEFAULT_TARGET_MINUTES = Object.freeze({ stat: 60, urgent: 240, routine: 1440 });

/**
 * LB-02: urgent requests sort first. Within an urgency, oldest first — a queue
 * sorted newest-first is a queue where the routine test from yesterday morning
 * never reaches the top.
 */
export function compareQueue(a, b) {
  const ua = URGENCY_RANK[a.urgency] ?? 9;
  const ub = URGENCY_RANK[b.urgency] ?? 9;
  if (ua !== ub) return ua - ub;
  return new Date(a.requestedAt).getTime() - new Date(b.requestedAt).getTime();
}

export function turnaround(order, now = new Date()) {
  const requestedAt = new Date(order.requestedAt).getTime();
  const end = order.reportedAt ? new Date(order.reportedAt).getTime() : now.getTime();
  const target =
    order.targetMinutes ?? DEFAULT_TARGET_MINUTES[order.urgency] ?? DEFAULT_TARGET_MINUTES.routine;
  const ageMinutes = Math.max(0, Math.round((end - requestedAt) / 60000));
  return {
    ageMinutes,
    targetMinutes: target,
    dueAt: new Date(requestedAt + target * 60000),
    overdue: ageMinutes > target,
  };
}
