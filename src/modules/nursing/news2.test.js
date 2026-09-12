import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateNews2,
  bandFor,
  compareToPrevious,
  CONSCIOUSNESS,
  RISK_BANDS,
} from "./news2.js";

/**
 * These assertions are checked against the published NEWS2 chart, boundary by
 * boundary. An off-by-one here is not a rounding error — it is a patient in the
 * wrong escalation band.
 */

/** A completely normal adult. */
const normal = {
  respiratoryRate: 16,
  spo2: 98,
  onOxygen: false,
  systolic: 120,
  pulse: 72,
  consciousness: CONSCIOUSNESS.ALERT,
  temperatureC: 36.8,
};

test("a well patient scores zero and needs only routine observation", () => {
  const r = calculateNews2(normal);
  assert.equal(r.complete, true);
  assert.equal(r.total, 0);
  assert.equal(r.band.key, "none");
  assert.equal(r.band.tier, "normal");
});

// ---------------------------------------------------------------------------
// Boundaries — every threshold, from both sides
// ---------------------------------------------------------------------------

test("respiratory rate thresholds", () => {
  const at = (rr) => calculateNews2({ ...normal, respiratoryRate: rr }).parameters.respiratoryRate.score;
  assert.equal(at(8), 3);
  assert.equal(at(9), 1);
  assert.equal(at(11), 1);
  assert.equal(at(12), 0);
  assert.equal(at(20), 0);
  assert.equal(at(21), 2);
  assert.equal(at(24), 2);
  assert.equal(at(25), 3);
});

test("oxygen saturation thresholds on Scale 1", () => {
  const at = (s) => calculateNews2({ ...normal, spo2: s }).parameters.spo2.score;
  assert.equal(at(91), 3);
  assert.equal(at(92), 2);
  assert.equal(at(93), 2);
  assert.equal(at(94), 1);
  assert.equal(at(95), 1);
  assert.equal(at(96), 0);
  assert.equal(at(100), 0);
});

test("systolic blood pressure thresholds, including the high end", () => {
  const at = (s) => calculateNews2({ ...normal, systolic: s }).parameters.systolic.score;
  assert.equal(at(90), 3);
  assert.equal(at(91), 2);
  assert.equal(at(100), 2);
  assert.equal(at(101), 1);
  assert.equal(at(110), 1);
  assert.equal(at(111), 0);
  assert.equal(at(219), 0);
  // The top end scores too — severe hypertension is not a normal finding.
  assert.equal(at(220), 3);
});

test("pulse thresholds, both bradycardia and tachycardia", () => {
  const at = (p) => calculateNews2({ ...normal, pulse: p }).parameters.pulse.score;
  assert.equal(at(40), 3);
  assert.equal(at(41), 1);
  assert.equal(at(50), 1);
  assert.equal(at(51), 0);
  assert.equal(at(90), 0);
  assert.equal(at(91), 1);
  assert.equal(at(110), 1);
  assert.equal(at(111), 2);
  assert.equal(at(130), 2);
  assert.equal(at(131), 3);
});

test("temperature thresholds", () => {
  const at = (t) => calculateNews2({ ...normal, temperatureC: t }).parameters.temperatureC.score;
  assert.equal(at(35.0), 3);
  assert.equal(at(35.1), 1);
  assert.equal(at(36.0), 1);
  assert.equal(at(36.1), 0);
  assert.equal(at(38.0), 0);
  assert.equal(at(38.1), 1);
  assert.equal(at(39.0), 1);
  assert.equal(at(39.1), 2);
});

test("anything other than Alert scores 3", () => {
  const at = (c) => calculateNews2({ ...normal, consciousness: c }).parameters.consciousness.score;
  assert.equal(at(CONSCIOUSNESS.ALERT), 0);
  assert.equal(at(CONSCIOUSNESS.CONFUSION), 3);
  assert.equal(at(CONSCIOUSNESS.VOICE), 3);
  assert.equal(at(CONSCIOUSNESS.PAIN), 3);
  assert.equal(at(CONSCIOUSNESS.UNRESPONSIVE), 3);
});

test("being on oxygen scores 2 in itself", () => {
  assert.equal(calculateNews2({ ...normal, onOxygen: true }).parameters.onOxygen.score, 2);
  assert.equal(calculateNews2({ ...normal, onOxygen: false }).parameters.onOxygen.score, 0);
});

// ---------------------------------------------------------------------------
// Scale 2 — the one that is dangerous to get wrong
// ---------------------------------------------------------------------------

test("Scale 2 scores a high saturation ON OXYGEN as a problem", () => {
  // For a CO2 retainer, 96% on oxygen is over-oxygenation heading towards
  // respiratory depression. On Scale 1 the same number is a perfect score.
  const scale1 = calculateNews2({ ...normal, spo2: 96, onOxygen: true });
  const scale2 = calculateNews2({ ...normal, spo2: 96, onOxygen: true, useScale2: true });

  assert.equal(scale1.parameters.spo2.score, 0);
  assert.equal(scale2.parameters.spo2.score, 2);
  assert.equal(scale2.scale, 2);
});

test("Scale 2 thresholds", () => {
  const at = (s, ox) =>
    calculateNews2({ ...normal, spo2: s, onOxygen: ox, useScale2: true }).parameters.spo2.score;
  assert.equal(at(83, false), 3);
  assert.equal(at(84, false), 2);
  assert.equal(at(85, false), 2);
  assert.equal(at(86, false), 1);
  assert.equal(at(87, false), 1);
  assert.equal(at(88, false), 0);
  assert.equal(at(92, false), 0);
  // On air, anything at or above 93 is fine.
  assert.equal(at(93, false), 0);
  assert.equal(at(99, false), 0);
  // On oxygen, the same numbers climb.
  assert.equal(at(93, true), 1);
  assert.equal(at(94, true), 1);
  assert.equal(at(95, true), 2);
  assert.equal(at(96, true), 2);
  assert.equal(at(97, true), 3);
});

test("Scale 1 is the default — Scale 2 must be asked for", () => {
  // Applying Scale 2 by accident scores a deteriorating patient as well.
  assert.equal(calculateNews2(normal).scale, 1);
});

// ---------------------------------------------------------------------------
// Bands and the single-parameter rule
// ---------------------------------------------------------------------------

test("band boundaries", () => {
  assert.equal(bandFor(0, 0).key, "none");
  assert.equal(bandFor(1, 1).key, "low");
  assert.equal(bandFor(4, 2).key, "low");
  assert.equal(bandFor(5, 2).key, "medium");
  assert.equal(bandFor(6, 2).key, "medium");
  assert.equal(bandFor(7, 2).key, "high");
  assert.equal(bandFor(20, 3).key, "high");
});

/**
 * The rule that catches the patient a plain total would miss.
 */
test("one extreme parameter outranks a low total", () => {
  // Respiratory rate 7, everything else perfect. Total is 3 — which as a plain
  // total reads "low, recheck in six hours". It is not low.
  const r = calculateNews2({ ...normal, respiratoryRate: 7 });
  assert.equal(r.total, 3);
  assert.equal(r.band.key, "lowMedium");
  assert.equal(r.band.tier, "urgent");
  assert.match(r.band.monitoringFrequency, /1 hourly/);
  assert.deepEqual(r.redFlagParameters, ["respiratory rate"]);
});

test("a total of 3 spread across three parameters stays low", () => {
  // Three ones is genuinely different from a single three, and the bands say so.
  const r = calculateNews2({
    ...normal,
    respiratoryRate: 21, // 2
    pulse: 95, // 1
  });
  assert.equal(r.total, 3);
  assert.equal(r.band.key, "low");
  assert.deepEqual(r.redFlagParameters, []);
});

/**
 * The case this whole module exists for: six mediocre numbers that each pass
 * their own range check.
 */
test("THE CASE: early sepsis, where every single value looks survivable", () => {
  const r = calculateNews2({
    respiratoryRate: 22, // 2 — "a bit fast"
    spo2: 94, // 1 — "fine"
    onOxygen: false, // 0
    systolic: 104, // 1 — "a bit low"
    pulse: 112, // 2 — "a bit fast"
    consciousness: CONSCIOUSNESS.ALERT, // 0
    temperatureC: 38.4, // 1 — "a mild fever"
  });

  assert.equal(r.total, 7);
  assert.equal(r.band.key, "high");
  assert.equal(r.band.tier, "critical");
  assert.match(r.band.response, /Emergency assessment/);
  // And not one parameter on its own would have triggered anything.
  assert.deepEqual(r.redFlagParameters, []);
});

test("a peri-arrest patient scores at the top", () => {
  const r = calculateNews2({
    respiratoryRate: 30, // 3
    spo2: 88, // 3
    onOxygen: true, // 2
    systolic: 85, // 3
    pulse: 135, // 3
    consciousness: CONSCIOUSNESS.VOICE, // 3
    temperatureC: 34.8, // 3
  });
  assert.equal(r.total, 20);
  assert.equal(r.band.key, "high");
  assert.equal(r.redFlagParameters.length, 6);
});

// ---------------------------------------------------------------------------
// Incomplete observations
// ---------------------------------------------------------------------------

/**
 * A score computed from four of seven parameters is not a NEWS2 score. A nurse
 * reading "NEWS 2" cannot tell the respiratory rate was never taken.
 */
test("an incomplete set refuses to produce a total", () => {
  const r = calculateNews2({ respiratoryRate: 16, spo2: 98, pulse: 72 });
  assert.equal(r.complete, false);
  assert.equal(r.total, null);
  assert.equal(r.band, null);
  assert.ok(r.missing.includes("systolic"));
  assert.ok(r.missing.includes("temperatureC"));
  assert.ok(r.missing.includes("consciousness"));
  assert.ok(r.missing.includes("onOxygen"));
  // It still says what it could score, clearly labelled as partial.
  assert.equal(typeof r.partialTotal, "number");
  assert.ok(r.missingLabels.includes("blood pressure"));
});

test("onOxygen false is an answer; omitting it is not", () => {
  const answered = calculateNews2({ ...normal, onOxygen: false });
  assert.equal(answered.complete, true);

  const withoutOxygen = { ...normal };
  delete withoutOxygen.onOxygen;
  const unanswered = calculateNews2(withoutOxygen);
  assert.equal(unanswered.complete, false);
  assert.ok(unanswered.missing.includes("onOxygen"));
});

test("an empty set is incomplete rather than a zero score", () => {
  const r = calculateNews2({});
  assert.equal(r.complete, false);
  assert.equal(r.total, null);
  assert.equal(r.missing.length, 7);
});

test("malformed input never throws", () => {
  assert.doesNotThrow(() => calculateNews2());
  assert.doesNotThrow(() => calculateNews2(null));
  assert.doesNotThrow(() => calculateNews2({ respiratoryRate: "sixteen" }));
});

// ---------------------------------------------------------------------------
// Trend
// ---------------------------------------------------------------------------

test("a rise of two or more is flagged even inside a calm band", () => {
  // 1 to 3 is not a worrying band. It is a worrying direction, and that is the
  // signal a shift change loses.
  const before = calculateNews2({ ...normal, pulse: 95 }); // 1
  const after = calculateNews2({ ...normal, pulse: 95, respiratoryRate: 22 }); // 3

  const trend = compareToPrevious(after, before);
  assert.equal(trend.delta, 2);
  assert.equal(trend.direction, "worsening");
  assert.equal(trend.significantRise, true);
});

test("a rise of one is noted but not flagged", () => {
  const before = calculateNews2(normal);
  const after = calculateNews2({ ...normal, pulse: 95 });
  const trend = compareToPrevious(after, before);
  assert.equal(trend.delta, 1);
  assert.equal(trend.direction, "worsening");
  assert.equal(trend.significantRise, false);
});

test("improvement and no change are reported plainly", () => {
  const worse = calculateNews2({ ...normal, pulse: 120, respiratoryRate: 22 });
  const better = calculateNews2(normal);
  assert.equal(compareToPrevious(better, worse).direction, "improving");
  assert.equal(compareToPrevious(better, better).direction, "unchanged");
});

test("no trend is claimed when either set is incomplete", () => {
  const partial = calculateNews2({ pulse: 72 });
  assert.equal(compareToPrevious(calculateNews2(normal), partial), null);
  assert.equal(compareToPrevious(partial, calculateNews2(normal)), null);
});

test("every band carries the monitoring frequency and response verbatim", () => {
  for (const band of Object.values(RISK_BANDS)) {
    assert.ok(band.monitoringFrequency.length > 0, `${band.key} has no monitoring frequency`);
    assert.ok(band.response.length > 0, `${band.key} has no response`);
    assert.ok(["normal", "caution", "urgent", "critical"].includes(band.tier));
  }
});

/**
 * A value that cannot be read as a number must not fall through the thresholds
 * and land on 3. A typo would otherwise produce a confident high score for a
 * well patient — or, in the other direction, mask a sick one.
 */
test("an unreadable value counts as MISSING, never as a score of 3", () => {
  const r = calculateNews2({ ...normal, respiratoryRate: "sixteen" });
  assert.equal(r.complete, false, "the set must not claim to be complete");
  assert.equal(r.total, null, "and must not produce a total");
  assert.ok(r.missing.includes("respiratoryRate"));
  assert.equal(r.parameters.respiratoryRate, undefined, "no score is invented for it");
});

test("NaN and Infinity are treated the same way", () => {
  for (const bad of [NaN, Infinity, -Infinity, "", "  "]) {
    const r = calculateNews2({ ...normal, pulse: bad });
    assert.equal(r.complete, false, `pulse=${String(bad)} should be missing`);
  }
});
