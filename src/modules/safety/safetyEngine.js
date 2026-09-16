import {
  normaliseSubstance,
  groupFor,
  crossReactionsFrom,
  labelFor,
} from "./allergyGroups.js";

/**
 * Prescribing safety checks (allergy, duplicate therapy), run at prescribing as well as dispensing.
 * Tiers: critical = blocking, needs override reason; urgent = acknowledge; caution = inline only.
 */

/** Recorded severity → how loudly a direct match is raised. */
const SEVERITY_TIER = Object.freeze({
  anaphylaxis: "critical",
  severe: "critical",
  moderate: "urgent",
  mild: "caution",
});

/** How confident the match itself is, shown so the clinician can weigh it. */
export const MATCH_KIND = Object.freeze({
  INGREDIENT: "ingredient",
  GROUP: "group",
  CROSS_REACTIVE: "cross-reactive",
  NAME: "name",
});

const TIER_RANK = { critical: 3, urgent: 2, caution: 1, normal: 0 };

function higherTier(a, b) {
  return TIER_RANK[a] >= TIER_RANK[b] ? a : b;
}

/** Normalised brand, generic and ingredient names (e.g. Augmentin must match a penicillin allergy). */
function medicineTerms(medicine) {
  const terms = new Set();
  const add = (v) => {
    const n = normaliseSubstance(v);
    if (n) terms.add(n);
  };
  add(medicine.name);
  add(medicine.genericName);
  for (const ing of medicine.ingredients || []) add(ing);
  return [...terms];
}

/** The groups a medicine belongs to, via any of its names or ingredients. */
function medicineGroups(medicine) {
  const groups = new Set();
  for (const term of medicineTerms(medicine)) {
    const g = groupFor(term);
    if (g) groups.add(g);
  }
  // Catalogue groups let a pharmacist cover drugs the group table does not know.
  for (const g of medicine.allergyGroups || []) groups.add(g);
  return [...groups];
}

/** Loose containment match on free-text names; findings are only ever raised at `caution`. */
function namesLookAlike(allergyTerm, medicineTerm) {
  if (!allergyTerm || !medicineTerm) return false;
  if (allergyTerm === medicineTerm) return true;
  // Short tokens produce nonsense containment matches ("ana" in "panadol").
  if (allergyTerm.length < 5 || medicineTerm.length < 5) return false;
  return (
    medicineTerm.includes(allergyTerm) || allergyTerm.includes(medicineTerm)
  );
}

/** Check a medicine against recorded allergies. At most one alert (the strongest) per allergy. */
export function checkDrugAllergy(medicine, allergies = []) {
  const alerts = [];
  const terms = medicineTerms(medicine);
  const groups = medicineGroups(medicine);

  for (const allergy of allergies) {
    // Only drug allergies; others belong on the banner, not prescribing alerts.
    if (allergy.category && allergy.category !== "drug") continue;

    const allergyTerm = normaliseSubstance(allergy.substance);
    if (!allergyTerm) continue;
    const allergyGroup = groupFor(allergy.substance);
    const severityTier = SEVERITY_TIER[allergy.severity] || "urgent";

    let best = null;

    // 1. The drug IS the thing they react to.
    if (terms.some((t) => t === allergyTerm)) {
      best = {
        kind: MATCH_KIND.INGREDIENT,
        tier: severityTier,
        detail: `${medicine.name} is ${allergy.substance}`,
      };
    }

    // 2. Same family — "allergic to penicillin", prescribed amoxicillin.
    if (!best && allergyGroup && groups.includes(allergyGroup)) {
      best = {
        kind: MATCH_KIND.GROUP,
        tier: severityTier,
        detail: `${medicine.name} is one of the ${labelFor(allergyGroup)}`,
      };
    }

    // 3. A related family.
    if (!best && allergyGroup) {
      for (const edge of crossReactionsFrom(allergyGroup)) {
        if (!groups.includes(edge.to)) continue;
        // Cross-reactivity is capped below critical, unless the recorded reaction was anaphylaxis.
        const tier =
          allergy.severity === "anaphylaxis"
            ? "critical"
            : higherTier(edge.tier, "caution") === "critical"
              ? "urgent"
              : edge.tier;
        best = { kind: MATCH_KIND.CROSS_REACTIVE, tier, detail: edge.reason };
        break;
      }
    }

    // 4. The names simply look alike. Lowest confidence, said so.
    if (!best && terms.some((t) => namesLookAlike(allergyTerm, t))) {
      best = {
        kind: MATCH_KIND.NAME,
        tier: "caution",
        detail: `The recorded allergy "${allergy.substance}" resembles this medicine's name`,
      };
    }

    if (!best) continue;

    alerts.push({
      type: "drug-allergy",
      tier: best.tier,
      matchKind: best.kind,
      title:
        best.tier === "critical"
          ? `${allergy.severity === "anaphylaxis" ? "Anaphylaxis risk" : "Severe allergy"}: ${allergy.substance}`
          : `Allergy recorded: ${allergy.substance}`,
      message: best.detail,
      details: [
        `Recorded reaction: ${allergy.reaction || "not described"}`,
        `Severity: ${allergy.severity}`,
        best.kind === MATCH_KIND.NAME
          ? "Matched on the medicine name only — check this is the same drug."
          : best.kind === MATCH_KIND.CROSS_REACTIVE
            ? "Related drug family, not the same drug."
            : "Direct match.",
      ],
      substance: allergy.substance,
      severity: allergy.severity,
      medicineName: medicine.name,
    });
  }

  return alerts;
}

/** Duplicate therapy against active medicines, matched by ingredient rather than brand. */
export function checkDuplicateTherapy(medicine, activeMedicines = []) {
  const terms = new Set(medicineTerms(medicine));
  const alerts = [];

  for (const active of activeMedicines) {
    const activeTerms = medicineTerms(active);
    const shared = activeTerms.filter((t) => terms.has(t));
    if (shared.length === 0) continue;

    const sameName =
      normaliseSubstance(active.name) === normaliseSubstance(medicine.name);

    alerts.push({
      type: "duplicate-therapy",
      tier: "urgent",
      title: sameName ? "Already prescribed" : "Same drug, different name",
      message: sameName
        ? `${medicine.name} is already on this patient's active list.`
        : `${medicine.name} and ${active.name} both contain ${shared.join(", ")}.`,
      details: [
        active.prescribedOn
          ? `Active since ${active.prescribedOn}`
          : "Currently active",
        active.prescribedBy ? `Prescribed by ${active.prescribedBy}` : "",
        "Two sources of the same drug means double the dose.",
      ].filter(Boolean),
      medicineName: medicine.name,
      conflictsWith: active.name,
      sharedIngredients: shared,
    });
  }

  return alerts;
}

/** All alerts for one prescription line, strongest first, with the highest tier. */
export function checkPrescriptionLine({
  medicine,
  allergies = [],
  activeMedicines = [],
}) {
  const alerts = [
    ...checkDrugAllergy(medicine, allergies),
    ...checkDuplicateTherapy(medicine, activeMedicines),
  ].sort((a, b) => TIER_RANK[b.tier] - TIER_RANK[a.tier]);

  const highestTier = alerts.reduce(
    (acc, a) => higherTier(acc, a.tier),
    "normal",
  );

  return {
    alerts,
    highestTier,
    // Decided server-side so the client cannot disagree about what needs a reason.
    requiresOverrideReason: highestTier === "critical",
    blocked: highestTier === "critical",
  };
}

/** Check a whole prescription; each line is also compared with earlier lines for duplicates. */
export function checkPrescription({
  lines = [],
  allergies = [],
  activeMedicines = [],
}) {
  const results = [];
  const seenSoFar = [];

  for (const line of lines) {
    const result = checkPrescriptionLine({
      medicine: line.medicine,
      allergies,
      activeMedicines: [...activeMedicines, ...seenSoFar],
    });
    results.push({
      lineId: line.id ?? null,
      medicine: line.medicine.name,
      ...result,
    });
    seenSoFar.push(line.medicine);
  }

  const highestTier = results.reduce(
    (acc, r) => higherTier(acc, r.highestTier),
    "normal",
  );

  return {
    lines: results,
    highestTier,
    requiresOverrideReason: highestTier === "critical",
    blocked: highestTier === "critical",
    alertCount: results.reduce((n, r) => n + r.alerts.length, 0),
  };
}

/** Alert when allergies were never asked about ("none on file" is not "none known"). */
export function checkAllergyStatus({ allergiesRecorded }) {
  if (allergiesRecorded) return null;
  return {
    type: "allergy-status",
    tier: "urgent",
    title: "Allergies not recorded",
    message:
      "Nobody has asked this patient about allergies. That is not the same as them having none.",
    details: [
      "Ask before prescribing, and record the answer — including if it is none.",
    ],
  };
}

export { TIER_RANK, higherTier, SEVERITY_TIER };
