/**
 * The standard test catalogue a new hospital starts from.
 *
 * Ranges are conventional adult and paediatric reference intervals in the units
 * most Indian laboratories report in (mg/dL for glucose and creatinine, mmol/L
 * for electrolytes). They are a STARTING POINT: every laboratory validates its
 * own intervals against its own analysers, and the catalogue is editable for
 * exactly that reason.
 *
 * Critical (panic) values follow commonly published critical-value lists. They
 * are deliberately the thresholds at which someone must be TOLD, not the edge
 * of normal.
 *
 * `labRanges.test.js` checks every range in this file for internal consistency
 * — low below high, panic values outside the normal range, no overlapping age
 * bands. A typo in a table like this one is otherwise completely silent.
 */

const band = (sex, low, high, ageMinYears = 0, ageMaxYears = null, extra = {}) => ({
  sex,
  low,
  high,
  ageMinYears,
  ageMaxYears,
  ...extra,
});

const numeric = (code, name, unit, ranges, extra = {}) => ({
  code,
  name,
  unit,
  type: "numeric",
  ranges,
  required: true,
  ...extra,
});

const choice = (code, name, choices, { abnormal = [], critical = [], normalText = "" } = {}) => ({
  code,
  name,
  unit: "",
  type: "choice",
  choices,
  abnormalValues: abnormal,
  criticalValues: critical,
  normalText,
  ranges: [],
  required: true,
});

export const STANDARD_LAB_TESTS = Object.freeze([
  // ---- Haematology --------------------------------------------------------
  {
    code: "CBC",
    name: "Complete blood count",
    category: "Haematology",
    sampleType: "Whole blood",
    container: "EDTA (lavender top)",
    preparation: "No fasting required.",
    targetMinutes: { routine: 240, urgent: 90, stat: 45 },
    price: 350,
    parameters: [
      numeric(
        "HB",
        "Haemoglobin",
        "g/dL",
        [
          // A healthy newborn's haemoglobin sits above the adult panic value
          // of 20. The neonatal band carries its own, or every normal baby on
          // the postnatal ward pages a doctor.
          band("any", 14.0, 22.0, 0, 0.08, { criticalLow: 9.5, criticalHigh: 24.0 }),
          band("any", 9.5, 14.0, 0.08, 0.5),
          band("any", 10.5, 13.5, 0.5, 6),
          band("any", 11.5, 15.5, 6, 12),
          band("male", 13.0, 17.0, 12),
          band("female", 12.0, 15.0, 12),
        ],
        { criticalLow: 7.0, criticalHigh: 20.0, deltaPercent: 20, decimals: 1 },
      ),
      numeric(
        "WBC",
        "Total leucocyte count",
        "×10³/µL",
        [
          // Same reason as haemoglobin: a neonatal count of 30 is normal.
          band("any", 9.0, 30.0, 0, 0.08, { criticalHigh: 40.0 }),
          band("any", 5.0, 15.0, 0.08, 12),
          band("any", 4.0, 11.0, 12),
        ],
        { criticalLow: 2.0, criticalHigh: 30.0, decimals: 1 },
      ),
      numeric(
        "PLT",
        "Platelet count",
        "×10³/µL",
        [band("any", 150, 410)],
        { criticalLow: 20, criticalHigh: 1000, deltaPercent: 40 },
      ),
      numeric(
        "HCT",
        "Haematocrit",
        "%",
        [band("any", 32, 44, 0, 12), band("male", 40, 50, 12), band("female", 36, 46, 12)],
        { criticalLow: 20, criticalHigh: 60, decimals: 1 },
      ),
      numeric("NEUT", "Neutrophils", "%", [band("any", 40, 80)], { required: false }),
      numeric("LYMPH", "Lymphocytes", "%", [band("any", 20, 40)], { required: false }),
    ],
  },
  {
    code: "INR",
    name: "Prothrombin time / INR",
    category: "Haematology",
    sampleType: "Citrated plasma",
    container: "Sodium citrate (light blue top), filled to the line",
    preparation: "Note any anticoagulant and the time of the last dose on the request.",
    targetMinutes: { routine: 240, urgent: 90, stat: 45 },
    price: 400,
    parameters: [
      numeric("PT", "Prothrombin time", "seconds", [band("any", 11.0, 13.5)], { decimals: 1 }),
      numeric("INR", "INR", "", [band("any", 0.8, 1.2)], { criticalHigh: 5.0, decimals: 2 }),
    ],
  },

  // ---- Biochemistry -------------------------------------------------------
  {
    code: "FBS",
    name: "Fasting blood sugar",
    category: "Biochemistry",
    sampleType: "Plasma",
    container: "Fluoride (grey top)",
    preparation: "Fasting for 8 to 10 hours. Water is allowed.",
    targetMinutes: { routine: 180, urgent: 60, stat: 30 },
    price: 100,
    parameters: [
      numeric("GLU_F", "Glucose, fasting", "mg/dL", [band("any", 70, 99)], {
        criticalLow: 40,
        criticalHigh: 400,
      }),
    ],
  },
  {
    code: "RBS",
    name: "Random blood sugar",
    category: "Biochemistry",
    sampleType: "Plasma",
    container: "Fluoride (grey top)",
    preparation: "No fasting required. Record the time of the last meal.",
    targetMinutes: { routine: 120, urgent: 45, stat: 20 },
    price: 100,
    parameters: [
      numeric("GLU_R", "Glucose, random", "mg/dL", [band("any", 70, 140)], {
        criticalLow: 40,
        criticalHigh: 400,
      }),
    ],
  },
  {
    code: "HBA1C",
    name: "HbA1c",
    category: "Biochemistry",
    sampleType: "Whole blood",
    container: "EDTA (lavender top)",
    preparation: "No fasting required.",
    targetMinutes: { routine: 1440, urgent: 480, stat: 240 },
    price: 550,
    parameters: [numeric("HBA1C", "HbA1c", "%", [band("any", 4.0, 5.6)], { decimals: 1 })],
  },
  {
    code: "RFT",
    name: "Renal function test",
    category: "Biochemistry",
    sampleType: "Serum",
    container: "Plain / gel (red or gold top)",
    preparation: "No fasting required.",
    targetMinutes: { routine: 240, urgent: 90, stat: 45 },
    price: 600,
    parameters: [
      numeric("UREA", "Blood urea", "mg/dL", [band("any", 17, 43)], { criticalHigh: 200 }),
      numeric(
        "CREAT",
        "Creatinine",
        "mg/dL",
        [band("any", 0.2, 0.7, 0, 12), band("male", 0.7, 1.3, 12), band("female", 0.6, 1.1, 12)],
        // A 30% rise inside the normal range is how acute kidney injury first
        // shows. The delta check exists for this parameter more than any other.
        { criticalHigh: 7.0, deltaPercent: 30, decimals: 2 },
      ),
      numeric("NA", "Sodium", "mmol/L", [band("any", 135, 145)], {
        criticalLow: 120,
        criticalHigh: 160,
        deltaAbsolute: 8,
      }),
      numeric("K", "Potassium", "mmol/L", [band("any", 3.5, 5.1)], {
        criticalLow: 2.5,
        criticalHigh: 6.5,
        decimals: 1,
      }),
      numeric("CL", "Chloride", "mmol/L", [band("any", 98, 107)], { required: false }),
    ],
  },
  {
    code: "LFT",
    name: "Liver function test",
    category: "Biochemistry",
    sampleType: "Serum",
    container: "Plain / gel (red or gold top)",
    preparation: "No fasting required.",
    targetMinutes: { routine: 240, urgent: 120, stat: 60 },
    price: 700,
    parameters: [
      numeric("TBIL", "Bilirubin, total", "mg/dL", [band("any", 0.3, 1.2)], {
        criticalHigh: 15,
        decimals: 1,
      }),
      numeric("ALT", "ALT (SGPT)", "U/L", [band("male", 0, 45, 0), band("female", 0, 35, 0)]),
      numeric("AST", "AST (SGOT)", "U/L", [band("any", 8, 48)]),
      numeric("ALP", "Alkaline phosphatase", "U/L", [band("any", 44, 147)]),
      numeric("ALB", "Albumin", "g/dL", [band("any", 3.5, 5.0)], { decimals: 1 }),
    ],
  },
  {
    code: "TROP",
    name: "Troponin I",
    category: "Biochemistry",
    sampleType: "Serum",
    container: "Plain / gel (red or gold top)",
    preparation: "Record the time chest pain started on the request.",
    targetMinutes: { routine: 120, urgent: 60, stat: 30 },
    price: 1200,
    parameters: [
      numeric("TNI", "Troponin I", "ng/mL", [band("any", 0, 0.04)], {
        criticalHigh: 0.1,
        decimals: 3,
      }),
    ],
  },
  {
    code: "CRP",
    name: "C-reactive protein",
    category: "Biochemistry",
    sampleType: "Serum",
    container: "Plain / gel (red or gold top)",
    preparation: "No fasting required.",
    targetMinutes: { routine: 240, urgent: 120, stat: 60 },
    price: 450,
    parameters: [numeric("CRP", "CRP", "mg/L", [band("any", 0, 5)], { deltaPercent: 50 })],
  },
  {
    code: "LACT",
    name: "Lactate",
    category: "Biochemistry",
    sampleType: "Plasma",
    container: "Fluoride (grey top), on ice, to the lab within 15 minutes",
    preparation: "No tourniquet if possible.",
    targetMinutes: { routine: 60, urgent: 30, stat: 20 },
    price: 600,
    parameters: [
      numeric("LAC", "Lactate", "mmol/L", [band("any", 0.5, 2.2)], {
        criticalHigh: 4.0,
        decimals: 1,
      }),
    ],
  },
  {
    code: "TSH",
    name: "Thyroid stimulating hormone",
    category: "Endocrinology",
    sampleType: "Serum",
    container: "Plain / gel (red or gold top)",
    preparation: "No fasting required.",
    targetMinutes: { routine: 1440, urgent: 480, stat: 240 },
    price: 400,
    parameters: [numeric("TSH", "TSH", "mIU/L", [band("any", 0.4, 4.0)], { decimals: 2 })],
  },

  // ---- Serology and microbiology -----------------------------------------
  {
    code: "DENGUE",
    name: "Dengue NS1 antigen",
    category: "Serology",
    sampleType: "Serum",
    container: "Plain / gel (red or gold top)",
    preparation: "Best within the first five days of fever.",
    targetMinutes: { routine: 360, urgent: 120, stat: 60 },
    price: 600,
    parameters: [
      choice("NS1", "NS1 antigen", ["Negative", "Positive"], {
        abnormal: ["Positive"],
        normalText: "Negative",
      }),
    ],
  },
  {
    code: "MP",
    name: "Malaria antigen",
    category: "Serology",
    sampleType: "Whole blood",
    container: "EDTA (lavender top)",
    preparation: "Collect during or just after a fever spike if possible.",
    targetMinutes: { routine: 180, urgent: 60, stat: 30 },
    price: 400,
    parameters: [
      choice(
        "MPAG",
        "Malaria antigen",
        ["Negative", "Positive (P. vivax)", "Positive (P. falciparum)", "Positive (mixed)"],
        {
          abnormal: ["Positive (P. vivax)"],
          // Falciparum can kill within a day. It is a phone call, not a flag.
          critical: ["Positive (P. falciparum)", "Positive (mixed)"],
          normalText: "Negative",
        },
      ),
    ],
  },
  {
    code: "URINE",
    name: "Urine routine and microscopy",
    category: "Clinical pathology",
    sampleType: "Urine",
    container: "Sterile container, midstream sample",
    preparation: "Early morning midstream sample preferred.",
    targetMinutes: { routine: 240, urgent: 90, stat: 60 },
    price: 200,
    parameters: [
      choice("UPROT", "Protein", ["Nil", "Trace", "1+", "2+", "3+", "4+"], {
        abnormal: ["Trace", "1+", "2+", "3+", "4+"],
        normalText: "Nil",
      }),
      choice("UGLU", "Glucose", ["Nil", "Trace", "1+", "2+", "3+", "4+"], {
        abnormal: ["Trace", "1+", "2+", "3+", "4+"],
        normalText: "Nil",
      }),
      numeric("UPUS", "Pus cells", "/hpf", [band("any", 0, 5)], { required: false }),
      {
        code: "UNOTE",
        name: "Microscopy notes",
        unit: "",
        type: "text",
        ranges: [],
        required: false,
      },
    ],
  },
]);
