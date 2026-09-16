import test from "node:test";
import assert from "node:assert/strict";
import { computeEsi, countResources, dangerZone, compareBoard } from "./esi.js";

test("A: a life-saving intervention is ESI 1, whatever else is true", () => {
  const r = computeEsi({
    lifeSavingIntervention: true,
    painScore: 2,
    expectedResources: [],
  });
  assert.equal(r.level, 1);
  assert.equal(r.decisionPoint, "A");
});

test("B: a high-risk situation is ESI 2", () => {
  assert.equal(computeEsi({ highRisk: true }).level, 2);
});

test("B: new confusion is ESI 2", () => {
  assert.equal(computeEsi({ alteredMentalStatus: true }).level, 2);
});

/** The order is the algorithm: severe pain is asked before resources are counted. */
test("B: severe pain with no resources is ESI 2, not ESI 5", () => {
  const r = computeEsi({ painScore: 8, expectedResources: [] });
  assert.equal(r.level, 2);
  assert.match(r.reasons.join(" "), /Severe pain \(8\/10\)/);
});

test("pain of 6 is not severe", () => {
  assert.equal(computeEsi({ painScore: 6, expectedResources: [] }).level, 5);
});

test("C: no resources is ESI 5, one is ESI 4", () => {
  assert.equal(computeEsi({ expectedResources: [] }).level, 5);
  assert.equal(computeEsi({ expectedResources: ["labs"] }).level, 4);
});

test("resources are counted by category, and a complex procedure counts as two", () => {
  assert.equal(countResources(["labs", "labs", "labs"]), 1);
  assert.equal(countResources(["labs", "ecg_xray"]), 2);
  assert.equal(countResources(["complex_procedure"]), 2);
  assert.equal(countResources(["oral_meds", "tetanus"]), 0, "not resources");
});

test("D: two resources with normal vitals is ESI 3", () => {
  const r = computeEsi({
    expectedResources: ["labs", "advanced_imaging"],
    vitals: { pulse: 88, respiratoryRate: 16, spo2: 98 },
    ageYears: 40,
  });
  assert.equal(r.level, 3);
  assert.equal(r.decisionPoint, "D");
});

test("D: two resources with danger-zone vitals suggests ESI 2", () => {
  const r = computeEsi({
    expectedResources: ["labs", "iv_fluids"],
    vitals: { pulse: 118, respiratoryRate: 24, spo2: 95 },
    ageYears: 40,
  });
  assert.equal(r.level, 2);
  assert.match(r.reasons.join(" "), /pulse 118/);
  assert.equal(r.dangerZone.length, 2);
});

test("an oxygen saturation under 92% is in the danger zone at any age", () => {
  assert.equal(
    dangerZone({ vitals: { spo2: 90 }, ageYears: 60 }).found.length,
    1,
  );
});

/** Adult limits on a toddler would up-triage every well child. */
test("paediatric danger-zone limits are used for children", () => {
  const toddler = computeEsi({
    expectedResources: ["labs", "ecg_xray"],
    vitals: { pulse: 150, respiratoryRate: 34 },
    ageYears: 2,
  });
  assert.equal(
    toddler.level,
    3,
    "150 is under the 160 limit for 3 months to 3 years",
  );
  const adult = computeEsi({
    expectedResources: ["labs", "ecg_xray"],
    vitals: { pulse: 150, respiratoryRate: 34 },
    ageYears: 30,
  });
  assert.equal(adult.level, 2);
});

test("fever in a neonate is a danger sign", () => {
  const r = computeEsi({
    expectedResources: ["labs", "ecg_xray"],
    vitals: { temperatureC: 38.4 },
    ageYears: 12 / 365.25,
  });
  assert.equal(r.level, 2);
  assert.match(r.reasons.join(" "), /neonate/);
});

test("unrecorded vitals at D are stated, not assumed normal", () => {
  const r = computeEsi({ expectedResources: ["labs", "ecg_xray"], vitals: {} });
  assert.equal(r.level, 3);
  assert.match(r.reasons.join(" "), /not recorded/);
});

/** Arrival order is how the chest pain waits behind four sprained ankles. */
test("the board: untriaged first, then acuity, then longest wait — never arrival alone", () => {
  const rows = [
    { id: "ankle-early", esiLevel: 5, arrivedAt: "2026-09-14T08:00:00Z" },
    { id: "chest-late", esiLevel: 2, arrivedAt: "2026-09-14T09:00:00Z" },
    { id: "new-arrival", esiLevel: null, arrivedAt: "2026-09-14T09:30:00Z" },
    { id: "chest-earlier", esiLevel: 2, arrivedAt: "2026-09-14T08:30:00Z" },
  ];
  assert.deepEqual(
    rows.sort(compareBoard).map((r) => r.id),
    ["new-arrival", "chest-earlier", "chest-late", "ankle-early"],
  );
});
