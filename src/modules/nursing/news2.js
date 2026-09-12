/**
 * NEWS2 — the National Early Warning Score, second edition.
 *
 * ---------------------------------------------------------------------------
 * Why this is here
 * ---------------------------------------------------------------------------
 * NU-02 asks for vitals to be recorded and NU-03 asks for abnormal readings to
 * be "noticed, not buried". Flagging a single out-of-range value does not
 * achieve that. Deterioration is almost never one dramatic number — it is a
 * respiratory rate creeping from 18 to 22, a systolic drifting from 118 to 104,
 * and a temperature that is still technically normal. Each reading passes its
 * own range check. Together they are a patient going into septic shock.
 *
 * NEWS2 exists precisely because humans are poor at integrating six mediocre
 * numbers under time pressure. It is the aggregate score that catches what the
 * individual flags miss.
 *
 * ---------------------------------------------------------------------------
 * Fidelity
 * ---------------------------------------------------------------------------
 * The thresholds below are NEWS2 as published, not an approximation. They are
 * written as explicit boundaries rather than clever arithmetic so that anyone
 * auditing this file can compare it line by line against the chart on the wall.
 *
 * Two things the implementation is careful about:
 *
 *  - SCALE 2. Patients with hypercapnic respiratory failure — chronic COPD
 *    retainers — have a different oxygen saturation scale, because for them a
 *    high saturation on oxygen is dangerous rather than reassuring. Using
 *    Scale 1 on those patients scores them as well when they are not. It must
 *    be prescribed by a clinician, never guessed, so it is an explicit flag.
 *
 *  - PARTIAL OBSERVATIONS. A score computed from four of the seven parameters
 *    is not a NEWS2 score and must not be presented as one. A nurse who sees
 *    "NEWS 2" does not know it was calculated without the respiratory rate. So
 *    incomplete sets return the parameters that are missing and refuse to claim
 *    a total.
 */

/** ACVPU. Anything other than Alert scores 3 and is a significant finding. */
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

/** Oxygen saturation, Scale 1 — the default, for everyone without a Scale 2 order. */
function scoreSpo2Scale1(spo2) {
  if (spo2 <= 91) return 3;
  if (spo2 <= 93) return 2;
  if (spo2 <= 95) return 1;
  return 0;
}

/**
 * Oxygen saturation, Scale 2 — hypercapnic respiratory failure.
 *
 * The shape is genuinely different, not merely shifted: on this scale a
 * saturation of 96 WHILE ON OXYGEN scores 2, because for a CO2 retainer that is
 * a sign of over-oxygenation heading towards respiratory depression. On Scale 1
 * the same number scores 0. Applying the wrong scale scores a deteriorating
 * patient as well.
 */
function scoreSpo2Scale2(spo2, onOxygen) {
  if (spo2 <= 83) return 3;
  if (spo2 <= 85) return 2;
  if (spo2 <= 87) return 1;
  if (spo2 <= 92) return 0;
  // 93 and above depends entirely on whether they are on oxygen.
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

/**
 * The clinical response bands, as published.
 *
 * `monitoringFrequency` and `response` are carried through to the UI verbatim
 * rather than paraphrased, because a nurse acting on this needs the actual
 * escalation policy, not a summary of it.
 */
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
    response: "A registered nurse should assess the patient and decide whether to increase monitoring.",
  },
  /**
   * A single parameter scoring 3 sits here even when the total is low.
   *
   * This band exists because one extreme value is itself worrying regardless of
   * what the others say — a respiratory rate of 7 with everything else normal
   * totals 3, which would otherwise read as "low" and be checked again in six
   * hours.
   */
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

  /**
   * A value that cannot be read as a number is MISSING, not a bad reading.
   *
   * Without this, `Number("sixteen")` is NaN, every threshold comparison
   * against it is false, and the value falls through to the last branch — 
   * scoring 3. A typo in a text field would produce a confident high score for
   * a well patient, or mask a sick one. Refusing to score it is the only safe
   * answer.
   */
  const numeric = (v) => {
    if (v === undefined || v === null) return null;
    // Trim FIRST. `Number("  ")` is 0, not NaN — so a field containing only
    // whitespace would otherwise be recorded as a pulse of zero and score 3.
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
    add("spo2", spo2, observations.useScale2 ? scoreSpo2Scale2(spo2, onOxygen) : scoreSpo2Scale1(spo2));
  }
  if (observations.onOxygen !== undefined && observations.onOxygen !== null) {
    add("onOxygen", onOxygen, onOxygen ? 2 : 0);
  }
  const sbp = numeric(observations.systolic);
  if (sbp !== null) add("systolic", sbp, scoreSystolic(sbp));

  const pulse = numeric(observations.pulse);
  if (pulse !== null) add("pulse", pulse, scorePulse(pulse));
  if (observations.consciousness) {
    add("consciousness", observations.consciousness, scoreConsciousness(observations.consciousness));
  }
  const temp = numeric(observations.temperatureC);
  if (temp !== null) add("temperatureC", temp, scoreTemperature(temp));

  const total = Object.values(parameters).reduce((sum, p) => sum + p.score, 0);
  const highestSingle = Object.values(parameters).reduce((m, p) => Math.max(m, p.score), 0);
  const redFlagParameters = Object.entries(parameters)
    .filter(([, p]) => p.score === 3)
    .map(([key]) => PARAMETER_LABELS[key] || key);

  // An incomplete set is NOT a NEWS2 score and is never presented as one. A
  // nurse reading "NEWS 2" cannot tell it was computed without a respiratory
  // rate, and would act on it as though it were complete.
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

/**
 * Map a total to its clinical response band.
 *
 * The single-parameter rule is applied BEFORE the low band, because a score of
 * 3 in one parameter outranks a low total. A respiratory rate of 7 with
 * everything else normal totals 3; treating that as "low, recheck in six hours"
 * is how a patient is found later rather than sooner.
 */
export function bandFor(total, highestSingleScore = 0) {
  if (total >= 7) return RISK_BANDS.high;
  if (total >= 5) return RISK_BANDS.medium;
  if (highestSingleScore === 3) return RISK_BANDS.lowMedium;
  if (total >= 1) return RISK_BANDS.low;
  return RISK_BANDS.none;
}

/**
 * Has the patient got worse since last time?
 *
 * A rise of 2 or more is the conventional trigger for a review even when the
 * absolute score is still unremarkable. A patient moving from 1 to 3 is not in
 * a worrying band, but they are going the wrong way, and that is exactly the
 * signal a shift change loses.
 */
export function compareToPrevious(current, previous) {
  if (!current?.complete || !previous?.complete) return null;
  const delta = current.total - previous.total;
  return {
    delta,
    direction: delta > 0 ? "worsening" : delta < 0 ? "improving" : "unchanged",
    significantRise: delta >= 2,
  };
}
