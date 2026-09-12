import test from "node:test";
import assert from "node:assert/strict";
import {
  checkDrugAllergy,
  checkDuplicateTherapy,
  checkPrescriptionLine,
  checkPrescription,
  checkAllergyStatus,
  MATCH_KIND,
} from "./safetyEngine.js";
import { groupFor, normaliseSubstance, labelFor } from "./allergyGroups.js";

const med = (name, generic, ingredients = [], extra = {}) => ({
  name,
  genericName: generic,
  ingredients,
  ...extra,
});

const allergy = (substance, severity = "severe", reaction = "", category = "drug") => ({
  substance,
  severity,
  reaction,
  category,
});

// ---------------------------------------------------------------------------
// Normalisation
// ---------------------------------------------------------------------------

test("dosage, form and packaging noise is stripped before comparison", () => {
  assert.equal(normaliseSubstance("Amoxicillin 500mg Cap"), "amoxicillin");
  assert.equal(normaliseSubstance("PENICILLIN"), "penicillin");
  assert.equal(normaliseSubstance("Ibuprofen (400 mg) tablets"), "ibuprofen");
  assert.equal(normaliseSubstance("  Diclofenac   Gel  "), "diclofenac");
  assert.equal(normaliseSubstance(null), "");
});

test("Indian spelling variants land in the same group", () => {
  // Both spellings appear on Indian packaging, routinely, for the same drug.
  assert.equal(groupFor("amoxycillin"), "penicillin");
  assert.equal(groupFor("amoxicillin"), "penicillin");
  assert.equal(groupFor("sulpha"), "sulfonamide");
  assert.equal(groupFor("sulfa"), "sulfonamide");
});

test("an allergy recorded as a phrase still resolves", () => {
  // Allergies are recorded as whatever the patient said.
  assert.equal(groupFor("penicillin injection"), "penicillin");
  assert.equal(groupFor("sulpha drugs"), "sulfonamide");
  assert.equal(groupFor("allergic to ciprofloxacin"), "quinolone");
});

test("a short token inside an unrelated word is not a match", () => {
  assert.equal(groupFor("asacol"), null, "'asa' must not match inside 'asacol'");
  assert.equal(groupFor("something else entirely"), null);
});

// ---------------------------------------------------------------------------
// The interception this whole layer exists for
// ---------------------------------------------------------------------------

test("THE CASE: penicillin allergy, amoxicillin prescribed — blocked", () => {
  // Plain string equality would let this through. That is the failure the
  // group table exists to prevent.
  const alerts = checkDrugAllergy(
    med("Amoxil", "Amoxicillin", ["amoxicillin"]),
    [allergy("Penicillin", "anaphylaxis", "Throat swelling, 2019")],
  );

  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].tier, "critical");
  assert.equal(alerts[0].matchKind, MATCH_KIND.GROUP);
  assert.match(alerts[0].title, /Anaphylaxis risk/);
  assert.match(alerts[0].message, /penicillins/);
  assert.ok(alerts[0].details.some((d) => d.includes("Throat swelling")));
});

test("a combination brand is caught through its ingredients", () => {
  // Augmentin is amoxicillin + clavulanate. The brand name gives nothing away.
  const alerts = checkDrugAllergy(
    med("Augmentin 625", "Amoxicillin + Clavulanic acid", ["amoxicillin", "clavulanic acid"]),
    [allergy("penicillin", "severe")],
  );
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].tier, "critical");
});

test("severity decides how loudly a direct match is raised", () => {
  const m = med("Amoxil", "Amoxicillin", ["amoxicillin"]);
  assert.equal(checkDrugAllergy(m, [allergy("penicillin", "anaphylaxis")])[0].tier, "critical");
  assert.equal(checkDrugAllergy(m, [allergy("penicillin", "severe")])[0].tier, "critical");
  assert.equal(checkDrugAllergy(m, [allergy("penicillin", "moderate")])[0].tier, "urgent");
  // A mild rash fifteen years ago must not block an antibiotic. Blocking it is
  // how a patient ends up on a broader, worse-targeted drug for no reason.
  assert.equal(checkDrugAllergy(m, [allergy("penicillin", "mild")])[0].tier, "caution");
});

test("cross-reactivity is raised, but below a direct match", () => {
  const alerts = checkDrugAllergy(
    med("Taxim-O", "Cefixime", ["cefixime"]),
    [allergy("penicillin", "severe")],
  );
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].matchKind, MATCH_KIND.CROSS_REACTIVE);
  // Not critical — the modern cross-reaction figure is around 2%, and treating
  // it as a hard stop pushes prescribers onto broader agents for no gain.
  assert.equal(alerts[0].tier, "urgent");
  assert.match(alerts[0].message, /beta-lactam/);
});

test("a prior ANAPHYLAXIS does upgrade a cross-reactivity warning", () => {
  // The cost of being wrong changes, so the interruption is worth it.
  const alerts = checkDrugAllergy(
    med("Taxim-O", "Cefixime", ["cefixime"]),
    [allergy("penicillin", "anaphylaxis", "Collapsed, ICU admission")],
  );
  assert.equal(alerts[0].tier, "critical");
});

test("aspirin and NSAIDs cross-react in both directions", () => {
  const nsaidToAspirin = checkDrugAllergy(
    med("Ecosprin", "Aspirin", ["aspirin"]),
    [allergy("ibuprofen", "severe")],
  );
  assert.equal(nsaidToAspirin[0].matchKind, MATCH_KIND.CROSS_REACTIVE);

  const aspirinToNsaid = checkDrugAllergy(
    med("Voveran", "Diclofenac", ["diclofenac"]),
    [allergy("aspirin", "severe")],
  );
  assert.equal(aspirinToNsaid[0].matchKind, MATCH_KIND.CROSS_REACTIVE);
});

test("a fuzzy name match is raised at caution, and says it is only a name", () => {
  const alerts = checkDrugAllergy(
    med("Crocin Advance", "Paracetamol", ["paracetamol"]),
    [allergy("crocin", "moderate")],
  );
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].matchKind, MATCH_KIND.NAME);
  assert.equal(alerts[0].tier, "caution");
  assert.ok(alerts[0].details.some((d) => d.includes("name only")));
});

test("an unrelated drug produces nothing at all", () => {
  assert.deepEqual(
    checkDrugAllergy(med("Pan-40", "Pantoprazole", ["pantoprazole"]), [
      allergy("penicillin", "anaphylaxis"),
    ]),
    [],
  );
});

test("a food allergy does not fire against a drug", () => {
  // Important on the banner, noise against amoxicillin.
  assert.deepEqual(
    checkDrugAllergy(med("Amoxil", "Amoxicillin", ["amoxicillin"]), [
      allergy("peanuts", "anaphylaxis", "", "food"),
    ]),
    [],
  );
});

test("one allergy produces one alert, not three", () => {
  // A doctor shown three alerts for one penicillin allergy learns the system
  // repeats itself, which is the first step to not reading it.
  const alerts = checkDrugAllergy(
    med("Amoxicillin", "Amoxicillin", ["amoxicillin", "amoxycillin"]),
    [allergy("amoxicillin", "severe")],
  );
  assert.equal(alerts.length, 1);
});

test("two separate allergies produce two alerts", () => {
  const alerts = checkDrugAllergy(med("Augmentin", "Amoxicillin + Clavulanate", ["amoxicillin"]), [
    allergy("penicillin", "severe"),
    allergy("amoxicillin", "moderate"),
  ]);
  assert.equal(alerts.length, 2);
});

test("an explicit group on the catalogue entry is honoured", () => {
  // How a pharmacist corrects the table for a drug this module does not know.
  const alerts = checkDrugAllergy(
    med("Obscurabrand", "Unknown salt", ["unknownsalt"], { allergyGroups: ["penicillin"] }),
    [allergy("penicillin", "severe")],
  );
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].tier, "critical");
});

// ---------------------------------------------------------------------------
// Duplicate therapy
// ---------------------------------------------------------------------------

test("the same ingredient under two brand names is caught", () => {
  // The dangerous case: a brand from one clinic, the generic from another, and
  // a double dose nobody can see.
  const alerts = checkDuplicateTherapy(
    med("Dolo 650", "Paracetamol", ["paracetamol"]),
    [med("Calpol", "Paracetamol", ["paracetamol"], { prescribedBy: "Dr Iyer" })],
  );
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].tier, "urgent");
  assert.equal(alerts[0].title, "Same drug, different name");
  assert.match(alerts[0].message, /paracetamol/);
  assert.ok(alerts[0].details.some((d) => d.includes("Dr Iyer")));
});

test("the same brand twice is called out as already prescribed", () => {
  const alerts = checkDuplicateTherapy(
    med("Dolo 650", "Paracetamol", ["paracetamol"]),
    [med("Dolo 650", "Paracetamol", ["paracetamol"])],
  );
  assert.equal(alerts[0].title, "Already prescribed");
});

test("different drugs produce no duplicate alert", () => {
  assert.deepEqual(
    checkDuplicateTherapy(med("Dolo 650", "Paracetamol", ["paracetamol"]), [
      med("Pan-40", "Pantoprazole", ["pantoprazole"]),
    ]),
    [],
  );
});

// ---------------------------------------------------------------------------
// Composition
// ---------------------------------------------------------------------------

test("a line reports its highest tier and whether it is blocked", () => {
  const result = checkPrescriptionLine({
    medicine: med("Amoxil", "Amoxicillin", ["amoxicillin"]),
    allergies: [allergy("penicillin", "anaphylaxis")],
  });
  assert.equal(result.highestTier, "critical");
  assert.equal(result.blocked, true);
  assert.equal(result.requiresOverrideReason, true);
});

test("a caution-only line is not blocked", () => {
  const result = checkPrescriptionLine({
    medicine: med("Amoxil", "Amoxicillin", ["amoxicillin"]),
    allergies: [allergy("penicillin", "mild", "Mild rash as a child")],
  });
  assert.equal(result.highestTier, "caution");
  assert.equal(result.blocked, false);
  assert.equal(result.requiresOverrideReason, false);
});

test("a clean line raises nothing", () => {
  const result = checkPrescriptionLine({
    medicine: med("Pan-40", "Pantoprazole", ["pantoprazole"]),
    allergies: [allergy("penicillin", "anaphylaxis")],
  });
  assert.deepEqual(result.alerts, []);
  assert.equal(result.highestTier, "normal");
  assert.equal(result.blocked, false);
});

test("alerts come back strongest first", () => {
  const result = checkPrescriptionLine({
    medicine: med("Amoxil", "Amoxicillin", ["amoxicillin"]),
    allergies: [allergy("amoxil", "mild"), allergy("penicillin", "anaphylaxis")],
  });
  assert.equal(result.alerts[0].tier, "critical");
});

// A duplicate WITHIN one prescription is only visible when the lines are
// compared with each other, which is why the whole set is checked at once.
test("two brands of the same salt in one prescription are caught", () => {
  const result = checkPrescription({
    lines: [
      { id: "1", medicine: med("Dolo 650", "Paracetamol", ["paracetamol"]) },
      { id: "2", medicine: med("Calpol 650", "Paracetamol", ["paracetamol"]) },
    ],
  });
  assert.equal(result.alertCount, 1);
  assert.equal(result.lines[1].alerts[0].type, "duplicate-therapy");
  assert.equal(result.highestTier, "urgent");
  assert.equal(result.blocked, false);
});

test("a whole prescription reports the strongest finding across all lines", () => {
  const result = checkPrescription({
    lines: [
      { id: "1", medicine: med("Pan-40", "Pantoprazole", ["pantoprazole"]) },
      { id: "2", medicine: med("Amoxil", "Amoxicillin", ["amoxicillin"]) },
    ],
    allergies: [allergy("penicillin", "anaphylaxis")],
  });
  assert.equal(result.highestTier, "critical");
  assert.equal(result.blocked, true);
  assert.deepEqual(result.lines[0].alerts, []);
  assert.equal(result.lines[1].alerts.length, 1);
});

test("an empty prescription is clean, not an error", () => {
  const result = checkPrescription({ lines: [] });
  assert.equal(result.highestTier, "normal");
  assert.equal(result.blocked, false);
  assert.equal(result.alertCount, 0);
});

// ---------------------------------------------------------------------------
// The gap alert
// ---------------------------------------------------------------------------

test("prescribing for a patient nobody has asked raises the gap", () => {
  const alert = checkAllergyStatus({ allergiesRecorded: false });
  assert.ok(alert);
  assert.equal(alert.tier, "urgent");
  assert.match(alert.message, /not the same as them having none/);
});

test("a patient asked and recorded as having none raises nothing", () => {
  assert.equal(checkAllergyStatus({ allergiesRecorded: true }), null);
});

// ---------------------------------------------------------------------------
// Robustness — this code runs on whatever the register contains
// ---------------------------------------------------------------------------

test("missing and malformed input never throws", () => {
  assert.doesNotThrow(() => checkDrugAllergy({ name: "X" }, []));
  assert.doesNotThrow(() => checkDrugAllergy({ name: "X" }, [{ substance: null }]));
  assert.doesNotThrow(() => checkDrugAllergy({}, [allergy("penicillin")]));
  assert.doesNotThrow(() => checkPrescriptionLine({ medicine: { name: "" } }));
  assert.doesNotThrow(() => checkDuplicateTherapy({ name: "X" }, [{}]));
});

test("an allergy with no substance is skipped rather than matching everything", () => {
  const alerts = checkDrugAllergy(med("Amoxil", "Amoxicillin", ["amoxicillin"]), [
    { substance: "", severity: "severe" },
    { substance: "   ", severity: "severe" },
  ]);
  assert.deepEqual(alerts, []);
});

test("group labels read as a clinician would say them", () => {
  assert.equal(labelFor("penicillin"), "penicillins");
  assert.equal(labelFor("sulfonamide"), "sulfa drugs");
  assert.equal(labelFor("nsaid"), "NSAIDs");
});
