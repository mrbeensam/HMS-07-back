import { dosesPerDay } from "../prescription/prescription.service.js";

/**
 * Maps a prescribed frequency to ward round times ("HH:MM" wall-clock, not instants).
 * Positional notation (`1-0-1`) is read by position; word forms use fixed ward patterns.
 */

/** Ward round times by position: morning, afternoon, evening, night. */
const POSITIONAL_TIMES = Object.freeze(["08:00", "14:00", "18:00", "22:00"]);

/** Round times per daily dose count. Written out because ward times are not evenly spaced. */
const STANDARD_PATTERN = Object.freeze({
  1: ["08:00"],
  2: ["08:00", "20:00"],
  3: ["08:00", "14:00", "22:00"],
  4: ["06:00", "12:00", "18:00", "22:00"],
  6: ["06:00", "10:00", "14:00", "18:00", "22:00", "02:00"],
});

const POSITIONAL =
  /^(\d+(?:\/\d+)?)\s*-\s*(\d+(?:\/\d+)?)\s*-\s*(\d+(?:\/\d+)?)(?:\s*-\s*(\d+(?:\/\d+)?))?$/;

function pad(n) {
  return String(n).padStart(2, "0");
}

/** Round times for one day. `[]` for PRN, stat or unrecognised frequencies (unscheduled on the MAR). */
export function roundTimesFor(frequency) {
  const f = String(frequency || "")
    .toLowerCase()
    .trim();
  if (!f) return [];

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
      // Zero in a position means no dose at that round.
      if (value > 0 && POSITIONAL_TIMES[i]) times.push(POSITIONAL_TIMES[i]);
    });
    return times;
  }

  // Bedtime forms go on the night round, not the default 08:00.
  if (/\bhs\b|\bat night\b|\bnocte\b|\bbedtime\b/.test(f)) return ["22:00"];

  if (/\bstat\b|\bonce only\b/.test(f)) return [];

  // qNh is genuinely evenly spaced, starting at 06:00.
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
  // Fractional per-day counts (e.g. alternate days) have no daily round.
  if (!Number.isInteger(perDay)) return [];

  return STANDARD_PATTERN[perDay] ? [...STANDARD_PATTERN[perDay]] : [];
}

/**
 * MAR slots for one YYYY-MM-DD ward date. The caller converts `time` to an instant
 * using the hospital timezone.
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

  // Chronological, with as-needed drugs last.
  return slots.sort((a, b) => {
    if (a.asNeeded !== b.asNeeded) return a.asNeeded ? 1 : -1;
    if (a.asNeeded) return a.drugName.localeCompare(b.drugName);
    return a.time.localeCompare(b.time) || a.drugName.localeCompare(b.drugName);
  });
}
