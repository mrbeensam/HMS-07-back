/**
 * NEWS2 (National Early Warning Score 2), thresholds exactly as published.
 * Scale 2 is an explicit clinical flag; incomplete sets report what is missing and no total.
 */

/** ACVPU. Anything other than Alert scores 3. */

export const CONSCIOUSNESS = Object.freeze({
  ALERT: "alert",
  CONFUSION: "confusion",
  VOICE: "voice",
  PAIN: "pain",
  UNRESPONSIVE: "unresponsive",
});

/** The seven parameters a complete NEWS2 score needs. */
export const REQUIRED_PARAMETERS = Object.freeze([
  "respiratoryRate",
  "spo2",
  "onOxygen",
  "systolic",
  "pulse",
  "consciousness",
  "temperatureC",
]);

const PARAMETER_LABELS = Object.freeze({
  respiratoryRate: "respiratory rate",
  spo2: "oxygen saturation",
  onOxygen: "air or oxygen",
  systolic: "blood pressure",
  pulse: "pulse",
  consciousness: "consciousness",
  temperatureC: "temperature",
});

/** Breaths per minute. */
function scoreRespiratoryRate(rr) {
  if (rr <= 8) return 3;
  if (rr <= 11) return 1;
  if (rr <= 20) return 0;
  if (rr <= 24) return 2;
  return 3;
}

/** Oxygen saturation, Scale 1 (default). */
function scoreSpo2Scale1(spo2) {
  if (spo2 <= 91) return 3;
  if (spo2 <= 93) return 2;
  if (spo2 <= 95) return 1;
  return 0;
}

/**
 * Oxygen saturation, Scale 2 (hypercapnic respiratory failure).
 * Not a shifted Scale 1: high saturation on oxygen scores upwards (over-oxygenation).
 */
function scoreSpo2Scale2(spo2, onOxygen) {
  if (spo2 <= 83) return 3;
  if (spo2 <= 85) return 2;
  if (spo2 <= 87) return 1;
  if (spo2 <= 92) return 0;
  // 93 and above depends on whether they are on oxygen.
  if (!onOxygen) return 0;
  if (spo2 <= 94) return 1;
  if (spo2 <= 96) return 2;
  return 3;
}

function scoreSystolic(sbp) {
  if (sbp <= 90) return 3;
  if (sbp <= 100) return 2;
  if (sbp <= 110) return 1;
  if (sbp <= 219) return 0;
  return 3;
}

function scorePulse(pulse) {
  if (pulse <= 40) return 3;
  if (pulse <= 50) return 1;
  if (pulse <= 90) return 0;
  if (pulse <= 110) return 1;
  if (pulse <= 130) return 2;
  return 3;
}

function scoreConsciousness(level) {
  return level === CONSCIOUSNESS.ALERT ? 0 : 3;
}

function scoreTemperature(t) {
  if (t <= 35.0) return 3;
  if (t <= 36.0) return 1;
  if (t <= 38.0) return 0;
  if (t <= 39.0) return 1;
  return 2;
}

/** Clinical response bands as published. `response` text is shown to the UI verbatim. */
export const RISK_BANDS = Object.freeze({
  none: {
    key: "none",
    label: "Routine",
    tier: "normal",
    monitoringFrequency: "Minimum 12 hourly",
    response: "Continue routine observations.",
  },
  low: {
    key: "low",
    label: "Low",
    tier: "caution",
    monitoringFrequency: "Minimum 4–6 hourly",
    response:
      "A registered nurse should assess the patient and decide whether to increase monitoring.",
  },
  // A single parameter scoring 3 lands here even when the total is low.
  lowMedium: {
    key: "lowMedium",
    label: "Low–medium",
    tier: "urgent",
    monitoringFrequency: "Minimum 1 hourly",
    response:
      "A registered nurse should urgently inform the medical team, who will decide whether escalation is needed.",
  },
  medium: {
    key: "medium",
    label: "Medium",
    tier: "urgent",
    monitoringFrequency: "Minimum 1 hourly",
    response:
      "Register a nurse to urgently request review by a clinician competent in acute illness.",
  },
  high: {
    key: "high",
    label: "High",
    tier: "critical",
    monitoringFrequency: "Continuous monitoring of vital signs",
    response:
      "Emergency assessment by a team with critical care competencies, including airway skills. Consider transfer to a higher level of care.",
  },
});

/**
 * Compute the score.
 *
 * @param observations.respiratoryRate  breaths per minute
 * @param observations.spo2             oxygen saturation, percent
 * @param observations.onOxygen         true if receiving supplemental oxygen
 * @param observations.systolic         systolic blood pressure, mmHg
 * @param observations.pulse            beats per minute
 * @param observations.consciousness    ACVPU, see CONSCIOUSNESS
 * @param observations.temperatureC     degrees Celsius
 * @param observations.useScale2        hypercapnic respiratory failure scale
 */
export function calculateNews2(input) {
  const observations = input || {};

  // Non-numeric values count as missing: NaN fails every threshold and would score 3.
  const numeric = (v) => {
    if (v === undefined || v === null) return null;
    // Blank strings first: Number("  ") is 0, which would score as a real reading.
    if (typeof v === "string" && v.trim() === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };

  const missing = REQUIRED_PARAMETERS.filter((p) => {
    const v = observations[p];
    // `onOxygen: false` is an answer; `undefined` is not.
    if (p === "onOxygen") return v === undefined || v === null;
    if (p === "consciousness") return !v;
    return numeric(v) === null;
  });

  const parameters = {};
  const add = (key, value, score) => {
    parameters[key] = { value, score };
  };

  const onOxygen = Boolean(observations.onOxygen);

  const rr = numeric(observations.respiratoryRate);
  if (rr !== null) add("respiratoryRate", rr, scoreRespiratoryRate(rr));

  const spo2 = numeric(observations.spo2);
  if (spo2 !== null) {
    add(
      "spo2",
      spo2,
      observations.useScale2
        ? scoreSpo2Scale2(spo2, onOxygen)
        : scoreSpo2Scale1(spo2),
    );
  }
  if (observations.onOxygen !== undefined && observations.onOxygen !== null) {
    add("onOxygen", onOxygen, onOxygen ? 2 : 0);
  }
  const sbp = numeric(observations.systolic);
  if (sbp !== null) add("systolic", sbp, scoreSystolic(sbp));

  const pulse = numeric(observations.pulse);
  if (pulse !== null) add("pulse", pulse, scorePulse(pulse));
  if (observations.consciousness) {
    add(
      "consciousness",
      observations.consciousness,
      scoreConsciousness(observations.consciousness),
    );
  }
  const temp = numeric(observations.temperatureC);
  if (temp !== null) add("temperatureC", temp, scoreTemperature(temp));

  const total = Object.values(parameters).reduce((sum, p) => sum + p.score, 0);
  const highestSingle = Object.values(parameters).reduce(
    (m, p) => Math.max(m, p.score),
    0,
  );
  const redFlagParameters = Object.entries(parameters)
    .filter(([, p]) => p.score === 3)
    .map(([key]) => PARAMETER_LABELS[key] || key);

  // An incomplete set never reports a total.
  if (missing.length > 0) {
    return {
      complete: false,
      total: null,
      partialTotal: total,
      band: null,
      missing,
      missingLabels: missing.map((p) => PARAMETER_LABELS[p] || p),
      parameters,
      redFlagParameters,
      scale: observations.useScale2 ? 2 : 1,
    };
  }

  const band = bandFor(total, highestSingle);

  return {
    complete: true,
    total,
    partialTotal: total,
    band,
    missing: [],
    missingLabels: [],
    parameters,
    highestSingleScore: highestSingle,
    redFlagParameters,
    scale: observations.useScale2 ? 2 : 1,
  };
}

/** Map a total to its response band. The single-parameter-3 rule must precede the low band. */
export function bandFor(total, highestSingleScore = 0) {
  if (total >= 7) return RISK_BANDS.high;
  if (total >= 5) return RISK_BANDS.medium;
  if (highestSingleScore === 3) return RISK_BANDS.lowMedium;
  if (total >= 1) return RISK_BANDS.low;
  return RISK_BANDS.none;
}

/** Trend against the previous complete score. A rise of 2 or more is significant. */
export function compareToPrevious(current, previous) {
  if (!current?.complete || !previous?.complete) return null;
  const delta = current.total - previous.total;
  return {
    delta,
    direction: delta > 0 ? "worsening" : delta < 0 ? "improving" : "unchanged",
    significantRise: delta >= 2,
  };
}
