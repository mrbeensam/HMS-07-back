import { AppError } from "../../utils/AppError.js";

/**
 * Rules for observations and notes charted offline and synced later.
 * `takenAt` must travel with them so trends and NEWS2 comparisons use the real time.
 */

/** Older queued writes are refused rather than filed automatically. */
export const MAX_OFFLINE_HOURS = 24;

/** Allowed device clock drift ahead of the server. */
export const CLOCK_SKEW_MS = 2 * 60 * 1000;

/** Past this, a synced observation is labelled as late on the chart and the escalation board. */
export const LATE_SYNC_MINUTES = 5;

/** Filing time for an offline write. Impossible times (future, too old, pre-admission) are refused. */
export function resolveTakenAt(takenAt, now = new Date(), notBefore = null) {
  if (takenAt === undefined || takenAt === null) return now;

  const t = new Date(takenAt);
  if (Number.isNaN(t.getTime())) {
    throw new AppError("The time this was charted could not be read.", 400, {
      code: "TAKEN_AT_INVALID",
    });
  }
  if (t.getTime() > now.getTime() + CLOCK_SKEW_MS) {
    throw new AppError(
      "This was charted with a time in the future. Check the device clock.",
      400,
      {
        code: "TAKEN_AT_IN_FUTURE",
      },
    );
  }
  if (now.getTime() - t.getTime() > MAX_OFFLINE_HOURS * 3600 * 1000) {
    throw new AppError(
      `This was charted more than ${MAX_OFFLINE_HOURS} hours ago and cannot be filed automatically. Re-enter it with a note.`,
      400,
      { code: "TAKEN_AT_TOO_OLD" },
    );
  }
  if (notBefore && t.getTime() < new Date(notBefore).getTime()) {
    throw new AppError(
      "This was charted before the patient was admitted.",
      400,
      {
        code: "TAKEN_AT_BEFORE_ADMISSION",
      },
    );
  }
  // Within skew but ahead of the server: clamp to now so no reading is in the future.
  return t.getTime() > now.getTime() ? now : t;
}

/** Whole minutes between charting and arrival. Never negative. */
export function lateMinutes(takenAt, receivedAt) {
  if (!takenAt || !receivedAt) return 0;
  return Math.max(
    0,
    Math.round(
      (new Date(receivedAt).getTime() - new Date(takenAt).getTime()) / 60000,
    ),
  );
}

/**
 * Prefix for the escalation reason of a late-synced observation. It still escalates, but the
 * responder must know the numbers are not current.
 */
export function lateSyncNote(minutes) {
  return `Charted offline ${minutes} min before it reached the server — reassess the patient now.`;
}
