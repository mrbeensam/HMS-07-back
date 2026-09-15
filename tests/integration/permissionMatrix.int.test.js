import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startHarness, ok } from "./harness.js";
import { MATRIX, ROLE_ORDER, MISSING_ID, REC, DOC, NUR, LAB, PHA, BIL, INV, ADM } from "./permissionMatrix.js";

/**
 * Phase 10 gate: every role sees exactly what section 6 of the specification
 * says it can see, and nothing else — verified route by route, not by
 * inspection.
 *
 * One hospital, one real user per role holding that role's DEFAULT permissions,
 * and every route in `permissionMatrix.js` called as every role:
 *
 *   - a role not on the entry's allow list gets 403 PERMISSION_DENIED (or the
 *     documented domain code, e.g. NO_CLINICAL_SCOPE);
 *   - a role on it gets anything but 401/403 — 400/404/409 are fine, because
 *     validation and lookups run after the gate, and the gate is what is tested.
 *
 * Writes aim at an id that does not exist or send an empty body, so nothing a
 * later case depends on is changed.
 *
 * Completeness: the routes Express actually registered are enumerated from the
 * router stack, and the test fails if any is missing from the matrix or any
 * matrix entry no longer exists.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(here, "../../src");

let h;
const users = {}; // role -> { accessToken, id }
const fx = {}; // fixture name -> value

/**
 * The global limiter allows 600 requests a minute per client IP, and this file
 * sends well over that. `trust proxy` is one hop, so each role gets its own
 * forwarded address — the same shape as eight people on one ward network.
 */
const IP = Object.fromEntries(ROLE_ORDER.map((r, i) => [r, `10.77.0.${i + 1}`]));
const SETUP_IP = "10.77.1.1";

const call = (method, pathname, { token, body, ip = SETUP_IP } = {}) =>
  h.api(method, pathname, { token, body, headers: { "X-Forwarded-For": ip } });
const as = (role, method, pathname, body) =>
  call(method, `/api/v1${pathname}`, { token: users[role].accessToken, body, ip: IP[role] });
const code = (res) => res.body?.error?.code;

async function login(email, password, deviceId) {
  return await call("POST", "/api/v1/auth/login", { body: { email, password, deviceId, deviceName: "Matrix" } });
}

async function provision(role, { employeeId, firstName, departmentId }) {
  const email = `${firstName.toLowerCase()}@matrix.test`;
  const created = ok(
    await call("POST", "/api/v1/users", {
      token: users[ADM].accessToken,
      body: { employeeId, firstName, lastName: "Matrix", email, role, departmentId },
    }),
    201,
  );
  const device = `${employeeId.toLowerCase()}-matrix-01`;
  const first = ok(await login(email, created.data.temporaryPassword, device));
  ok(
    await call("POST", "/api/v1/auth/change-password", {
      token: first.data.accessToken,
      body: { currentPassword: created.data.temporaryPassword, newPassword: `${firstName}Password123`, deviceId: device },
    }),
  );
  const session = ok(await login(email, `${firstName}Password123`, device)).data;
  users[role] = { ...session, id: created.data.user.id };
}

before(async () => {
  h = await startHarness();
  const { HospitalModel } = await import("../../src/modules/hospital/hospital.model.js");
  const { UserModel, hashPassword } = await import("../../src/modules/user/user.model.js");
  const { DepartmentModel } = await import("../../src/modules/department/department.model.js");
  const { defaultPermissionsFor, ROLES } = await import("../../src/config/roles.js");
  const { todayIn, addDays } = await import("../../src/utils/hospitalTime.js");

  const hospital = await HospitalModel.create({
    name: "Matrix General Hospital", code: "MGH", approvalStatus: "approved", approvedAt: new Date(), isActive: true,
    timezone: "Asia/Kolkata", address: { line1: "1 Ward Road", city: "Bengaluru", state: "Karnataka", pincode: "560001" },
  });
  await UserModel.create({
    hospitalId: hospital._id, employeeId: "ADM001", firstName: "Asha", lastName: "Matrix", email: "admin@matrix.test",
    passwordHash: await hashPassword("AdminPassword123"), role: ROLES.ADMIN, permissions: defaultPermissionsFor(ROLES.ADMIN),
    isActive: true, mustChangePassword: false,
  });
  const adminSession = ok(await login("admin@matrix.test", "AdminPassword123", "adm001-matrix-01")).data;
  users[ADM] = { ...adminSession, id: adminSession.user.id };
  const adm = (method, p, body) => call(method, `/api/v1${p}`, { token: users[ADM].accessToken, body });

  fx.department = ok(await adm("POST", "/departments", { name: "General Medicine", code: "MED" }), 201).data.id;
  await DepartmentModel.updateOne({ _id: fx.department }, { consultationFee: 500 });

  await provision(REC, { employeeId: "REC001", firstName: "Deepak" });
  await provision(DOC, { employeeId: "DOC001", firstName: "Rajesh", departmentId: fx.department });
  await provision(NUR, { employeeId: "NUR001", firstName: "Lakshmi" });
  await provision(LAB, { employeeId: "LAB001", firstName: "Sunita" });
  await provision(PHA, { employeeId: "PHA001", firstName: "Imran" });
  await provision(BIL, { employeeId: "BIL001", firstName: "Priya" });
  await provision(INV, { employeeId: "INV001", firstName: "Kavya" });
  fx.user = users[REC].id;

  // The ward.
  const wardId = ok(await adm("POST", "/beds/wards", { name: "Medical Ward A", code: "MWA", type: "general", departmentId: fx.department }), 201).data.id;
  const roomId = ok(await adm("POST", "/beds/rooms", { wardId, number: "101", type: "general" }), 201).data.id;
  ok(await adm("POST", "/beds/bulk", { roomId, prefix: "A", from: 1, to: 3 }), 201);
  const beds = ok(await as(DOC, "GET", `/beds?wardId=${wardId}`)).data;
  fx.beds = beds.map((b) => b.id);

  // Patients. A carries the clinical work; B is restricted; C is booked and in
  // the ED; D is admitted and never assigned to the nurse.
  const register = async (firstName, mobile) =>
    ok(await as(REC, "POST", "/patients", { firstName, lastName: "Matrix", gender: "female", dateOfBirth: "1975-01-01", mobile }), 201).data;
  const a = await register("Anita", "9876511001");
  fx.patient = a.id;
  fx.patientCode = a.patientId;
  fx.patientB = (await register("Bhavna", "9876511002")).id;
  fx.patientC = (await register("Chitra", "9876511003")).id;
  fx.patientD = (await register("Devika", "9876511004")).id;
  for (const id of [fx.patient, fx.patientB, fx.patientC, fx.patientD]) {
    ok(await as(DOC, "PUT", `/patients/${id}/allergies`, { allergies: [], recorded: true }));
  }

  // A signed consultation (the OPD charge billing compiles).
  fx.consultation = ok(await as(DOC, "POST", "/consultations", { patientId: fx.patient, type: "opd" }), 201).data.id;
  ok(
    await as(DOC, "PATCH", `/consultations/${fx.consultation}`, {
      chiefComplaint: "Tiredness and thirst",
      diagnoses: [{ description: "Type 2 diabetes mellitus", type: "provisional", isPrimary: true }],
    }),
  );
  ok(await as(DOC, "POST", `/consultations/${fx.consultation}/sign`));

  // A laboratory order.
  ok(await adm("POST", "/laboratory/tests/load-standard"));
  const cbc = ok(await as(DOC, "GET", "/laboratory/tests")).data.find((t) => t.code === "CBC");
  fx.labOrder = ok(
    await as(DOC, "POST", "/laboratory/orders", {
      patientId: fx.patient, testIds: [cbc.id], clinicalIndication: "Suspected anaemia with fatigue", urgency: "routine",
    }),
    201,
  ).data.orders[0].id;

  // A prescription, and the stock item it would be dispensed from.
  const medicineId = ok(
    await adm("POST", "/prescriptions/medicines", { name: "Amoxil", genericName: "Amoxicillin", ingredients: ["amoxicillin"], form: "capsule", strength: "500mg" }),
    201,
  ).data.id;
  fx.prescription = ok(
    await as(DOC, "POST", "/prescriptions", {
      patientId: fx.patient, lines: [{ medicineId, dose: "1 cap", frequency: "TDS", durationDays: 5 }],
    }),
    201,
  ).data.prescription.id;
  fx.item = ok(
    await as(INV, "POST", "/inventory/items", { code: "AMOX500", name: "Amoxil 500mg capsule", medicineId, unit: "capsule", reorderLevel: 10 }),
    201,
  ).data.id;

  // An OPD bill for A.
  fx.bill = ok(await as(BIL, "POST", "/billing/bills", { patientId: fx.patient, billType: "opd" }), 201).data.id;

  // Admissions: A (assigned to the nurse in a spot check below) and D.
  fx.admission = ok(await as(DOC, "POST", "/admissions", { patientId: fx.patient, bedId: fx.beds[0], reason: "Hyperglycaemia needing IV fluids" }), 201).data.id;
  fx.admissionD = ok(await as(DOC, "POST", "/admissions", { patientId: fx.patientD, bedId: fx.beds[1], reason: "Observation overnight" }), 201).data.id;

  // A roster and an appointment for C tomorrow.
  const tomorrow = addDays(todayIn("Asia/Kolkata"), 1);
  const dayOfWeek = new Date(`${tomorrow}T00:00:00Z`).getUTCDay();
  ok(
    await adm("POST", "/appointments/roster", {
      doctorId: users[DOC].id, departmentId: fx.department, dayOfWeek, startTime: "10:00", endTime: "13:00", slotMinutes: 15, slotCapacity: 1,
    }),
    201,
  );
  fx.appointment = ok(
    await as(REC, "POST", "/appointments", {
      patientId: fx.patientC, doctorId: users[DOC].id, departmentId: fx.department, date: tomorrow, time: "10:30", reason: "Fever for three days",
    }),
    201,
  ).data.id;

  // An emergency attendance for C.
  fx.edVisit = ok(await as(REC, "POST", "/emergency/visits", { patientId: fx.patientC, arrivalMode: "walk_in", chiefComplaint: "Sprained ankle" }), 201).data.id;

  // A break-the-glass grant: administration restricts B, the nurse (no care
  // relationship) breaks the glass.
  ok(await adm("POST", `/access/patients/${fx.patientB}/restriction`, { restricted: true, reason: "Staff member, requested confidentiality" }));
  fx.grant = ok(
    await as(NUR, "POST", `/access/patients/${fx.patientB}/break-glass`, {
      category: "patient_unconscious", reason: "Patient unresponsive, checking recorded allergies before drugs",
    }),
    201,
  ).data.id;
});

after(async () => {
  await h?.stop();
});

// ---------------------------------------------------------------------------
// The matrix
// ---------------------------------------------------------------------------

const REPORT_KEY = { [BIL]: "billing", [INV]: "inventory" };

function resolvePath(entry, role) {
  return entry.path.replace(/:([A-Za-z]+)/g, (_m, name) => {
    const ref = entry.params?.[name];
    if (!ref) throw new Error(`${entry.method} ${entry.path}: no fixture named for :${name}`);
    if (ref === "@missing") return MISSING_ID;
    if (ref === "@reportKey") return REPORT_KEY[role] ?? "opd";
    const value = fx[ref.slice(1)];
    if (!value) throw new Error(`${entry.method} ${entry.path}: fixture ${ref} was not seeded`);
    return encodeURIComponent(value);
  });
}

const WRITE = new Set(["POST", "PUT", "PATCH", "DELETE"]);
// Reads first, then writes; within each, matrix order.
const ORDERED = [...MATRIX.filter((e) => !WRITE.has(e.method)), ...MATRIX.filter((e) => WRITE.has(e.method))];

let casesRun = 0;

for (const entry of ORDERED) {
  test(`gate: ${entry.method} ${entry.path}`, async () => {
    const problems = [];
    for (const role of ROLE_ORDER) {
      const url = resolvePath(entry, role);
      const body = entry.body ?? (WRITE.has(entry.method) && entry.method !== "DELETE" ? {} : undefined);
      const res = await call(entry.method, url, { token: users[role].accessToken, body, ip: IP[role] });
      casesRun += 1;

      if (entry.allow.includes(role)) {
        if (res.status === 401 || res.status === 403) {
          problems.push(`${role}: expected past the gate, got ${res.status} ${code(res) ?? ""}`);
        }
        continue;
      }
      const expected = entry.denyCode?.[role] ?? "PERMISSION_DENIED";
      if (res.status !== 403 || code(res) !== expected) {
        problems.push(`${role}: expected 403 ${expected}, got ${res.status} ${code(res) ?? ""}`);
      }
    }
    assert.deepEqual(problems, [], `${entry.method} ${entry.path} (${entry.spec})`);
  });
}

test("the matrix ran every entry as every role", () => {
  assert.equal(casesRun, MATRIX.length * ROLE_ORDER.length);
});

// ---------------------------------------------------------------------------
// Completeness — the router stack against the matrix
// ---------------------------------------------------------------------------

/**
 * Express 5 keeps no mount-path string on a `use` layer, only a matcher. So the
 * mount points are read from the files that declare them (`app.js` and
 * `routes/index.js`), tied to the actual router objects by identity, and each
 * one confirmed against its layer's matcher. A router mounted anywhere this
 * cannot account for fails the test rather than being skipped.
 */
async function registeredRoutes() {
  const { app } = await import("../../src/app.js");
  const apiRouter = (await import("../../src/routes/index.js")).default;

  const appSrc = fs.readFileSync(path.join(SRC, "app.js"), "utf8");
  const indexSrc = fs.readFileSync(path.join(SRC, "routes/index.js"), "utf8");

  const mounts = new Map();
  const apiMount = /app\.use\(\s*"([^"]+)"\s*,\s*routes\s*\)/.exec(appSrc);
  assert.ok(apiMount, "could not find the API mount in app.js");
  mounts.set(apiRouter, apiMount[1]);

  const imports = new Map(
    [...indexSrc.matchAll(/^import (\w+) from "\.\.\/modules\/([^"]+)";$/gm)].map((m) => [m[1], m[2]]),
  );
  for (const m of indexSrc.matchAll(/\b\w+\.use\(\s*"([^"]+)"\s*,\s*(\w+)\s*\)/g)) {
    const file = imports.get(m[2]);
    // A path-scoped middleware (a rate limiter, say) is not a router and has no
    // routes. A router mounted this way without a module import is still caught:
    // the walk below fails on any router it cannot place.
    if (!file) continue;
    const mod = await import(`../../src/modules/${file}`);
    mounts.set(mod.default, m[1]);
  }

  const join = (prefix, p) => {
    const joined = `${prefix}${p === "/" ? "" : p}`;
    return joined === "" ? "/" : joined;
  };

  const out = [];
  const walk = (stack, prefix) => {
    for (const layer of stack) {
      if (layer.route) {
        for (const method of Object.keys(layer.route.methods)) {
          if (method === "_all") continue;
          out.push(`${method.toUpperCase()} ${join(prefix, layer.route.path)}`);
        }
        continue;
      }
      const inner = layer.handle?.stack;
      if (!Array.isArray(inner)) continue; // plain middleware

      if (mounts.has(layer.handle)) {
        const mount = mounts.get(layer.handle);
        assert.ok(layer.match(mount), `a router believed mounted at ${mount} does not match it`);
        walk(inner, join(prefix, mount) === "/" ? "" : join(prefix, mount));
      } else if (layer.match("/__matrix_unmounted_probe__/x")) {
        // A router used without a path (the tenant gate) matches everything.
        walk(inner, prefix);
      } else {
        assert.fail(`a router is mounted under ${prefix || "/"} at a path this test cannot account for`);
      }
    }
  };
  walk(app.router.stack, "");
  return out;
}

test("completeness: every registered route is in the matrix, and every entry is a registered route", async () => {
  const registered = await registeredRoutes();
  const listed = MATRIX.map((e) => `${e.method} ${e.path}`);

  const dupRegistered = registered.filter((r, i) => registered.indexOf(r) !== i);
  const dupListed = listed.filter((r, i) => listed.indexOf(r) !== i);
  const unclassified = registered.filter((r) => !listed.includes(r));
  const stale = listed.filter((r) => !registered.includes(r));

  assert.deepEqual(unclassified, [], "routes registered with no entry in permissionMatrix.js");
  assert.deepEqual(stale, [], "permissionMatrix.js entries for routes that no longer exist");
  assert.deepEqual(dupListed, [], "routes listed twice in permissionMatrix.js");
  assert.deepEqual(dupRegistered, [], "routes registered twice");
  assert.ok(registered.length > 150, `only ${registered.length} routes found — the walk is not reaching the modules`);
});

// ---------------------------------------------------------------------------
// Section 6 CANNOT spot checks — beyond the gate, with real bodies
// ---------------------------------------------------------------------------

test("6.8: the administrator cannot read a patient's clinical record", async () => {
  const res = await as(ADM, "GET", `/records/${fx.patient}`);
  assert.equal(res.status, 403);
  assert.equal(code(res), "PERMISSION_DENIED");
  const banner = await as(ADM, "GET", `/patients/${fx.patient}/banner`);
  assert.equal(banner.status, 403, "the identity band carries allergies");
});

test("6.6 / section 2: billing receives no allergy band", async () => {
  // Bill payloads carrying no diagnosis are covered in billing.int.test.js
  // ("section 6.6: ..."); this is the band that used to reach billing directly.
  const res = await as(BIL, "GET", `/patients/${fx.patient}/banner`);
  assert.equal(res.status, 403);
});

test("6.2: a doctor cannot register a new patient, even with a complete form", async () => {
  const res = await as(DOC, "POST", "/patients", {
    firstName: "Walkin", lastName: "Matrix", gender: "male", dateOfBirth: "1990-02-02", mobile: "9876511099",
  });
  assert.equal(res.status, 403);
  assert.equal(code(res), "PERMISSION_DENIED");
});

test("6.3: a nurse sees only the patients assigned to them on my-patients", async () => {
  const ids = async () => ok(await as(NUR, "GET", "/admissions/my-patients")).data.map((a) => a.id);
  assert.deepEqual(await ids(), [], "nothing is assigned yet");

  ok(await as(NUR, "POST", `/admissions/${fx.admission}/nurse`, { nurseId: users[NUR].id }));
  assert.deepEqual(await ids(), [fx.admission], "only the assigned admission, not D's");
});

test("6.4: laboratory staff cannot order a test, even with a complete request", async () => {
  const cbc = ok(await as(LAB, "GET", "/laboratory/tests")).data.find((t) => t.code === "CBC");
  const res = await as(LAB, "POST", "/laboratory/orders", {
    patientId: fx.patient, testIds: [cbc.id], clinicalIndication: "Lab trying to order its own work", urgency: "routine",
  });
  assert.equal(res.status, 403);
  assert.equal(code(res), "PERMISSION_DENIED");
});

test("6.4: laboratory staff cannot set what a test costs", async () => {
  const cbc = ok(await as(ADM, "GET", "/laboratory/tests")).data.find((t) => t.code === "CBC");
  const res = await as(LAB, "PATCH", `/laboratory/tests/${cbc.id}`, { price: 1 });
  assert.equal(res.status, 403);
  assert.equal(code(res), "PERMISSION_DENIED");
});

test("6.5: pharmacy cannot create a prescription, even with a complete one", async () => {
  const medicineId = ok(await as(PHA, "GET", "/prescriptions/medicines")).data[0].id;
  const res = await as(PHA, "POST", "/prescriptions", {
    patientId: fx.patient, lines: [{ medicineId, dose: "2 cap", frequency: "TDS", durationDays: 5 }],
  });
  assert.equal(res.status, 403);
  assert.equal(code(res), "PERMISSION_DENIED");
});

test("6.7: inventory staff cannot change item pricing", async () => {
  const patch = await as(INV, "PATCH", `/inventory/items/${fx.item}`, { unitPrice: 9 });
  assert.equal(patch.status, 403);
  assert.equal(code(patch), "PRICE_NOT_ALLOWED");
  const create = await as(INV, "POST", "/inventory/items", { code: "PRICED1", name: "Priced item", category: "consumable", unit: "piece", unitPrice: 5 });
  assert.equal(create.status, 403);
  assert.equal(code(create), "PRICE_NOT_ALLOWED");
});

test("6.8 / 7.3: no role can edit or delete an audit entry — no such route exists", async () => {
  for (const role of ROLE_ORDER) {
    for (const method of ["DELETE", "PATCH", "PUT"]) {
      const res = await as(role, method, `/audit/${MISSING_ID}`, method === "DELETE" ? undefined : { action: "tampered" });
      assert.equal(res.status, 404, `${role} ${method} /audit/:id`);
    }
  }
});

test("6.3 / 7.3: a nursing note cannot be edited or deleted — no such route exists", async () => {
  for (const method of ["PATCH", "PUT", "DELETE"]) {
    const res = await as(NUR, method, `/nursing/notes/${MISSING_ID}`, method === "DELETE" ? undefined : { text: "changed" });
    assert.equal(res.status, 404, `${method} /nursing/notes/:id`);
  }
});

test("6.6 / 6.7 / 7.3: no bill, payment, stock record or movement can be deleted — no such route exists", async () => {
  for (const [role, p] of [
    [BIL, `/billing/bills/${MISSING_ID}`],
    [BIL, `/billing/payments/${MISSING_ID}`],
    [INV, `/inventory/items/${MISSING_ID}`],
    [INV, `/inventory/movements/${MISSING_ID}`],
  ]) {
    const res = await as(role, "DELETE", p);
    assert.equal(res.status, 404, `${role} DELETE ${p}`);
  }
});
