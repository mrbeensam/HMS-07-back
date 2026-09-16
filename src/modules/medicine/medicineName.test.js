import test from "node:test";
import assert from "node:assert/strict";
import { nameWithStrength } from "./medicineName.js";

test("a brand that already ends with its strength only gains the unit", () => {
  assert.equal(nameWithStrength("Crocin 650", "650 mg"), "Crocin 650 mg");
  assert.equal(nameWithStrength("Pan 40", "40 mg"), "Pan 40 mg");
  assert.equal(
    nameWithStrength("Asthalin 2.5", "2.5 mg/2.5 mL"),
    "Asthalin 2.5 mg/2.5 mL",
  );
});

test("otherwise the strength is added in full", () => {
  assert.equal(nameWithStrength("Amoxil", "500 mg"), "Amoxil 500 mg");
  assert.equal(
    nameWithStrength("Augmentin 625 Duo", "625 mg"),
    "Augmentin 625 Duo 625 mg",
  );
  assert.equal(nameWithStrength("Pan 400", "40 mg"), "Pan 400 40 mg");
  assert.equal(
    nameWithStrength("Normal Saline", "500 mL"),
    "Normal Saline 500 mL",
  );
  assert.equal(nameWithStrength("Cetzine", ""), "Cetzine");
});
