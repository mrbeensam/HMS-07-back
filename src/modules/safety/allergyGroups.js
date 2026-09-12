/**
 * Drug allergy groups and cross-reactivity.
 *
 * ---------------------------------------------------------------------------
 * What this is, and what it is not
 * ---------------------------------------------------------------------------
 * This is a deliberately small, conservative table covering the drug families
 * that account for most serious allergic reactions in an Indian hospital. It is
 * NOT a pharmacological database and does not pretend to be one.
 *
 * It exists because the alternative is worse. Without it, "allergic to
 * penicillin" fails to stop a prescription for amoxicillin — which is a
 * penicillin — and the interception that the whole safety layer is built around
 * never fires. A partial table that catches the common families is a large
 * improvement on string equality; a system that waits for a complete
 * pharmacological dataset catches nothing in the meantime.
 *
 * The table's limits are made visible rather than hidden: anything not matched
 * here still produces a `caution` from the fuzzy name check, and the alert says
 * plainly that the match was on the name alone.
 *
 * ---------------------------------------------------------------------------
 * Maintenance
 * ---------------------------------------------------------------------------
 * Adding a member to a group is safe and should be done freely. Adding a
 * CROSS-REACTIVITY edge is a clinical decision — each one below carries the
 * reasoning for why it is there and at what tier, because a cross-reactivity
 * warning that fires too often is one that gets dismissed, taking the real ones
 * with it.
 */

/**
 * Group → the substances that belong to it.
 *
 * Names are stored lowercase and matched after normalisation, so "Amoxycillin",
 * "amoxicillin" and "AMOXICILLIN" all land in the same place — Indian
 * prescribing uses both spellings routinely.
 */
export const ALLERGY_GROUPS = Object.freeze({
  penicillin: [
    "penicillin",
    "penicillin g",
    "penicillin v",
    "benzylpenicillin",
    "benzathine penicillin",
    "amoxicillin",
    "amoxycillin",
    "ampicillin",
    "cloxacillin",
    "dicloxacillin",
    "flucloxacillin",
    "piperacillin",
    "ticarcillin",
    "carbenicillin",
    "augmentin",
    "co-amoxiclav",
    "amoxiclav",
  ],

  cephalosporin: [
    "cephalosporin",
    "cefixime",
    "ceftriaxone",
    "cefuroxime",
    "cephalexin",
    "cefalexin",
    "cefadroxil",
    "cefotaxime",
    "ceftazidime",
    "cefepime",
    "cefpodoxime",
    "cefoperazone",
    "cefazolin",
  ],

  carbapenem: ["carbapenem", "meropenem", "imipenem", "ertapenem", "doripenem"],

  sulfonamide: [
    "sulfonamide",
    "sulphonamide",
    "sulfa",
    "sulpha",
    "sulfamethoxazole",
    "cotrimoxazole",
    "co-trimoxazole",
    "trimethoprim",
    "sulfadiazine",
    "sulfasalazine",
  ],

  nsaid: [
    "nsaid",
    "ibuprofen",
    "diclofenac",
    "naproxen",
    "ketorolac",
    "indomethacin",
    "piroxicam",
    "aceclofenac",
    "mefenamic acid",
    "etoricoxib",
    "celecoxib",
    "nimesulide",
  ],

  salicylate: ["aspirin", "acetylsalicylic acid", "salicylate", "asa"],

  macrolide: [
    "macrolide",
    "azithromycin",
    "erythromycin",
    "clarithromycin",
    "roxithromycin",
  ],

  quinolone: [
    "quinolone",
    "fluoroquinolone",
    "ciprofloxacin",
    "levofloxacin",
    "ofloxacin",
    "moxifloxacin",
    "norfloxacin",
  ],

  tetracycline: ["tetracycline", "doxycycline", "minocycline"],

  aminoglycoside: ["aminoglycoside", "gentamicin", "amikacin", "tobramycin", "streptomycin"],

  opioid: [
    "opioid",
    "morphine",
    "tramadol",
    "codeine",
    "fentanyl",
    "pethidine",
    "buprenorphine",
    "oxycodone",
  ],

  anticonvulsant_aromatic: [
    "phenytoin",
    "carbamazepine",
    "oxcarbazepine",
    "phenobarbital",
    "phenobarbitone",
    "lamotrigine",
  ],

  statin: ["statin", "atorvastatin", "simvastatin", "rosuvastatin", "pravastatin"],

  ace_inhibitor: ["ace inhibitor", "enalapril", "lisinopril", "ramipril", "captopril", "perindopril"],

  iodinated_contrast: ["contrast", "iodinated contrast", "iohexol", "iopamidol", "ioversol"],

  heparin: ["heparin", "enoxaparin", "dalteparin", "low molecular weight heparin"],
});

/**
 * Cross-reactivity between groups.
 *
 * Each edge carries a tier and a reason. The tier is the alert level raised
 * when the patient's allergy is in `from` and the prescription is in `to`.
 *
 * `urgent` rather than `critical` throughout, on purpose: a cross-reaction is a
 * possibility, not a certainty, and raising it at the same level as a direct
 * match would teach clinicians that critical alerts are often wrong. The one
 * thing that does upgrade a cross-reactivity alert is a prior ANAPHYLAXIS —
 * handled in the engine, not here.
 */
export const CROSS_REACTIVITY = Object.freeze([
  {
    from: "penicillin",
    to: "cephalosporin",
    tier: "urgent",
    // The classic figure of 10% is now understood to be a large overestimate;
    // modern series put it closer to 2%, and lower again for later-generation
    // cephalosporins. Worth a warning, not worth a hard stop — treating it as
    // one has its own cost, because it pushes prescribers onto broader agents.
    reason: "Cephalosporins share a beta-lactam ring with penicillins",
  },
  {
    from: "cephalosporin",
    to: "penicillin",
    tier: "urgent",
    reason: "Penicillins share a beta-lactam ring with cephalosporins",
  },
  {
    from: "penicillin",
    to: "carbapenem",
    tier: "caution",
    // Cross-reactivity here is low — around 1% — so this sits below the
    // cephalosporin edge deliberately.
    reason: "Carbapenems are beta-lactams, though cross-reaction is uncommon",
  },
  {
    from: "nsaid",
    to: "salicylate",
    tier: "urgent",
    // Genuine and mechanism-based: both inhibit COX-1, so a patient who
    // reacted to one commonly reacts to the other.
    reason: "Aspirin and NSAIDs share the same COX-1 mechanism",
  },
  {
    from: "salicylate",
    to: "nsaid",
    tier: "urgent",
    reason: "NSAIDs and aspirin share the same COX-1 mechanism",
  },
  {
    from: "anticonvulsant_aromatic",
    to: "anticonvulsant_aromatic",
    tier: "urgent",
    // Aromatic anticonvulsants cross-react strongly, and the reactions
    // involved are the severe cutaneous ones — worth flagging even though
    // both drugs sit in the same group.
    reason: "Aromatic anticonvulsants cross-react, including in severe skin reactions",
  },
]);

/** Normalised substance → group, built once. */
const SUBSTANCE_TO_GROUP = new Map();
for (const [group, members] of Object.entries(ALLERGY_GROUPS)) {
  for (const member of members) {
    SUBSTANCE_TO_GROUP.set(member, group);
  }
}

/**
 * Normalises a substance name for comparison.
 *
 * Strips dosage, form and packaging noise, because an allergy is recorded as
 * whatever the patient said and a medicine is named as whatever the box says —
 * "Amoxicillin 500mg cap" and "amoxycillin" have to meet somewhere.
 */
export function normaliseSubstance(input) {
  return String(input || "")
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/\b\d+(\.\d+)?\s*(mg|mcg|g|ml|iu|units?|%)\b/g, " ")
    .replace(/\b(tab|tabs|tablet|tablets|cap|caps|capsule|capsules|syp|syrup|inj|injection|susp|suspension|cream|ointment|drops|gel)\b/g, " ")
    .replace(/[^a-z0-9\s-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** The group a substance belongs to, or null. */
export function groupFor(substance) {
  const n = normaliseSubstance(substance);
  if (!n) return null;

  const direct = SUBSTANCE_TO_GROUP.get(n);
  if (direct) return direct;

  // A recorded allergy is often a sentence, not a word: "penicillin injection",
  // "sulpha drugs", "all painkillers". Look for a known member inside it.
  //
  // Longest members first, so "benzathine penicillin" is not matched as plain
  // "penicillin" when both would hit — the more specific answer is the better
  // one to show.
  for (const [member, group] of [...SUBSTANCE_TO_GROUP.entries()].sort(
    (a, b) => b[0].length - a[0].length,
  )) {
    if (member.length < 5) continue; // "asa" inside "asacol" is not a match
    if (new RegExp(`\\b${member.replace(/[-\s]/g, "[-\\s]")}\\b`).test(n)) return group;
  }

  return null;
}

/** Cross-reactivity edges leading away from a group. */
export function crossReactionsFrom(group) {
  return CROSS_REACTIVITY.filter((edge) => edge.from === group);
}

/** Everything in a group, for display. */
export function membersOf(group) {
  return ALLERGY_GROUPS[group] ? [...ALLERGY_GROUPS[group]] : [];
}

/** Human-readable group name, for an alert a clinician reads under pressure. */
export const GROUP_LABELS = Object.freeze({
  penicillin: "penicillins",
  cephalosporin: "cephalosporins",
  carbapenem: "carbapenems",
  sulfonamide: "sulfa drugs",
  nsaid: "NSAIDs",
  salicylate: "aspirin and salicylates",
  macrolide: "macrolides",
  quinolone: "quinolones",
  tetracycline: "tetracyclines",
  aminoglycoside: "aminoglycosides",
  opioid: "opioids",
  anticonvulsant_aromatic: "aromatic anticonvulsants",
  statin: "statins",
  ace_inhibitor: "ACE inhibitors",
  iodinated_contrast: "iodinated contrast",
  heparin: "heparins",
});

export function labelFor(group) {
  return GROUP_LABELS[group] || group;
}
