/**
 * Generates a year of a mid-size hospital through the models (validated) for perf tests.
 *
 *   npm run perf:seed                    # scale 0.05 — the CI size
 *   npm run perf:seed -- --scale 1       # 80k patients, ~4.5 million documents
 *
 * Walks the calendar day by day so cross-collection invariants hold; seeded PRNG, so deterministic.
 */
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import os from "node:os";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { Worker, isMainThread } from "node:worker_threads";

import {
  startPerfReplSet,
  pinEnv,
  writeManifest,
  PERF_DB_DIR,
} from "./perfDb.js";

export const PERF_PASSWORD = "PerfPassword123!";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** Asia/Kolkata has no DST, so a fixed offset is safe. */
const IST = 330 * MIN;
const TIMEZONE = "Asia/Kolkata";

/** Full-scale (scale 1) yearly volumes. */
const FULL = Object.freeze({
  patients: 80_000,
  appointments: 300_000,
  admissions: 15_000,
  edVisits: 30_000,
  observations: 700_000,
  nursingNotes: 60_000,
  auditEntries: 1_500_000,
  inventoryItems: 3_000,
  stockBatches: 25_000,
  stockMovements: 400_000,
  staff: 400,
  beds: 400,
});

const STAFF_MIX = [
  ["doctor", 90, "DOC", "Consultant"],
  ["nurse", 170, "NUR", "Staff Nurse"],
  ["receptionist", 30, "REC", "Front Desk Executive"],
  ["lab", 35, "LAB", "Lab Technician"],
  ["pharmacy", 25, "PHA", "Pharmacist"],
  ["billing", 20, "BIL", "Billing Executive"],
  ["inventory", 15, "INV", "Store Keeper"],
  ["admin", 15, "ADM", "Administrator"],
];

const DEPARTMENTS = [
  { code: "MED", name: "General Medicine", fee: 500 },
  { code: "SURG", name: "General Surgery", fee: 700 },
  { code: "PAED", name: "Paediatrics", fee: 500 },
  { code: "OBG", name: "Obstetrics & Gynaecology", fee: 600 },
  { code: "ORTHO", name: "Orthopaedics", fee: 700 },
  { code: "EMER", name: "Emergency", fee: 300 },
  { code: "CARD", name: "Cardiology", fee: 900 },
  { code: "NEURO", name: "Neurology", fee: 900 },
  { code: "ENT", name: "ENT", fee: 500 },
  { code: "LAB", name: "Laboratory", clinical: false },
  { code: "PHAR", name: "Pharmacy", clinical: false },
  { code: "STOR", name: "Stores", clinical: false },
];

// code, name, type, gender, department, daily charge, observation sets per day
const WARDS = [
  ["ICU1", "Medical ICU", "icu", "mixed", "MED", 8000, 24],
  ["ICU2", "Cardiac ICU", "icu", "mixed", "CARD", 9000, 24],
  ["HDU", "High Dependency Unit", "hdu", "mixed", "MED", 5000, 12],
  ["EMW", "Emergency Observation", "emergency", "mixed", "EMER", 2000, 12],
  ["MAT1", "Maternity Ward 1", "maternity", "female", "OBG", 2200, 8],
  ["MAT2", "Maternity Ward 2", "maternity", "female", "OBG", 2200, 8],
  ["PED1", "Paediatric Ward 1", "paediatric", "mixed", "PAED", 1600, 8],
  ["PED2", "Paediatric Ward 2", "paediatric", "mixed", "PAED", 1600, 8],
  ["ISO", "Isolation Ward", "isolation", "mixed", "MED", 3000, 8],
  ["PVT1", "Private Rooms A", "private", "mixed", "MED", 4500, 6],
  ["PVT2", "Private Rooms B", "private", "mixed", "SURG", 4500, 6],
  ["MWA", "Medical Ward A", "general", "male", "MED", 1500, 8],
  ["MWB", "Medical Ward B", "general", "female", "MED", 1500, 8],
  ["SWA", "Surgical Ward A", "general", "male", "SURG", 1800, 8],
  ["SWB", "Surgical Ward B", "general", "female", "SURG", 1800, 8],
  ["ORW", "Orthopaedic Ward", "general", "mixed", "ORTHO", 1800, 8],
  ["CRW", "Cardiology Ward", "general", "mixed", "CARD", 2000, 8],
  ["NRW", "Neurology Ward", "general", "mixed", "NEURO", 2000, 8],
  ["ENTW", "ENT Ward", "general", "mixed", "ENT", 1500, 8],
  ["GMW", "General Ward", "general", "mixed", "MED", 1200, 8],
];

const WARD_WEIGHT = {
  icu: 0.7,
  hdu: 0.6,
  emergency: 0.5,
  maternity: 0.8,
  paediatric: 0.3,
  isolation: 0.3,
  private: 0.8,
  general: 1,
};

const MALE = [
  "Aarav",
  "Rahul",
  "Arjun",
  "Vikram",
  "Rajesh",
  "Suresh",
  "Mohammed",
  "Imran",
  "Karthik",
  "Pradeep",
  "Sanjay",
  "Anil",
  "Ravi",
  "Manoj",
  "Deepak",
  "Amit",
  "Rohit",
  "Harish",
  "Ganesh",
  "Naveen",
  "Farhan",
  "Joseph",
  "Thomas",
  "Abdul",
  "Venkatesh",
  "Srinivas",
  "Prakash",
  "Ramesh",
  "Ajay",
  "Vivek",
  "Nikhil",
  "Kiran",
  "Mahesh",
  "Dinesh",
  "Gopal",
  "Balaji",
  "Yusuf",
  "Sameer",
  "Ashok",
  "Mukesh",
];
const FEMALE = [
  "Priya",
  "Anita",
  "Lakshmi",
  "Meera",
  "Fatima",
  "Sunita",
  "Kavya",
  "Divya",
  "Pooja",
  "Asha",
  "Rekha",
  "Geeta",
  "Neha",
  "Swati",
  "Shalini",
  "Radha",
  "Farah",
  "Ayesha",
  "Mary",
  "Anjali",
  "Bhavna",
  "Chitra",
  "Deepa",
  "Gayathri",
  "Harini",
  "Jyoti",
  "Kavitha",
  "Latha",
  "Madhuri",
  "Nandini",
  "Padma",
  "Revathi",
  "Saroja",
  "Tara",
  "Uma",
  "Vani",
  "Yamini",
  "Zainab",
  "Rukmini",
  "Sneha",
];
const LAST = [
  "Sharma",
  "Iyer",
  "Nair",
  "Reddy",
  "Patel",
  "Khan",
  "Singh",
  "Rao",
  "Menon",
  "Pillai",
  "Kulkarni",
  "Shetty",
  "Gupta",
  "Das",
  "Joshi",
  "Chatterjee",
  "Mukherjee",
  "Verma",
  "Yadav",
  "Qureshi",
  "Fernandes",
  "DSouza",
  "Hegde",
  "Bhat",
  "Naidu",
  "Gowda",
  "Krishnan",
  "Subramanian",
  "Banerjee",
  "Mishra",
  "Pandey",
  "Sheikh",
  "Ansari",
  "Thomas",
  "George",
  "Varghese",
  "Kamath",
  "Prabhu",
  "Shenoy",
  "Acharya",
];
const CITIES = ["Bengaluru", "Mysuru", "Tumakuru", "Hosur", "Mandya", "Kolar"];
const STREETS = [
  "MG Road",
  "Residency Road",
  "Hosur Road",
  "Old Airport Road",
  "Bannerghatta Road",
  "Sarjapur Road",
  "Tumkur Road",
  "Mysore Road",
];

const DIAGNOSES = [
  ["J06.9", "Acute upper respiratory infection"],
  ["E11.9", "Type 2 diabetes mellitus"],
  ["I10", "Essential hypertension"],
  ["A09", "Infectious gastroenteritis"],
  ["K29.7", "Gastritis"],
  ["M54.5", "Low back pain"],
  ["J45.9", "Asthma"],
  ["N39.0", "Urinary tract infection"],
  ["A90", "Dengue fever"],
  ["B54", "Malaria"],
  ["R50.9", "Fever, unspecified"],
  ["E03.9", "Hypothyroidism"],
  ["I25.1", "Atherosclerotic heart disease"],
  ["J18.9", "Pneumonia"],
  ["K35.8", "Acute appendicitis"],
  ["S52.5", "Fracture of lower end of radius"],
  ["H10.9", "Conjunctivitis"],
  ["H66.9", "Otitis media"],
  ["G43.9", "Migraine"],
  ["L30.9", "Dermatitis"],
  ["D50.9", "Iron deficiency anaemia"],
  ["N18.3", "Chronic kidney disease, stage 3"],
  ["I50.9", "Heart failure"],
  ["J44.1", "COPD with acute exacerbation"],
  ["K80.2", "Gallstones"],
  ["R10.4", "Abdominal pain"],
  ["M17.1", "Osteoarthritis of knee"],
];
const COMPLAINTS = [
  "Fever for three days",
  "Cough and cold",
  "Abdominal pain",
  "Headache",
  "Back pain",
  "Follow-up review",
  "Chest discomfort",
  "Breathlessness",
  "Joint pain",
  "Loose stools",
  "Burning micturition",
  "Giddiness",
  "Skin rash",
  "Ear pain",
  "Sugar review",
  "BP review",
];
const INDICATIONS = [
  "Fever under evaluation",
  "Diabetes review",
  "Pre-operative work-up",
  "Suspected infection",
  "Chest pain, rule out ACS",
  "Anaemia work-up",
  "Renal function monitoring",
  "Suspected dengue",
  "Routine health check",
  "Medication monitoring",
];
const ADMISSION_REASONS = [
  "Community-acquired pneumonia",
  "Uncontrolled diabetes",
  "Acute gastroenteritis with dehydration",
  "Chest pain for evaluation",
  "Elective surgery",
  "Fracture fixation",
  "Dengue with thrombocytopenia",
  "Exacerbation of COPD",
  "Labour",
  "Post-operative care",
  "Heart failure",
  "Urinary tract infection with sepsis",
];
const ALLERGENS = [
  ["Penicillin", "severe", "Rash and swelling", "drug"],
  ["Sulfonamides", "moderate", "Hives", "drug"],
  ["NSAIDs", "moderate", "Wheeze", "drug"],
  ["Peanuts", "anaphylaxis", "Throat swelling", "food"],
  ["Latex", "mild", "Itching", "environmental"],
  ["Iodinated contrast", "severe", "Hypotension", "drug"],
  ["Aspirin", "moderate", "Bronchospasm", "drug"],
];
const CHRONIC = [
  "Type 2 diabetes",
  "Hypertension",
  "Asthma",
  "Hypothyroidism",
  "Chronic kidney disease",
  "Ischaemic heart disease",
  "COPD",
];

const GENERICS = [
  ["Paracetamol", ["500 mg", "650 mg"], "tablet", "Analgesic"],
  ["Amoxicillin", ["250 mg", "500 mg"], "capsule", "Penicillin"],
  ["Amoxicillin + Clavulanate", ["625 mg"], "tablet", "Penicillin"],
  ["Azithromycin", ["250 mg", "500 mg"], "tablet", "Macrolide"],
  ["Cefixime", ["200 mg"], "tablet", "Cephalosporin"],
  ["Ceftriaxone", ["1 g"], "injection", "Cephalosporin"],
  ["Metformin", ["500 mg", "1000 mg"], "tablet", "Biguanide"],
  ["Glimepiride", ["1 mg", "2 mg"], "tablet", "Sulfonylurea"],
  ["Amlodipine", ["5 mg", "10 mg"], "tablet", "Calcium channel blocker"],
  ["Telmisartan", ["40 mg"], "tablet", "ARB"],
  ["Atorvastatin", ["10 mg", "20 mg"], "tablet", "Statin"],
  ["Pantoprazole", ["40 mg"], "tablet", "PPI"],
  ["Ondansetron", ["4 mg"], "tablet", "Antiemetic"],
  ["Ibuprofen", ["400 mg"], "tablet", "NSAID"],
  ["Diclofenac", ["50 mg"], "tablet", "NSAID"],
  ["Cetirizine", ["10 mg"], "tablet", "Antihistamine"],
  ["Salbutamol", ["100 mcg"], "inhaler", "Bronchodilator"],
  ["Levothyroxine", ["50 mcg", "100 mcg"], "tablet", "Thyroid hormone"],
  ["Metronidazole", ["400 mg"], "tablet", "Nitroimidazole"],
  ["Ciprofloxacin", ["500 mg"], "tablet", "Fluoroquinolone"],
  ["Aspirin", ["75 mg"], "tablet", "Antiplatelet"],
  ["Clopidogrel", ["75 mg"], "tablet", "Antiplatelet"],
  ["Insulin glargine", ["100 IU/mL"], "injection", "Insulin"],
  ["Furosemide", ["40 mg"], "tablet", "Diuretic"],
  ["Ferrous sulfate", ["200 mg"], "tablet", "Iron"],
  ["ORS", ["21 g"], "sachet", "Electrolyte"],
  ["Prednisolone", ["10 mg"], "tablet", "Corticosteroid"],
  ["Losartan", ["50 mg"], "tablet", "ARB"],
];
const MAKERS = [
  "Cipla",
  "Sun",
  "Lupin",
  "Zydus",
  "Mankind",
  "Alkem",
  "Torrent",
  "Intas",
  "Abbott",
  "Glenmark",
  "Micro",
];
const DOSES_PER_DAY = {
  "1-0-1": 2,
  "1-1-1": 3,
  "0-0-1": 1,
  "1-0-0": 1,
  OD: 1,
  BD: 2,
  TDS: 3,
};
const LAB_WEIGHTS = {
  CBC: 25,
  RFT: 12,
  LFT: 10,
  FBS: 8,
  RBS: 8,
  HBA1C: 6,
  TSH: 6,
  CRP: 6,
  URINE: 8,
  DENGUE: 3,
  MP: 3,
  TROP: 2,
  INR: 2,
  LACT: 1,
};
const DEFAULT_TARGET = { stat: 60, urgent: 240, routine: 1440 };
// Minutes from request to collected, started, completed, reported.
const LAB_SPEED = {
  stat: [
    [5, 15],
    [5, 20],
    [15, 40],
    [5, 15],
  ],
  urgent: [
    [10, 40],
    [15, 45],
    [30, 120],
    [10, 30],
  ],
  routine: [
    [20, 120],
    [20, 90],
    [60, 400],
    [10, 90],
  ],
};
const STAGE_TIMESTAMP = {
  sample_collected: "sampleCollectedAt",
  in_progress: "startedAt",
  completed: "completedAt",
  reported: "reportedAt",
};

const MORNING_SLOTS = Array.from({ length: 16 }, (_, i) => 540 + i * 15); // 09:00–12:45
const EVENING_SLOTS = Array.from({ length: 8 }, (_, i) => 960 + i * 15); // 16:00–17:45
/** Sunday quiet, Saturday lighter; averages to 1.0 over a week. */
const WEEKDAY_FACTOR = { 0: 0.37, 6: 0.84 };
const PHARMACY_PERIOD = 46 * DAY;

const AUDIT_ROLE_WEIGHTS = [
  ["doctor", 0.3],
  ["nurse", 0.35],
  ["receptionist", 0.12],
  ["lab", 0.08],
  ["pharmacy", 0.06],
  ["billing", 0.05],
  ["inventory", 0.02],
  ["admin", 0.02],
];
// action, entityType, concerns a patient, description
const AUDIT_ACTIONS = {
  doctor: [
    ["record.view", "Patient", true, "Opened the medical record of"],
    ["record.view", "Patient", true, "Opened the clinical history of"],
    ["consultation.open", "Consultation", true, "Opened a consultation for"],
    ["consultation.sign", "Consultation", true, "Signed a consultation for"],
    ["lab.order", "LabOrder", true, "Ordered tests for"],
    ["auth.login", "User", false, "Signed in"],
  ],
  nurse: [
    ["record.view", "Admission", true, "Viewed bedside chart of"],
    ["nursing.vitals.record", "Observation", true, "Observations recorded for"],
    ["nursing.note", "NursingNote", true, "Nursing note for"],
    ["auth.login", "User", false, "Signed in"],
  ],
  receptionist: [
    ["patient.register", "Patient", true, "Registered"],
    ["appointment.book", "Appointment", true, "Booked an appointment for"],
    ["appointment.arrived", "Appointment", true, "Marked arrived:"],
    ["auth.login", "User", false, "Signed in"],
  ],
  lab: [
    ["lab.stage", "LabOrder", true, "Advanced a test for"],
    ["lab.results.save", "LabOrder", true, "Entered results for"],
    ["lab.report", "LabOrder", true, "Reported a test for"],
    ["auth.login", "User", false, "Signed in"],
  ],
  pharmacy: [
    ["pharmacy.dispense", "Dispensing", true, "Dispensed medicines to"],
    ["record.view", "Prescription", true, "Opened a prescription for"],
    ["auth.login", "User", false, "Signed in"],
  ],
  billing: [
    ["billing.bill.generate", "Bill", true, "Generated a bill for"],
    ["billing.payment.record", "Payment", true, "Recorded a payment from"],
    ["auth.login", "User", false, "Signed in"],
  ],
  inventory: [
    ["inventory.issue", "StockMovement", false, "Issued stock to a department"],
    [
      "inventory.receipt",
      "StockMovement",
      false,
      "Received stock against an invoice",
    ],
    ["auth.login", "User", false, "Signed in"],
  ],
  admin: [
    ["auth.login", "User", false, "Signed in"],
    ["user.update", "User", false, "Updated a user account"],
    ["report.run", "Report", false, "Ran a report"],
    [
      "record.breakglass.review",
      "BreakGlassGrant",
      false,
      "Reviewed an emergency access grant",
    ],
  ],
};

// ---- Helpers ----
const oid = () => new mongoose.Types.ObjectId();
const pad6 = (n) => String(n).padStart(6, "0");
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const nameOf = (u) => `${u.firstName} ${u.lastName}`.trim();
const dateIST = (t) => new Date(t + IST).toISOString().slice(0, 10);
const hhmm = (minutes) =>
  `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
const atIST = (dateStr, minutes) => {
  const [y, m, d] = dateStr.split("-").map(Number);
  return Date.UTC(y, m - 1, d) + minutes * MIN - IST;
};
const addDaysStr = (dateStr, days) => {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
};
const daysBetweenStr = (a, b) =>
  Math.round(
    (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY,
  );

/** Seeded Mulberry32 PRNG with sampling helpers. */
export function makeRandom(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const r = {
    next,
    int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)),
    float: (lo, hi) => lo + next() * (hi - lo),
    chance: (p) => next() < p,
    pick: (list) => list[Math.floor(next() * list.length)],
    weighted(entries) {
      const total = entries.reduce((n, e) => n + e[1], 0);
      let x = next() * total;
      for (const [value, weight] of entries) {
        x -= weight;
        if (x < 0) return value;
      }
      return entries[entries.length - 1][0];
    },
    normal(mean = 0, sd = 1) {
      const u = 1 - next();
      return (
        mean + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * next())
      );
    },
    /** Poisson for small means so a mean of 0.2 still yields events; normal approx above 30. */
    count(mean) {
      if (mean <= 0) return 0;
      if (mean < 30) {
        const limit = Math.exp(-mean);
        let k = 0;
        let p = 1;
        do {
          k += 1;
          p *= next();
        } while (p > limit);
        return k - 1;
      }
      return Math.max(0, Math.round(r.normal(mean, Math.sqrt(mean))));
    },
    /** Favours low indexes, so some patients visit often. */
    skewed: (n, power = 1.6) =>
      Math.min(n - 1, Math.floor(n * next() ** power)),
    distinct(list, n) {
      const out = new Set();
      while (out.size < Math.min(n, list.length)) out.add(r.pick(list));
      return [...out];
    },
    token: (len) =>
      Array.from(
        { length: len },
        () => "0123456789abcdef"[Math.floor(next() * 16)],
      ).join(""),
  };
  return r;
}

/**
 * Batched insertMany spread over worker threads, since validation is the bottleneck.
 * Batches cross as BSON (keeps ObjectIds/Dates); in-flight batches are bounded to cap heap.
 */
class Writer {
  constructor({
    uri,
    workers = Number(process.env.PERF_SEED_WORKERS) ||
      clamp(os.cpus().length - 6, 2, 6),
    batchSize = 1000,
  }) {
    mongoose.mongo.BSON.setInternalBufferSize(64 * 1024 * 1024);
    this.batchSize = batchSize;
    this.buffers = new Map();
    this.pending = new Map();
    this.waiters = [];
    this.counts = {};
    this.failure = null;
    this.nextId = 0;
    this.workers = Array.from({ length: workers }, () => {
      const worker = new Worker(new URL("./seedWorker.js", import.meta.url), {
        workerData: { uri },
      });
      worker.load = 0;
      worker.on("message", (msg) => this.#settle(msg));
      worker.on("error", (err) => this.#fail(err));
      worker.on("exit", (code) => {
        if (code !== 0 && !this.closing)
          this.#fail(new Error(`Seed worker exited with code ${code}`));
      });
      return worker;
    });
    this.limit = workers * 2;
  }

  async push(model, doc) {
    if (this.failure) throw this.failure;
    let buffer = this.buffers.get(model);
    if (!buffer) {
      buffer = [];
      this.buffers.set(model, buffer);
    }
    buffer.push(doc);
    if (buffer.length >= this.batchSize) await this.#dispatch(model);
  }

  async #dispatch(model) {
    const docs = this.buffers.get(model);
    if (!docs?.length) return;
    this.buffers.set(model, []);
    while (this.pending.size >= this.limit && !this.failure) await this.#wait();
    if (this.failure) throw this.failure;
    const bytes = mongoose.mongo.BSON.serialize(
      { docs },
      { ignoreUndefined: true },
    );
    const worker = this.workers.reduce((a, b) => (b.load < a.load ? b : a));
    const id = (this.nextId += 1);
    worker.load += 1;
    this.pending.set(id, worker);
    worker.postMessage({ id, model: model.modelName, bytes });
  }

  #wait() {
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  #settle(msg) {
    const worker = this.pending.get(msg.id);
    this.pending.delete(msg.id);
    if (worker) worker.load -= 1;
    if (msg.error) this.#fail(new Error(`${msg.model}: ${msg.error}`));
    else this.counts[msg.model] = (this.counts[msg.model] ?? 0) + msg.count;
    this.waiters.shift()?.();
  }

  #fail(err) {
    this.failure ??= err;
    for (const wake of this.waiters.splice(0)) wake();
  }

  async drain() {
    for (const model of [...this.buffers.keys()]) await this.#dispatch(model);
    while (this.pending.size && !this.failure) await this.#wait();
    if (this.failure) throw this.failure;
  }

  async close() {
    this.closing = true;
    await Promise.all(
      this.workers.map(
        (worker) =>
          new Promise((resolve) => {
            worker.once("exit", resolve);
            worker.postMessage({ close: true });
          }),
      ),
    );
  }
}

export async function loadDomain() {
  const [
    hospital,
    department,
    ward,
    user,
    roster,
    patient,
    appointment,
    consultation,
    prescription,
    pharmacy,
    laboratory,
    admission,
    nursing,
    billing,
    inventory,
    medicine,
    emergency,
    audit,
    counter,
    catalog,
    ranges,
    news2,
    nursingService,
    roles,
    money,
    dispenseRules,
  ] = await Promise.all([
    import("../src/modules/hospital/hospital.model.js"),
    import("../src/modules/department/department.model.js"),
    import("../src/modules/ward/ward.model.js"),
    import("../src/modules/user/user.model.js"),
    import("../src/modules/roster/roster.model.js"),
    import("../src/modules/patient/patient.model.js"),
    import("../src/modules/appointment/appointment.model.js"),
    import("../src/modules/consultation/consultation.model.js"),
    import("../src/modules/prescription/prescription.model.js"),
    import("../src/modules/pharmacy/pharmacy.model.js"),
    import("../src/modules/laboratory/laboratory.model.js"),
    import("../src/modules/admission/admission.model.js"),
    import("../src/modules/nursing/nursing.model.js"),
    import("../src/modules/billing/billing.model.js"),
    import("../src/modules/inventory/inventory.model.js"),
    import("../src/modules/medicine/medicine.model.js"),
    import("../src/modules/emergency/emergency.model.js"),
    import("../src/modules/audit/audit.model.js"),
    import("../src/modules/common/counter.model.js"),
    import("../src/modules/laboratory/labCatalog.js"),
    import("../src/modules/laboratory/labRanges.js"),
    import("../src/modules/nursing/news2.js"),
    import("../src/modules/nursing/nursing.service.js"),
    import("../src/config/roles.js"),
    import("../src/modules/billing/money.js"),
    import("../src/modules/pharmacy/dispenseRules.js"),
  ]);
  return {
    m: {
      Hospital: hospital.HospitalModel,
      Department: department.DepartmentModel,
      Ward: ward.WardModel,
      Room: ward.RoomModel,
      Bed: ward.BedModel,
      User: user.UserModel,
      Roster: roster.RosterModel,
      Patient: patient.PatientModel,
      Appointment: appointment.AppointmentModel,
      Consultation: consultation.ConsultationModel,
      Prescription: prescription.PrescriptionModel,
      Dispensing: pharmacy.DispensingModel,
      LabTest: laboratory.LabTestModel,
      LabOrder: laboratory.LabOrderModel,
      Admission: admission.AdmissionModel,
      Observation: nursing.ObservationModel,
      NursingNote: nursing.NursingNoteModel,
      Bill: billing.BillModel,
      Payment: billing.PaymentModel,
      BillingSettings: billing.BillingSettingsModel,
      ServiceTariff: billing.ServiceTariffModel,
      Supplier: inventory.SupplierModel,
      InventoryItem: inventory.InventoryItemModel,
      StockBatch: inventory.StockBatchModel,
      StockMovement: inventory.StockMovementModel,
      Medicine: medicine.MedicineModel,
      EmergencyVisit: emergency.EmergencyVisitModel,
      AuditLog: audit.AuditLogModel,
      Counter: counter.CounterModel,
    },
    h: {
      STANDARD_LAB_TESTS: catalog.STANDARD_LAB_TESTS,
      interpretResults: ranges.interpretResults,
      selectRange: ranges.selectRange,
      calculateNews2: news2.calculateNews2,
      compareToPrevious: news2.compareToPrevious,
      decideEscalation: nursingService.decideEscalation,
      defaultPermissionsFor: roles.defaultPermissionsFor,
      lineTotals: money.lineTotals,
      computeTotals: money.computeTotals,
      toPaise: money.toPaise,
      allergyFingerprint: dispenseRules.allergyFingerprint,
    },
  };
}

// ---- One hospital ----
export class HospitalGenerator {
  constructor({
    code,
    name,
    scale,
    seed,
    now,
    writer,
    domain,
    passwordHash,
    emailDomain,
    log,
  }) {
    Object.assign(this, {
      code,
      name,
      scale,
      writer,
      passwordHash,
      emailDomain,
      log,
    });
    this.m = domain.m;
    this.h = domain.h;
    this.r = makeRandom(seed);
    this.now = now;
    this.hospitalId = oid();
    this.seq = {};
    this.today = dateIST(now);
    this.firstDay = addDaysStr(this.today, -364);
    this.yearStart = atIST(this.firstDay, 0);
    this.structure = Math.max(scale, 0.1);
    this.samples = { pendingRx: null, bill: null };
    this.currentNurseAssignments = 0;
  }

  next(key) {
    this.seq[key] = (this.seq[key] ?? 0) + 1;
    return this.seq[key];
  }

  push(model, doc) {
    return this.writer.push(model, doc);
  }

  dateOf(d) {
    return addDaysStr(this.firstDay, d);
  }

  async run() {
    await this.reference();
    this.planPatients();
    const started = performance.now();
    for (let d = 0; d < 365 + 14; d += 1) {
      await this.simulateDay(d);
      if (d % 60 === 59) {
        this.log(
          `  ${this.code} day ${d + 1}/379 · ${Math.round((performance.now() - started) / 1000)} s · heap ${Math.round(process.memoryUsage().heapUsed / 1048576)} MB`,
        );
      }
    }
    await this.settleInventory();
    await this.settleRegister();
    return this.manifest();
  }

  // ---- Reference data: building, staff, formulary, catalogue ----
  async reference() {
    const { m, h, r, hospitalId } = this;
    await this.push(m.Hospital, {
      _id: hospitalId,
      name: this.name,
      code: this.code,
      timezone: TIMEZONE,
      approvalStatus: "approved",
      approvedAt: new Date(this.yearStart - 30 * DAY),
      isActive: true,
      phone: "08040001000",
      email: `contact@${this.emailDomain}`,
      address: {
        line1: "12 Residency Road",
        city: "Bengaluru",
        state: "Karnataka",
        pincode: "560025",
        country: "India",
      },
      createdAt: new Date(this.yearStart - 60 * DAY),
    });

    this.departments = DEPARTMENTS.map((d) => ({ ...d, _id: oid() }));
    this.dept = Object.fromEntries(this.departments.map((d) => [d.code, d]));
    this.deptById = new Map(this.departments.map((d) => [String(d._id), d]));
    for (const d of this.departments) {
      await this.push(m.Department, {
        _id: d._id,
        hospitalId,
        name: d.name,
        code: d.code,
        isClinical: d.clinical !== false,
        consultationFee: d.fee ?? 0,
        opdTimings: "09:00–13:00, 16:00–18:00",
        isActive: true,
      });
    }
    const clinical = this.departments.filter((d) => d.clinical !== false);

    this.users = {};
    for (const [role, full, prefix, designation] of STAFF_MIX) {
      const count = Math.max(2, Math.round(full * this.structure));
      this.users[role] = [];
      for (let i = 0; i < count; i += 1) {
        const male = r.chance(0.5);
        const departmentId =
          role === "doctor" || role === "nurse"
            ? (i === 0 ? this.dept.MED : clinical[i % clinical.length])._id
            : role === "lab"
              ? this.dept.LAB._id
              : role === "pharmacy"
                ? this.dept.PHAR._id
                : role === "inventory"
                  ? this.dept.STOR._id
                  : null;
        const user = {
          _id: oid(),
          hospitalId,
          employeeId: `${prefix}${String(i + 1).padStart(4, "0")}`,
          firstName: r.pick(male ? MALE : FEMALE),
          lastName: r.pick(LAST),
          email: `${role}${i + 1}@${this.emailDomain}`,
          passwordHash: this.passwordHash,
          role,
          designation,
          departmentId,
          permissions: h.defaultPermissionsFor(role),
          icuAuthorized:
            (role === "doctor" || role === "nurse") &&
            (i === 0 || r.chance(0.3)),
          isActive: true,
          mustChangePassword: false,
          lastLoginAt: new Date(this.now - r.int(0, 72) * HOUR),
          passwordChangedAt: new Date(this.yearStart - 10 * DAY),
          createdAt: new Date(this.yearStart - 60 * DAY),
        };
        this.users[role].push(user);
        await this.push(m.User, user);
      }
    }
    this.doctors = this.users.doctor;
    this.edDoctors = this.doctors.filter(
      (d) => String(d.departmentId) === String(this.dept.EMER._id),
    );
    if (this.edDoctors.length === 0) this.edDoctors = this.doctors;

    for (const doctor of this.doctors) {
      for (let dow = 0; dow < 7; dow += 1) {
        const sessions = [
          ["09:00", "13:00"],
          ...(dow >= 1 && dow <= 5 ? [["16:00", "18:00"]] : []),
        ];
        for (const [startTime, endTime] of sessions) {
          await this.push(m.Roster, {
            hospitalId,
            doctorId: doctor._id,
            departmentId: doctor.departmentId,
            dayOfWeek: dow,
            startTime,
            endTime,
            slotMinutes: 15,
            slotCapacity: 2,
            location: "OPD",
            effectiveFrom: new Date(this.yearStart - 30 * DAY),
            isActive: true,
          });
        }
      }
    }

    const bedsPerWard = Math.max(
      2,
      Math.round((FULL.beds / WARDS.length) * this.structure),
    );
    this.wards = [];
    this.beds = [];
    for (const [
      code,
      wardName,
      type,
      gender,
      deptCode,
      dailyCharge,
      obsPerDay,
    ] of WARDS) {
      const ward = {
        _id: oid(),
        code,
        name: wardName,
        type,
        gender,
        departmentId: this.dept[deptCode]._id,
        dailyCharge,
        obsPerDay,
        beds: [],
      };
      await this.push(m.Ward, {
        _id: ward._id,
        hospitalId,
        departmentId: ward.departmentId,
        name: wardName,
        code,
        type,
        gender,
        dailyCharge,
        isActive: true,
      });
      for (let ri = 0; ward.beds.length < bedsPerWard; ri += 1) {
        const roomId = oid();
        const roomNumber = `${code}-${String(ri + 1).padStart(2, "0")}`;
        await this.push(m.Room, {
          _id: roomId,
          hospitalId,
          wardId: ward._id,
          number: roomNumber,
          type:
            type === "icu" ? "icu" : type === "private" ? "private" : "general",
          dailyCharge,
          isActive: true,
        });
        for (let bi = 0; bi < 4 && ward.beds.length < bedsPerWard; bi += 1) {
          const bed = {
            _id: oid(),
            ward,
            roomId,
            roomNumber,
            number: `${roomNumber}-${bi + 1}`,
            freeAt: 0,
            current: null,
          };
          ward.beds.push(bed);
          this.beds.push(bed);
        }
      }
      this.wards.push(ward);
    }
    this.wardById = new Map(this.wards.map((w) => [String(w._id), w]));
    // Reserved for the long-history patient so the measured ICU stay always happens.
    this.longBed = this.wards.find((w) => w.code === "ICU1").beds[0];
    this.longBed.reserved = true;

    // ---- Formulary and stock items ----
    const medicineCount = Math.max(20, Math.round(300 * this.scale));
    this.medicines = [];
    outer: for (const maker of MAKERS) {
      for (const [generic, strengths, form, drugClass] of GENERICS) {
        for (const strength of strengths) {
          if (this.medicines.length >= medicineCount) break outer;
          const medicine = {
            _id: oid(),
            hospitalId,
            name: `${generic} ${maker}`,
            genericName: generic,
            ingredients: generic.toLowerCase().split(" + "),
            form,
            strength,
            route:
              form === "injection"
                ? "iv"
                : form === "inhaler"
                  ? "inhaled"
                  : "oral",
            drugClass,
            isActive: true,
          };
          this.medicines.push(medicine);
          await this.push(m.Medicine, medicine);
        }
      }
    }

    this.suppliers = [];
    for (let i = 0; i < Math.max(5, Math.round(25 * this.structure)); i += 1) {
      const supplier = {
        _id: oid(),
        hospitalId,
        name: `${r.pick(LAST)} Pharma Distributors ${i + 1}`,
        phone: "08040002000",
        isActive: true,
      };
      this.suppliers.push(supplier);
      await this.push(m.Supplier, supplier);
    }

    let itemSeq = 0;
    const itemCode = () => `ITM-${String((itemSeq += 1)).padStart(5, "0")}`;
    const currentPeriod = Math.floor(
      (this.now - this.yearStart) / PHARMACY_PERIOD,
    );
    this.medicineItems = this.medicines.map((med) => {
      const item = {
        _id: oid(),
        code: itemCode(),
        name: `${med.name} ${med.strength}`,
        category: "medicine",
        medicineId: med._id,
        unit: med.form === "syrup" ? "bottle" : med.form,
        unitPrice: r.chance(0.02)
          ? null
          : Math.round(r.float(1, 60) * 100) / 100,
        pharmacyBatches: [],
      };
      for (let k = 0; k <= currentPeriod; k += 1) {
        const receivedAt = this.yearStart + k * PHARMACY_PERIOD;
        // A few old batches are short-dated and still on the shelf: expired stock to show.
        const expiresOnShelf = k <= currentPeriod - 3 && r.chance(0.05);
        const expiry = expiresOnShelf
          ? receivedAt + PHARMACY_PERIOD + r.int(80, 150) * DAY
          : receivedAt + r.int(400, 900) * DAY;
        item.pharmacyBatches.push({
          _id: oid(),
          k,
          receivedAt,
          batchNumber: `${item.code.replace("ITM-", "B")}K${k}${r.int(10, 99)}`,
          expiryDate: dateIST(expiry),
          expiresOnShelf: expiresOnShelf && expiry < this.now - DAY,
          events: [],
        });
      }
      return item;
    });
    this.itemByMedicine = new Map(
      this.medicineItems.map((i) => [String(i.medicineId), i]),
    );
    const consumableCount = Math.max(
      40,
      Math.round(FULL.inventoryItems * this.scale) - this.medicineItems.length,
    );
    this.consumables = Array.from({ length: consumableCount }, (_, i) => ({
      _id: oid(),
      code: itemCode(),
      name: `${r.pick(["Syringe", "Gauze", "Cannula", "Glove", "Catheter", "Suture", "Bandage", "Mask", "IV set", "Swab"])} ${r.pick(["2 ml", "5 ml", "size 7", "size 8", "sterile", "large", "medium", "20G", "22G"])} #${i + 1}`,
      category: r.weighted([
        ["consumable", 0.75],
        ["surgical", 0.2],
        ["other", 0.05],
      ]),
      medicineId: null,
      unit: "piece",
      unitPrice: r.chance(0.1) ? null : Math.round(r.float(5, 500) * 100) / 100,
    }));

    this.labTests = h.STANDARD_LAB_TESTS.map((t) => ({ ...t, _id: oid() }));
    for (const test of this.labTests)
      await this.push(m.LabTest, { ...test, hospitalId });
    this.labWeights = this.labTests.map((t) => [t, LAB_WEIGHTS[t.code] ?? 1]);

    await this.push(m.BillingSettings, {
      hospitalId,
      receiptFooter: "Thank you. Keep this receipt for your records.",
    });
    for (const [code, tariffName, price] of [
      ["DRESS", "Dressing", 150],
      ["ECG", "ECG", 300],
      ["NEB", "Nebulisation", 120],
      ["INJ", "Injection charge", 50],
      ["XRAY", "X-ray, single view", 450],
    ]) {
      await this.push(m.ServiceTariff, {
        hospitalId,
        code,
        name: tariffName,
        category: "procedure",
        pricePaise: price * 100,
      });
    }
  }

  // ---- Patient register ----
  planPatients() {
    const { r } = this;
    const total = Math.max(200, Math.round(FULL.patients * this.scale));
    const before = Math.round(total * 0.35);
    const times = [];
    for (let i = 0; i < total; i += 1) {
      times.push(
        i < before
          ? this.yearStart - r.int(1, 3 * 365) * DAY - r.int(0, DAY - 1)
          : this.yearStart + Math.floor(r.next() * (this.now - this.yearStart)),
      );
    }
    times.sort((a, b) => a - b);
    this.patients = times.map((createdAt, i) => this.makePatient(i, createdAt));
    this.seq.patient = total;

    // Register size at end of each day: day-d events only use patients registered by then.
    this.eligible = [];
    let p = 0;
    for (let d = 0; d < 365; d += 1) {
      const end = atIST(this.dateOf(d), 24 * 60);
      while (p < total && this.patients[p].createdAt < end) p += 1;
      this.eligible.push(Math.max(1, p));
    }
    // Long-history patients the record endpoints are measured against; the first is in ICU today.
    this.frequent = this.patients.slice(0, 5);
    this.longAdmissionDay = 364 - 40;
    this.longAdmissionAt = atIST(this.dateOf(this.longAdmissionDay), 10 * 60);
  }

  makePatient(i, createdAt) {
    const { r } = this;
    const gender = r.weighted([
      ["female", 0.51],
      ["male", 0.485],
      ["other", 0.005],
    ]);
    const ageYears = r.weighted([
      [r.int(0, 5), 0.1],
      [r.int(6, 17), 0.1],
      [r.int(18, 40), 0.35],
      [r.int(41, 65), 0.3],
      [r.int(66, 90), 0.15],
    ]);
    const exactDob = r.chance(0.8);
    const dob = exactDob
      ? createdAt - ageYears * 365.25 * DAY - r.int(0, 364) * DAY
      : null;
    const mobile =
      i > 0 && r.chance(0.08)
        ? (this.patients?.[i - 1]?.doc.mobile ??
          `9${String(100000000 + ((i * 7919) % 899999999)).padStart(9, "0")}`)
        : `9${String(100000000 + ((i * 7919) % 899999999)).padStart(9, "0")}`;
    const allergyRoll = r.next();
    const allergies =
      allergyRoll < 0.15
        ? r
            .distinct(ALLERGENS, r.int(1, 2))
            .map(([substance, severity, reaction, category]) => ({
              substance,
              severity,
              reaction,
              category,
              notedAt: new Date(createdAt),
              notedByName: "Registration desk",
            }))
        : [];
    const allergiesRecorded = allergyRoll < 0.75;
    const receptionist = r.pick(this.users.receptionist);
    const firstName = r.pick(
      gender === "male"
        ? MALE
        : gender === "female"
          ? FEMALE
          : [...MALE, ...FEMALE],
    );
    const doc = {
      _id: oid(),
      hospitalId: this.hospitalId,
      patientId: `${this.code}-P${pad6(i + 1)}`,
      firstName,
      lastName: r.pick(LAST),
      dateOfBirth: dob === null ? null : new Date(dob),
      approximateAgeYears: exactDob ? null : ageYears,
      ageIsApproximate: !exactDob,
      gender,
      bloodGroup: r.pick([
        "A+",
        "B+",
        "O+",
        "AB+",
        "A-",
        "B-",
        "O-",
        "unknown",
        "unknown",
      ]),
      mobile,
      address: {
        line1: `${r.int(1, 400)} ${r.pick(STREETS)}`,
        city: r.pick(CITIES),
        state: "Karnataka",
        pincode: `560${String(r.int(1, 99)).padStart(3, "0")}`,
        country: "India",
      },
      emergencyContact: {
        name: `${r.pick(MALE)} ${r.pick(LAST)}`,
        relationship: r.pick([
          "Spouse",
          "Son",
          "Daughter",
          "Parent",
          "Sibling",
        ]),
        phone: `8${String(r.int(100000000, 999999999))}`,
      },
      allergies,
      allergiesRecorded,
      allergiesRecordedAt: allergiesRecorded ? new Date(createdAt) : null,
      chronicConditions: r.chance(0.2) ? r.distinct(CHRONIC, r.int(1, 2)) : [],
      accessRestricted: i > 10 && r.chance(0.002),
      restrictionReason: "",
      status: "registered",
      registeredBy: receptionist._id,
      registeredByName: nameOf(receptionist),
      isActive: true,
      createdAt: new Date(createdAt),
    };
    if (doc.accessRestricted) doc.restrictionReason = "Member of staff";
    return {
      _id: doc._id,
      doc,
      gender,
      createdAt,
      firstEventAt: Infinity,
      ageAt: (t) => (dob === null ? ageYears : (t - dob) / (365.25 * DAY)),
      visits: 0,
      lastVisitAt: 0,
      admittedUntil: 0,
      lastDischargeAt: 0,
      edUntil: 0,
      todayStatus: null,
      futureBooked: false,
    };
  }

  touch(patient, at) {
    patient.firstEventAt = Math.min(patient.firstEventAt, at);
  }

  randomPatient(d, { skewed = false, availableAt = null } = {}) {
    const eligible = this.eligible[Math.min(d, 364)];
    for (let tries = 0; tries < 4; tries += 1) {
      const p =
        this.patients[
          skewed ? this.r.skewed(eligible) : this.r.int(0, eligible - 1)
        ];
      if (
        availableAt === null ||
        (p.admittedUntil <= availableAt && p.edUntil <= availableAt)
      )
        return p;
    }
    return null;
  }

  // ---- A day ----
  async simulateDay(d) {
    const date = this.dateOf(d);
    const dayStart = atIST(date, 0);
    const dow = new Date(dayStart + IST).getUTCDay();
    const wf = WEEKDAY_FACTOR[dow] ?? 1.16;

    await this.appointmentsFor(d, date, dayStart, dow, wf);
    if (d > 364) return; // the future holds bookings, nothing else

    const dayEnd = Math.min(dayStart + DAY, this.now);
    if (d === this.longAdmissionDay)
      await this.admitLongPatient(this.longAdmissionAt);
    const { visits, admissionRequests } = await this.emergencyFor(
      d,
      dayStart,
      dayEnd,
      wf,
    );
    await this.admissionsFor(d, dayStart, dayEnd, admissionRequests);
    for (const visit of visits) await this.push(this.m.EmergencyVisit, visit);
    await this.auditFor(d, dayStart, dayEnd, wf);
  }

  // ---- OPD ----
  async appointmentsFor(d, date, dayStart, dow, wf) {
    const { r } = this;
    const futureFactor = d > 364 ? 0.9 * (1 - (d - 365) / 14) : 1;
    // 0.8: the long-history patients' extra visits make up the rest of the year's volume.
    const count = r.count(
      ((FULL.appointments * this.scale * 0.8) / 371) * wf * futureFactor,
    );
    const booked = new Map();
    const busyDoctors = new Set();
    const sameDay = new Set();
    const planned = [];

    if (d <= 364) {
      this.frequent.forEach((p, i) => {
        if (r.chance(0.3))
          planned.push({
            patient: p,
            doctor: i === 0 ? this.doctors[0] : r.pick(this.doctors),
          });
      });
    }
    for (let k = 0; k < count; k += 1) {
      const patient = this.randomPatient(d, { skewed: true });
      // First doctor gets a full clinic today for the "my schedule" perf check.
      const doctor =
        d === 364 && k < 30 ? this.doctors[0] : r.pick(this.doctors);
      planned.push({ patient, doctor });
    }

    const appointments = [];
    for (const { patient, doctor } of planned) {
      const key = `${patient._id}:${doctor._id}`;
      if (sameDay.has(key)) continue;
      sameDay.add(key);
      appointments.push(
        this.makeAppointment({
          d,
          date,
          dayStart,
          dow,
          patient,
          doctor,
          booked,
          busyDoctors,
        }),
      );
    }

    // Tokens are issued on arrival, in arrival order.
    const arrived = appointments
      .filter((a) => a.doc.arrivedAt)
      .sort((a, b) => a.doc.arrivedAt - b.doc.arrivedAt);
    arrived.forEach((a, i) => {
      a.doc.tokenNumber = i + 1;
    });
    if (d === 364) this.todayTokens = arrived.length;

    for (const { doc, patient, doctor } of appointments) {
      if (doc.status === "completed" || doc.status === "in_consultation")
        await this.opdVisit(doc, patient, doctor);
      if (d === 364 && ["arrived", "in_consultation"].includes(doc.status))
        patient.todayStatus = doc.status;
      if (doc.status === "scheduled") patient.futureBooked = true;
      await this.push(this.m.Appointment, doc);
    }
  }

  makeAppointment({
    d,
    date,
    dayStart,
    dow,
    patient,
    doctor,
    booked,
    busyDoctors,
  }) {
    const { r, now } = this;
    const slots =
      dow >= 1 && dow <= 5
        ? [...MORNING_SLOTS, ...EVENING_SLOTS]
        : MORNING_SLOTS;
    let minutes = r.pick(slots);
    for (let tries = 0; tries < 6; tries += 1) {
      const taken = booked.get(`${doctor._id}:${minutes}`) ?? 0;
      if (taken < 2) break;
      minutes = r.pick(slots);
    }
    booked.set(
      `${doctor._id}:${minutes}`,
      (booked.get(`${doctor._id}:${minutes}`) ?? 0) + 1,
    );
    const scheduledAt = dayStart + minutes * MIN;

    let status;
    if (scheduledAt > now) status = r.chance(0.06) ? "cancelled" : "scheduled";
    else if (scheduledAt > now - 90 * MIN)
      status = r.weighted([
        ["arrived", 0.4],
        ["in_consultation", 0.15],
        ["completed", 0.35],
        ["no_show", 0.1],
      ]);
    else
      status = r.weighted([
        ["completed", 0.4],
        ["cancelled", 0.3],
        ["no_show", 0.3],
      ]);
    if (status === "in_consultation") {
      if (busyDoctors.has(String(doctor._id))) status = "arrived";
      else busyDoctors.add(String(doctor._id));
    }

    const seen = status === "in_consultation" || status === "completed";
    const arrivedAt =
      status === "arrived" || seen
        ? Math.min(scheduledAt - r.int(0, 20) * MIN, now - 2 * MIN)
        : null;
    const startedAt = seen
      ? clamp(arrivedAt + r.int(5, 50) * MIN, arrivedAt, now - MIN)
      : null;
    const completedAt =
      status === "completed"
        ? Math.min(startedAt + r.int(6, 20) * MIN, now)
        : null;
    const receptionist = r.pick(this.users.receptionist);
    const createdAt = Math.min(scheduledAt - r.int(1, 240) * HOUR, now);
    this.touch(patient, createdAt);

    const doc = {
      _id: oid(),
      hospitalId: this.hospitalId,
      appointmentNumber: `A${pad6(this.next("appointment"))}`,
      patientId: patient._id,
      doctorId: doctor._id,
      departmentId: doctor.departmentId,
      scheduledDate: date,
      scheduledTime: hhmm(minutes),
      scheduledAt: new Date(scheduledAt),
      durationMinutes: 15,
      status,
      visitType: patient.visits > 0 && r.chance(0.6) ? "follow_up" : "new",
      reason: r.pick(COMPLAINTS),
      arrivedAt: arrivedAt === null ? null : new Date(arrivedAt),
      consultationStartedAt: startedAt === null ? null : new Date(startedAt),
      completedAt: completedAt === null ? null : new Date(completedAt),
      bookedBy: receptionist._id,
      bookedByName: nameOf(receptionist),
      createdAt: new Date(createdAt),
    };
    if (status === "cancelled") {
      Object.assign(doc, {
        cancelledBy: receptionist._id,
        cancelledByName: nameOf(receptionist),
        cancelledAt: new Date(
          Math.max(createdAt, Math.min(scheduledAt - r.int(1, 48) * HOUR, now)),
        ),
        cancelReason: r.pick([
          "Patient requested",
          "Rescheduled",
          "Doctor unavailable",
        ]),
      });
    }
    return { doc, patient, doctor, d };
  }

  async opdVisit(appointment, patient, doctor) {
    const signed = appointment.status === "completed";
    const startedAt = appointment.consultationStartedAt.getTime();
    const signedAt = signed ? appointment.completedAt.getTime() : null;
    const department = this.deptById.get(String(doctor.departmentId));
    const consultation = this.makeConsultation({
      patient,
      doctor,
      appointmentId: appointment._id,
      type: appointment.visitType === "follow_up" ? "follow_up" : "opd",
      startedAt,
      signedAt,
    });
    patient.visits += 1;
    patient.lastVisitAt = Math.max(patient.lastVisitAt, startedAt);
    this.touch(patient, startedAt);
    await this.push(this.m.Consultation, consultation);
    if (!signed) return;
    appointment.consultationId = consultation._id;
    await this.clinicalWork({
      patient,
      doctor,
      department,
      consultation,
      at: signedAt,
      labChance: 0.55,
      rxChance: 0.9,
      dispenseChance: 0.55,
      billChance: 0.43,
    });
  }

  makeConsultation({
    patient,
    doctor,
    appointmentId = null,
    admissionId = null,
    type,
    startedAt,
    signedAt,
  }) {
    const { r } = this;
    const diagnoses = r
      .distinct(
        DIAGNOSES,
        r.weighted([
          [1, 0.5],
          [2, 0.35],
          [3, 0.15],
        ]),
      )
      .map(([code, description], i) => ({
        code,
        description,
        type: r.chance(0.7) ? "final" : "provisional",
        isPrimary: i === 0,
      }));
    const doc = {
      _id: oid(),
      hospitalId: this.hospitalId,
      consultationNumber: `C${pad6(this.next("consultation"))}`,
      patientId: patient._id,
      doctorId: doctor._id,
      departmentId: doctor.departmentId,
      appointmentId,
      admissionId,
      type,
      chiefComplaint: r.pick(COMPLAINTS),
      historyOfPresentIllness:
        "Symptoms as described by the patient; no red flags on history.",
      examination:
        "Conscious, oriented. Chest clear. Abdomen soft, non-tender.",
      vitals: {
        temperatureC: Math.round(r.normal(37, 0.5) * 10) / 10,
        pulse: Math.round(r.normal(82, 10)),
        systolic: Math.round(r.normal(126, 14)),
        diastolic: Math.round(r.normal(80, 8)),
        respiratoryRate: Math.round(r.normal(16, 2)),
        spo2: Math.min(100, Math.round(r.normal(97, 1.5))),
        weightKg: Math.round(r.normal(64, 12)),
      },
      diagnoses,
      treatmentPlan: "Medication as prescribed; investigations as ordered.",
      advice: "Plenty of fluids. Return if symptoms worsen.",
      createdAt: new Date(startedAt),
    };
    if (signedAt !== null) {
      Object.assign(doc, {
        followUpDate: dateIST(signedAt + 14 * DAY),
        signedAt: new Date(signedAt),
        signedBy: doctor._id,
        signedByName: nameOf(doctor),
        updatedAt: new Date(signedAt),
      });
      if (r.chance(0.02)) {
        doc.addenda = [
          {
            text: "Reviewed investigation results; plan unchanged.",
            reason: "late_result",
            authorId: doctor._id,
            authorName: nameOf(doctor),
            createdAt: new Date(Math.min(signedAt + 6 * HOUR, this.now)),
          },
        ];
      }
    }
    return doc;
  }

  /** Downstream of a signed consultation: labs, prescription, dispense and sometimes a bill. */
  async clinicalWork({
    patient,
    doctor,
    department,
    consultation,
    at,
    labChance,
    rxChance,
    dispenseChance,
    billChance,
  }) {
    const { r, m } = this;
    const labs = r.chance(labChance)
      ? this.makeLabOrders({
          patient,
          doctor,
          departmentId: doctor.departmentId,
          consultationId: consultation._id,
          admissionId: null,
          requestedAt: at - 2 * MIN,
          count: r.weighted([
            [1, 0.5],
            [2, 0.3],
            [3, 0.2],
          ]),
        })
      : [];
    const prescriptions = [];
    const dispensings = [];
    if (r.chance(rxChance)) {
      const rx = this.makePrescription({
        patient,
        doctor,
        consultationId: consultation._id,
        admissionId: null,
        at,
      });
      prescriptions.push(rx);
      if (rx.status !== "cancelled" && r.chance(dispenseChance))
        dispensings.push(
          ...this.dispense(rx, patient, at + r.int(10, 120) * MIN),
        );
      // The dispense-context sample: a recent pending prescription with several lines if there is one.
      if (
        rx.status === "pending_dispensing" &&
        rx.lines.length >= 2 &&
        (at > this.now - DAY || !this.samples.pendingRx)
      )
        this.samples.pendingRx = rx._id;
    }

    if (billChance && r.chance(billChance)) {
      const billAt = at + r.int(15, 90) * MIN;
      const lines = [
        {
          sourceKey: `consultation:${consultation._id}`,
          category: "consultation",
          sourceType: "consultation",
          sourceId: consultation._id,
          description: `Consultation — ${department.name}`,
          detail: `Dr ${nameOf(doctor)} · ${consultation.consultationNumber}`,
          serviceDate: dateIST(at),
          quantity: 1,
          unit: "visit",
          unitPricePaise: this.h.toPaise(department.fee ?? 0),
        },
        ...this.labLines(
          labs.filter((o) => o.reportedAt && o.reportedAt.getTime() <= billAt),
        ),
        ...this.dispenseLines(
          dispensings.filter((dsp) => dsp.dispensedAt.getTime() <= billAt),
        ),
      ];
      await this.makeBill({
        patient,
        billType: "opd",
        admissionId: null,
        at: billAt,
        lines,
        labs,
        dispensings,
      });
    }

    for (const order of labs) await this.push(m.LabOrder, order);
    for (const rx of prescriptions) await this.push(m.Prescription, rx);
    for (const dsp of dispensings) await this.push(m.Dispensing, dsp);
  }

  // ---- Laboratory ---------------------------------------------------------
  makeLabOrders({
    patient,
    doctor,
    departmentId,
    consultationId,
    admissionId,
    requestedAt,
    count,
  }) {
    const { r } = this;
    const groupNumber = `LRQ-${pad6(this.next("lab_group"))}`;
    const tests = new Set();
    while (tests.size < count) tests.add(r.weighted(this.labWeights));
    const indication = r.pick(INDICATIONS);
    return [...tests].map((test) =>
      this.makeLabOrder({
        test,
        patient,
        doctor,
        departmentId,
        consultationId,
        admissionId,
        requestedAt,
        groupNumber,
        indication,
      }),
    );
  }

  makeLabOrder({
    test,
    patient,
    doctor,
    departmentId,
    consultationId,
    admissionId,
    requestedAt,
    groupNumber,
    indication,
  }) {
    const { r, now } = this;
    const urgency = admissionId
      ? r.weighted([
          ["routine", 0.6],
          ["urgent", 0.3],
          ["stat", 0.1],
        ])
      : r.weighted([
          ["routine", 0.9],
          ["urgent", 0.08],
          ["stat", 0.02],
        ]);
    const order = {
      _id: oid(),
      hospitalId: this.hospitalId,
      orderNumber: `LAB-${pad6(this.next("lab_order"))}`,
      groupNumber,
      patientId: patient._id,
      doctorId: doctor._id,
      doctorName: nameOf(doctor),
      departmentId,
      consultationId,
      admissionId,
      testId: test._id,
      testCode: test.code,
      testName: test.name,
      category: test.category,
      sampleType: test.sampleType,
      container: test.container,
      preparation: test.preparation,
      parameters: test.parameters,
      clinicalIndication: indication,
      urgency,
      targetMinutes: test.targetMinutes?.[urgency] ?? DEFAULT_TARGET[urgency],
      price: test.price ?? 0,
      status: "requested",
      requestedAt: new Date(requestedAt),
      stageHistory: [
        {
          from: "",
          to: "requested",
          at: new Date(requestedAt),
          by: doctor._id,
          byName: nameOf(doctor),
        },
      ],
      createdAt: new Date(requestedAt),
      updatedAt: new Date(requestedAt),
    };

    const age = now - requestedAt;
    if (age > 2 * DAY && r.chance(0.015)) {
      const at = new Date(requestedAt + r.int(10, 90) * MIN);
      Object.assign(order, {
        status: "cancelled",
        cancelledAt: at,
        cancelledBy: doctor._id,
        cancelledByName: nameOf(doctor),
        cancelReason: "Patient declined the test",
        updatedAt: at,
      });
      order.stageHistory.push({
        from: "requested",
        to: "cancelled",
        at,
        by: doctor._id,
        byName: nameOf(doctor),
        note: "Patient declined the test",
      });
      return order;
    }
    // Never collected — the patient went home. These sit in the queue.
    if (age > 2 * DAY && r.chance(0.012)) return order;

    const tech = r.pick(this.users.lab);
    const ageYears = patient.ageAt(requestedAt);
    const results = this.labResults(test, patient.gender, ageYears);

    let t = requestedAt;
    const times = {};
    let previous = "requested";
    for (const [i, stage] of [
      "sample_collected",
      "in_progress",
      "completed",
      "reported",
    ].entries()) {
      const [lo, hi] = LAB_SPEED[urgency][i];
      t += r.int(lo, hi) * MIN;
      if (t > now) break;
      // A result set the ranges would refuse stops at the bench, as the API would.
      if (stage === "completed" && !results) break;
      times[stage] = t;
      order.status = stage;
      order[STAGE_TIMESTAMP[stage]] = new Date(t);
      order.stageHistory.push({
        from: previous,
        to: stage,
        at: new Date(t),
        by: tech._id,
        byName: nameOf(tech),
      });
      previous = stage;
    }
    if (order.status === "requested") return order;

    order.sampleId = `SMP-${pad6(this.next("lab_sample"))}`;
    order.sampleCollectedByName = nameOf(tech);
    order.updatedAt = new Date(t > now ? times[previous] : t);
    if (order.status !== "completed" && order.status !== "reported")
      return order;

    Object.assign(order, {
      results: results.rows,
      patientSex: patient.gender,
      patientAgeYears:
        ageYears === null ? null : Math.round(ageYears * 100) / 100,
      hasCritical: results.hasCritical,
      abnormalCount: results.abnormalCount,
      resultsEnteredAt: new Date(times.completed - r.int(2, 15) * MIN),
      performedBy: tech._id,
      performedByName: nameOf(tech),
    });
    if (order.status !== "reported") return order;

    const reportedAt = times.reported;
    order.reportedBy = tech._id;
    order.reportedByName = nameOf(tech);
    if (results.hasCritical) {
      const acknowledgedAt = reportedAt + r.int(5, 40) * MIN;
      const acknowledged =
        acknowledgedAt <= now && (now - reportedAt > 3 * HOUR || r.chance(0.5));
      order.critical = {
        status: acknowledged ? "acknowledged" : "unacknowledged",
        raisedAt: new Date(reportedAt),
        escalationLevel: 1,
        lastEscalatedAt: new Date(reportedAt),
        escalations: [
          {
            level: 1,
            at: new Date(reportedAt),
            notified: [`${nameOf(doctor)} (ordering doctor)`],
          },
        ],
        communications: [
          {
            to: `Dr ${nameOf(doctor)}`,
            method: "phone",
            readBack: true,
            at: new Date(reportedAt + 3 * MIN),
            by: tech._id,
            byName: nameOf(tech),
          },
        ],
        ...(acknowledged
          ? {
              acknowledgedBy: doctor._id,
              acknowledgedByName: nameOf(doctor),
              acknowledgedAt: new Date(acknowledgedAt),
              acknowledgementNote:
                "Patient reviewed, repeat sent and treatment started.",
            }
          : {}),
      };
      if (acknowledged)
        Object.assign(order, {
          reviewedAt: new Date(acknowledgedAt),
          reviewedByName: nameOf(doctor),
        });
    } else if (
      results.abnormalCount > 0 &&
      now - reportedAt > 12 * HOUR &&
      r.chance(0.92)
    ) {
      Object.assign(order, {
        reviewedAt: new Date(Math.min(reportedAt + r.int(1, 10) * HOUR, now)),
        reviewedByName: nameOf(doctor),
      });
    }
    return order;
  }

  /** Values for every parameter, flagged by the application's own range logic. */
  labResults(test, sex, ageYears) {
    const { r, h } = this;
    const roll = r.next();
    const mode =
      roll < 0.004 ? "critical" : roll < 0.14 ? "abnormal" : "normal";
    const values = {};
    for (const p of test.parameters)
      values[p.code] = this.resultValue(p, sex, ageYears, mode);
    const interpretation = h.interpretResults({
      parameters: test.parameters,
      values,
      patient: { gender: sex, ageYears },
    });
    if (interpretation.invalid.length || interpretation.missingRequired.length)
      return null;
    return {
      hasCritical: interpretation.hasCritical,
      abnormalCount: interpretation.abnormalCount,
      rows: interpretation.results.map((x) => ({
        code: x.code,
        name: x.name,
        unit: x.unit,
        type: test.parameters.find((p) => p.code === x.code)?.type || "numeric",
        value: x.value,
        valueText: x.valueText,
        qualifier: x.qualifier,
        flag: x.flag,
        isCritical: x.isCritical,
        isAbnormal: x.isAbnormal,
        rangeLow: x.range?.low ?? null,
        rangeHigh: x.range?.high ?? null,
        rangeText: x.range?.text ?? "",
        rangeBasis: x.range?.basis ?? "",
        rangeNote: x.rangeNote || "",
        criticalLow: x.criticalLow ?? null,
        criticalHigh: x.criticalHigh ?? null,
      })),
    };
  }

  resultValue(p, sex, ageYears, mode) {
    const { r, h } = this;
    if (p.type === "choice") {
      const abnormal = p.abnormalValues || [];
      const critical = p.criticalValues || [];
      if (mode === "critical" && critical.length) return r.pick(critical);
      if (mode !== "normal" && abnormal.length) return r.pick(abnormal);
      const normal = (p.choices || []).filter(
        (c) => !abnormal.includes(c) && !critical.includes(c),
      );
      return r.pick(normal.length ? normal : p.choices);
    }
    if (p.type === "text") return "Nil";

    const { range } = h.selectRange(p, { sex, ageYears });
    const low = range?.low ?? null;
    const high = range?.high ?? null;
    const critLow = range?.criticalLow ?? p.criticalLow ?? null;
    const critHigh = range?.criticalHigh ?? p.criticalHigh ?? null;
    const lo = low ?? (high !== null ? high * 0.2 : 1);
    const hi = high ?? (low !== null ? low * 2 : 10);
    let v;
    if (mode === "critical" && (critHigh !== null || critLow !== null)) {
      v =
        critHigh !== null
          ? critHigh * r.float(1.02, 1.2)
          : critLow * r.float(0.6, 0.95);
    } else if (mode !== "normal") {
      v =
        low === null || r.chance(0.6)
          ? hi * r.float(1.05, 1.3)
          : lo * r.float(0.7, 0.95);
      // An "abnormal" value that crosses a panic threshold would be a critical by accident.
      if (critHigh !== null && v >= critHigh) v = (hi + critHigh) / 2;
      if (critLow !== null && v <= critLow) v = (lo + critLow) / 2;
    } else {
      v = lo + r.next() * (hi - lo);
    }
    v = Math.max(p.physicalMin ?? 0, v);
    return Number(v.toFixed(p.decimals ?? 1));
  }

  labLines(orders) {
    return orders
      .filter((o) => o.status === "reported")
      .map((o) => ({
        sourceKey: `lab:${o._id}`,
        category: "laboratory",
        sourceType: "lab",
        sourceId: o._id,
        description: o.testName,
        detail: o.orderNumber,
        serviceDate: dateIST(o.reportedAt.getTime()),
        quantity: 1,
        unit: "test",
        unitPricePaise: this.h.toPaise(o.price ?? 0),
      }));
  }

  // ---- Pharmacy -----------------------------------------------------------
  makePrescription({ patient, doctor, consultationId, admissionId, at }) {
    const { r } = this;
    const lines = r
      .distinct(
        this.medicines,
        r.weighted([
          [1, 0.25],
          [2, 0.35],
          [3, 0.25],
          [4, 0.15],
        ]),
      )
      .map((med) => {
        const frequency = r.pick(Object.keys(DOSES_PER_DAY));
        const durationDays = r.pick([3, 5, 5, 7, 7, 10, 14, 30]);
        return {
          _id: oid(),
          medicineId: med._id,
          medicineName: med.name,
          genericName: med.genericName,
          strength: med.strength,
          form: med.form,
          dose: "1",
          frequency,
          durationDays,
          route: med.route,
          instructions: r.pick(["After food", "Before food", ""]),
          quantity: DOSES_PER_DAY[frequency] * durationDays,
          dispensedQuantity: 0,
          status: "pending",
        };
      });
    const cancelled = r.chance(0.015);
    const rx = {
      _id: oid(),
      hospitalId: this.hospitalId,
      prescriptionNumber: `RX${pad6(this.next("prescription"))}`,
      patientId: patient._id,
      doctorId: doctor._id,
      consultationId,
      admissionId,
      lines,
      status: cancelled ? "cancelled" : "pending_dispensing",
      urgency: admissionId
        ? r.weighted([
            ["routine", 0.7],
            ["urgent", 0.25],
            ["stat", 0.05],
          ])
        : r.weighted([
            ["routine", 0.93],
            ["urgent", 0.06],
            ["stat", 0.01],
          ]),
      allergySnapshot: patient.doc.allergies.map((a) => ({
        substance: a.substance,
        severity: a.severity,
      })),
      allergiesWereRecorded: patient.doc.allergiesRecorded,
      createdAt: new Date(at),
      updatedAt: new Date(at),
    };
    if (cancelled) {
      const when = new Date(Math.min(at + 20 * MIN, this.now));
      Object.assign(rx, {
        cancelledAt: when,
        cancelReason: "Plan changed after review",
        updatedAt: when,
      });
      for (const line of lines) line.status = "cancelled";
    }
    return rx;
  }

  /** One or two handovers at the counter. Partial when stock ran short. */
  dispense(rx, patient, at) {
    const { r } = this;
    if (at > this.now) return [];
    const out = [];
    const partial = r.chance(0.05);
    out.push(this.dispenseOnce(rx, patient, at, partial ? 0.5 : 1));
    if (partial && r.chance(0.6)) {
      const second = at + r.int(20, 60) * HOUR;
      if (second <= this.now)
        out.push(this.dispenseOnce(rx, patient, second, 1));
    }
    const live = rx.lines.filter((l) => l.status !== "cancelled");
    const done = live.every((l) => l.dispensedQuantity >= l.quantity);
    rx.status = done
      ? "dispensed"
      : live.some((l) => l.dispensedQuantity > 0)
        ? "partially_dispensed"
        : rx.status;
    const last = out[out.length - 1].dispensedAt;
    if (done) rx.dispensedAt = last;
    rx.updatedAt = last;
    return out;
  }

  dispenseOnce(rx, patient, at, fraction) {
    const { r, h } = this;
    const pharmacist = r.pick(this.users.pharmacy);
    const dispensingId = oid();
    const dispenseNumber = `DSP-${pad6(this.next("dispense"))}`;
    const lines = [];
    for (const line of rx.lines) {
      const remaining = line.quantity - line.dispensedQuantity;
      if (remaining <= 0 || line.status === "cancelled") continue;
      const quantity =
        fraction < 1
          ? Math.max(1, Math.floor(remaining * fraction))
          : remaining;
      const item = this.itemByMedicine.get(String(line.medicineId));
      const batch =
        item.pharmacyBatches[
          clamp(
            Math.floor((at - this.yearStart) / PHARMACY_PERIOD),
            0,
            item.pharmacyBatches.length - 1,
          )
        ];
      const unitPrice = item.unitPrice;
      lines.push({
        _id: oid(),
        prescriptionLineId: line._id,
        medicineId: line.medicineId,
        itemId: item._id,
        medicineName: line.medicineName,
        strength: line.strength,
        quantity,
        batches: [
          {
            batchId: batch._id,
            batchNumber: batch.batchNumber,
            expiryDate: batch.expiryDate,
            quantity,
          },
        ],
        unitPrice,
        amount:
          unitPrice === null ? 0 : Math.round(unitPrice * quantity * 100) / 100,
        unpriced: unitPrice === null,
      });
      line.dispensedQuantity += quantity;
      line.status =
        line.dispensedQuantity >= line.quantity
          ? "dispensed"
          : "partially_dispensed";
      batch.events.push({
        at,
        quantity,
        dispensingId,
        dispenseNumber,
        rxId: rx._id,
        rxNumber: rx.prescriptionNumber,
        patientId: patient._id,
        by: pharmacist,
      });
    }
    return {
      _id: dispensingId,
      hospitalId: this.hospitalId,
      dispenseNumber,
      prescriptionId: rx._id,
      prescriptionNumber: rx.prescriptionNumber,
      patientId: patient._id,
      lines,
      totalAmount:
        Math.round(lines.reduce((n, l) => n + l.amount, 0) * 100) / 100,
      allergyAcknowledgement: {
        acknowledgedAt: new Date(at),
        fingerprint: h.allergyFingerprint(
          patient.doc.allergies,
          patient.doc.allergiesRecorded,
        ),
        allergiesRecorded: patient.doc.allergiesRecorded,
        allergies: patient.doc.allergies.map((a) => ({
          substance: a.substance,
          severity: a.severity,
        })),
        overridesShown: [],
      },
      dispensedBy: pharmacist._id,
      dispensedByName: nameOf(pharmacist),
      dispensedAt: new Date(at),
      createdAt: new Date(at),
      updatedAt: new Date(at),
    };
  }

  dispenseLines(dispensings) {
    return dispensings.flatMap((dsp) =>
      dsp.lines.map((l) => ({
        sourceKey: `dispense:${dsp._id}:${l._id}`,
        category: "pharmacy",
        sourceType: "dispensing",
        sourceId: dsp._id,
        description: `${l.medicineName}${l.strength ? ` ${l.strength}` : ""}`,
        detail: `${dsp.dispenseNumber} · batch ${l.batches.map((b) => b.batchNumber).join(", ")}`,
        serviceDate: dateIST(dsp.dispensedAt.getTime()),
        quantity: l.quantity,
        unit: "unit",
        unitPricePaise:
          l.unitPrice === null ? null : this.h.toPaise(l.unitPrice),
      })),
    );
  }

  // ---- Billing ------------------------------------------------------------

  /**
   * A bill whose totals are computed by the application's own money functions,
   * with payments that add up to what the bill says was paid.
   */
  async makeBill({
    patient,
    billType,
    admissionId,
    at,
    lines,
    labs = [],
    dispensings = [],
  }) {
    const { r, h, m, now } = this;
    if (at > now || lines.length === 0) return;
    const clerk = r.pick(this.users.billing);
    const priced = lines.map((l) => ({
      ...l,
      ...h.lineTotals({
        quantity: l.quantity,
        unitPricePaise: l.unitPricePaise,
        taxRate: 0,
      }),
      taxRate: 0,
      unpriced: l.unitPricePaise === null,
    }));
    // Unpriced medicine blocks finalisation, so such a bill is still a draft.
    let status = priced.some((l) => l.unpriced)
      ? "draft"
      : r.weighted([
          ["paid", 0.82],
          ["finalised", 0.07],
          ["partially_paid", 0.04],
          ["draft", 0.05],
          ["cancelled", 0.02],
        ]);
    const subtotal = priced.reduce((n, l) => n + l.amountPaise, 0);
    const discountApproved =
      !["draft", "cancelled"].includes(status) &&
      subtotal > 1000 &&
      r.chance(0.03);
    const discountAmount = discountApproved ? Math.round(subtotal * 0.1) : 0;
    const totals = h.computeTotals(priced, discountAmount);
    if (totals.totalPaise === 0 && !["draft", "cancelled"].includes(status))
      status = "paid";

    const billId = oid();
    const billNumber = `BIL-${pad6(this.next("bill"))}`;
    const finalisedAt = ["draft", "cancelled"].includes(status)
      ? null
      : Math.min(at + r.int(5, 40) * MIN, now);
    const payments = [];
    const pay = (amountPaise, when) => {
      const method = r.weighted([
        ["cash", 0.45],
        ["upi", 0.35],
        ["card", 0.15],
        ["bank_transfer", 0.04],
        ["cheque", 0.01],
      ]);
      payments.push({
        hospitalId: this.hospitalId,
        receiptNumber: `RCP-${pad6(this.next("receipt"))}`,
        billId,
        billNumber,
        patientId: patient._id,
        amountPaise,
        method,
        reference:
          method === "cash"
            ? ""
            : `${method.slice(0, 3).toUpperCase()}${r.int(100000, 999999)}`,
        bankName: method === "cheque" ? "State Bank of India" : "",
        chequeDate: method === "cheque" ? dateIST(when - DAY) : "",
        receivedAt: new Date(when),
        receivedBy: clerk._id,
        receivedByName: nameOf(clerk),
        createdAt: new Date(when),
      });
    };
    if (status === "paid" && totals.totalPaise > 0) {
      if (r.chance(0.04)) {
        const first = Math.max(
          1,
          Math.round(totals.totalPaise * r.float(0.3, 0.7)),
        );
        pay(first, Math.min(finalisedAt + r.int(1, 20) * MIN, now));
        const second = finalisedAt + r.int(1, 30) * DAY;
        if (second <= now) pay(totals.totalPaise - first, second);
        else status = "partially_paid";
      } else {
        pay(totals.totalPaise, Math.min(finalisedAt + r.int(1, 20) * MIN, now));
      }
    } else if (status === "partially_paid") {
      pay(
        Math.max(1, Math.round(totals.totalPaise * r.float(0.2, 0.8))),
        Math.min(finalisedAt + r.int(0, 10) * DAY, now),
      );
    }
    const paid = payments.reduce((n, p) => n + p.amountPaise, 0);
    if (status === "partially_paid" && paid >= totals.totalPaise)
      status = "paid";

    const admin = r.pick(this.users.admin);
    const bill = {
      _id: billId,
      hospitalId: this.hospitalId,
      billNumber,
      billType,
      patientId: patient._id,
      admissionId,
      status,
      isVoid: status === "cancelled",
      lines: priced,
      ...totals,
      amountPaidPaise: paid,
      balanceDuePaise: totals.totalPaise - paid,
      createdBy: clerk._id,
      createdByName: nameOf(clerk),
      finalisedAt: finalisedAt === null ? null : new Date(finalisedAt),
      finalisedBy: finalisedAt === null ? null : clerk._id,
      finalisedByName: finalisedAt === null ? "" : nameOf(clerk),
      paidAt:
        status === "paid"
          ? (payments.at(-1)?.receivedAt ?? new Date(finalisedAt))
          : null,
      createdAt: new Date(at),
      updatedAt: new Date(
        Math.max(at, payments.at(-1)?.receivedAt.getTime() ?? at),
      ),
    };
    if (discountApproved) {
      bill.discount = {
        status: "approved",
        amountPaise: discountAmount,
        reason: "Senior citizen concession under hospital policy",
        requestedBy: clerk._id,
        requestedByName: nameOf(clerk),
        requestedAt: new Date(at),
        decidedBy: admin._id,
        decidedByName: nameOf(admin),
        decidedAt: new Date(at + 3 * MIN),
        decisionNote: "Approved",
      };
    }
    if (status === "cancelled") {
      Object.assign(bill, {
        cancelledAt: new Date(Math.min(at + 30 * MIN, now)),
        cancelledByName: nameOf(clerk),
        cancelReason: "Generated against the wrong visit",
      });
    }

    // Finalise mirrors "billed" onto the sources; a draft or a cancelled one does not.
    if (!["draft", "cancelled"].includes(status)) {
      const keys = new Set(priced.map((l) => l.sourceKey));
      for (const o of labs) if (keys.has(`lab:${o._id}`)) o.billed = true;
      for (const dsp of dispensings) {
        if (dsp.lines.some((l) => keys.has(`dispense:${dsp._id}:${l._id}`)))
          Object.assign(dsp, { billed: true, billId });
      }
      // The bill-detail sample: the paid inpatient bill with the most lines, else any paid bill.
      const rank = (billType === "ipd" ? 10_000 : 0) + priced.length;
      if (status === "paid" && rank > (this.samples.billRank ?? -1)) {
        this.samples.bill = billId;
        this.samples.billRank = rank;
      }
    }
    await this.push(m.Bill, bill);
    for (const p of payments) await this.push(m.Payment, p);
  }

  // ---- Emergency ----------------------------------------------------------
  async emergencyFor(d, dayStart, dayEnd, wf) {
    const { r, now } = this;
    const visits = [];
    const admissionRequests = [];
    const count = r.count(
      ((FULL.edVisits * this.scale) / 365) * (0.85 + 0.15 * wf),
    );

    for (let k = 0; k < count; k += 1) {
      const arrivedAt = dayStart + Math.floor(r.next() * DAY);
      if (arrivedAt > now) continue;
      const visitNumber = `ED-${pad6(this.next("ed_visit"))}`;
      const patient = r.chance(0.01)
        ? this.unidentifiedPatient(arrivedAt, visitNumber)
        : this.randomPatient(d, { availableAt: arrivedAt });
      if (!patient) continue;
      this.touch(patient, arrivedAt);

      const active = now - arrivedAt < 4 * HOUR;
      const level = r.weighted([
        [1, 0.02],
        [2, 0.15],
        [3, 0.45],
        [4, 0.28],
        [5, 0.1],
      ]);
      const nurse = r.pick(this.users.nurse);
      const receptionist = r.pick(this.users.receptionist);
      const triagedAt = arrivedAt + r.int(2, 25) * MIN;
      const seenAt = triagedAt + r.int(2, [0, 8, 15, 45, 90, 150][level]) * MIN;
      const doctor = r.pick(this.edDoctors);

      let status;
      if (active)
        status =
          triagedAt > now
            ? "waiting_triage"
            : seenAt > now
              ? "triaged"
              : "in_treatment";
      else
        status =
          level >= 3 && r.chance(0.04) ? "left_without_being_seen" : "disposed";

      const triage =
        status === "waiting_triage"
          ? null
          : {
              esiLevel: level,
              suggestedLevel: level,
              overridden: false,
              decisionPoint:
                level === 1 ? "A" : level === 2 ? "B" : level >= 4 ? "C" : "D",
              reasons: [
                level <= 2
                  ? "High-risk presentation."
                  : `${level >= 4 ? 5 - level : 2} resources expected.`,
              ],
              answers: {
                lifeSavingIntervention: level === 1,
                highRisk: level === 2,
                alteredMentalStatus: false,
                severePainOrDistress: false,
                expectedResources:
                  level >= 4
                    ? level === 4
                      ? ["labs"]
                      : []
                    : ["labs", "imaging"],
              },
              vitals: {
                pulse: Math.round(r.normal(92, 14)),
                respiratoryRate: Math.round(r.normal(18, 3)),
                spo2: Math.min(100, Math.round(r.normal(96, 2))),
                systolic: Math.round(r.normal(124, 18)),
                temperatureC: Math.round(r.normal(37.2, 0.6) * 10) / 10,
                painScore: r.int(0, 8),
              },
              triagedAt: new Date(triagedAt),
              triagedBy: nurse._id,
              triagedByName: nameOf(nurse),
            };

      const visit = {
        _id: oid(),
        hospitalId: this.hospitalId,
        visitNumber,
        patientId: patient._id,
        unidentified: patient.doc.firstName === "Unidentified",
        arrivalMode: r.weighted([
          ["walk_in", 0.7],
          ["ambulance", 0.2],
          ["referral", 0.07],
          ["police", 0.02],
          ["other", 0.01],
        ]),
        arrivedAt: new Date(arrivedAt),
        chiefComplaint: r.pick([
          "Chest pain",
          "Road traffic accident",
          "Fever with rigors",
          "Breathlessness",
          "Abdominal pain",
          "Fall at home",
          "Seizure",
          "Snake bite",
          "Vomiting and dehydration",
        ]),
        isMlc: r.chance(0.03),
        status,
        triage,
        triageHistory: triage ? [triage] : [],
        registeredBy: receptionist._id,
        registeredByName: nameOf(receptionist),
        createdAt: new Date(arrivedAt),
      };

      if (status === "left_without_being_seen") {
        visit.disposition = {
          type: null,
          at: new Date(triagedAt + r.int(30, 120) * MIN),
          byName: nameOf(nurse),
          note: "Left before being seen",
        };
        patient.edUntil = visit.disposition.at.getTime();
      } else if (status === "in_treatment" || status === "disposed") {
        Object.assign(visit, {
          assignedDoctorId: doctor._id,
          assignedDoctorName: nameOf(doctor),
          seenByDoctorAt: new Date(seenAt),
        });
        if (r.chance(0.35)) {
          const signedAt = Math.min(seenAt + r.int(20, 50) * MIN, now);
          const consultation = this.makeConsultation({
            patient,
            doctor,
            type: "emergency",
            startedAt: seenAt,
            signedAt,
          });
          visit.consultationId = consultation._id;
          await this.push(this.m.Consultation, consultation);
          await this.clinicalWork({
            patient,
            doctor,
            department: this.dept.EMER,
            consultation,
            at: signedAt,
            labChance: 0.5,
            rxChance: 0.6,
            dispenseChance: 0.5,
            billChance: 0,
          });
        }
        if (status === "disposed") {
          const type = r.weighted([
            ["discharged", 0.8],
            ["admitted", 0.12],
            ["referred", 0.05],
            ["left_against_advice", 0.02],
            ["absconded", 0.005],
            ["deceased", 0.005],
          ]);
          const at = Math.min(seenAt + r.int(60, 240) * MIN, now - MIN);
          visit.disposition = {
            type,
            at: new Date(at),
            byName: nameOf(doctor),
            note: "",
          };
          patient.edUntil = at;
          if (type === "admitted")
            admissionRequests.push({
              patient,
              at,
              visit,
              doctor,
              admissionType: "emergency",
            });
        } else {
          patient.edUntil = Infinity;
        }
      } else {
        patient.edUntil = Infinity;
      }
      visits.push(visit);
    }

    // Two ambulances on their way, for the board's "expected" column.
    if (d === 364) {
      for (let i = 0; i < 2; i += 1) {
        const patient = this.randomPatient(d, { availableAt: now });
        if (!patient) continue;
        const receptionist = r.pick(this.users.receptionist);
        visits.push({
          hospitalId: this.hospitalId,
          visitNumber: `ED-${pad6(this.next("ed_visit"))}`,
          patientId: patient._id,
          arrivalMode: "ambulance",
          arrivedAt: null,
          expectedAt: new Date(now + (15 + i * 20) * MIN),
          ambulance: {
            service: "108",
            vehicleNumber: `KA01AB${1000 + i}`,
            crew: "EMT crew",
            preAlertNote: "Road traffic accident, conscious",
          },
          chiefComplaint: "Road traffic accident",
          status: "expected",
          registeredBy: receptionist._id,
          registeredByName: nameOf(receptionist),
          createdAt: new Date(now - 5 * MIN),
        });
      }
    }
    return { visits, admissionRequests };
  }

  unidentifiedPatient(at, visitNumber) {
    const patient = this.makePatient(this.patients.length, at);
    Object.assign(patient.doc, {
      patientId: `${this.code}-P${pad6(this.next("patient"))}`,
      firstName: "Unidentified",
      lastName: visitNumber,
      mobile: "0000000000",
      dateOfBirth: null,
      approximateAgeYears: 40,
      ageIsApproximate: true,
      allergies: [],
      allergiesRecorded: false,
      allergiesRecordedAt: null,
    });
    patient.ageAt = () => 40;
    this.patients.push(patient);
    return patient;
  }

  // ---- Inpatients ---------------------------------------------------------
  async admissionsFor(d, dayStart, dayEnd, requests) {
    const { r } = this;
    const planned = r.count((FULL.admissions * this.scale * 0.77) / 365);
    for (let i = 0; i < planned; i += 1) {
      const at = dayStart + r.int(8 * 60, 20 * 60) * MIN;
      if (at > dayEnd) continue;
      const patient = this.randomPatient(d, { availableAt: at });
      if (!patient) continue;
      requests.push({
        patient,
        at,
        doctor: r.pick(this.doctors),
        admissionType: r.weighted([
          ["planned", 0.8],
          ["day_care", 0.1],
          ["transfer_in", 0.1],
        ]),
      });
    }
    requests.sort((a, b) => a.at - b.at);
    for (const request of requests) {
      const admission = await this.admit(request);
      if (request.visit) {
        if (admission) request.visit.disposition.admissionId = admission._id;
        else request.visit.disposition.type = "referred"; // no bed: sent on, as a full hospital does
      }
    }
  }

  async admitLongPatient(at) {
    this.longAdmission = await this.admit({
      patient: this.frequent[0],
      at,
      doctor: this.doctors[0],
      nurse: this.users.nurse[0],
      admissionType: "emergency",
      bed: this.longBed,
      los: this.now - at + 5 * DAY,
      noTransfer: true,
    });
  }

  pickWard(patient, admissionType) {
    const { r } = this;
    const age = patient.ageAt(this.now);
    const fits = this.wards.filter(
      (w) =>
        (w.gender === "mixed" || w.gender === patient.gender) &&
        (w.type !== "paediatric" || age < 14) &&
        (w.type !== "maternity" ||
          (patient.gender === "female" && age >= 16 && age <= 48)),
    );
    const weights = fits.map((w) => {
      let weight = WARD_WEIGHT[w.type] ?? 1;
      if (age < 14 && w.type === "paediatric") weight *= 8;
      if (
        admissionType === "emergency" &&
        (w.type === "emergency" || w.type === "icu" || w.type === "hdu")
      )
        weight *= 3;
      if (admissionType !== "emergency" && w.type === "emergency")
        weight = 0.05;
      return [w, weight];
    });
    const first = r.weighted(weights);
    return [first, ...fits.filter((w) => w !== first)];
  }

  lengthOfStay(admissionType, ward) {
    const { r } = this;
    if (admissionType === "day_care") return r.int(4, 10) * HOUR;
    if (ward.type === "icu") return r.float(2, 12) * DAY;
    return (
      r.weighted([
        [r.float(0.5, 2), 0.3],
        [r.float(2, 5), 0.45],
        [r.float(5, 12), 0.25],
      ]) * DAY
    );
  }

  /**
   * Admits if a bed is free and generates the whole stay.
   * Beds track when they fall free; requests are processed in time order, so stays never overlap.
   */
  async admit({
    patient,
    at,
    doctor,
    nurse = null,
    admissionType,
    bed: forcedBed = null,
    los = null,
    noTransfer = false,
  }) {
    const { r, m, now } = this;
    if (patient.admittedUntil > at) return null;

    let ward = null;
    let bed = null;
    if (forcedBed) {
      ward = forcedBed.ward;
      bed = forcedBed.freeAt <= at ? forcedBed : null;
    } else {
      for (const candidate of this.pickWard(patient, admissionType)) {
        const free = candidate.beds.filter(
          (b) => b.freeAt <= at && !b.reserved,
        );
        if (free.length) {
          ward = candidate;
          bed = r.pick(free);
          break;
        }
      }
    }
    if (!bed) return null;

    const stay = los ?? this.lengthOfStay(admissionType, ward);
    const end = at + stay;
    const current = end > now;
    // Nothing else may overlap the long-history patient's ICU stay.
    if (
      !forcedBed &&
      patient === this.frequent[0] &&
      end > this.longAdmissionAt - HOUR
    )
      return null;

    let transfer = null;
    if (!noTransfer && stay > 2 * DAY && r.chance(0.12)) {
      const transferAt = at + Math.floor(stay * r.float(0.3, 0.7));
      if (transferAt < now) {
        const targets = this.pickWard(patient, "planned").filter(
          (w) => w !== ward,
        );
        for (const target of targets) {
          const free = target.beds.filter(
            (b) => b.freeAt <= transferAt && !b.reserved,
          );
          if (free.length) {
            transfer = { at: transferAt, ward: target, bed: r.pick(free) };
            break;
          }
        }
      }
    }

    const movement = (b, w, from, to, reason) => ({
      _id: oid(),
      bedId: b._id,
      bedNumber: b.number,
      wardId: w._id,
      wardName: w.name,
      roomNumber: b.roomNumber,
      from: new Date(from),
      to: to === null ? null : new Date(to),
      reason,
      movedBy: doctor._id,
      movedByName: nameOf(doctor),
    });
    const bedMovements = [
      movement(
        bed,
        ward,
        at,
        transfer ? transfer.at : current ? null : end,
        "Admitted",
      ),
    ];
    bed.freeAt = transfer ? transfer.at : current ? Infinity : end;
    if (transfer) {
      bedMovements.push(
        movement(
          transfer.bed,
          transfer.ward,
          transfer.at,
          current ? null : end,
          "Transferred",
        ),
      );
      transfer.bed.freeAt = current ? Infinity : end;
    }
    const finalBed = transfer ? transfer.bed : bed;
    const finalWard = transfer ? transfer.ward : ward;

    const admissionId = oid();
    const deceased = !current && r.chance(0.01);
    const assignedNurse = current
      ? (nurse ??
        (this.currentNurseAssignments++ < 7
          ? this.users.nurse[0]
          : r.pick(this.users.nurse)))
      : null;
    const admission = {
      _id: admissionId,
      hospitalId: this.hospitalId,
      admissionNumber: `IPD-${pad6(this.next("admission"))}`,
      patientId: patient._id,
      doctorId: doctor._id,
      departmentId: finalWard.departmentId,
      bedId: current ? finalBed._id : null,
      wardId: finalWard._id,
      roomId: finalBed.roomId,
      bedMovements,
      reason: r.pick(ADMISSION_REASONS),
      provisionalDiagnosis: r.pick(DIAGNOSES)[1],
      expectedStayDays: Math.max(1, Math.round(stay / DAY)),
      admittedAt: new Date(at),
      admittedBy: doctor._id,
      admittedByName: nameOf(doctor),
      admissionType,
      status: current ? "admitted" : deceased ? "deceased" : "discharged",
      assignedNurseId: assignedNurse?._id ?? null,
      createdAt: new Date(at),
      updatedAt: new Date(current ? now : end),
    };
    if (!current) {
      Object.assign(admission, {
        dischargeSummary:
          "Condition improved with treatment; stable for discharge.",
        dischargeMedication: "As per the discharge prescription.",
        followUpInstructions:
          "Review in OPD after 7 days, earlier if symptoms return.",
        dischargeDiagnosis: admission.provisionalDiagnosis,
        dischargedAt: new Date(end),
        dischargedBy: doctor._id,
        dischargedByName: nameOf(doctor),
        dischargeType: deceased
          ? "deceased"
          : r.weighted([
              ["routine", 0.93],
              ["against_advice", 0.03],
              ["referred", 0.04],
            ]),
      });
    }
    if (current) finalBed.current = { patientId: patient._id, admissionId };
    patient.admittedUntil = current ? Infinity : end;
    if (!current)
      patient.lastDischargeAt = Math.max(patient.lastDischargeAt, end);
    this.touch(patient, at);

    // ---- The stay ----
    const stayEnd = Math.min(end, now);
    const wardAt = (t) => (transfer && t >= transfer.at ? transfer.ward : ward);
    Object.assign(
      admission,
      await this.observations({
        admission,
        patient,
        from: at,
        to: stayEnd,
        wardAt,
        current,
      }),
    );
    await this.nursingNotes({ admission, patient, from: at, to: stayEnd });

    const stayDays = (stayEnd - at) / DAY;
    const prescriptions = [];
    const dispensings = [];
    const rxCount = clamp(Math.round(stayDays * 0.6), 1, 6);
    for (let i = 0; i < rxCount; i += 1) {
      const t = at + Math.floor(((i + 0.5) * (stayEnd - at)) / rxCount);
      const rx = this.makePrescription({
        patient,
        doctor,
        consultationId: null,
        admissionId,
        at: t,
      });
      prescriptions.push(rx);
      if (rx.status !== "cancelled" && r.chance(0.95))
        dispensings.push(
          ...this.dispense(rx, patient, t + r.int(30, 120) * MIN),
        );
    }
    const labs = [];
    const labCount = clamp(Math.round(stayDays * 0.8), 1, 12);
    for (let i = 0; i < labCount; i += 1) {
      const t = at + Math.floor(((i + 0.3) * (stayEnd - at)) / labCount);
      labs.push(
        ...this.makeLabOrders({
          patient,
          doctor,
          departmentId: finalWard.departmentId,
          consultationId: null,
          admissionId,
          requestedAt: t,
          count: r.weighted([
            [1, 0.6],
            [2, 0.4],
          ]),
        }),
      );
    }

    if (!current && end + 2 * HOUR <= now && r.chance(0.7)) {
      const billAt = end + r.int(1, 6) * HOUR;
      const lines = [
        ...this.bedLines(admission),
        ...this.labLines(
          labs.filter((o) => o.reportedAt && o.reportedAt.getTime() <= billAt),
        ),
        ...this.dispenseLines(
          dispensings.filter((dsp) => dsp.dispensedAt.getTime() <= billAt),
        ),
      ];
      await this.makeBill({
        patient,
        billType: "ipd",
        admissionId,
        at: Math.min(billAt, now),
        lines,
        labs,
        dispensings,
      });
    }

    await this.push(m.Admission, admission);
    for (const order of labs) await this.push(m.LabOrder, order);
    for (const rx of prescriptions) await this.push(m.Prescription, rx);
    for (const dsp of dispensings) await this.push(m.Dispensing, dsp);
    return admission;
  }

  /** Admission day charged, discharge day not; a transfer day goes to the new bed. */
  bedLines(admission) {
    const lines = [];
    admission.bedMovements.forEach((mv, i) => {
      const last = i === admission.bedMovements.length - 1;
      const fromDate = dateIST(mv.from.getTime());
      const toDate = dateIST((mv.to ?? admission.dischargedAt).getTime());
      let days = daysBetweenStr(fromDate, toDate);
      if (last && days === 0) days = 1;
      if (days <= 0) return;
      const ward = this.wardById.get(String(mv.wardId));
      lines.push({
        sourceKey: `bed:${admission._id}:${mv._id}`,
        category: "room",
        sourceType: "bed",
        sourceId: admission._id,
        description: `Bed ${mv.bedNumber} — ${mv.wardName}`,
        detail: `${fromDate} to ${toDate}`,
        serviceDate: fromDate,
        quantity: days,
        unit: "day",
        unitPricePaise: this.h.toPaise(ward.dailyCharge),
      });
    });
    return lines;
  }

  async observations({ admission, patient, from, to, wardAt, current }) {
    const { r, h, m, now } = this;
    const baseAcuity =
      { icu: 0.55, hdu: 0.4, emergency: 0.3 }[wardAt(from).type] ?? 0.18;
    const acuity = clamp(r.normal(baseAcuity, 0.12), 0, 1);
    const latest = {
      latestNews2Score: null,
      latestNews2Band: "",
      latestObservationAt: null,
    };
    let previousTotal = null;
    let t = from + r.int(15, 90) * MIN;

    while (t <= to) {
      const ward = wardAt(t);
      const vitals = this.vitals(clamp(acuity + r.normal(0, 0.12), 0, 1));
      const score = h.calculateNews2({ ...vitals, useScale2: false });
      const trend =
        score.complete && previousTotal !== null
          ? h.compareToPrevious(score, { complete: true, total: previousTotal })
          : null;
      const escalation = h.decideEscalation({
        score,
        trend,
        nurseConcern: r.chance(0.004)
          ? "Looks more unwell than the numbers suggest"
          : "",
      });
      const nurse = r.pick(this.users.nurse);
      const doc = {
        hospitalId: this.hospitalId,
        patientId: patient._id,
        admissionId: admission._id,
        ...vitals,
        oxygenLitresPerMin: vitals.onOxygen ? r.int(2, 6) : null,
        oxygenDevice: vitals.onOxygen ? "Nasal cannula" : "",
        painScore: r.int(0, 4),
        news2Total: score.complete ? score.total : null,
        news2Band: score.complete ? score.band.key : "",
        news2Scale: score.scale,
        news2Complete: score.complete,
        news2Missing: score.missing,
        news2Parameters: score.parameters,
        redFlagParameters: score.redFlagParameters,
        deltaFromPrevious: trend ? trend.delta : null,
        significantRise: Boolean(trend?.significantRise),
        escalationRequired: escalation.required,
        escalationReason: escalation.reason,
        escalatedAt: escalation.required ? new Date(t) : null,
        recordedAt: new Date(t),
        recordedBy: nurse._id,
        recordedByName: nameOf(nurse),
        source: "ward",
        createdAt: new Date(t),
        updatedAt: new Date(t),
      };
      // Most escalations are acknowledged; recent ones on current patients stay open.
      if (
        escalation.required &&
        !(current && now - t < 2 * HOUR) &&
        r.chance(0.995)
      ) {
        const doctor = r.pick(this.doctors);
        Object.assign(doc, {
          acknowledgedBy: doctor._id,
          acknowledgedByName: nameOf(doctor),
          acknowledgedAt: new Date(Math.min(t + r.int(10, 60) * MIN, now)),
          acknowledgementNote: "Reviewed at the bedside; plan adjusted.",
        });
      }
      await this.push(m.Observation, doc);
      if (score.complete) {
        previousTotal = score.total;
        latest.latestNews2Score = score.total;
        latest.latestNews2Band = score.band.key;
      }
      latest.latestObservationAt = new Date(t);
      // 0.74 calibrates the ward rates to ~700k sets a year at full scale.
      t += (DAY / (ward.obsPerDay * 0.74)) * r.float(0.75, 1.25);
    }
    return latest;
  }

  vitals(a) {
    const { r } = this;
    return {
      respiratoryRate: Math.round(clamp(r.normal(15 + 10 * a, 2), 6, 45)),
      spo2: Math.round(clamp(r.normal(98 - 9 * a, 1.5), 70, 100)),
      onOxygen: a > 0.5 ? r.chance(0.7) : r.chance(0.03),
      systolic: Math.round(clamp(r.normal(124 - 25 * a, 12), 60, 220)),
      diastolic: Math.round(clamp(r.normal(80 - 10 * a, 8), 35, 130)),
      pulse: Math.round(clamp(r.normal(78 + 35 * a, 9), 35, 180)),
      consciousness: a > 0.75 && r.chance(0.25) ? "confusion" : "alert",
      // Occasional missing temperature: an incomplete set that NEWS2 does not score.
      temperatureC: r.chance(0.04)
        ? null
        : Math.round(clamp(r.normal(36.9 + 1.1 * a, 0.35), 34.5, 41) * 10) / 10,
    };
  }

  async nursingNotes({ admission, patient, from, to }) {
    const { r, m } = this;
    const perDay = FULL.nursingNotes / FULL.admissions / 5.4;
    const count = Math.max(1, Math.round(((to - from) / DAY) * perDay));
    for (let i = 0; i < count; i += 1) {
      const t = from + Math.floor(((i + r.next()) * (to - from)) / count);
      const nurse = r.pick(this.users.nurse);
      const hour = new Date(t + IST).getUTCHours();
      await this.push(m.NursingNote, {
        hospitalId: this.hospitalId,
        patientId: patient._id,
        admissionId: admission._id,
        category: r.weighted([
          ["general", 0.5],
          ["assessment", 0.25],
          ["intervention", 0.15],
          ["family", 0.07],
          ["incident", 0.03],
        ]),
        note: r.pick([
          "Comfortable overnight, pain controlled.",
          "IV cannula resited; site clean.",
          "Family updated on plan.",
          "Mobilised with assistance.",
          "Tolerating oral diet.",
          "Dressing changed, wound healthy.",
        ]),
        shift:
          hour >= 7 && hour < 14
            ? "morning"
            : hour >= 14 && hour < 21
              ? "evening"
              : "night",
        recordedAt: new Date(t),
        recordedBy: nurse._id,
        recordedByName: nameOf(nurse),
        recordedByRole: "nurse",
        createdAt: new Date(t),
      });
    }
  }

  // ---- Audit --------------------------------------------------------------
  async auditFor(d, dayStart, dayEnd, wf) {
    const { r, m } = this;
    const count = r.count(((FULL.auditEntries * this.scale) / 365) * wf);
    const eligible = this.eligible[d];
    for (let k = 0; k < count; k += 1) {
      const role = r.weighted(AUDIT_ROLE_WEIGHTS);
      const user = r.pick(this.users[role]);
      const [action, entityType, concernsPatient, description] = r.pick(
        AUDIT_ACTIONS[role],
      );
      const patient = concernsPatient
        ? this.patients[r.int(0, eligible - 1)]
        : null;
      await this.push(m.AuditLog, {
        hospitalId: this.hospitalId,
        userId: user._id,
        userName: nameOf(user),
        userRole: role,
        employeeId: user.employeeId,
        action,
        entityType,
        entityId: patient ? patient._id : oid(),
        patientId: patient ? patient._id : null,
        description: patient
          ? `${description} ${patient.doc.patientId}`
          : description,
        outcome: r.weighted([
          ["success", 0.97],
          ["denied", 0.015],
          ["failure", 0.015],
        ]),
        breakGlass: action === "record.view" && r.chance(0.0005),
        requestId: r.token(16),
        ip: `10.20.${r.int(0, 255)}.${r.int(1, 254)}`,
        userAgent: "Mozilla/5.0 (HMS ward workstation)",
        createdAt: new Date(
          dayStart + Math.floor(r.next() * (dayEnd - dayStart)),
        ),
      });
    }
  }

  // ---- Settling: stock, register, beds, counters ----

  /**
   * Builds the stock ledger from recorded dispenses: receipt, transfer, then dispenses in time order,
   * so balanceAfter never goes negative and each batch equals the sum of its movements.
   */
  async settleInventory() {
    const { r, m, now, hospitalId } = this;
    let movements = 0;
    let batches = 0;
    const clinical = this.departments.filter((d) => d.clinical !== false);
    const move = async (doc) => {
      movements += 1;
      await this.push(m.StockMovement, {
        hospitalId,
        ...doc,
        createdAt: doc.at,
      });
    };
    const batch = async (doc) => {
      batches += 1;
      await this.push(m.StockBatch, { hospitalId, ...doc });
    };
    const storeKeeper = () => r.pick(this.users.inventory);
    const currentPeriod = Math.floor((now - this.yearStart) / PHARMACY_PERIOD);
    let dispenseCount = 0;
    let busiest = null;

    for (const item of this.medicineItems) {
      let usable = 0;
      let events = 0;
      for (const pb of item.pharmacyBatches) {
        pb.events.sort((a, b) => a.at - b.at);
        events += pb.events.length;
        const dispensed = pb.events.reduce((n, e) => n + e.quantity, 0);
        const isCurrent = pb.k === currentPeriod;
        const expired = pb.expiryDate < this.today;
        let leftover = isCurrent
          ? r.int(40, 400)
          : pb.expiresOnShelf
            ? r.int(5, 40)
            : r.chance(0.1)
              ? r.int(1, 25)
              : 0;
        const storeLeftover = isCurrent ? r.int(100, 800) : 0;
        const transferQty = dispensed + leftover;
        if (transferQty === 0) continue;
        const supplier = r.pick(this.suppliers);
        const unitCost = Math.round((item.unitPrice ?? 5) * 70) / 100;
        const receivedAt = pb.receivedAt - 2 * DAY;
        const transferAt = pb.receivedAt - 12 * HOUR;
        const storeBatchId = oid();
        const keeper = storeKeeper();
        const common = {
          itemId: item._id,
          itemCode: item.code,
          itemName: item.name,
          batchNumber: pb.batchNumber,
          expiryDate: pb.expiryDate,
          unitCost,
        };

        await move({
          ...common,
          reference: `GRN-${pad6(this.next("grn"))}`,
          type: "receipt",
          batchId: storeBatchId,
          location: "main_store",
          quantityChange: transferQty + storeLeftover,
          balanceAfter: transferQty + storeLeftover,
          supplierId: supplier._id,
          supplierName: supplier.name,
          invoiceNumber: `INV-${r.int(10000, 99999)}`,
          performedBy: keeper._id,
          performedByName: nameOf(keeper),
          at: new Date(receivedAt),
        });
        const issueRef = `ISS-${pad6(this.next("issue"))}`;
        await move({
          ...common,
          reference: issueRef,
          type: "transfer_out",
          batchId: storeBatchId,
          location: "main_store",
          quantityChange: -transferQty,
          balanceAfter: storeLeftover,
          departmentName: "Pharmacy",
          receivedByName: "Pharmacy counter",
          performedBy: keeper._id,
          performedByName: nameOf(keeper),
          at: new Date(transferAt),
        });
        await move({
          ...common,
          reference: issueRef,
          type: "transfer_in",
          batchId: pb._id,
          location: "pharmacy",
          quantityChange: transferQty,
          balanceAfter: transferQty,
          departmentName: "Pharmacy",
          receivedByName: "Pharmacy counter",
          performedBy: keeper._id,
          performedByName: nameOf(keeper),
          at: new Date(transferAt),
        });

        let balance = transferQty;
        for (const e of pb.events) {
          balance -= e.quantity;
          dispenseCount += 1;
          await move({
            ...common,
            reference: e.dispenseNumber,
            type: "dispense",
            batchId: pb._id,
            location: "pharmacy",
            quantityChange: -e.quantity,
            balanceAfter: balance,
            prescriptionId: e.rxId,
            prescriptionNumber: e.rxNumber,
            patientId: e.patientId,
            dispensingId: e.dispensingId,
            performedBy: e.by._id,
            performedByName: nameOf(e.by),
            at: new Date(e.at),
          });
        }
        let lastMovementAt = pb.events.at(-1)?.at ?? transferAt;
        // Some expired stock has already been taken off the shelf, with a reason.
        if (pb.expiresOnShelf && leftover > 0 && r.chance(0.3)) {
          const quantity = r.int(1, leftover);
          const at = Math.min(
            Date.parse(`${pb.expiryDate}T12:00:00Z`) + 3 * DAY,
            now,
          );
          leftover -= quantity;
          await move({
            ...common,
            reference: `DSL-${pad6(this.next("disposal"))}`,
            type: "disposal",
            batchId: pb._id,
            location: "pharmacy",
            quantityChange: -quantity,
            balanceAfter: leftover,
            reason: "Expired",
            performedBy: keeper._id,
            performedByName: nameOf(keeper),
            at: new Date(at),
          });
          lastMovementAt = at;
        }

        await batch({
          _id: pb._id,
          itemId: item._id,
          location: "pharmacy",
          batchNumber: pb.batchNumber,
          expiryDate: pb.expiryDate,
          quantityOnHand: leftover,
          unitCost,
          supplierId: supplier._id,
          firstReceivedAt: new Date(transferAt),
          lastMovementAt: new Date(lastMovementAt),
          createdAt: new Date(transferAt),
        });
        await batch({
          _id: storeBatchId,
          itemId: item._id,
          location: "main_store",
          batchNumber: pb.batchNumber,
          expiryDate: pb.expiryDate,
          quantityOnHand: storeLeftover,
          unitCost,
          supplierId: supplier._id,
          firstReceivedAt: new Date(receivedAt),
          lastMovementAt: new Date(transferAt),
          createdAt: new Date(receivedAt),
        });
        if (!expired) usable += leftover + storeLeftover;
      }
      item.usable = usable;
      if (!busiest || events > busiest.events)
        busiest = { id: item._id, events };
    }
    this.busiestItem = busiest?.id ?? null;

    // ---- Consumables: received by the store, issued to departments ----
    const batchesPerItem = Math.max(
      1,
      Math.round(
        (FULL.stockBatches * this.scale - batches) / this.consumables.length,
      ),
    );
    const receipts = this.consumables.length * batchesPerItem;
    const issuesPerBatch = Math.max(
      1,
      Math.round(
        (FULL.stockMovements * this.scale - movements - receipts) / receipts,
      ),
    );
    const period = Math.floor(365 / batchesPerItem) * DAY;

    for (const item of this.consumables) {
      let usable = 0;
      for (let k = 0; k < batchesPerItem; k += 1) {
        const receivedAt = this.yearStart + k * period + r.int(0, 5) * DAY;
        if (receivedAt > now) break;
        const shortDated =
          r.chance(0.06) && receivedAt + period + 90 * DAY < now - DAY;
        const expiryDate = dateIST(
          shortDated
            ? receivedAt + period + r.int(30, 90) * DAY
            : receivedAt + r.int(500, 1200) * DAY,
        );
        const quantity = issuesPerBatch * r.int(8, 20);
        const batchId = oid();
        const batchNumber = `${item.code.replace("ITM-", "C")}K${k}${r.int(10, 99)}`;
        const supplier = r.pick(this.suppliers);
        const unitCost =
          item.unitPrice === null
            ? null
            : Math.round(item.unitPrice * 70) / 100;
        const common = {
          itemId: item._id,
          itemCode: item.code,
          itemName: item.name,
          batchId,
          batchNumber,
          expiryDate,
          unitCost,
          location: "main_store",
        };
        const keeper = storeKeeper();

        await move({
          ...common,
          reference: `GRN-${pad6(this.next("grn"))}`,
          type: "receipt",
          quantityChange: quantity,
          balanceAfter: quantity,
          supplierId: supplier._id,
          supplierName: supplier.name,
          invoiceNumber: `INV-${r.int(10000, 99999)}`,
          performedBy: keeper._id,
          performedByName: nameOf(keeper),
          at: new Date(receivedAt),
        });
        const window = Math.min(period, now - receivedAt);
        const times = Array.from(
          { length: issuesPerBatch },
          () =>
            receivedAt +
            HOUR +
            Math.floor(r.next() * Math.max(window - HOUR, HOUR)),
        ).sort((a, b) => a - b);
        let balance = quantity;
        let lastMovementAt = receivedAt;
        for (const at of times) {
          if (at > now) break;
          const issued = Math.min(balance - 1, r.int(1, 12));
          if (issued <= 0) break;
          balance -= issued;
          const department = r.pick(clinical);
          await move({
            ...common,
            reference: `ISS-${pad6(this.next("issue"))}`,
            type: "issue",
            quantityChange: -issued,
            balanceAfter: balance,
            departmentId: department._id,
            departmentName: department.name,
            receivedByName: `${r.pick(FEMALE)} ${r.pick(LAST)}`,
            performedBy: keeper._id,
            performedByName: nameOf(keeper),
            at: new Date(at),
          });
          lastMovementAt = at;
        }
        await batch({
          _id: batchId,
          itemId: item._id,
          location: "main_store",
          batchNumber,
          expiryDate,
          quantityOnHand: balance,
          unitCost,
          supplierId: supplier._id,
          firstReceivedAt: new Date(receivedAt),
          lastMovementAt: new Date(lastMovementAt),
          createdAt: new Date(receivedAt),
        });
        if (expiryDate >= this.today) usable += balance;
      }
      item.usable = usable;
    }

    // Reorder levels set from actual stock; a few items are deliberately low.
    for (const item of [...this.medicineItems, ...this.consumables]) {
      const low = r.chance(0.06);
      await this.push(m.InventoryItem, {
        _id: item._id,
        hospitalId,
        code: item.code,
        name: item.name,
        category: item.category,
        medicineId: item.medicineId,
        unit: item.unit,
        reorderLevel: low
          ? item.usable + r.int(5, 50)
          : Math.floor(item.usable * r.float(0.05, 0.4)),
        unitPrice: item.unitPrice,
        isActive: true,
        createdAt: new Date(this.yearStart - 30 * DAY),
      });
    }
    this.stock = { movements, batches, dispenseMovements: dispenseCount };
  }

  async settleRegister() {
    const { m, r, now, hospitalId } = this;
    for (const p of this.patients) {
      const status =
        p.admittedUntil === Infinity
          ? "admitted"
          : (p.todayStatus ??
            (p.edUntil === Infinity
              ? "arrived"
              : p.futureBooked
                ? "scheduled"
                : p.lastDischargeAt > p.lastVisitAt
                  ? "discharged"
                  : "registered"));
      Object.assign(p.doc, {
        status,
        visitCount: p.visits,
        lastVisitAt: p.lastVisitAt ? new Date(p.lastVisitAt) : null,
        createdAt: new Date(Math.min(p.createdAt, p.firstEventAt - 5 * MIN)),
      });
      await this.push(m.Patient, p.doc);
    }

    for (const bed of this.beds) {
      const maintenance = !bed.current && r.chance(0.02);
      await this.push(m.Bed, {
        _id: bed._id,
        hospitalId,
        wardId: bed.ward._id,
        roomId: bed.roomId,
        number: bed.number,
        status: bed.current
          ? "occupied"
          : maintenance
            ? "maintenance"
            : "available",
        currentPatientId: bed.current?.patientId ?? null,
        currentAdmissionId: bed.current?.admissionId ?? null,
        maintenanceNote: maintenance ? "Suction unit awaiting repair" : "",
        hasOxygen: ["icu", "hdu", "emergency"].includes(bed.ward.type),
        hasVentilator: bed.ward.type === "icu",
        hasMonitor: ["icu", "hdu", "emergency"].includes(bed.ward.type),
        isActive: true,
        createdAt: new Date(this.yearStart - 60 * DAY),
      });
    }

    // Counters continue from the seed so later records do not collide with generated numbers.
    const counters = {
      ...this.seq,
      [`token:${this.today}`]: this.todayTokens ?? 0,
    };
    for (const [key, seq] of Object.entries(counters))
      await this.push(m.Counter, { hospitalId, key, seq });
    void now;
  }

  manifest() {
    const sample = this.patients[Math.floor(this.patients.length / 2)];
    return {
      hospitalId: String(this.hospitalId),
      code: this.code,
      name: this.name,
      scale: this.scale,
      emails: Object.fromEntries(
        STAFF_MIX.map(([role]) => [role, this.users[role][0].email]),
      ),
      doctorId: String(this.doctors[0]._id),
      nurseId: String(this.users.nurse[0]._id),
      longPatient: this.longAdmission
        ? {
            id: String(this.frequent[0]._id),
            patientId: this.frequent[0].doc.patientId,
            admissionId: String(this.longAdmission._id),
          }
        : null,
      search: {
        namePrefix: sample.doc.firstName.slice(0, 3),
        fullName: `${sample.doc.firstName} ${sample.doc.lastName}`,
        mobile: sample.doc.mobile,
        hospitalNumber: sample.doc.patientId,
      },
      departmentId: String(this.dept.MED._id),
      icuWardId: String(this.wards.find((w) => w.code === "ICU1")._id),
      pendingPrescriptionId: this.samples.pendingRx
        ? String(this.samples.pendingRx)
        : null,
      billId: this.samples.bill ? String(this.samples.bill) : null,
      itemId: this.busiestItem ? String(this.busiestItem) : null,
      stock: this.stock,
    };
  }
}

// ---- Entry points ----

/**
 * Seeds an EMPTY, already-connected database; refuses a non-empty one rather than dropping it.
 * Indexes are built at the end: faster in bulk, and unique ones verify the generator's invariants.
 */
export async function seedVolume({
  scale = 0.05,
  uri,
  log = console.log,
  now = Date.now(),
} = {}) {
  mongoose.set("autoIndex", false);
  const domain = await loadDomain();
  if ((await domain.m.Patient.estimatedDocumentCount()) > 0) {
    throw new Error(
      "The performance database is not empty. Re-seed with a fresh directory (npm run perf:seed).",
    );
  }
  const started = performance.now();
  const writer = new Writer({ uri });
  // Real bcrypt cost so measured logins are realistic.
  const passwordHash = await bcrypt.hash(PERF_PASSWORD, 12);
  let peakRss = 0;
  const sampler = setInterval(() => {
    peakRss = Math.max(peakRss, process.memoryUsage().rss);
  }, 1000);

  try {
    const hospitals = [];
    for (const spec of [
      {
        code: "PRF",
        name: "Perf General Hospital",
        scale,
        seed: 20260914,
        emailDomain: "perf.test",
      },
      // Small second tenant so hospital filters actually filter.
      {
        code: "PRB",
        name: "Perf Branch Hospital",
        scale: scale * 0.1,
        seed: 4242,
        emailDomain: "prb.perf.test",
      },
    ]) {
      log(`Seeding ${spec.name} at scale ${spec.scale}`);
      const generator = new HospitalGenerator({
        ...spec,
        now,
        writer,
        domain,
        passwordHash,
        log,
      });
      hospitals.push(await generator.run());
    }
    await writer.drain();
    const insertSeconds = Math.round((performance.now() - started) / 100) / 10;

    log("Building indexes");
    const indexStarted = performance.now();
    for (const model of Object.values(domain.m)) {
      const specs = model.schema
        .indexes()
        .map(([key, options]) => ({ key, ...options }));
      if (specs.length) await model.collection.createIndexes(specs);
    }
    const indexSeconds =
      Math.round((performance.now() - indexStarted) / 100) / 10;

    // Bills bypassed the billing service, so stamp their department with the same rule now.
    log("Stamping bill departments");
    const { backfillBillDepartments } =
      await import("../src/modules/billing/billDepartment.js");
    await backfillBillDepartments();

    const db = mongoose.connection.db;
    const counts = {};
    for (const model of Object.values(domain.m))
      counts[model.collection.collectionName] =
        await model.estimatedDocumentCount();
    const stats = await db.stats({ scale: 1048576 });
    const server = await db.admin().command({ serverStatus: 1 });
    peakRss = Math.max(peakRss, process.memoryUsage().rss);

    return {
      scale,
      generatedAt: new Date(now).toISOString(),
      seedSeconds: Math.round((performance.now() - started) / 100) / 10,
      insertSeconds,
      indexSeconds,
      seedWorkers: writer.workers.length,
      password: PERF_PASSWORD,
      dataDir: PERF_DB_DIR,
      hospitals,
      counts,
      totalDocuments: Object.values(counts).reduce((n, c) => n + c, 0),
      memory: {
        seederPeakRssMb: Math.round(peakRss / 1048576),
        mongodResidentMb: server.mem?.resident ?? null,
        dataSizeMb: Math.round(stats.dataSize),
        storageSizeMb: Math.round(stats.storageSize),
        indexSizeMb: Math.round(stats.indexSize),
      },
    };
  } finally {
    clearInterval(sampler);
    await writer.close();
  }
}

async function main() {
  const argIndex = process.argv.indexOf("--scale");
  const scale = Number(
    argIndex > -1 ? process.argv[argIndex + 1] : process.env.PERF_SCALE || 0.05,
  );
  if (!Number.isFinite(scale) || scale <= 0 || scale > 2)
    throw new Error(`--scale must be between 0 and 2, got ${scale}`);

  const db = await startPerfReplSet({ fresh: true });
  pinEnv(db.uri);
  const { connectDb, disconnectDb } = await import("../src/config/db.js");
  try {
    await connectDb(db.uri);
    const manifest = await seedVolume({ scale, uri: db.uri });
    manifest.wiredTigerCacheGb = db.cacheSizeGB;
    writeManifest(manifest);
    console.log(
      `\nSeeded ${manifest.totalDocuments.toLocaleString()} documents in ${manifest.seedSeconds} s`,
    );
    console.table(manifest.counts);
    console.log("Memory:", manifest.memory);
  } finally {
    await disconnectDb().catch(() => {});
    await db.stop();
  }
}

// Seed workers import this module, so only the main thread may start a seed.
if (
  isMainThread &&
  import.meta.url === pathToFileURL(process.argv[1] ?? "").href
) {
  main().then(
    () => process.exit(0),
    (err) => {
      console.error(err);
      process.exit(1);
    },
  );
}
