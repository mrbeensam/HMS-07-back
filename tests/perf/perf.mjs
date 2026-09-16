/**
 * Hot-path latency under a year of hospital data.
 *
 *   npm run perf                               # against the seeded DB; seeds scale 0.05 if there is none
 *   npm run perf -- --label after --n 40       # samples per detail path; results saved under the label
 *   npm run perf -- --compare before           # p95 side by side with an earlier labelled run
 *   npm run perf -- --reseed --scale 0.2       # throw the data away and generate again
 *   npm run perf -- --only report              # paths whose name contains "report"
 *
 * Boots the real app in this process against the in-memory replica set kept by
 * scripts/perfDb.js, signs in as each role, warms every path up, then times N
 * sequential requests per path. Sequential on purpose: this measures what one
 * clinician waits for, not throughput.
 *
 * For every path it also captures each query the request actually sent —
 * through Mongoose's debug hook, so populates and aggregations are included
 * without being re-typed here and cannot drift from the service — and runs
 * `explain("executionStats")` on each. A COLLSCAN anywhere, or a paged query
 * examining more than 50 documents per document it returns, fails the run just
 * as a latency budget breach does.
 *
 * Budgets (p95, in-memory, single process): 150 ms for detail and list
 * endpoints, 400 ms for dashboard and record assembly and 30-day reports,
 * 2000 ms for 365-day reports. Login has its own 600 ms class: bcrypt at cost 12
 * spends roughly 350–450 ms of it on purpose on ordinary hardware, and a login
 * budget that failed on the password hash would push someone to lower the cost.
 * The queries a login sends are held to the same index rules as everything else.
 */
import fs from "node:fs";
import { performance } from "node:perf_hooks";
import mongoose from "mongoose";

import { startPerfReplSet, pinEnv, readManifest, writeManifest, PERF_DB_DIR } from "../../scripts/perfDb.js";

const args = parseArgs(process.argv.slice(2));
// Environment fallbacks, because `npm run perf -- --label x` does not survive every shell.
const LABEL = String(args.label ?? process.env.PERF_LABEL ?? "run");
const N = Number(args.n ?? process.env.PERF_N ?? 40);
const BUDGET_MS = { auth: 600, detail: 150, record: 400, report30: 400, report365: 2000 };
const SAMPLES = {
  auth: Math.max(8, Math.round(N / 3)),
  detail: N,
  record: Math.max(10, Math.round(N * 0.75)),
  report30: Math.max(6, Math.round(N / 4)),
  report365: Math.max(4, Math.round(N / 8)),
};
const RATIO_LIMIT = 50;
const ROLES = ["admin", "doctor", "nurse", "receptionist", "lab", "pharmacy", "billing", "inventory"];
const REPORT_KEYS = ["registrations", "opd", "admissions", "bed_occupancy", "laboratory", "pharmacy", "billing", "inventory", "emergency", "doctor_activity"];
const resultsPath = (label) => `${PERF_DB_DIR}.results.${label}.json`;

function parseArgs(list) {
  const out = {};
  for (let i = 0; i < list.length; i += 1) {
    if (!list[i].startsWith("--")) continue;
    const key = list[i].slice(2);
    const value = list[i + 1] && !list[i + 1].startsWith("--") ? list[(i += 1)] : true;
    out[key] = value;
  }
  return out;
}

const log = (...parts) => console.log(...parts);

// ---------------------------------------------------------------------------
// Database and app
// ---------------------------------------------------------------------------

let manifest = args.reseed ? null : readManifest();
const db = await startPerfReplSet({ fresh: !manifest });
// Production mode: request logging at info, as deployed. Debug-level logging of
// every request through pino-pretty would be measured along with the API.
pinEnv(db.uri, { nodeEnv: process.env.PERF_NODE_ENV || "production" });

const { connectDb, disconnectDb } = await import("../../src/config/db.js");
await connectDb(db.uri);

if (!manifest) {
  const { seedVolume } = await import("../../scripts/seedVolume.js");
  const scale = Number(args.scale ?? process.env.PERF_SCALE ?? 0.05);
  log(`No seeded data — seeding scale ${scale}`);
  manifest = await seedVolume({ scale, uri: db.uri });
  manifest.wiredTigerCacheGb = db.cacheSizeGB;
  writeManifest(manifest);
}

// A database seeded before an index change gets the current schema's indexes,
// and loses any the schema no longer declares, so before and after runs can
// share one seed.
if (args["sync-indexes"] !== "false") {
  const started = performance.now();
  for (const model of Object.values(mongoose.models)) await model.syncIndexes();
  log(`Indexes synchronised in ${Math.round(performance.now() - started)} ms`);
}

const { app } = await import("../../src/app.js");
const server = app.listen(0);
await new Promise((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${server.address().port}/api/v1`;

let requestCounter = 0;
/**
 * One request, timed to the last byte of the body.
 *
 * Each carries a distinct X-Forwarded-For. The per-IP rate limiter exists to
 * stop one client hammering the API, which is exactly what a benchmark is; a
 * hospital's real traffic arrives from hundreds of workstations.
 */
async function call(method, path, { token, body } = {}) {
  requestCounter += 1;
  const ip = `10.${(requestCounter >> 16) & 255}.${(requestCounter >> 8) & 255}.${requestCounter & 255}`;
  const started = performance.now();
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      "X-Forwarded-For": ip,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, ms: performance.now() - started, bytes: text.length, text };
}

// ---------------------------------------------------------------------------
// What is measured
// ---------------------------------------------------------------------------

const hospital = manifest.hospitals[0];
const tokens = {};
for (const role of ROLES) {
  const res = await call("POST", "/auth/login", {
    body: { email: hospital.emails[role], password: manifest.password, deviceId: `perf-${role}-device` },
  });
  if (res.status !== 200) throw new Error(`Login as ${role} failed: ${res.status} ${res.text.slice(0, 200)}`);
  tokens[role] = JSON.parse(res.text).data.accessToken;
}

const dateIn = (offsetDays = 0) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + offsetDays * 86400000));
const today = dateIn(0);
// The day the seed treated as today — its fullest OPD day, with the first doctor's
// whole clinic booked. The queue and schedule are measured against it even when
// the seed is a few days old.
const seedDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(manifest.generatedAt));
const q = (params) => `?${new URLSearchParams(params)}`;
const lp = hospital.longPatient ?? { id: null, admissionId: null };
const search = hospital.search;

const PATHS = [
  { name: "login", cls: "auth", method: "POST", path: "/auth/login", body: { email: hospital.emails.receptionist, password: manifest.password, deviceId: "perf-login-device" } },
  { name: "patient list (newest)", cls: "detail", role: "receptionist", path: `/patients${q({ limit: 20 })}` },
  { name: "patient search: name prefix", cls: "detail", role: "receptionist", path: `/patients${q({ search: search.namePrefix, limit: 20 })}` },
  { name: "patient search: full name", cls: "detail", role: "receptionist", path: `/patients${q({ search: search.fullName, limit: 20 })}` },
  { name: "patient search: mobile", cls: "detail", role: "receptionist", path: `/patients${q({ search: search.mobile, limit: 20 })}` },
  { name: "patient search: hospital number", cls: "detail", role: "receptionist", path: `/patients${q({ search: search.hospitalNumber, limit: 20 })}` },
  { name: "patient banner", cls: "detail", role: "nurse", path: `/patients/${lp.id}/banner` },
  { name: "medical record (doctor)", cls: "record", role: "doctor", path: `/records/${lp.id}` },
  { name: "medical record (nurse)", cls: "record", role: "nurse", path: `/records/${lp.id}` },
  { name: "medical record (pharmacy)", cls: "record", role: "pharmacy", path: `/records/${lp.id}` },
  { name: "clinical context", cls: "record", role: "doctor", path: `/consultations/context/${lp.id}` },
  { name: "OPD queue (today)", cls: "detail", role: "receptionist", path: `/appointments/queue${q({ date: seedDay })}` },
  { name: "doctor schedule (today)", cls: "detail", role: "doctor", path: `/appointments/my-schedule${q({ date: seedDay })}` },
  { name: "appointment availability", cls: "detail", role: "receptionist", path: `/appointments/availability${q({ doctorId: hospital.doctorId, date: today })}` },
  { name: "ward board (admitted)", cls: "detail", role: "nurse", path: `/admissions${q({ status: "admitted", limit: 100 })}` },
  { name: "ward board (critical care)", cls: "detail", role: "doctor", path: `/admissions${q({ status: "admitted", acuity: "critical" })}` },
  { name: "bed board", cls: "detail", role: "nurse", path: "/beds/board" },
  { name: "bed list (admin, 200)", cls: "detail", role: "admin", path: `/beds${q({ page: 1, limit: 200 })}` },
  { name: "bedside chart", cls: "record", role: "nurse", path: `/nursing/bedside/${lp.admissionId}` },
  { name: "my ward patients", cls: "detail", role: "nurse", path: "/admissions/my-patients" },
  { name: "admission requests (US-17)", cls: "detail", role: "doctor", path: "/admissions/requests" },
  { name: "roles and permissions (US-04)", cls: "detail", role: "admin", path: "/roles" },
  { name: "escalations board", cls: "detail", role: "nurse", path: "/nursing/escalations" },
  { name: "escalations board (ICU)", cls: "detail", role: "nurse", path: `/nursing/escalations${q({ wardId: hospital.icuWardId })}` },
  { name: "lab queue", cls: "detail", role: "lab", path: "/laboratory/queue" },
  { name: "doctor lab inbox", cls: "detail", role: "doctor", path: "/laboratory/inbox" },
  { name: "pharmacy queue", cls: "detail", role: "pharmacy", path: "/pharmacy/queue" },
  { name: "dispense context", cls: "detail", role: "pharmacy", path: `/pharmacy/prescriptions/${hospital.pendingPrescriptionId}/dispense-context` },
  { name: "bills list", cls: "detail", role: "billing", path: `/billing/bills${q({ page: 1, limit: 20 })}` },
  { name: "bills search", cls: "detail", role: "billing", path: `/billing/bills${q({ search: search.namePrefix, limit: 20 })}` },
  { name: "outstanding list", cls: "detail", role: "billing", path: "/billing/outstanding" },
  { name: "bill detail", cls: "detail", role: "billing", path: `/billing/bills/${hospital.billId}` },
  { name: "inventory list", cls: "detail", role: "inventory", path: "/inventory/items" },
  { name: "low stock", cls: "detail", role: "inventory", path: "/inventory/low-stock" },
  { name: "stock ledger (item)", cls: "detail", role: "inventory", path: `/inventory/movements${q({ itemId: hospital.itemId, limit: 50 })}` },
  { name: "stock ledger (all)", cls: "detail", role: "inventory", path: `/inventory/movements${q({ limit: 50 })}` },
  { name: "ED board", cls: "detail", role: "nurse", path: "/emergency/board" },
  { name: "audit trail", cls: "detail", role: "admin", path: `/audit${q({ limit: 50 })}` },
  { name: "audit: action", cls: "detail", role: "admin", path: `/audit${q({ action: "record.view", limit: 50 })}` },
  { name: "audit: user", cls: "detail", role: "admin", path: `/audit${q({ userId: hospital.doctorId, limit: 50 })}` },
  { name: "audit: patient", cls: "detail", role: "admin", path: `/audit${q({ patientId: lp.id, limit: 50 })}` },
  {
    name: "audit: denied, last 7 days",
    cls: "detail",
    role: "admin",
    path: `/audit${q({ outcome: "denied", from: new Date(Date.now() - 7 * 86400000).toISOString(), to: new Date().toISOString(), limit: 50 })}`,
  },
  // US-41: building the file is on top of running the report.
  { name: "export doctor_activity 30d xlsx", cls: "report30", role: "admin", path: `/reports/doctor_activity${q({ from: dateIn(-29), to: today, format: "xlsx" })}` },
  { name: "export opd 30d pdf", cls: "report30", role: "admin", path: `/reports/opd${q({ from: dateIn(-29), to: today, format: "pdf" })}` },
  ...REPORT_KEYS.flatMap((key) => [
    { name: `report ${key} 30d`, cls: "report30", role: "admin", path: `/reports/${key}${q({ from: dateIn(-29), to: today })}` },
    { name: `report ${key} 30d dept`, cls: "report30", role: "admin", path: `/reports/${key}${q({ from: dateIn(-29), to: today, departmentId: hospital.departmentId })}` },
    { name: `report ${key} 365d`, cls: "report365", role: "admin", path: `/reports/${key}${q({ from: dateIn(-364), to: today })}` },
    { name: `report ${key} 365d dept`, cls: "report365", role: "admin", path: `/reports/${key}${q({ from: dateIn(-364), to: today, departmentId: hospital.departmentId })}` },
  ]),
  ...ROLES.map((role) => ({ name: `dashboard (${role})`, cls: "record", role, path: "/dashboard/summary" })),
]
  // --only takes one name fragment or several, comma-separated.
  .filter((p) => !args.only || String(args.only).split(",").some((part) => p.name.includes(part.trim())))
  .filter((p) => {
    // A tiny seed may have no sample for a path; say so rather than time a 400.
    if (!/\/(null|undefined)(\/|\?|$)/.test(p.path)) return true;
    log(`skip ${p.name}: the seed has no sample for it`);
    return false;
  });

// ---------------------------------------------------------------------------
// Query capture and explain
// ---------------------------------------------------------------------------

const READS = new Set(["find", "findOne", "countDocuments", "aggregate", "distinct"]);
let captured = null;
const capture = (collection, method, ...methodArgs) => {
  if (captured && READS.has(method)) captured.push({ collection, method, args: methodArgs });
};

const SKIP_KEYS = new Set(["rejectedPlans", "allPlansExecution", "parsedQuery", "filter", "indexBounds", "keyPattern", "slotBasedPlan", "command", "serverInfo", "serverParameters", "multiKeyPaths"]);

function walk(node, visit) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit);
    return;
  }
  visit(node);
  for (const [key, value] of Object.entries(node)) {
    if (!SKIP_KEYS.has(key) && value && typeof value === "object") walk(value, visit);
  }
}

async function explain(op) {
  const native = mongoose.connection.db;
  const collection = native.collection(op.collection);
  const [a0, a1, a2] = op.args;
  if (op.method === "find" || op.method === "findOne") {
    const options = a1 ?? {};
    const limit = op.method === "findOne" ? 1 : options.limit;
    const cursor = collection.find(a0 ?? {}, { projection: options.projection, sort: options.sort, skip: options.skip, limit });
    return { plan: await cursor.explain("executionStats"), paged: op.method === "find" && Boolean(options.limit) };
  }
  if (op.method === "countDocuments") {
    return { plan: await native.command({ explain: { count: op.collection, query: a0 ?? {} }, verbosity: "executionStats" }) };
  }
  if (op.method === "distinct") {
    return { plan: await native.command({ explain: { distinct: op.collection, key: a0, query: a1 ?? {} }, verbosity: "executionStats" }) };
  }
  if (op.method === "aggregate") {
    return { plan: await collection.aggregate(a0, a1 ?? {}).explain("executionStats") };
  }
  void a2;
  return null;
}

function analyse(op, { plan, paged }, cls) {
  const stages = new Set();
  const indexes = new Set();
  let docs = 0;
  let keys = 0;
  let returned = null;
  walk(plan, (node) => {
    if (typeof node.stage === "string") stages.add(node.stage);
    if (typeof node.indexName === "string") indexes.add(node.indexName);
    if (node.executionStats && typeof node.executionStats === "object") {
      docs += node.executionStats.totalDocsExamined ?? 0;
      keys += node.executionStats.totalKeysExamined ?? 0;
      returned ??= node.executionStats.nReturned ?? null;
    }
  });
  const ratio = docs / Math.max(returned ?? 0, 1);
  const report = cls === "report30" || cls === "report365";
  // Stricter than a COLLSCAN check alone. Every soft-deletable model has a
  // single-field `isDeleted` index, so the planner can walk a whole collection
  // through it and never report a COLLSCAN. An unpaged read examining far more
  // than it returns is that scan; a count that fetches documents is one its
  // index does not cover. Reports read date ranges by design and are held to
  // the COLLSCAN rule only.
  const pagedBreach = Boolean(paged) && docs > RATIO_LIMIT && ratio > RATIO_LIMIT;
  const hiddenScan = !report && !paged && (op.method === "find" || op.method === "findOne") && docs > 1000 && ratio > RATIO_LIMIT;
  const fetchingCount = !report && op.method === "countDocuments" && docs > 10_000;
  return {
    collection: op.collection,
    method: op.method,
    stages: [...stages],
    indexes: [...indexes],
    docsExamined: docs,
    keysExamined: keys,
    returned,
    collscan: stages.has("COLLSCAN"),
    blockingSort: stages.has("SORT"),
    ratioBreach: pagedBreach || hiddenScan || fetchingCount,
    ratio: Math.round(ratio * 10) / 10,
  };
}

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------

const percentile = (sorted, p) => sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];
const round = (n) => Math.round(n * 10) / 10;
const results = [];

log(`\nScale ${manifest.scale} · ${manifest.totalDocuments?.toLocaleString() ?? "?"} documents · ${PATHS.length} paths · label "${LABEL}"\n`);

for (const p of PATHS) {
  const request = () => call(p.method ?? "GET", p.path, { token: p.role ? tokens[p.role] : undefined, body: p.body });
  // One warm-up for reports: at full scale a year's report is seconds, and the
  // first run already pulls its index pages into cache.
  const warmups = p.cls === "report30" || p.cls === "report365" ? 1 : 3;
  for (let i = 0; i < warmups; i += 1) await request();

  captured = [];
  mongoose.set("debug", capture);
  const probe = await request();
  mongoose.set("debug", false);
  const ops = captured;
  captured = null;

  const times = [];
  let failures = probe.status === 200 ? 0 : 1;
  let lastError = probe.status === 200 ? "" : `${probe.status} ${probe.text.slice(0, 160)}`;
  for (let i = 0; i < SAMPLES[p.cls]; i += 1) {
    const res = await request();
    times.push(res.ms);
    if (res.status !== 200) {
      failures += 1;
      lastError = `${res.status} ${res.text.slice(0, 160)}`;
    }
  }
  times.sort((a, b) => a - b);

  const plans = [];
  if (!args["no-explain"]) {
    const seen = new Set();
    for (const op of ops) {
      const key = `${op.collection}.${op.method}:${JSON.stringify(op.args, (_k, v) => (v instanceof RegExp ? String(v) : v))}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const explained = await explain(op).catch((err) => ({ error: err.message }));
      if (explained?.plan) plans.push(analyse(op, explained, p.cls));
      else if (explained?.error) plans.push({ collection: op.collection, method: op.method, error: explained.error });
    }
  }

  const row = {
    name: p.name,
    cls: p.cls,
    n: times.length,
    p50: round(percentile(times, 50)),
    p95: round(percentile(times, 95)),
    p99: round(percentile(times, 99)),
    budget: BUDGET_MS[p.cls],
    bytes: probe.bytes,
    queries: ops.length,
    failures,
    lastError,
    collscans: plans.filter((x) => x.collscan).map((x) => `${x.collection}.${x.method}`),
    ratioBreaches: plans.filter((x) => x.ratioBreach).map((x) => `${x.collection}.${x.method} ${x.docsExamined}/${x.returned ?? 0}`),
    sorts: plans.filter((x) => x.blockingSort).map((x) => x.collection),
    maxDocsExamined: plans.reduce((n, x) => Math.max(n, x.docsExamined ?? 0), 0),
    maxKeysExamined: plans.reduce((n, x) => Math.max(n, x.keysExamined ?? 0), 0),
    plans,
  };
  row.ok = row.failures === 0 && row.p95 <= row.budget && row.collscans.length === 0 && row.ratioBreaches.length === 0;
  results.push(row);
  log(
    `${row.ok ? "ok  " : "FAIL"} ${row.name.padEnd(34)} p50 ${String(row.p50).padStart(7)}  p95 ${String(row.p95).padStart(7)}  p99 ${String(row.p99).padStart(7)} / ${String(row.budget).padStart(4)} ms` +
      `  q=${row.queries}${row.collscans.length ? `  COLLSCAN ${row.collscans.join(",")}` : ""}${row.ratioBreaches.length ? `  RATIO ${row.ratioBreaches.join(",")}` : ""}${row.failures ? `  ERR ${row.lastError}` : ""}`,
  );
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

const stats = await mongoose.connection.db.stats({ scale: 1048576 });
const serverStatus = await mongoose.connection.db.admin().command({ serverStatus: 1 });
const summary = {
  label: LABEL,
  at: new Date().toISOString(),
  scale: manifest.scale,
  totalDocuments: manifest.totalDocuments,
  samplesPerClass: SAMPLES,
  nodeEnv: process.env.NODE_ENV,
  wiredTigerCacheGb: db.cacheSizeGB,
  mongodResidentMb: serverStatus.mem?.resident ?? null,
  dataSizeMb: Math.round(stats.dataSize),
  indexSizeMb: Math.round(stats.indexSize),
  failed: results.filter((r) => !r.ok).map((r) => r.name),
  results,
};
fs.writeFileSync(resultsPath(LABEL), JSON.stringify(summary, null, 2));

const previous = args.compare ? JSON.parse(fs.readFileSync(resultsPath(String(args.compare)), "utf8")) : null;
const before = new Map((previous?.results ?? []).map((r) => [r.name, r]));
log("\n| Path | Class | p50 | p95 | p99 | Budget |" + (previous ? ` p95 (${previous.label}) |` : "") + " Result |");
log("|---|---|---:|---:|---:|---:|" + (previous ? "---:|" : "") + "---|");
for (const r of results) {
  const verdict = r.ok ? "pass" : [r.p95 > r.budget ? "slow" : "", r.collscans.length ? "COLLSCAN" : "", r.ratioBreaches.length ? "examines too much" : "", r.failures ? "errors" : ""].filter(Boolean).join(", ");
  log(`| ${r.name} | ${r.cls} | ${r.p50} | ${r.p95} | ${r.p99} | ${r.budget} |` + (previous ? ` ${before.get(r.name)?.p95 ?? "—"} |` : "") + ` ${verdict} |`);
}
log(`\nResults: ${resultsPath(LABEL)}`);
log(`mongod resident ${summary.mongodResidentMb} MB · data ${summary.dataSizeMb} MB · indexes ${summary.indexSizeMb} MB`);
log(summary.failed.length ? `\n${summary.failed.length} path(s) failed: ${summary.failed.join("; ")}` : "\nEvery path within budget, no collection scans.");

await new Promise((resolve) => server.close(resolve));
await disconnectDb().catch(() => {});
await db.stop();
process.exit(summary.failed.length ? 1 : 0);
