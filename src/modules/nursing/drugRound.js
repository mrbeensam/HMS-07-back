import { dosesPerDay } from "../prescription/prescription.service.js";

/**
 * Turning a prescribed frequency into the drug round.
 *
 * ---------------------------------------------------------------------------
 * Why this is not just "dosesPerDay, spread evenly"
 * ---------------------------------------------------------------------------
 * A ward gives drugs at its round times, not at mathematically even intervals.
 * "Three times a day" is 08:00, 14:00 and 22:00 on almost every ward in the
 * world — not every eight hours. A MAR generated on even intervals produces a
 * 16:00 dose that no round exists to give, so it is missed, and the omission
 * looks like a nursing failure rather than a scheduling one.
 *
 * ---------------------------------------------------------------------------
 * The Indian dosing notation matters here
 * ---------------------------------------------------------------------------
 * `1-0-1` is positional: morning, afternoon, night. It is NOT the same as "bd"
 * even though both give two doses — `1-1-0` is also two doses, and giving them
 * at 08:00 and 20:00 instead of 08:00 and 14:00 moves a lunchtime drug to
 * bedtime. So the positional form is read positionally, and only the word forms
 * fall back to the standard pattern table.
 *
 * ---------------------------------------------------------------------------
 * Times, not instants
 * ---------------------------------------------------------------------------
 * Same reasoning as appointments: a round time is a wall-clock time on the ward.
 * These functions return "HH:MM" strings and a calendar date; the instant is
 * derived with the hospital's timezone at the edge, never stored.
 */

/** Ward round times by position: morning, afternoon, evening, night. */
const POSITIONAL_TIMES = Object.freeze(["08:00", "14:00", "18:00", "22:00"]);

/**
 * Standard round patterns for the word forms.
 *
 * Written out per count rather than computed, because the conventional times
 * are not evenly spaced and pretending they are is the bug this file exists to
 * avoid.
 */
const STANDARD_PATTERN = Object.freeze({
  1: ["08:00"],
  2: ["08:00", "20:00"],
  3: ["08:00", "14:00", "22:00"],
  4: ["06:00", "12:00", "18:00", "22:00"],
  6: ["06:00", "10:00", "14:00", "18:00", "22:00", "02:00"],
});

const POSITIONAL = /^(\d+(?:\/\d+)?)\s*-\s*(\d+(?:\/\d+)?)\s*-\s*(\d+(?:\/\d+)?)(?:\s*-\s*(\d+(?:\/\d+)?))?$/;

function pad(n) {
  return String(n).padStart(2, "0");
}

/**
 * The round times for one day of a prescribed frequency.
 *
 * Returns `[]` for anything without a schedule — PRN, "as needed", an
 * unrecognised frequency. An empty list is the honest answer: those doses are
 * given on request and belong on the MAR as unscheduled entries, not as slots
 * the ward will be marked down for missing.
 */
export function roundTimesFor(frequency) {
  const f = String(frequency || "").toLowerCase().trim();
  if (!f) return [];

  // PRN first. `dosesPerDay` returns null for it, but so does an unparseable
  // string, and the two want the same answer for different reasons — being
  // explicit here keeps that visible.
  if (/\bsos\b|\bprn\b|\bas needed\b|\bif required\b/.test(f)) return [];

  const positional = POSITIONAL.exec(f);
  if (positional) {
    const parts = positional.slice(1).filter((p) => p !== undefined);
    const times = [];
    parts.forEach((part, i) => {
      const value = part.includes("/")
        ? (() => {
            const [a, b] = part.split("/").map(Number);
            return b ? a / b : 0;
          })()
        : Number(part);
      // A zero in a position means "nothing at that round" — that is the whole
      // point of the notation, and it is why this cannot be a count.
      if (value > 0 && POSITIONAL_TIMES[i]) times.push(POSITIONAL_TIMES[i]);
    });
    return times;
  }

  // A once-daily night drug is given at night. "hs" means at bedtime, and
  // scheduling it for the 08:00 round gives a sedative with breakfast.
  if (/\bhs\b|\bat night\b|\bnocte\b|\bbedtime\b/.test(f)) return ["22:00"];

  // A single stat dose has no daily schedule; it is given once, when ordered.
  if (/\bstat\b|\bonce only\b/.test(f)) return [];

  // Explicit q-N-hourly IS evenly spaced — that is what it says.
  const everyN = /\bq(\d+)h\b/.exec(f);
  if (everyN) {
    const hours = Number(everyN[1]);
    if (!hours || hours <= 0 || hours > 24) return [];
    const times = [];
    for (let h = 6; h < 6 + 24; h += hours) times.push(`${pad(h % 24)}:00`);
    return times.sort();
  }

  const perDay = dosesPerDay(f);
  if (!perDay) return [];
  // Fractional doses per day (alternate-day dosing dressed up as 0.5) have no
  // sensible daily round, and inventing one schedules a dose on the wrong day.
  if (!Number.isInteger(perDay)) return [];

  return STANDARD_PATTERN[perDay] ? [...STANDARD_PATTERN[perDay]] : [];
}

/**
 * The full MAR for one calendar day: every scheduled dose of every active line.
 *
 * `date` is a YYYY-MM-DD calendar date on the ward. The caller converts the
 * returned `time` to an instant using the hospital timezone.
 */
export function buildDayRound({ prescriptions = [], date }) {
  const slots = [];

  for (const prescription of prescriptions) {
    for (const item of prescription.lines || []) {
      if (item.status === "cancelled") continue;

      const times = roundTimesFor(item.frequency);
      const asNeeded = times.length === 0;

      if (asNeeded) {
        slots.push({
          prescriptionId: String(prescription._id),
          prescriptionNumber: prescription.prescriptionNumber,
          prescriptionItemId: String(item._id),
          drugName: item.medicineName,
          strength: item.strength || "",
          dose: item.dose,
          route: item.route || "oral",
          frequency: item.frequency,
          instructions: item.instructions || "",
          date,
          time: null,
          asNeeded: true,
        });
        continue;
      }

      for (const time of times) {
        slots.push({
          prescriptionId: String(prescription._id),
          prescriptionNumber: prescription.prescriptionNumber,
          prescriptionItemId: String(item._id),
          drugName: item.medicineName,
          strength: item.strength || "",
          dose: item.dose,
          route: item.route || "oral",
          frequency: item.frequency,
          instructions: item.instructions || "",
          date,
          time,
          asNeeded: false,
        });
      }
    }
  }

  // Chronological, with the as-needed drugs last — a round is worked through in
  // time order, and a PRN line sitting between 08:00 and 14:00 is noise.
  return slots.sort((a, b) => {
    if (a.asNeeded !== b.asNeeded) return a.asNeeded ? 1 : -1;
    if (a.asNeeded) return a.drugName.localeCompare(b.drugName);
    return a.time.localeCompare(b.time) || a.drugName.localeCompare(b.drugName);
  });
}
