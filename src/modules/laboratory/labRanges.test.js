import test from "node:test";
import assert from "node:assert/strict";

import {
  FLAGS,
  exactAgeYears,
  selectRange,
  parseNumeric,
  flagParameter,
  deltaCheck,
  interpretResults,
  checkTestDefinition,
} from "./labRanges.js";
import { STANDARD_LAB_TESTS } from "./labCatalog.js";

const find = (testCode, paramCode) =>
  STANDARD_LAB_TESTS.find((t) => t.code === testCode).parameters.find((p) => p.code === paramCode);

const K = find("RFT", "K");
const HB = find("CBC", "HB");
const CREAT = find("RFT", "CREAT");
const TNI = find("TROP", "TNI");
const GLU = find("RBS", "GLU_R");
const MPAG = find("MP", "MPAG");
const NS1 = find("DENGUE", "NS1");

const adultMan = { sex: "male", ageYears: 45 };
const adultWoman = { sex: "female", ageYears: 45 };

// ---- Critical values -------------------------------------------------------

test("a potassium of 6.8 is critical, not merely high", () => {
  const r = flagParameter(K, "6.8", adultMan);
  assert.equal(r.flag, FLAGS.CRITICAL_HIGH);
  assert.equal(r.isCritical, true);
});

test("a panic threshold is inclusive — 6.5 exactly is critical", () => {
  // Over-calling at the boundary costs a phone call. Under-calling costs more.
  assert.equal(flagParameter(K, "6.5", adultMan).flag, FLAGS.CRITICAL_HIGH);
});

test("a potassium of 5.3 is high and not critical", () => {
  const r = flagParameter(K, "5.3", adultMan);
  assert.equal(r.flag, FLAGS.HIGH);
  assert.equal(r.isCritical, false);
  assert.equal(r.isAbnormal, true);
});

test("the normal range is inclusive at both ends", () => {
  assert.equal(flagParameter(K, "3.5", adultMan).flag, FLAGS.NORMAL);
  assert.equal(flagParameter(K, "5.1", adultMan).flag, FLAGS.NORMAL);
});

// ---- Sex and age -----------------------------------------------------------

test("a haemoglobin of 12.5 is normal for a woman and low for a man", () => {
  assert.equal(flagParameter(HB, "12.5", adultWoman).flag, FLAGS.NORMAL);
  assert.equal(flagParameter(HB, "12.5", adultMan).flag, FLAGS.LOW);
});

test("a newborn's haemoglobin of 17 is normal; the adult range would flag it", () => {
  const newborn = { sex: "female", ageYears: 5 / 365.25 };
  const r = flagParameter(HB, "17", newborn);
  assert.equal(r.flag, FLAGS.NORMAL);
  assert.match(r.range.basis, /under 29 days|days/);
  assert.equal(flagParameter(HB, "17", adultWoman).flag, FLAGS.HIGH);
});

test("a five-year-old gets the childhood band, whatever their sex", () => {
  const r = flagParameter(HB, "11.0", { sex: "male", ageYears: 5 });
  assert.equal(r.flag, FLAGS.NORMAL);
  assert.equal(r.range.low, 10.5);
});

/**
 * THE CASE: age not recorded.
 *
 * The easy implementation falls back to the adult range. For a child brought
 * in without a date of birth that silently flags a normal result, or passes an
 * abnormal one. Instead there is no low/high flag, a reason is given — and the
 * panic thresholds are STILL applied, because they do not depend on age.
 */
test("with no age recorded, no range is assumed — but critical values still fire", () => {
  const unknownAge = { sex: "female", ageYears: null };
  const normalish = flagParameter(HB, "11.0", unknownAge);
  assert.equal(normalish.flag, FLAGS.NONE);
  assert.equal(normalish.range, null);
  assert.match(normalish.rangeNote, /age is not recorded/);

  const severe = flagParameter(HB, "5.9", unknownAge);
  assert.equal(severe.flag, FLAGS.CRITICAL_LOW);
  assert.equal(severe.isCritical, true);
});

test("an age-independent range still applies when age is unknown", () => {
  assert.equal(flagParameter(K, "5.3", { sex: "male", ageYears: null }).flag, FLAGS.HIGH);
});

test("sex recorded as other with only sex-specific ranges gets no range, and says why", () => {
  const r = flagParameter(find("LFT", "ALT"), "40", { sex: "other", ageYears: 30 });
  assert.equal(r.flag, FLAGS.NONE);
  assert.match(r.rangeNote, /depends on sex/);
});

test("age bands are half-open — twelve exactly is the adult band", () => {
  const sel = selectRange(HB, { sex: "male", ageYears: 12 });
  assert.equal(sel.range.low, 13.0);
});

test("exact age is fractional, so neonates are not all 'zero'", () => {
  const asOf = new Date("2026-09-14T00:00:00Z");
  const threeWeeks = exactAgeYears({ dateOfBirth: new Date("2026-08-24T00:00:00Z") }, asOf);
  const elevenMonths = exactAgeYears({ dateOfBirth: new Date("2025-10-14T00:00:00Z") }, asOf);
  assert.ok(threeWeeks < 0.08);
  assert.ok(elevenMonths > 0.5);
  assert.equal(exactAgeYears({ approximateAgeYears: 1, approximateAgeMonths: 6 }), 1.5);
  assert.equal(exactAgeYears({}), null);
});

// ---- Reading the value -----------------------------------------------------

/**
 * The NEWS2 lesson, again. `Number("")` is 0 and `Number("  ")` is 0 — a
 * potassium of zero is a critical low for a sample nobody ran.
 */
test("an empty or blank value is missing, never zero", () => {
  assert.equal(flagParameter(K, "", adultMan).missing, true);
  assert.equal(flagParameter(K, "   ", adultMan).missing, true);
  assert.equal(flagParameter(K, null, adultMan).missing, true);
  assert.equal(flagParameter(K, undefined, adultMan).missing, true);
});

test("an unreadable value is refused rather than guessed", () => {
  assert.equal(flagParameter(K, "five", adultMan).invalid, true);
  assert.equal(flagParameter(K, "5.1 mmol", adultMan).invalid, true);
  // 1200 in one locale, 1.2 in another.
  assert.equal(flagParameter(GLU, "1,200", adultMan).invalid, true);
  assert.match(flagParameter(K, "5..1", adultMan).reason, /not a number/);
});

test("numbers parse with or without a leading digit", () => {
  assert.equal(parseNumeric(".5").value, 0.5);
  assert.equal(parseNumeric("4.").value, 4);
  assert.equal(parseNumeric(4.2).value, 4.2);
  assert.equal(parseNumeric(Number.NaN).invalid, true);
});

// ---- Censored values -------------------------------------------------------

test("a troponin below the detection limit is normal", () => {
  const r = flagParameter(TNI, "<0.01", adultMan);
  assert.equal(r.flag, FLAGS.NORMAL);
  assert.equal(r.qualifier, "<");
});

test("a glucose above the analyser's range is critical", () => {
  assert.equal(flagParameter(GLU, ">600", adultMan).flag, FLAGS.CRITICAL_HIGH);
});

/**
 * "<5" for a potassium could be 4.2 or 1.8. Calling it normal is a guess that
 * hides a critical low. It is indeterminate, and a human decides.
 */
test("a censored value that straddles a boundary is indeterminate, not normal", () => {
  const r = flagParameter(K, "<5", adultMan);
  assert.equal(r.flag, FLAGS.INDETERMINATE);
  assert.equal(r.isCritical, false);
});

// ---- Text results ----------------------------------------------------------

test("a positive dengue NS1 is abnormal", () => {
  assert.equal(flagParameter(NS1, "Positive").flag, FLAGS.ABNORMAL);
  assert.equal(flagParameter(NS1, "negative").flag, FLAGS.NORMAL);
  // Stored in the catalogue's own spelling, whatever case was typed.
  assert.equal(flagParameter(NS1, "negative").value, "Negative");
});

test("falciparum malaria is a critical result, vivax is abnormal", () => {
  assert.equal(flagParameter(MPAG, "Positive (P. falciparum)").isCritical, true);
  assert.equal(flagParameter(MPAG, "Positive (P. vivax)").flag, FLAGS.ABNORMAL);
});

test("an answer that is not one of the recorded choices is refused", () => {
  const r = flagParameter(NS1, "Weak positive");
  assert.equal(r.invalid, true);
  assert.match(r.reason, /Negative, Positive/);
});

// ---- Delta checks ----------------------------------------------------------

/**
 * Acute kidney injury, visible only as a trend. 0.7 and 1.1 are both inside a
 * woman's creatinine range. The rise between them is 57%.
 */
test("a creatinine rising inside the normal range is still called out", () => {
  const current = flagParameter(CREAT, "1.1", adultWoman);
  assert.equal(current.flag, FLAGS.NORMAL);
  const delta = deltaCheck(CREAT, current, { value: 0.7, qualifier: "" });
  assert.equal(delta.significant, true);
  assert.equal(delta.direction, "up");
  assert.equal(delta.percent, 57);
});

test("a small change is not significant", () => {
  const current = flagParameter(CREAT, "0.75", adultWoman);
  assert.equal(deltaCheck(CREAT, current, { value: 0.7 }).significant, false);
});

test("an absolute delta threshold works where a percentage would not", () => {
  const NA = find("RFT", "NA");
  const current = flagParameter(NA, "132", adultMan);
  assert.equal(deltaCheck(NA, current, { value: 141 }).significant, true);
});

test("delta checks skip censored values and first results", () => {
  const current = flagParameter(TNI, "<0.01", adultMan);
  assert.equal(deltaCheck(TNI, current, { value: 0.02 }), null);
  assert.equal(deltaCheck(CREAT, flagParameter(CREAT, "1.0", adultMan), undefined), null);
});

// ---- A whole test ----------------------------------------------------------

test("interpreting a renal panel names missing, invalid and critical parameters", () => {
  const rft = STANDARD_LAB_TESTS.find((t) => t.code === "RFT");
  const out = interpretResults({
    parameters: rft.parameters,
    values: { UREA: "40", CREAT: "1.0", NA: "abc", K: "6.9" },
    patient: { gender: "male", ageYears: 60 },
  });

  assert.deepEqual(out.missingRequired, []);
  assert.equal(out.invalid.length, 1);
  assert.equal(out.invalid[0].code, "NA");
  assert.equal(out.hasCritical, true);
  assert.deepEqual(out.criticalParameters, ["Potassium"]);
  // Chloride is optional; its absence is not a gap.
  assert.equal(out.results.some((r) => r.code === "CL"), false);
});

test("a required parameter left blank is reported as missing", () => {
  const rft = STANDARD_LAB_TESTS.find((t) => t.code === "RFT");
  const out = interpretResults({
    parameters: rft.parameters,
    values: { UREA: "40", CREAT: "1.0", NA: "" },
    patient: { gender: "male", ageYears: 60 },
  });
  assert.deepEqual(out.missingRequired, ["Sodium", "Potassium"]);
});

// ---- The catalogue itself --------------------------------------------------

test("every test and parameter in the standard catalogue has a unique code", () => {
  const codes = STANDARD_LAB_TESTS.map((t) => t.code);
  assert.equal(new Set(codes).size, codes.length);
  for (const t of STANDARD_LAB_TESTS) {
    const p = t.parameters.map((x) => x.code);
    assert.equal(new Set(p).size, p.length, `duplicate parameter code in ${t.code}`);
  }
});

test("every test says how to collect it and how long it should take", () => {
  for (const t of STANDARD_LAB_TESTS) {
    assert.ok(t.sampleType, `${t.code} has no sample type`);
    assert.ok(t.container, `${t.code} has no container`);
    assert.ok(t.preparation, `${t.code} has no preparation note`);
    assert.ok(t.price >= 0, `${t.code} has no price`);
    for (const u of ["stat", "urgent", "routine"]) {
      assert.ok(t.targetMinutes[u] > 0, `${t.code} has no ${u} turnaround`);
    }
    assert.ok(
      t.targetMinutes.stat <= t.targetMinutes.urgent &&
        t.targetMinutes.urgent <= t.targetMinutes.routine,
      `${t.code} turnaround targets are not ordered stat ≤ urgent ≤ routine`,
    );
  }
});

/**
 * A range table typo is silent. A low of 135 and a high of 14.5 would flag every
 * sodium in the hospital, and nobody would find the cause for a week.
 */
test("every numeric range is internally consistent", () => {
  for (const t of STANDARD_LAB_TESTS) {
    for (const p of t.parameters) {
      if (p.type !== "numeric") continue;
      const where = `${t.code}.${p.code}`;
      assert.ok(p.ranges.length > 0, `${where} has no range`);

      for (const r of p.ranges) {
        assert.ok(r.low <= r.high, `${where}: low ${r.low} above high ${r.high}`);
        const cl = r.criticalLow ?? p.criticalLow;
        const ch = r.criticalHigh ?? p.criticalHigh;
        if (cl != null) assert.ok(cl < r.low, `${where}: critical low ${cl} inside normal range`);
        if (ch != null) assert.ok(ch > r.high, `${where}: critical high ${ch} inside normal range`);
        if (r.ageMaxYears != null) {
          assert.ok(r.ageMaxYears > r.ageMinYears, `${where}: empty age band`);
        }
      }

      // No two bands for the same sex may cover the same age.
      for (let i = 0; i < p.ranges.length; i += 1) {
        for (let j = i + 1; j < p.ranges.length; j += 1) {
          const a = p.ranges[i];
          const b = p.ranges[j];
          const sexesClash = a.sex === b.sex;
          if (!sexesClash) continue;
          const aMax = a.ageMaxYears ?? Infinity;
          const bMax = b.ageMaxYears ?? Infinity;
          const overlap = a.ageMinYears < bMax && b.ageMinYears < aMax;
          assert.equal(overlap, false, `${where}: overlapping ${a.sex} age bands`);
        }
      }
    }
  }
});

test("the standard catalogue passes the same checks an edited test must pass", () => {
  for (const t of STANDARD_LAB_TESTS) {
    assert.deepEqual(checkTestDefinition(t), [], t.code);
  }
});

test("a mistyped range is caught and described in words", () => {
  const problems = checkTestDefinition({
    parameters: [
      {
        code: "NA",
        name: "Sodium",
        type: "numeric",
        ranges: [{ sex: "any", ageMinYears: 0, ageMaxYears: null, low: 135, high: 14.5 }],
        criticalLow: 140,
      },
      { code: "NA", name: "Sodium again", type: "numeric", ranges: [] },
    ],
  });
  assert.ok(problems.some((p) => /low 135 is above high 14.5/.test(p)));
  assert.ok(problems.some((p) => /critical low 140 is inside/.test(p)));
  assert.ok(problems.some((p) => /NA is used twice/.test(p)));
});

test("every choice parameter's flagged answers are real choices", () => {
  for (const t of STANDARD_LAB_TESTS) {
    for (const p of t.parameters) {
      if (p.type !== "choice") continue;
      for (const v of [...(p.abnormalValues || []), ...(p.criticalValues || [])]) {
        assert.ok(p.choices.includes(v), `${t.code}.${p.code}: "${v}" is not a choice`);
      }
    }
  }
});
