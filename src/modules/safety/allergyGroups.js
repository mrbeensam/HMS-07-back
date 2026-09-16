/**
 * Drug allergy groups and cross-reactivity: a small conservative table, not a drug database.
 * Adding members is safe; adding a cross-reactivity edge is a clinical decision.
 */

/** Group → member substances, lowercase (both British/Indian spellings listed). */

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

  aminoglycoside: [
    "aminoglycoside",
    "gentamicin",
    "amikacin",
    "tobramycin",
    "streptomycin",
  ],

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

  statin: [
    "statin",
    "atorvastatin",
    "simvastatin",
    "rosuvastatin",
    "pravastatin",
  ],

  ace_inhibitor: [
    "ace inhibitor",
    "enalapril",
    "lisinopril",
    "ramipril",
    "captopril",
    "perindopril",
  ],

  iodinated_contrast: [
    "contrast",
    "iodinated contrast",
    "iohexol",
    "iopamidol",
    "ioversol",
  ],

  heparin: [
    "heparin",
    "enoxaparin",
    "dalteparin",
    "low molecular weight heparin",
  ],
});

/**
 * Cross-reactivity edges: allergy in `from`, prescription in `to` raises `tier`.
 * Never `critical` here; prior anaphylaxis upgrades the alert in the engine.
 */
export const CROSS_REACTIVITY = Object.freeze([
  {
    from: "penicillin",
    to: "cephalosporin",
    tier: "urgent",
    // Real rate is nearer 2% than the classic 10%: a warning, not a hard stop.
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
    // Around 1%, so deliberately below the cephalosporin edge.
    reason: "Carbapenems are beta-lactams, though cross-reaction is uncommon",
  },
  {
    from: "nsaid",
    to: "salicylate",
    tier: "urgent",
    // Mechanism-based: both inhibit COX-1.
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
    // Same-group edge: strong cross-reaction, including severe cutaneous reactions.
    reason:
      "Aromatic anticonvulsants cross-react, including in severe skin reactions",
  },
]);

/** Normalised substance → group, built once. */
const SUBSTANCE_TO_GROUP = new Map();
for (const [group, members] of Object.entries(ALLERGY_GROUPS)) {
  for (const member of members) {
    SUBSTANCE_TO_GROUP.set(member, group);
  }
}

/** Normalise a substance name for comparison, stripping strength, form and packaging words. */
export function normaliseSubstance(input) {
  return String(input || "")
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/\b\d+(\.\d+)?\s*(mg|mcg|g|ml|iu|units?|%)\b/g, " ")
    .replace(
      /\b(tab|tabs|tablet|tablets|cap|caps|capsule|capsules|syp|syrup|inj|injection|susp|suspension|cream|ointment|drops|gel)\b/g,
      " ",
    )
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

  // Allergies are often phrases ("sulpha drugs"): find a known member inside,
  // longest first so the most specific member wins.
  for (const [member, group] of [...SUBSTANCE_TO_GROUP.entries()].sort(
    (a, b) => b[0].length - a[0].length,
  )) {
    if (member.length < 5) continue; // "asa" inside "asacol" is not a match
    if (new RegExp(`\\b${member.replace(/[-\s]/g, "[-\\s]")}\\b`).test(n))
      return group;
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

/** Human-readable group names for alerts. */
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
