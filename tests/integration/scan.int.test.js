import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { startHarness, ok, eventually } from "./harness.js";

/**
 * Phase 9 — wristband and specimen scanning: bare and versioned codes resolve
 * inside the caller's own hospital when two hospitals share a sample number,
 * anything else is refused as malformed or not found, and every scan is audited.
 */
let h;
const cgh = {};
const ogh = {};

async function login(email, password, deviceId) {
  return await h.api("POST", "/api/v1/auth/login", {
    body: { email, password, deviceId, deviceName: "Test" },
  });
}

const api = (method, path, token, body) =>
  h.api(method, `/api/v1${path}`, { token, body });
const scan = (code, token) =>
  api("GET", `/patients/scan/${encodeURIComponent(code)}`, token);

/** One hospital with the staff a scan touches. Two of these share nothing but a sample-number format. */
async function seedHospital(into, { name, code, adminEmail }) {
  const { HospitalModel } =
    await import("../../src/modules/hospital/hospital.model.js");
  const { UserModel, hashPassword } =
    await import("../../src/modules/user/user.model.js");
  const { defaultPermissionsFor, ROLES } =
    await import("../../src/config/roles.js");

  const hospital = await HospitalModel.create({
    name,
    code,
    approvalStatus: "approved",
    approvedAt: new Date(),
    isActive: true,
    timezone: "Asia/Kolkata",
  });
  await UserModel.create({
    hospitalId: hospital._id,
    employeeId: "ADM001",
    firstName: "Admin",
    lastName: code,
    email: adminEmail,
    passwordHash: await hashPassword("AdminPassword123"),
    role: ROLES.ADMIN,
    permissions: defaultPermissionsFor(ROLES.ADMIN),
    isActive: true,
    mustChangePassword: false,
  });
  into.hospitalId = String(hospital._id);
  into.admin = ok(
    await login(adminEmail, "AdminPassword123", `${code}-admin-device`),
  ).data;

  const deptId = ok(
    await api("POST", "/departments", into.admin.accessToken, {
      name: "General Medicine",
      code: "MED",
    }),
    201,
  ).data.id;

  const provision = async ({ employeeId, firstName, role, departmentId }) => {
    const email = `${firstName.toLowerCase()}@${code.toLowerCase()}.test`;
    const created = ok(
      await api("POST", "/users", into.admin.accessToken, {
        employeeId,
        firstName,
        lastName: "Test",
        email,
        role,
        departmentId,
      }),
      201,
    );
    const device = `${code}-${employeeId}-device`.toLowerCase();
    const first = ok(
      await login(email, created.data.temporaryPassword, device),
    );
    ok(
      await api("POST", "/auth/change-password", first.data.accessToken, {
        currentPassword: created.data.temporaryPassword,
        newPassword: `${firstName}Password123`,
        deviceId: device,
      }),
    );
    return ok(await login(email, `${firstName}Password123`, device)).data;
  };

  into.doctor = await provision({
    employeeId: "DOC001",
    firstName: "Rajesh",
    role: "doctor",
    departmentId: deptId,
  });
  into.nurse = await provision({
    employeeId: "NUR001",
    firstName: "Meera",
    role: "nurse",
  });
  into.lab = await provision({
    employeeId: "LAB001",
    firstName: "Sunita",
    role: "lab",
  });
  into.pharmacist = await provision({
    employeeId: "PHA001",
    firstName: "Imran",
    role: "pharmacy",
  });
  into.reception = await provision({
    employeeId: "REC001",
    firstName: "Deepak",
    role: "receptionist",
  });
  into.store = await provision({
    employeeId: "INV001",
    firstName: "Kavya",
    role: "inventory",
  });
  into.billing = await provision({
    employeeId: "BIL001",
    firstName: "Priya",
    role: "billing",
  });

  const register = async (body) =>
    ok(await api("POST", "/patients", into.reception.accessToken, body), 201)
      .data;
  into.patient = await register({
    firstName: "Anita",
    lastName: "Case",
    gender: "female",
    dateOfBirth: "1970-01-01",
    mobile: "9876500001",
  });
  into.other = await register({
    firstName: "Mohan",
    lastName: "Das",
    gender: "male",
    dateOfBirth: "1966-03-02",
    mobile: "9876500002",
  });

  ok(
    await api(
      "POST",
      "/laboratory/tests/load-standard",
      into.admin.accessToken,
    ),
  );
  const cbc = ok(
    await api("GET", "/laboratory/tests?search=blood", into.doctor.accessToken),
  ).data.find((t) => t.code === "CBC");
  into.order = ok(
    await api("POST", "/laboratory/orders", into.doctor.accessToken, {
      patientId: into.patient.id,
      testIds: [cbc.id],
      clinicalIndication: "Suspected anaemia",
      urgency: "routine",
    }),
    201,
  ).data.orders[0];
  const collected = ok(
    await api(
      "POST",
      `/laboratory/orders/${into.order.id}/stage`,
      into.lab.accessToken,
      { to: "sample_collected" },
    ),
  ).data;
  into.sampleId = collected.sampleId;
}

before(async () => {
  h = await startHarness();
  await seedHospital(cgh, {
    name: "City General Hospital",
    code: "CGH",
    adminEmail: "admin@cgh.test",
  });
  await seedHospital(ogh, {
    name: "Other General Hospital",
    code: "OGH",
    adminEmail: "admin@ogh.test",
  });
});

after(async () => {
  await h?.stop();
});

test("the setup is the collision this suite exists for: two hospitals, one sample number", () => {
  assert.equal(cgh.sampleId, ogh.sampleId);
  assert.match(cgh.sampleId, /^SMP-\d+$/);
});

test("a bare hospital number finds the patient — what the 1D barcode on the band carries", async () => {
  const body = ok(await scan(cgh.patient.patientId, cgh.nurse.accessToken));
  assert.equal(body.data.kind, "patient");
  assert.equal(body.data.patient.id, cgh.patient.id);
  assert.equal(body.data.patient.fullName, "Anita Case");
  assert.equal(body.data.orderId, undefined);
  // The identity band, so allergy status travels with the scan.
  assert.equal(typeof body.data.patient.allergiesRecorded, "boolean");
});

test("the versioned payload finds the patient, whatever case the scanner sent", async () => {
  const body = ok(
    await scan(
      `hms1|p|${cgh.other.patientId.toLowerCase()}\r`,
      cgh.pharmacist.accessToken,
    ),
  );
  assert.equal(body.data.kind, "patient");
  assert.equal(body.data.patient.id, cgh.other.id);
});

test("a specimen payload finds this hospital's order, not the other hospital's with the same number", async () => {
  const mine = ok(await scan(`HMS1|S|${cgh.sampleId}`, cgh.lab.accessToken));
  assert.equal(mine.data.kind, "specimen");
  assert.equal(mine.data.orderId, cgh.order.id);
  assert.equal(mine.data.patient.id, cgh.patient.id);

  const theirs = ok(await scan(`HMS1|S|${ogh.sampleId}`, ogh.lab.accessToken));
  assert.equal(theirs.data.orderId, ogh.order.id);
  assert.equal(theirs.data.patient.id, ogh.patient.id);
});

test("a bare sample number resolves too — the 1D code on the tube", async () => {
  const body = ok(await scan(cgh.sampleId, cgh.lab.accessToken));
  assert.equal(body.data.kind, "specimen");
  assert.equal(body.data.orderId, cgh.order.id);
});

test("someone who cannot open a lab order is sent to the patient, not given the order", async () => {
  const body = ok(
    await scan(`HMS1|S|${cgh.sampleId}`, cgh.reception.accessToken),
  );
  assert.equal(body.data.kind, "specimen");
  assert.equal(body.data.patient.id, cgh.patient.id);
  assert.equal(body.data.orderId, undefined);
});

test("another hospital's wristband is not found — the same answer as a band that exists nowhere", async () => {
  const foreign = await scan(ogh.patient.patientId, cgh.nurse.accessToken);
  assert.equal(foreign.status, 404);
  assert.equal(foreign.body.error.code, "SCAN_NOT_FOUND");

  const foreignPayload = await scan(
    `HMS1|P|${ogh.patient.patientId}`,
    cgh.nurse.accessToken,
  );
  assert.equal(foreignPayload.status, 404);

  const nowhere = await scan("CGH-P999999", cgh.nurse.accessToken);
  assert.equal(nowhere.status, 404);
  assert.equal(nowhere.body.error.code, "SCAN_NOT_FOUND");
  assert.equal(nowhere.body.error.message, foreign.body.error.message);
});

test("a patient code sent as a specimen payload does not find the patient", async () => {
  const res = await scan(
    `HMS1|S|${cgh.patient.patientId}`,
    cgh.nurse.accessToken,
  );
  assert.equal(res.status, 404);
});

test("anything that is not a code this system prints is refused as malformed", async () => {
  for (const bad of [
    "HMS1|X|CGH-P000001",
    "HMS2|P|CGH-P000001",
    "HMS1|P",
    "<script>alert(1)</script>",
    "a b c",
  ]) {
    const res = await scan(bad, cgh.nurse.accessToken);
    assert.equal(res.status, 400, bad);
    assert.equal(res.body.error.code, "SCAN_MALFORMED", bad);
  }
  const tooLong = await scan("X".repeat(200), cgh.nurse.accessToken);
  assert.equal(tooLong.status, 400);
});

test("a role with no patient contact cannot scan", async () => {
  const res = await scan(cgh.patient.patientId, cgh.store.accessToken);
  assert.equal(res.status, 403);
});

// both can find a patient by name; neither gets the band, which carries the
// allergy strip section 20 keeps off billing and administration.
test("billing and administration cannot scan a wristband", async () => {
  for (const user of [cgh.billing, cgh.admin]) {
    const res = await scan(cgh.patient.patientId, user.accessToken);
    assert.equal(res.status, 403);
  }
  const desk = await scan(cgh.patient.patientId, cgh.reception.accessToken);
  assert.equal(desk.status, 200);
});

test("scans are audited, and so is a miss", async () => {
  const { AuditLogModel } =
    await import("../../src/modules/audit/audit.model.js");
  await eventually(() =>
    AuditLogModel.findOne({
      hospitalId: cgh.hospitalId,
      action: "patient.scan",
      patientId: cgh.patient.id,
      outcome: "success",
    }),
  );
  const miss = await eventually(() =>
    AuditLogModel.findOne({
      hospitalId: cgh.hospitalId,
      action: "patient.scan",
      outcome: "failure",
    }),
  );
  assert.equal(miss.patientId, null);
});

test("a rejected tube's old label no longer scans to the order", async () => {
  const oldSample = cgh.sampleId;
  ok(
    await api(
      "POST",
      `/laboratory/orders/${cgh.order.id}/reject-sample`,
      cgh.lab.accessToken,
      {
        reason: "Haemolysed sample",
      },
    ),
  );
  const res = await scan(`HMS1|S|${oldSample}`, cgh.lab.accessToken);
  assert.equal(res.status, 404);
});
