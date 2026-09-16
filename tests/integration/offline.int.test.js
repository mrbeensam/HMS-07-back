import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { startHarness, ok } from "./harness.js";

/**
 * Phase 9 gate, server side — writes charted on a device with no connection: a
 * replayed operation is one record, a set is filed at the time it was taken, a
 * late escalation is still raised, and an operation id is private to its user.
 */
let h;
let admin;
let doctor;
let nurse;
let otherNurse;
let reception;
let admissionId;
let AdmissionModel;

const api = (method, path, token, body) =>
  h.api(method, `/api/v1${path}`, { token, body });
const minutesAgo = (m) => new Date(Date.now() - m * 60000).toISOString();
let opSeq = 0;
const opId = () => `op-${Date.now()}-${++opSeq}-abcdef`;

// NEWS2 0, 5 (medium) and 10 (high) — see news2.js.
const CALM = {
  respiratoryRate: 16,
  spo2: 97,
  onOxygen: false,
  systolic: 120,
  pulse: 75,
  consciousness: "alert",
  temperatureC: 37,
};
const MEDIUM = {
  respiratoryRate: 22,
  spo2: 95,
  onOxygen: false,
  systolic: 105,
  pulse: 95,
  consciousness: "alert",
  temperatureC: 37,
};
const HIGH = {
  respiratoryRate: 26,
  spo2: 91,
  onOxygen: false,
  systolic: 95,
  pulse: 120,
  consciousness: "alert",
  temperatureC: 37,
};

async function login(email, password, deviceId) {
  return await h.api("POST", "/api/v1/auth/login", {
    body: { email, password, deviceId, deviceName: "Test" },
  });
}

async function provision({ employeeId, firstName, email, role, departmentId }) {
  const created = ok(
    await api("POST", "/users", admin.accessToken, {
      employeeId,
      firstName,
      lastName: "Test",
      email,
      role,
      departmentId,
    }),
    201,
  );
  const device = `${employeeId.toLowerCase()}-device-01`;
  const first = ok(await login(email, created.data.temporaryPassword, device));
  ok(
    await h.api("POST", "/api/v1/auth/change-password", {
      token: first.data.accessToken,
      body: {
        currentPassword: created.data.temporaryPassword,
        newPassword: `${firstName}Password123`,
        deviceId: device,
      },
    }),
  );
  return {
    ...ok(await login(email, `${firstName}Password123`, device)).data,
    id: created.data.user.id,
  };
}

const observations = async () =>
  ok(
    await api(
      "GET",
      `/nursing/observations?admissionId=${admissionId}&limit=100`,
      nurse.accessToken,
    ),
  ).data;

before(async () => {
  h = await startHarness();
  const { HospitalModel } =
    await import("../../src/modules/hospital/hospital.model.js");
  const { UserModel, hashPassword } =
    await import("../../src/modules/user/user.model.js");
  const { BedModel } = await import("../../src/modules/ward/ward.model.js");
  ({ AdmissionModel } =
    await import("../../src/modules/admission/admission.model.js"));
  const { defaultPermissionsFor, ROLES } =
    await import("../../src/config/roles.js");

  const hospital = await HospitalModel.create({
    name: "City General Hospital",
    code: "CGH",
    approvalStatus: "approved",
    approvedAt: new Date(),
    isActive: true,
    timezone: "Asia/Kolkata",
    address: {
      line1: "12 MG Road",
      city: "Bengaluru",
      state: "Karnataka",
      pincode: "560001",
    },
  });
  await UserModel.create({
    hospitalId: hospital._id,
    employeeId: "ADM001",
    firstName: "Asha",
    lastName: "Menon",
    email: "admin@cgh.test",
    passwordHash: await hashPassword("AdminPassword123"),
    role: ROLES.ADMIN,
    permissions: defaultPermissionsFor(ROLES.ADMIN),
    isActive: true,
    mustChangePassword: false,
  });
  admin = ok(
    await login("admin@cgh.test", "AdminPassword123", "admin-device-1"),
  ).data;

  const deptId = ok(
    await api("POST", "/departments", admin.accessToken, {
      name: "General Medicine",
      code: "MED",
    }),
    201,
  ).data.id;
  doctor = await provision({
    employeeId: "DOC001",
    firstName: "Rajesh",
    email: "rajesh@cgh.test",
    role: "doctor",
    departmentId: deptId,
  });
  nurse = await provision({
    employeeId: "NUR001",
    firstName: "Lakshmi",
    email: "lakshmi@cgh.test",
    role: "nurse",
  });
  otherNurse = await provision({
    employeeId: "NUR002",
    firstName: "Meera",
    email: "meera@cgh.test",
    role: "nurse",
  });
  reception = await provision({
    employeeId: "REC001",
    firstName: "Deepak",
    email: "deepak@cgh.test",
    role: "receptionist",
  });

  const wardId = ok(
    await api("POST", "/beds/wards", admin.accessToken, {
      name: "Medical Ward A",
      code: "MWA",
      type: "general",
      departmentId: deptId,
    }),
    201,
  ).data.id;
  const roomId = ok(
    await api("POST", "/beds/rooms", admin.accessToken, {
      wardId,
      number: "101",
      type: "general",
    }),
    201,
  ).data.id;
  ok(
    await api("POST", "/beds/bulk", admin.accessToken, {
      roomId,
      prefix: "A",
      from: 1,
      to: 2,
    }),
    201,
  );
  const bed = await BedModel.findOne({ wardId });

  const patientId = ok(
    await api("POST", "/patients", reception.accessToken, {
      firstName: "Sanjay",
      lastName: "Case",
      gender: "male",
      dateOfBirth: "1960-01-01",
      mobile: "9876543210",
    }),
    201,
  ).data.id;
  admissionId = ok(
    await api("POST", "/admissions", doctor.accessToken, {
      patientId,
      bedId: String(bed._id),
      reason: "Community acquired pneumonia, IV antibiotics",
    }),
    201,
  ).data.id;
  // admitted three hours ago, so readings charted during an earlier outage
  // still fall after the admission.
  await AdmissionModel.updateOne(
    { _id: admissionId },
    { $set: { admittedAt: new Date(Date.now() - 3 * 3600 * 1000) } },
  );
});

after(async () => {
  await h?.stop();
});

test("a replayed observation is one observation, answered from the stored record", async () => {
  const clientOpId = opId();
  const first = ok(
    await api("POST", "/nursing/observations", nurse.accessToken, {
      admissionId,
      ...CALM,
      clientOpId,
      takenAt: minutesAgo(120),
    }),
    201,
  ).data;
  const again = ok(
    await api("POST", "/nursing/observations", nurse.accessToken, {
      admissionId,
      ...CALM,
      clientOpId,
      takenAt: minutesAgo(120),
    }),
  ).data;

  assert.equal(again.id, first.id);
  assert.equal(again.replayed, true);
  assert.equal(
    (await observations()).filter((o) => o.id === first.id).length,
    1,
  );
});

test("copies of one queued set racing each other still leave one observation", async () => {
  const clientOpId = opId();
  const before = (await observations()).length;
  const responses = await Promise.all(
    [0, 1, 2, 3].map(() =>
      api("POST", "/nursing/observations", nurse.accessToken, {
        admissionId,
        ...CALM,
        clientOpId,
        takenAt: minutesAgo(110),
      }),
    ),
  );
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 200, 200, 201]);
  assert.equal(new Set(responses.map((r) => r.body.data.id)).size, 1);
  assert.equal((await observations()).length, before + 1);
});

test("an offline set keeps the time it was taken and is marked as synced late", async () => {
  const takenAt = minutesAgo(40);
  const obs = ok(
    await api("POST", "/nursing/observations", nurse.accessToken, {
      admissionId,
      ...CALM,
      clientOpId: opId(),
      takenAt,
    }),
    201,
  ).data;
  assert.equal(new Date(obs.recordedAt).toISOString(), takenAt);
  assert.ok(
    obs.syncedLateMinutes >= 39 && obs.syncedLateMinutes <= 41,
    `late by ${obs.syncedLateMinutes}`,
  );

  const live = ok(
    await api("POST", "/nursing/observations", nurse.accessToken, {
      admissionId,
      ...CALM,
    }),
    201,
  ).data;
  assert.equal(live.syncedLateMinutes, 0);
});

test("a late set is compared with the set taken before it, not the one that arrived first", async () => {
  // 30 min ago: calm (0). 5 min ago: medium (5), charted online. then a set
  // taken 15 min ago (3) arrives late.
  ok(
    await api("POST", "/nursing/observations", nurse.accessToken, {
      admissionId,
      ...CALM,
      clientOpId: opId(),
      takenAt: minutesAgo(30),
    }),
    201,
  );
  ok(
    await api("POST", "/nursing/observations", nurse.accessToken, {
      admissionId,
      ...MEDIUM,
      clientOpId: opId(),
      takenAt: minutesAgo(5),
    }),
    201,
  );
  const late = ok(
    await api("POST", "/nursing/observations", nurse.accessToken, {
      admissionId,
      ...CALM,
      respiratoryRate: 22,
      pulse: 95,
      clientOpId: opId(),
      takenAt: minutesAgo(15),
    }),
    201,
  ).data;
  assert.equal(late.news2.total, 3);
  assert.equal(
    late.news2.delta,
    3,
    "compared with the calm set taken 30 min ago",
  );
});

test("a late set does not replace a newer score on the ward board", async () => {
  const newest = ok(
    await api("POST", "/nursing/observations", nurse.accessToken, {
      admissionId,
      ...CALM,
    }),
    201,
  ).data;
  ok(
    await api("POST", "/nursing/observations", nurse.accessToken, {
      admissionId,
      ...HIGH,
      clientOpId: opId(),
      takenAt: minutesAgo(20),
    }),
    201,
  );

  const admission = await AdmissionModel.findById(admissionId);
  assert.equal(admission.latestNews2Score, 0);
  assert.equal(
    admission.latestObservationAt.toISOString(),
    new Date(newest.recordedAt).toISOString(),
  );
});

test("a worrying set that arrives late is still escalated, and says it is late", async () => {
  const obs = ok(
    await api("POST", "/nursing/observations", nurse.accessToken, {
      admissionId,
      ...HIGH,
      clientOpId: opId(),
      takenAt: minutesAgo(25),
    }),
    201,
  ).data;
  assert.equal(obs.escalation.required, true);
  assert.match(
    obs.escalation.reason,
    /^Charted offline 2[456] min before it reached the server/,
  );

  const board = ok(
    await api("GET", "/nursing/escalations", nurse.accessToken),
  ).data;
  assert.ok(board.some((row) => row.id === obs.id));
});

test("an impossible charting time is refused, not filed at another time", async () => {
  const future = await api("POST", "/nursing/observations", nurse.accessToken, {
    admissionId,
    ...CALM,
    clientOpId: opId(),
    takenAt: new Date(Date.now() + 10 * 60000).toISOString(),
  });
  assert.equal(future.body.error?.code, "TAKEN_AT_IN_FUTURE");

  const stale = await api("POST", "/nursing/observations", nurse.accessToken, {
    admissionId,
    ...CALM,
    clientOpId: opId(),
    takenAt: minutesAgo(26 * 60),
  });
  assert.equal(stale.body.error?.code, "TAKEN_AT_TOO_OLD");

  const beforeAdmission = await api(
    "POST",
    "/nursing/observations",
    nurse.accessToken,
    { admissionId, ...CALM, clientOpId: opId(), takenAt: minutesAgo(4 * 60) },
  );
  assert.equal(beforeAdmission.body.error?.code, "TAKEN_AT_BEFORE_ADMISSION");

  const malformed = await api(
    "POST",
    "/nursing/observations",
    nurse.accessToken,
    { admissionId, ...CALM, clientOpId: "no spaces allowed!" },
  );
  assert.equal(malformed.status, 400);
});

test("another user's operation id is refused rather than answered with their entry", async () => {
  const clientOpId = opId();
  ok(
    await api("POST", "/nursing/observations", nurse.accessToken, {
      admissionId,
      ...CALM,
      clientOpId,
    }),
    201,
  );
  const res = await api(
    "POST",
    "/nursing/observations",
    otherNurse.accessToken,
    { admissionId, ...HIGH, clientOpId },
  );
  assert.equal(res.status, 409);
  assert.equal(res.body.error?.code, "CLIENT_OP_CONFLICT");
});

test("a replayed nursing note is one note, filed in the shift it was written", async () => {
  const clientOpId = opId();
  const takenAt = minutesAgo(50);
  const note = ok(
    await api("POST", "/nursing/notes", nurse.accessToken, {
      admissionId,
      note: "Patient settled, sleeping between observations",
      clientOpId,
      takenAt,
    }),
    201,
  ).data;
  const again = ok(
    await api("POST", "/nursing/notes", nurse.accessToken, {
      admissionId,
      note: "Patient settled, sleeping between observations",
      clientOpId,
      takenAt,
    }),
  ).data;

  assert.equal(again.id, note.id);
  assert.equal(again.replayed, true);
  assert.equal(new Date(note.recordedAt).toISOString(), takenAt);
  assert.ok(note.syncedLateMinutes >= 49);

  const notes = ok(
    await api(
      "GET",
      `/nursing/notes?admissionId=${admissionId}`,
      nurse.accessToken,
    ),
  ).data;
  assert.equal(notes.filter((n) => n.id === note.id).length, 1);
});
