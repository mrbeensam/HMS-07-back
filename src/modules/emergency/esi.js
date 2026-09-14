/**
 * Emergency Severity Index, version 4 — the triage algorithm.
 *
 * ---------------------------------------------------------------------------
 * Why an algorithm and not a dropdown
 * ---------------------------------------------------------------------------
 * A dropdown of 1–5 asks a triage nurse to hold the whole ESI handbook in their
 * head at 3am with six people waiting. The published algorithm is four
 * questions in a fixed order, and asking them in that order is what makes two
 * nurses assign the same level to the same patient. So the screen asks the
 * questions, this file computes the level, and the nurse may override it — with
 * a reason, recorded beside the level the algorithm suggested.
 *
 * ---------------------------------------------------------------------------
 * The four decision points
 * ---------------------------------------------------------------------------
 *   A  Does this patient need an immediate life-saving intervention?    → 1
 *   B  High-risk situation, new confusion/lethargy, or severe pain?      → 2
 *   C  How many different resources will they need?   none → 5, one → 4
 *   D  Two or more resources: are the vital signs in the danger zone?
 *                                                      yes → consider 2, no → 3
 *
 * The order is the algorithm. A patient in severe pain who needs no resources
 * is a 2, not a 5 — decision B is asked before resources are counted.
 */

/**
 * Resource categories, per the handbook. Resources are counted by CATEGORY, not
 * by test: a blood count and an electrolyte panel are one resource ("labs").
 * A complex procedure counts as two.
 *
 * Not resources, and deliberately absent: history and examination, point-of-care
 * tests, a saline lock, oral medication, tetanus, a prescription, simple wound
 * care, crutches, splints, slings.
 */
export const RESOURCES = Object.freeze({
  labs: { label: "Laboratory tests (blood, urine)", weight: 1 },
  ecg_xray: { label: "ECG or X-ray", weight: 1 },
  advanced_imaging: { label: "CT, MRI, ultrasound or angiography", weight: 1 },
  iv_fluids: { label: "IV fluids", weight: 1 },
  parenteral_meds: { label: "IV, IM or nebulised medication", weight: 1 },
  specialty_consult: { label: "Specialty consultation", weight: 1 },
  simple_procedure: { label: "Simple procedure (laceration repair, catheter)", weight: 1 },
  complex_procedure: { label: "Complex procedure (procedural sedation)", weight: 2 },
});

export function countResources(keys = []) {
  const unique = [...new Set(keys)].filter((k) => RESOURCES[k]);
  return unique.reduce((n, k) => n + RESOURCES[k].weight, 0);
}

/**
 * Danger-zone vital signs for decision D, by age.
 *
 * Paediatric limits are the handbook's. Applying the adult pulse limit of 100
 * to a two-year-old would up-triage every well toddler in the department.
 */
export function dangerZoneLimits(ageYears) {
  if (ageYears === null || ageYears === undefined) return { pulse: 100, respiratoryRate: 20, label: "adult (age not recorded)" };
  if (ageYears < 0.25) return { pulse: 180, respiratoryRate: 50, label: "under 3 months" };
  if (ageYears < 3) return { pulse: 160, respiratoryRate: 40, label: "3 months to 3 years" };
  if (ageYears < 8) return { pulse: 140, respiratoryRate: 30, label: "3 to 8 years" };
  return { pulse: 100, respiratoryRate: 20, label: "over 8 years" };
}

const num = (v) => (v === null || v === undefined || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);

export function dangerZone({ vitals = {}, ageYears = null }) {
  const limits = dangerZoneLimits(ageYears);
  const found = [];
  const pulse = num(vitals.pulse);
  const rr = num(vitals.respiratoryRate);
  const spo2 = num(vitals.spo2);
  const temp = num(vitals.temperatureC);

  if (pulse !== null && pulse > limits.pulse) found.push(`pulse ${pulse} (over ${limits.pulse} for ${limits.label})`);
  if (rr !== null && rr > limits.respiratoryRate) found.push(`respiratory rate ${rr} (over ${limits.respiratoryRate} for ${limits.label})`);
  if (spo2 !== null && spo2 < 92) found.push(`oxygen saturation ${spo2}% (under 92%)`);

  // Fever in the very young is its own danger sign in the handbook.
  if (temp !== null && ageYears !== null && ageYears !== undefined) {
    if (ageYears < 28 / 365.25 && temp > 38.0) found.push(`temperature ${temp}°C in a neonate`);
    else if (ageYears < 0.25 && temp > 38.0) found.push(`temperature ${temp}°C under 3 months`);
  }

  const measured = [pulse, rr, spo2].filter((v) => v !== null).length;
  return { found, measured, limits };
}

/**
 * Compute the suggested ESI level.
 *
 * Returns the level, the decision point that settled it, and the reasons in
 * words — the reasons are what a nurse reads when deciding whether to agree.
 */
export function computeEsi(input = {}) {
  const reasons = [];

  // ---- A ------------------------------------------------------------------
  if (input.lifeSavingIntervention) {
    reasons.push("Needs an immediate life-saving intervention.");
    return { level: 1, decisionPoint: "A", reasons, resourceCount: null, dangerZone: [] };
  }

  // ---- B ------------------------------------------------------------------
  const pain = num(input.painScore);
  const severePain = Boolean(input.severePainOrDistress) || (pain !== null && pain >= 7);
  if (input.highRisk || input.alteredMentalStatus || severePain) {
    if (input.highRisk) reasons.push("High-risk situation.");
    if (input.alteredMentalStatus) reasons.push("New confusion, lethargy or disorientation.");
    if (severePain) reasons.push(pain !== null && pain >= 7 ? `Severe pain (${pain}/10).` : "Severe pain or distress.");
    return { level: 2, decisionPoint: "B", reasons, resourceCount: null, dangerZone: [] };
  }

  // ---- C ------------------------------------------------------------------
  const resourceCount = countResources(input.expectedResources);
  if (resourceCount === 0) {
    reasons.push("No resources expected.");
    return { level: 5, decisionPoint: "C", reasons, resourceCount, dangerZone: [] };
  }
  if (resourceCount === 1) {
    reasons.push("One resource expected.");
    return { level: 4, decisionPoint: "C", reasons, resourceCount, dangerZone: [] };
  }

  // ---- D ------------------------------------------------------------------
  reasons.push(`${resourceCount} resources expected.`);
  const dz = dangerZone({ vitals: input.vitals, ageYears: input.ageYears });
  if (dz.found.length) {
    reasons.push(`Danger-zone vital signs: ${dz.found.join(", ")}. Consider ESI 2.`);
    return { level: 2, decisionPoint: "D", reasons, resourceCount, dangerZone: dz.found };
  }
  if (dz.measured === 0) {
    // Not an assumption of normal vitals — a statement that they were not assessed.
    reasons.push("Vital signs not recorded, so the danger zone was not assessed.");
  }
  return { level: 3, decisionPoint: "D", reasons, resourceCount, dangerZone: [] };
}

/** Time to be seen by a clinician, in minutes, per level. */
export const ESI_TARGET_MINUTES = Object.freeze({ 1: 0, 2: 10, 3: 30, 4: 60, 5: 120 });

export const ESI_LABELS = Object.freeze({
  1: "Resuscitation",
  2: "Emergent",
  3: "Urgent",
  4: "Less urgent",
  5: "Non-urgent",
});

/**
 * The board order.
 *
 * Untriaged arrivals first — an untriaged patient may be the ESI 1, and the
 * only way to find out is to triage them. Then by acuity. Then longest wait.
 * Never by arrival alone: arrival order is how the chest pain waits behind four
 * sprained ankles.
 */
export function compareBoard(a, b) {
  const untriagedA = a.esiLevel ? 1 : 0;
  const untriagedB = b.esiLevel ? 1 : 0;
  if (untriagedA !== untriagedB) return untriagedA - untriagedB;
  if (a.esiLevel !== b.esiLevel) return (a.esiLevel ?? 9) - (b.esiLevel ?? 9);
  return new Date(a.arrivedAt).getTime() - new Date(b.arrivedAt).getTime();
}
