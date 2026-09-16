/**
 * LB-04 reference ranges (by sex and age), flags and separate critical thresholds.
 * Empty is missing, unreadable is refused, no matching range flags `none` (criticals still apply).
 */

export const FLAGS = Object.freeze({
  CRITICAL_LOW: "criticalLow",
  LOW: "low",
  NORMAL: "normal",
  HIGH: "high",
  CRITICAL_HIGH: "criticalHigh",
  /** A text result outside its normal answers — "Positive". */
  ABNORMAL: "abnormal",
  /** A text result that is a panic value — "P. falciparum seen". */
  CRITICAL: "critical",
  /** A censored value that straddles a boundary. Needs a human. */
  INDETERMINATE: "indeterminate",
  /** Nothing to compare against. Stated, never assumed normal. */
  NONE: "none",
});

export const CRITICAL_FLAGS = Object.freeze(
  new Set([FLAGS.CRITICAL_LOW, FLAGS.CRITICAL_HIGH, FLAGS.CRITICAL]),
);

export const ABNORMAL_FLAGS = Object.freeze(
  new Set([
    FLAGS.LOW,
    FLAGS.HIGH,
    FLAGS.ABNORMAL,
    FLAGS.CRITICAL_LOW,
    FLAGS.CRITICAL_HIGH,
    FLAGS.CRITICAL,
  ]),
);

/** Age in fractional years; neonatal and infant ranges need more than whole years. */
export function exactAgeYears(patient, asOf = new Date()) {
  if (!patient) return null;
  if (patient.dateOfBirth) {
    const ms = asOf.getTime() - new Date(patient.dateOfBirth).getTime();
    if (!Number.isFinite(ms) || ms < 0) return null;
    return ms / (365.25 * 86400000);
  }
  if (
    patient.approximateAgeYears !== null &&
    patient.approximateAgeYears !== undefined
  ) {
    return (
      patient.approximateAgeYears + (patient.approximateAgeMonths || 0) / 12
    );
  }
  return null;
}

const isAgeIndependent = (r) =>
  (r.ageMinYears ?? 0) === 0 && (r.ageMaxYears ?? null) === null;

function describeBand(r) {
  const who = r.sex && r.sex !== "any" ? r.sex : "";
  const min = r.ageMinYears ?? 0;
  const max = r.ageMaxYears ?? null;
  let age = "";
  if (min === 0 && max === null) age = "";
  else if (max === null) age = `${formatAge(min)} and over`;
  else if (min === 0) age = `under ${formatAge(max)}`;
  else age = `${formatAge(min)} to ${formatAge(max)}`;
  return [who, age].filter(Boolean).join(", ") || "all patients";
}

function formatAge(years) {
  if (years < 1) {
    const days = Math.round(years * 365.25);
    return days < 60 ? `${days} days` : `${Math.round(years * 12)} months`;
  }
  return `${years} yr`;
}

/** Pick the patient's range. Age bands are [min, max); sex-specific beats "any". */
export function selectRange(parameter, { sex, ageYears } = {}) {
  const ranges = parameter?.ranges || [];
  if (ranges.length === 0) {
    return { range: null, reason: "" };
  }

  const ageKnown =
    ageYears !== null && ageYears !== undefined && Number.isFinite(ageYears);

  const coversAge = (r) => {
    if (!ageKnown) return isAgeIndependent(r);
    const min = r.ageMinYears ?? 0;
    const max = r.ageMaxYears ?? null;
    return ageYears >= min && (max === null || ageYears < max);
  };
  const sexSpecific = (r) => r.sex && r.sex !== "any";

  const candidates = ranges.filter(coversAge);
  const specific = candidates.find((r) => sexSpecific(r) && r.sex === sex);
  const general = candidates.find((r) => !sexSpecific(r));
  const chosen = specific || general;

  if (chosen) {
    return { range: { ...chosen, basis: describeBand(chosen) }, reason: "" };
  }

  // Explain why there is no range, so the reader knows what to fix.
  if (!ageKnown && ranges.some((r) => !isAgeIndependent(r))) {
    return {
      range: null,
      reason:
        "No reference range: this test's range depends on age, and the patient's age is not recorded.",
    };
  }
  if (ranges.every(sexSpecific) && sex !== "male" && sex !== "female") {
    return {
      range: null,
      reason:
        "No reference range: this test's range depends on sex, and no sex-specific range applies to this patient.",
    };
  }
  return {
    range: null,
    reason: "No reference range covers this patient's age.",
  };
}

/**
 * Parse a typed numeric result, optionally with a <, <=, >, >= qualifier.
 * Anything else is refused, including thousands separators (locale-ambiguous).
 */
export function parseNumeric(raw) {
  if (raw === null || raw === undefined) return { missing: true };
  if (typeof raw === "number") {
    return Number.isFinite(raw)
      ? { value: raw, qualifier: "", text: String(raw) }
      : { invalid: true, text: String(raw) };
  }
  // Trim FIRST. `Number("  ")` is 0.
  const text = String(raw).trim();
  if (text === "") return { missing: true };

  const m = /^(<=|>=|<|>)?\s*(-?(?:\d+\.?\d*|\.\d+))$/.exec(text);
  if (!m) return { invalid: true, text };
  const value = Number(m[2]);
  if (!Number.isFinite(value)) return { invalid: true, text };
  return { value, qualifier: m[1] || "", text };
}

/** Which band a single exact number falls in. */
function bandOf(v, t) {
  if (t.criticalLow !== null && v <= t.criticalLow) return FLAGS.CRITICAL_LOW;
  if (t.criticalHigh !== null && v >= t.criticalHigh)
    return FLAGS.CRITICAL_HIGH;
  // After the panic checks: no range means no low/high flag, NOT "normal".
  if (t.low === null && t.high === null) return FLAGS.NONE;
  if (t.low !== null && v < t.low) return FLAGS.LOW;
  if (t.high !== null && v > t.high) return FLAGS.HIGH;
  return FLAGS.NORMAL;
}

export function rangeText(range, unit = "") {
  if (!range) return "";
  if (range.text) return range.text;
  const u = unit ? ` ${unit}` : "";
  const low = range.low ?? null;
  const high = range.high ?? null;
  if (low !== null && high !== null) return `${low} – ${high}${u}`;
  if (high !== null) return `≤ ${high}${u}`;
  if (low !== null) return `≥ ${low}${u}`;
  return "";
}

function flagNumeric(parameter, raw, ctx) {
  const parsed = parseNumeric(raw);
  if (parsed.missing) return { missing: true };
  if (parsed.invalid) {
    return {
      invalid: true,
      reason: `"${parsed.text}" is not a number. Enter the value alone, without units or commas.`,
    };
  }

  const { range, reason } = selectRange(parameter, ctx);
  const thresholds = {
    low: range?.low ?? null,
    high: range?.high ?? null,
    // Range-specific panic values win; otherwise the parameter's apply to everyone.
    criticalLow: range?.criticalLow ?? parameter.criticalLow ?? null,
    criticalHigh: range?.criticalHigh ?? parameter.criticalHigh ?? null,
  };

  const { value, qualifier } = parsed;
  let flag;
  if (!qualifier) {
    flag = bandOf(value, thresholds);
  } else {
    // Censored value: flag only if the bound and the physical extreme fall in the same band.
    const below = qualifier.startsWith("<");
    const inclusive = qualifier.endsWith("=");
    const eps = Math.max(1e-9, Math.abs(value) * 1e-9);
    const nearest = inclusive ? value : below ? value - eps : value + eps;
    const farthest = below
      ? (parameter.physicalMin ?? 0)
      : Number.MAX_SAFE_INTEGER;
    const a = bandOf(nearest, thresholds);
    const b = bandOf(
      below ? Math.min(farthest, nearest) : farthest,
      thresholds,
    );
    flag = a === b ? a : FLAGS.INDETERMINATE;
  }

  return {
    value,
    qualifier,
    valueText: parsed.text,
    flag,
    range: range
      ? {
          low: thresholds.low,
          high: thresholds.high,
          text: rangeText(range, parameter.unit),
          basis: range.basis,
        }
      : null,
    rangeNote: reason,
    criticalLow: thresholds.criticalLow,
    criticalHigh: thresholds.criticalHigh,
  };
}

function flagText(parameter, raw) {
  const text = raw === null || raw === undefined ? "" : String(raw).trim();
  if (text === "") return { missing: true };

  const lower = (s) => String(s).trim().toLowerCase();
  let canonical = text;

  if (parameter.choices?.length) {
    const match = parameter.choices.find((c) => lower(c) === lower(text));
    if (!match) {
      return {
        invalid: true,
        reason: `"${text}" is not one of the recorded answers: ${parameter.choices.join(", ")}.`,
      };
    }
    canonical = match;
  }

  const inList = (list) =>
    (list || []).some((v) => lower(v) === lower(canonical));
  let flag;
  if (inList(parameter.criticalValues)) flag = FLAGS.CRITICAL;
  else if (inList(parameter.abnormalValues)) flag = FLAGS.ABNORMAL;
  else if (parameter.choices?.length || parameter.abnormalValues?.length)
    flag = FLAGS.NORMAL;
  else flag = FLAGS.NONE;

  return {
    value: canonical,
    qualifier: "",
    valueText: canonical,
    flag,
    range: parameter.normalText
      ? {
          low: null,
          high: null,
          text: parameter.normalText,
          basis: "all patients",
        }
      : null,
    rangeNote: "",
    criticalLow: null,
    criticalHigh: null,
  };
}

/** Flag one parameter's raw value for one patient. */
export function flagParameter(parameter, raw, ctx = {}) {
  const r =
    parameter.type === "text" || parameter.type === "choice"
      ? flagText(parameter, raw)
      : flagNumeric(parameter, raw, ctx);
  if (r.missing || r.invalid)
    return { code: parameter.code, name: parameter.name, ...r };
  return {
    code: parameter.code,
    name: parameter.name,
    unit: parameter.unit || "",
    ...r,
    isCritical: CRITICAL_FLAGS.has(r.flag),
    isAbnormal: ABNORMAL_FLAGS.has(r.flag),
  };
}

/** Change since the previous result; catches significant trends inside the normal range. */
export function deltaCheck(parameter, current, previous) {
  if (!previous || !current) return null;
  if (typeof current.value !== "number" || typeof previous.value !== "number")
    return null;
  // A censored value has no exact size to compare.
  if (current.qualifier || previous.qualifier) return null;

  const change = current.value - previous.value;
  const percent =
    previous.value === 0 ? null : (change / Math.abs(previous.value)) * 100;
  const byPercent =
    parameter.deltaPercent != null &&
    percent !== null &&
    Math.abs(percent) >= parameter.deltaPercent;
  const byAbsolute =
    parameter.deltaAbsolute != null &&
    Math.abs(change) >= parameter.deltaAbsolute;

  return {
    previousValue: previous.value,
    previousAt: previous.at ?? null,
    change: Math.round(change * 1000) / 1000,
    percent: percent === null ? null : Math.round(percent),
    direction: change > 0 ? "up" : change < 0 ? "down" : "unchanged",
    significant: Boolean(byPercent || byAbsolute),
  };
}

/** Problems with a test definition, as sentences. Used by the catalogue test and on admin edits. */
export function checkTestDefinition(test) {
  const problems = [];
  const params = test?.parameters || [];
  if (params.length === 0)
    problems.push("A test needs at least one parameter.");

  const codes = params.map((p) => String(p.code || "").toUpperCase());
  const dup = codes.find((c, i) => codes.indexOf(c) !== i);
  if (dup) problems.push(`Parameter code ${dup} is used twice.`);

  for (const p of params) {
    const where = p.name || p.code || "A parameter";
    const type = p.type || "numeric";

    if (type === "choice") {
      if (!p.choices?.length)
        problems.push(`${where}: a choice parameter needs its choices.`);
      for (const v of [
        ...(p.abnormalValues || []),
        ...(p.criticalValues || []),
      ]) {
        if (!(p.choices || []).includes(v))
          problems.push(
            `${where}: "${v}" is flagged but is not one of the choices.`,
          );
      }
      continue;
    }
    if (type !== "numeric") continue;

    for (const r of p.ranges || []) {
      const band = describeBand(r);
      if (r.low != null && r.high != null && r.low > r.high) {
        problems.push(
          `${where} (${band}): low ${r.low} is above high ${r.high}.`,
        );
      }
      const cl = r.criticalLow ?? p.criticalLow;
      const ch = r.criticalHigh ?? p.criticalHigh;
      if (cl != null && r.low != null && cl >= r.low) {
        problems.push(
          `${where} (${band}): critical low ${cl} is inside the normal range.`,
        );
      }
      if (ch != null && r.high != null && ch <= r.high) {
        problems.push(
          `${where} (${band}): critical high ${ch} is inside the normal range.`,
        );
      }
      if (r.ageMaxYears != null && r.ageMaxYears <= (r.ageMinYears ?? 0)) {
        problems.push(`${where} (${band}): the age band is empty.`);
      }
    }

    const ranges = p.ranges || [];
    for (let i = 0; i < ranges.length; i += 1) {
      for (let j = i + 1; j < ranges.length; j += 1) {
        const a = ranges[i];
        const b = ranges[j];
        if ((a.sex || "any") !== (b.sex || "any")) continue;
        const aMax = a.ageMaxYears ?? Infinity;
        const bMax = b.ageMaxYears ?? Infinity;
        if ((a.ageMinYears ?? 0) < bMax && (b.ageMinYears ?? 0) < aMax) {
          problems.push(
            `${where}: two ${a.sex || "any"} ranges cover the same ages.`,
          );
        }
      }
    }
  }
  return problems;
}

/**
 * Interpret a whole set of results for one test.
 *
 * `values` is { [parameterCode]: raw }. `previous` is { [parameterCode]:
 * { value, qualifier, at } } from the last reported result of the same test.
 */
export function interpretResults({
  parameters = [],
  values = {},
  patient = {},
  previous = {},
}) {
  const ctx = {
    sex: patient.sex ?? patient.gender,
    ageYears: patient.ageYears ?? null,
  };
  const results = [];
  const missingRequired = [];
  const invalid = [];

  for (const parameter of parameters) {
    const r = flagParameter(parameter, values[parameter.code], ctx);
    if (r.missing) {
      if (parameter.required !== false) missingRequired.push(parameter.name);
      continue;
    }
    if (r.invalid) {
      invalid.push({
        code: parameter.code,
        name: parameter.name,
        reason: r.reason,
      });
      continue;
    }
    results.push({
      ...r,
      delta: deltaCheck(parameter, r, previous[parameter.code]),
    });
  }

  return {
    results,
    missingRequired,
    invalid,
    hasCritical: results.some((r) => r.isCritical),
    criticalParameters: results.filter((r) => r.isCritical).map((r) => r.name),
    abnormalCount: results.filter((r) => r.isAbnormal).length,
    significantDeltas: results
      .filter((r) => r.delta?.significant)
      .map((r) => r.name),
  };
}
