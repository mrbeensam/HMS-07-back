import test from "node:test";
import assert from "node:assert/strict";

import {
  allergyFingerprint,
  remainingForLine,
  applyDispense,
  prescriptionStatusFrom,
  allergyConflicts,
} from "./dispenseRules.js";

// ---- The allergy fingerprint ------------------------------------------------
test("the fingerprint ignores order and capitalisation", () => {
  const a = allergyFingerprint(
    [
      { substance: "Penicillin", severity: "anaphylaxis" },
      { substance: "Sulfa", severity: "mild" },
    ],
    true,
  );
  const b = allergyFingerprint(
    [
      { substance: "sulfa", severity: "Mild" },
      { substance: " penicillin ", severity: "anaphylaxis" },
    ],
    true,
  );
  assert.equal(a, b);
});

/** The case it exists for: an allergy recorded while the dispensing screen is open. */
test("the fingerprint changes when an allergy is added", () => {
  const before = allergyFingerprint([], true);
  const after = allergyFingerprint(
    [{ substance: "Penicillin", severity: "anaphylaxis" }],
    true,
  );
  assert.notEqual(before, after);
});

test("the fingerprint changes when a severity changes", () => {
  assert.notEqual(
    allergyFingerprint([{ substance: "Penicillin", severity: "mild" }], true),
    allergyFingerprint(
      [{ substance: "Penicillin", severity: "anaphylaxis" }],
      true,
    ),
  );
});

/** "No known allergies" and "nobody asked" are opposite statements. */
test("the fingerprint distinguishes none-recorded from none-known", () => {
  assert.notEqual(allergyFingerprint([], false), allergyFingerprint([], true));
});

// ---- Line progress ----------------------------------------------------------
const line = (over = {}) => ({
  _id: "l1",
  medicineName: "Amoxil",
  quantity: 15,
  dispensedQuantity: 0,
  status: "pending",
  ...over,
});

test("handing over part of a course makes the line partially dispensed", () => {
  assert.deepEqual(applyDispense(line(), 10), {
    dispensedQuantity: 10,
    status: "partially_dispensed",
  });
});

test("handing over the rest completes it", () => {
  assert.deepEqual(
    applyDispense(
      line({ dispensedQuantity: 10, status: "partially_dispensed" }),
      5,
    ),
    { dispensedQuantity: 15, status: "dispensed" },
  );
});

/** Section 6.5: the pharmacist cannot change the dosage. Handing over more is changing it. */
test("more than the course is refused", () => {
  const r = applyDispense(
    line({ dispensedQuantity: 10, status: "partially_dispensed" }),
    6,
  );
  assert.equal(r.error.code, "OVER_DISPENSE");
  assert.match(r.error.message, /5 remaining/);
});

test("a line with no set quantity is closed by its first dispensing", () => {
  assert.deepEqual(applyDispense(line({ quantity: null }), 10), {
    dispensedQuantity: 10,
    status: "dispensed",
  });
});

test("a cancelled or finished line cannot be dispensed", () => {
  assert.equal(
    applyDispense(line({ status: "cancelled" }), 1).error.code,
    "LINE_CANCELLED",
  );
  assert.equal(
    applyDispense(line({ status: "dispensed", dispensedQuantity: 15 }), 1).error
      .code,
    "LINE_ALREADY_DISPENSED",
  );
  assert.equal(applyDispense(line(), 0).error.code, "INVALID_QUANTITY");
  assert.equal(applyDispense(line(), 2.5).error.code, "INVALID_QUANTITY");
});

test("remaining quantity per line", () => {
  assert.equal(remainingForLine(line({ dispensedQuantity: 4 })), 11);
  assert.equal(remainingForLine(line({ quantity: null })), null);
  assert.equal(remainingForLine(line({ status: "cancelled" })), 0);
});

// ---- Section 7: prescription state ------------------------------------------
test("prescription state follows its lines", () => {
  assert.equal(
    prescriptionStatusFrom([line(), line({ _id: "l2" })]),
    "pending_dispensing",
  );
  assert.equal(
    prescriptionStatusFrom([
      line({ status: "dispensed", dispensedQuantity: 15 }),
      line({ _id: "l2" }),
    ]),
    "partially_dispensed",
  );
  assert.equal(
    prescriptionStatusFrom([
      line({ status: "partially_dispensed", dispensedQuantity: 3 }),
    ]),
    "partially_dispensed",
  );
  assert.equal(
    prescriptionStatusFrom([
      line({ status: "dispensed" }),
      line({ _id: "l2", status: "cancelled" }),
    ]),
    "dispensed",
    "a cancelled line does not hold the prescription open",
  );
  assert.equal(
    prescriptionStatusFrom([line({ status: "cancelled" })]),
    "cancelled",
  );
});

// ---- Allergy conflicts at the counter ---------------------------------------
const penicillinAlert = {
  type: "drug-allergy",
  tier: "critical",
  substance: "Penicillin",
  title: "Anaphylaxis risk: penicillin",
  message: "Amoxicillin is a penicillin.",
};

/** Key case: an allergy recorded after prescribing was never seen by the prescriber, so it blocks. */
test("an allergy recorded after prescribing blocks the line", () => {
  const { blocked, acknowledged } = allergyConflicts([
    line({
      safetyAlerts: [],
      overrideReason: "",
      currentAlerts: [penicillinAlert],
    }),
  ]);
  assert.equal(blocked.length, 1);
  assert.equal(blocked[0].substance, "Penicillin");
  assert.equal(acknowledged.length, 0);
});

test("an alert the prescriber saw and overrode is acknowledged, not blocked", () => {
  const { blocked, acknowledged } = allergyConflicts([
    line({
      safetyAlerts: [{ ...penicillinAlert }],
      overrideReason: "Tolerated amoxicillin in 2024 under observation",
      overriddenByName: "Rajesh",
      currentAlerts: [penicillinAlert],
    }),
  ]);
  assert.equal(blocked.length, 0);
  assert.equal(acknowledged.length, 1);
  assert.match(acknowledged[0].overrideReason, /2024/);
});

test("an override for one substance does not cover a different, newer one", () => {
  const sulfa = {
    ...penicillinAlert,
    substance: "Cephalosporin",
    title: "Cross-reactivity: cephalosporin",
  };
  const { blocked } = allergyConflicts([
    line({
      safetyAlerts: [penicillinAlert],
      overrideReason: "Tolerated before",
      currentAlerts: [penicillinAlert, sulfa],
    }),
  ]);
  assert.equal(blocked.length, 1);
  assert.equal(blocked[0].substance, "Cephalosporin");
});

test("a frozen alert without a reason is not an override", () => {
  const { blocked } = allergyConflicts([
    line({
      safetyAlerts: [penicillinAlert],
      overrideReason: "  ",
      currentAlerts: [penicillinAlert],
    }),
  ]);
  assert.equal(blocked.length, 1);
});

test("non-critical alerts, and lines already finished, raise no conflict", () => {
  const caution = { ...penicillinAlert, tier: "caution" };
  const { blocked, acknowledged } = allergyConflicts([
    line({ currentAlerts: [caution] }),
    line({ _id: "l2", status: "dispensed", currentAlerts: [penicillinAlert] }),
    line({ _id: "l3", status: "cancelled", currentAlerts: [penicillinAlert] }),
  ]);
  assert.equal(blocked.length, 0);
  assert.equal(acknowledged.length, 0);
});
