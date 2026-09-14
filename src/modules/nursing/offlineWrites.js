import { AppError } from "../../utils/AppError.js";

/**
 * Rules for nursing writes that were charted on a device with no connection
 * and reached the server later.
 *
 * Only observations and nursing notes are ever queued (ARCHITECTURE: Offline).
 * They are facts about a moment — "at 03:10 the respiratory rate was 24" — so
 * replaying one later is safe, provided the moment travels with it. Without
 * `takenAt`, a set charted at 03:10 during an outage and synced at 03:50 would
 * be filed as a 03:50 reading, and the trend, the NEWS2 comparison and the
 * "last observed" time on the ward board would all be wrong.
 */

/** A device queue older than a shift and a half is not a replay, it is a lost tablet. */
export const MAX_OFFLINE_HOURS = 24;

/** Ward tablets drift. Two minutes ahead is a clock, not a fabricated future reading. */
export const CLOCK_SKEW_MS = 2 * 60 * 1000;

/** Past this, a synced observation is labelled as late on the chart and the escalation board. */
export const LATE_SYNC_MINUTES = 5;

/**
 * The time an offline write should be filed at.
 *
 * Refused rather than clamped when it cannot be true: a reading "taken" before
 * the patient was admitted, or a day and a half ago, is a device problem that a
 * nurse needs to see, not something to quietly file at another time.
 */
export function resolveTakenAt(takenAt, now = new Date(), notBefore = null) {
  if (takenAt === undefined || takenAt === null) return now;

  const t = new Date(takenAt);
  if (Number.isNaN(t.getTime())) {
    throw new AppError("The time this was charted could not be read.", 400, { code: "TAKEN_AT_INVALID" });
  }
  if (t.getTime() > now.getTime() + CLOCK_SKEW_MS) {
    throw new AppError("This was charted with a time in the future. Check the device clock.", 400, {
      code: "TAKEN_AT_IN_FUTURE",
    });
  }
  if (now.getTime() - t.getTime() > MAX_OFFLINE_HOURS * 3600 * 1000) {
    throw new AppError(
      `This was charted more than ${MAX_OFFLINE_HOURS} hours ago and cannot be filed automatically. Re-enter it with a note.`,
      400,
      { code: "TAKEN_AT_TOO_OLD" },
    );
  }
  if (notBefore && t.getTime() < new Date(notBefore).getTime()) {
    throw new AppError("This was charted before the patient was admitted.", 400, {
      code: "TAKEN_AT_BEFORE_ADMISSION",
    });
  }
  // Within the skew allowance but ahead of the server: filed at the server's
  // now, so the chart never shows a reading from the future.
  return t.getTime() > now.getTime() ? now : t;
}

/** Whole minutes between charting and arrival. Never negative. */
export function lateMinutes(takenAt, receivedAt) {
  if (!takenAt || !receivedAt) return 0;
  return Math.max(0, Math.round((new Date(receivedAt).getTime() - new Date(takenAt).getTime()) / 60000));
}

/**
 * Prefixed to the escalation reason of an observation that escalates on
 * arrival after being charted offline. The escalation is still raised — a
 * worrying score does not become less worrying for being late — but whoever
 * picks it up needs to know the numbers are not from now.
 */
export function lateSyncNote(minutes) {
  return `Charted offline ${minutes} min before it reached the server — reassess the patient now.`;
}
