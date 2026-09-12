import {
  normaliseSubstance,
  groupFor,
  crossReactionsFrom,
  labelFor,
} from "./allergyGroups.js";

/**
 * The prescribing safety check.
 *
 * ---------------------------------------------------------------------------
 * Where this runs, and why there
 * ---------------------------------------------------------------------------
 * The source specification puts the allergy warning on the pharmacy dispensing
 * screen (MR-04, PH-03). That is the wrong end of the workflow to have it at
 * ONLY: by the time the pharmacist sees it the order exists, the doctor has
 * moved on to another patient, and correcting it means finding them again. In
 * practice the pharmacist overrides, or the patient waits.
 *
 * So this runs when the DOCTOR PRESCRIBES, with the patient still in the room.
 * The dispensing-side check is kept as well. Two nets, not one moved.
 *
 * ---------------------------------------------------------------------------
 * Tiering
 * ---------------------------------------------------------------------------
 * Interruptiveness is matched to how certain and how serious the finding is,
 * because an alert that fires too readily is one clinicians learn to dismiss
 * unread — and they dismiss the important one along with it.
 *
 *   critical  blocking, override needs a typed reason
 *             — the prescribed drug IS something they react to
 *   urgent    inline, must be acknowledged
 *             — cross-reactive family, or a duplicate of an active drug
 *   caution   inline, no interruption
 *             — matched on the free-text name alone, or a mild recorded allergy
 *
 * Nothing here decides anything on the clinician's behalf. It surfaces what is
 * known, says how it was matched, and records what they did about it.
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

/**
 * Everything a prescription could be matched against.
 *
 * A medicine is a brand name over one or more ingredients, and an allergy could
 * match any of them. "Augmentin" is amoxicillin plus clavulanic acid, and a
 * penicillin allergy has to catch it.
 */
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
  // An explicit group on the catalogue entry wins over anything inferred — it
  // is how a pharmacist corrects the table for a drug this module does not know.
  for (const g of medicine.allergyGroups || []) groups.add(g);
  return [...groups];
}

/**
 * Does a free-text allergy name look like this medicine?
 *
 * The fallback when neither side is in the group table. Recorded allergies are
 * whatever the patient said — "crocin", "that white tablet", "pain killer" — so
 * this is a containment check rather than equality, deliberately loose, and its
 * findings are only ever raised at `caution` with the reason stated.
 */
function namesLookAlike(allergyTerm, medicineTerm) {
  if (!allergyTerm || !medicineTerm) return false;
  if (allergyTerm === medicineTerm) return true;
  // Short tokens produce nonsense containment matches ("ana" in "panadol").
  if (allergyTerm.length < 5 || medicineTerm.length < 5) return false;
  return medicineTerm.includes(allergyTerm) || allergyTerm.includes(medicineTerm);
}

/**
 * Check one medicine against one patient's recorded allergies.
 *
 * Returns at most ONE alert per allergy — the strongest match. A doctor seeing
 * three alerts for the same penicillin allergy learns that this system repeats
 * itself, which is the first step towards not reading it.
 */
export function checkDrugAllergy(medicine, allergies = []) {
  const alerts = [];
  const terms = medicineTerms(medicine);
  const groups = medicineGroups(medicine);

  for (const allergy of allergies) {
    // Only drug allergies participate. A peanut allergy is important and
    // belongs on the banner; raising it against amoxicillin is noise.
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
        // Cross-reactivity is a possibility rather than a certainty, so it is
        // capped below a direct match — UNLESS the recorded reaction was
        // anaphylaxis, where the cost of being wrong is a death and the
        // interruption is worth it.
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

/**
 * Is the patient already on this?
 *
 * Duplicate therapy is the quiet one. Nobody intends it; it happens because a
 * patient is on a brand from one clinic and gets the generic from another, and
 * the double dose is invisible until they are in trouble. Matching is on the
 * INGREDIENT, not the brand, because that is the only level at which the
 * duplication is visible.
 */
export function checkDuplicateTherapy(medicine, activeMedicines = []) {
  const terms = new Set(medicineTerms(medicine));
  const alerts = [];

  for (const active of activeMedicines) {
    const activeTerms = medicineTerms(active);
    const shared = activeTerms.filter((t) => terms.has(t));
    if (shared.length === 0) continue;

    // Same brand prescribed twice in one sitting is a typo; the same
    // ingredient under two names is the dangerous case. Both are worth saying.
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
        active.prescribedOn ? `Active since ${active.prescribedOn}` : "Currently active",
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

/**
 * Everything known about one prescription line.
 *
 * The single entry point the prescribing screen calls. Returns alerts sorted
 * strongest-first, plus the highest tier present, so the caller decides once
 * how to present the whole set rather than per alert.
 */
export function checkPrescriptionLine({ medicine, allergies = [], activeMedicines = [] }) {
  const alerts = [
    ...checkDrugAllergy(medicine, allergies),
    ...checkDuplicateTherapy(medicine, activeMedicines),
  ].sort((a, b) => TIER_RANK[b.tier] - TIER_RANK[a.tier]);

  const highestTier = alerts.reduce((acc, a) => higherTier(acc, a.tier), "normal");

  return {
    alerts,
    highestTier,
    // Whether the SERVER will refuse this without a recorded override. Decided
    // here so the client cannot quietly disagree about what needs a reason.
    requiresOverrideReason: highestTier === "critical",
    blocked: highestTier === "critical",
  };
}

/**
 * The whole prescription.
 *
 * Checked as a set rather than line by line, because a duplicate within the
 * same prescription — two brands of the same salt written together — is only
 * visible when the lines are compared with each other.
 */
export function checkPrescription({ lines = [], allergies = [], activeMedicines = [] }) {
  const results = [];
  const seenSoFar = [];

  for (const line of lines) {
    const result = checkPrescriptionLine({
      medicine: line.medicine,
      allergies,
      // Compared against what is already active AND against the earlier lines
      // of this same prescription.
      activeMedicines: [...activeMedicines, ...seenSoFar],
    });
    results.push({ lineId: line.id ?? null, medicine: line.medicine.name, ...result });
    seenSoFar.push(line.medicine);
  }

  const highestTier = results.reduce((acc, r) => higherTier(acc, r.highestTier), "normal");

  return {
    lines: results,
    highestTier,
    requiresOverrideReason: highestTier === "critical",
    blocked: highestTier === "critical",
    alertCount: results.reduce((n, r) => n + r.alerts.length, 0),
  };
}

/**
 * The banner an allergy-unrecorded patient earns.
 *
 * Not an alert about a drug — an alert about a gap. Raised whenever prescribing
 * happens for a patient nobody has asked, because "no allergies on file" and
 * "nobody asked" are opposite statements and only one of them is safe to
 * prescribe against.
 */
export function checkAllergyStatus({ allergiesRecorded }) {
  if (allergiesRecorded) return null;
  return {
    type: "allergy-status",
    tier: "urgent",
    title: "Allergies not recorded",
    message:
      "Nobody has asked this patient about allergies. That is not the same as them having none.",
    details: ["Ask before prescribing, and record the answer — including if it is none."],
  };
}

export { TIER_RANK, higherTier, SEVERITY_TIER };
