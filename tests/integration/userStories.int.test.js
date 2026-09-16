import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { startHarness, ok, eventually } from "./harness.js";

/**
 * Phase 11 gate: gaps against "User Story Hospital Management" v1.0.
 * US-01 employee-ID sign-in and idle timeout, US-04 role permissions, US-05 dashboard counts,
 * US-17 admission recommendations, US-23 ward nurses, US-39 doctor activity, US-41 Excel/PDF.
 */
let h;
let admin;
let doctor;
let doctor2;
let nurse;
let nurseWard;
let reception;
let billing;
let medDept;
let orthoDept;
let wardA;
let bedsA;
let bedsB;
let today;
let hospitalId;
let AuditLogModel;
const patients = {};
const recommendations = {};
const admissions = {};

const api = (method, path, token, body) =>
  h.api(method, `/api/v1${path}`, { token, body });
const code = (res) => res.body?.error?.code;

async function login(identifier, password, deviceId, extra = {}) {
  return await h.api("POST", "/api/v1/auth/login", {
    body: { identifier, password, deviceId, deviceName: "Test", ...extra },
  });
}

async function download(path, token) {
  const res = await fetch(`${h.baseUrl}/api/v1${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return {
    status: res.status,
    type: res.headers.get("content-type"),
    disposition: res.headers.get("content-disposition") || "",
    body: Buffer.from(await res.arrayBuffer()),
  };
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
  // The old body shape, `email`, still signs in — an app build from before
  // `identifier` existed must keep working.
  const first = ok(
    await h.api("POST", "/api/v1/auth/login", {
      body: {
        email,
        password: created.data.temporaryPassword,
        deviceId: device,
      },
    }),
  );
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

async function recommend(patientId, reason, token = doctor.accessToken) {
  const id = ok(
    await api("POST", "/consultations", token, { patientId, type: "opd" }),
    201,
  ).data.id;
  ok(
    await api("PATCH", `/consultations/${id}`, token, {
      chiefComplaint: "Breathless on exertion",
      diagnoses: [
        { description: "Heart failure", type: "provisional", isPrimary: true },
      ],
      admissionRecommended: true,
      admissionReason: reason,
    }),
  );
  ok(await api("POST", `/consultations/${id}/sign`, token));
  return id;
}

const openRequests = async (token = doctor2.accessToken) =>
  ok(await api("GET", "/admissions/requests", token)).data;

before(async () => {
  h = await startHarness();
  const { HospitalModel } =
    await import("../../src/modules/hospital/hospital.model.js");
  const { UserModel, hashPassword } =
    await import("../../src/modules/user/user.model.js");
  const { defaultPermissionsFor, ROLES } =
    await import("../../src/config/roles.js");
  const { todayIn } = await import("../../src/utils/hospitalTime.js");
  ({ AuditLogModel } = await import("../../src/modules/audit/audit.model.js"));

  const hospital = await HospitalModel.create({
    name: "City General Hospital",
    code: "CGH",
    approvalStatus: "approved",
    approvedAt: new Date(),
    isActive: true,
    timezone: "Asia/Kolkata",
  });
  hospitalId = String(hospital._id);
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
  today = todayIn("Asia/Kolkata");

  medDept = ok(
    await api("POST", "/departments", admin.accessToken, {
      name: "General Medicine",
      code: "MED",
    }),
    201,
  ).data.id;
  orthoDept = ok(
    await api("POST", "/departments", admin.accessToken, {
      name: "Orthopaedics",
      code: "ORT",
    }),
    201,
  ).data.id;

  doctor = await provision({
    employeeId: "DOC001",
    firstName: "Rajesh",
    email: "rajesh@cgh.test",
    role: "doctor",
    departmentId: medDept,
  });
  doctor2 = await provision({
    employeeId: "DOC002",
    firstName: "Farah",
    email: "farah@cgh.test",
    role: "doctor",
    departmentId: orthoDept,
  });
  nurse = await provision({
    employeeId: "NUR001",
    firstName: "Lakshmi",
    email: "lakshmi@cgh.test",
    role: "nurse",
  });
  nurseWard = await provision({
    employeeId: "NUR002",
    firstName: "Shanti",
    email: "shanti@cgh.test",
    role: "nurse",
  });
  reception = await provision({
    employeeId: "REC001",
    firstName: "Deepak",
    email: "deepak@cgh.test",
    role: "receptionist",
  });
  billing = await provision({
    employeeId: "BIL001",
    firstName: "Priya",
    email: "priya@cgh.test",
    role: "billing",
  });

  const ward = async (name, codeName, departmentId, prefix) => {
    const id = ok(
      await api("POST", "/beds/wards", admin.accessToken, {
        name,
        code: codeName,
        type: "general",
        departmentId,
      }),
      201,
    ).data.id;
    const roomId = ok(
      await api("POST", "/beds/rooms", admin.accessToken, {
        wardId: id,
        number: `${prefix}1`,
        type: "general",
      }),
      201,
    ).data.id;
    ok(
      await api("POST", "/beds/bulk", admin.accessToken, {
        roomId,
        prefix,
        from: 1,
        to: 3,
      }),
      201,
    );
    const beds = ok(
      await api("GET", `/beds?wardId=${id}&limit=10`, admin.accessToken),
    ).data.map((b) => b.id);
    return { id, beds };
  };
  ({ id: wardA, beds: bedsA } = await ward(
    "Medical Ward A",
    "MWA",
    medDept,
    "A",
  ));
  ({ beds: bedsB } = await ward("Ortho Ward", "ORW", orthoDept, "B"));

  const register = async (firstName, mobile, gender = "female") =>
    ok(
      await api("POST", "/patients", reception.accessToken, {
        firstName,
        lastName: "Case",
        gender,
        dateOfBirth: "1970-01-01",
        mobile,
      }),
      201,
    ).data.id;
  patients.anita = await register("Anita", "9876500011");
  patients.bhavna = await register("Bhavna", "9876500012");
  patients.chitra = await register("Chitra", "9876500013");
  patients.dev = await register("Dev", "9876500014", "male");
  patients.esha = await register("Esha", "9876500015");
});

after(async () => {
  await h?.stop();
});

// ---- US-01: sign in with an employee ID ----
test("US-01: an employee ID signs in, whatever its case", async () => {
  const res = ok(
    await login("doc001", "RajeshPassword123", "doc001-device-01"),
  ).data;
  assert.equal(res.user.email, "rajesh@cgh.test");
  assert.equal(res.hospital.sessionIdleMinutes, 30);
  // Signing in again on the same device replaces that device's session, so
  // the token from before it is finished — carry on with the new one.
  doctor = {
    ...doctor,
    accessToken: res.accessToken,
    refreshToken: res.refreshToken,
  };
});

test("US-01: an unknown employee ID and a wrong password are refused alike", async () => {
  for (const [identifier, password] of [
    ["NOPE999", "RajeshPassword123"],
    ["DOC001", "not-the-password"],
  ]) {
    const res = await login(identifier, password, "doc001-device-01");
    assert.equal(res.status, 401);
    assert.equal(code(res), "INVALID_CREDENTIALS");
  }
  const empty = await h.api("POST", "/api/v1/auth/login", {
    body: { password: "x", deviceId: "doc001-device-01" },
  });
  assert.equal(empty.status, 400);
});

test("US-01: an employee ID used at two hospitals asks which one — only once the password is right", async () => {
  const { HospitalModel } =
    await import("../../src/modules/hospital/hospital.model.js");
  const { UserModel, hashPassword } =
    await import("../../src/modules/user/user.model.js");
  const { defaultPermissionsFor } = await import("../../src/config/roles.js");
  const other = await HospitalModel.create({
    name: "Lakeside Hospital",
    code: "LKH",
    approvalStatus: "approved",
    approvedAt: new Date(),
    isActive: true,
  });
  await UserModel.create({
    hospitalId: other._id,
    employeeId: "doc001",
    firstName: "Rajesh",
    lastName: "Locum",
    email: "rajesh@lakeside.test",
    passwordHash: await hashPassword("RajeshPassword123"),
    role: "doctor",
    permissions: defaultPermissionsFor("doctor"),
    isActive: true,
    mustChangePassword: false,
  });

  const wrong = await h.api("POST", "/api/v1/auth/hospitals", {
    body: { identifier: "DOC001", password: "not-the-password" },
  });
  assert.equal(wrong.status, 401);
  assert.ok(!JSON.stringify(wrong.body).includes("Lakeside"));

  const ask = await login("DOC001", "RajeshPassword123", "doc001-device-01");
  assert.equal(ask.status, 409);
  assert.equal(code(ask), "HOSPITAL_SELECTION_REQUIRED");
  const choices = ok(
    await h.api("POST", "/api/v1/auth/hospitals", {
      body: { identifier: "DOC001", password: "RajeshPassword123" },
    }),
  ).data.hospitals;
  assert.deepEqual(choices.map((c) => c.hospitalName).sort(), [
    "City General Hospital",
    "Lakeside Hospital",
  ]);

  const chosen = ok(
    await login("DOC001", "RajeshPassword123", "doc001-device-01", {
      hospitalId,
    }),
  ).data;
  assert.equal(chosen.user.id, doctor.id);
  doctor = {
    ...doctor,
    accessToken: chosen.accessToken,
    refreshToken: chosen.refreshToken,
  };
});

// ---- US-01: session timeout ----
test("US-01: the idle timeout is a hospital setting between 5 minutes and 8 hours", async () => {
  assert.equal(
    (
      await api("PATCH", "/hospital", admin.accessToken, {
        sessionIdleMinutes: 3,
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await api("PATCH", "/hospital", admin.accessToken, {
        sessionIdleMinutes: 600,
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await api("PATCH", "/hospital", reception.accessToken, {
        sessionIdleMinutes: 20,
      })
    ).status,
    403,
  );
  assert.equal(
    ok(
      await api("PATCH", "/hospital", admin.accessToken, {
        sessionIdleMinutes: 20,
      }),
    ).data.sessionIdleMinutes,
    20,
  );
  assert.equal(
    ok(await api("GET", "/auth/me", reception.accessToken)).data.hospital
      .sessionIdleMinutes,
    20,
  );
});

test("US-01: a session left unused past the timeout cannot be refreshed, is ended, and the sign-out is audited", async () => {
  const { SessionModel } =
    await import("../../src/modules/auth/session.model.js");
  const device = "nur002-idle-device";
  const signedIn = ok(
    await login("shanti@cgh.test", "ShantiPassword123", device),
  ).data;
  const age = (minutes) =>
    SessionModel.updateOne(
      { userId: nurseWard.id, deviceId: device },
      { lastUsedAt: new Date(Date.now() - minutes * 60_000) },
    );

  // Twenty minutes configured; a session used ten minutes ago refreshes.
  await age(10);
  const rotated = ok(
    await api("POST", "/auth/refresh", null, {
      refreshToken: signedIn.refreshToken,
    }),
  ).data;

  // Past twenty minutes and the five-minute grace, it does not.
  await age(26);
  const idle = await api("POST", "/auth/refresh", null, {
    refreshToken: rotated.refreshToken,
  });
  assert.equal(idle.status, 401);
  assert.equal(code(idle), "SESSION_IDLE");
  assert.equal(idle.body.error.details.minutes, 20);

  // Ended, not merely refused: the access token from that session is dead too.
  const access = await api("GET", "/auth/me", rotated.accessToken);
  assert.equal(access.status, 401);
  assert.equal(code(access), "SESSION_REVOKED");

  await eventually(() =>
    AuditLogModel.exists({ hospitalId, action: "auth.session.idle" }),
  );
});

// ---- US-04: permissions at role level ----
const roleSet = async (role) =>
  ok(await api("GET", "/roles", admin.accessToken)).data.find(
    (r) => r.role === role,
  );

test("US-04: every role is listed with its set, its staff and what may be added; the administrator's is fixed", async () => {
  const roles = ok(await api("GET", "/roles", admin.accessToken)).data;
  assert.equal(roles.length, 8);
  const rec = roles.find((r) => r.role === "receptionist");
  assert.equal(rec.customised, false);
  assert.equal(rec.staff.active, 1);
  assert.ok(rec.permissions.includes("patients.manage"));
  assert.ok(
    !rec.grantable.includes("record.view"),
    "reception can never be given the record",
  );
  assert.ok(
    roles.find((r) => r.role === "doctor").grantable.includes("record.view"),
    "the doctor's own standard set stays grantable",
  );
  assert.equal(roles.find((r) => r.role === "admin").editable, false);

  const fixed = await api("PUT", "/roles/admin", admin.accessToken, {
    permissions: ["dashboard.view"],
  });
  assert.equal(fixed.status, 409);
  assert.equal(code(fixed), "ROLE_NOT_EDITABLE");
  assert.equal(
    code(await api("POST", "/roles/admin/reset", admin.accessToken, {})),
    "ROLE_NOT_EDITABLE",
  );
  assert.equal((await api("GET", "/roles", reception.accessToken)).status, 403);
});

test("US-04: a role cannot gain clinical access it never had, administrator-only access, or lose the dashboard", async () => {
  const base = (await roleSet("receptionist")).permissions;
  const attempt = (permissions) =>
    api("PUT", "/roles/receptionist", admin.accessToken, { permissions });

  let res = await attempt([...base, "record.view"]);
  assert.equal(res.status, 403);
  assert.equal(code(res), "PERMISSION_ESCALATION");
  res = await attempt([...base, "users.manage"]);
  assert.equal(code(res), "PERMISSION_NOT_ASSIGNABLE");
  res = await attempt(base.filter((p) => p !== "dashboard.view"));
  assert.equal(code(res), "DASHBOARD_REQUIRED");
  res = await attempt([...base, "not.a.permission"]);
  assert.equal(code(res), "PERMISSION_UNKNOWN");
  assert.equal((await roleSet("receptionist")).customised, false);
});

test("US-04: a saved role set is what new staff start with; existing staff keep theirs unless it is applied", async () => {
  const without = (await roleSet("nurse")).permissions.filter(
    (p) => p !== "handover.manage",
  );
  const saved = ok(
    await api("PUT", "/roles/nurse", admin.accessToken, {
      permissions: without,
    }),
  ).data;
  assert.deepEqual(saved.removed, ["handover.manage"]);
  assert.equal(saved.staffUpdated, 0);
  assert.equal((await roleSet("nurse")).customised, true);

  assert.ok(
    ok(
      await api("GET", `/users/${nurse.id}`, admin.accessToken),
    ).data.permissions.includes("handover.manage"),
  );

  const created = ok(
    await api("POST", "/users", admin.accessToken, {
      employeeId: "NUR009",
      firstName: "Nila",
      lastName: "Test",
      email: "nila@cgh.test",
      role: "nurse",
    }),
    201,
  ).data.user;
  assert.ok(!created.permissions.includes("handover.manage"));

  // A role change re-seeds from the hospital's set as well.
  ok(
    await api("PATCH", `/users/${created.id}`, admin.accessToken, {
      role: "receptionist",
    }),
  );
  const back = ok(
    await api("PATCH", `/users/${created.id}`, admin.accessToken, {
      role: "nurse",
    }),
  ).data;
  assert.ok(!back.permissions.includes("handover.manage"));

  const reset = ok(
    await api("POST", "/roles/nurse/reset", admin.accessToken, {}),
  ).data;
  assert.deepEqual(reset.added, ["handover.manage"]);
  assert.equal((await roleSet("nurse")).customised, false);
});

test("US-04: applied to existing staff, the change takes effect on their next request and personal extras survive", async () => {
  // A personal extra, seeded directly: the escalation guard stops an admin saving billing's
  // whole set, which includes permissions admins do not hold.
  const { UserModel } = await import("../../src/modules/user/user.model.js");
  await UserModel.updateOne(
    { _id: billing.id },
    { $addToSet: { permissions: "inventory.view" } },
  );
  assert.equal(
    (await api("GET", "/beds/board", billing.accessToken)).status,
    403,
  );

  const set = (await roleSet("billing")).permissions;
  const saved = ok(
    await api("PUT", "/roles/billing", admin.accessToken, {
      permissions: [...set, "beds.view"],
      applyToStaff: true,
    }),
  ).data;
  assert.deepEqual(saved.added, ["beds.view"]);
  assert.equal(saved.staffUpdated, 1);

  const updated = ok(
    await api("GET", `/users/${billing.id}`, admin.accessToken),
  ).data.permissions;
  assert.ok(updated.includes("beds.view"));
  assert.ok(updated.includes("inventory.view"), "the individual extra is kept");
  assert.equal(
    (await api("GET", "/beds/board", billing.accessToken)).status,
    200,
    "no new sign-in needed",
  );

  await eventually(() =>
    AuditLogModel.exists({
      hospitalId,
      action: "role.permissions.update",
      description:
        /Billing Staff role: added beds\.view \(applied to 1 existing staff\)/,
    }),
  );

  ok(
    await api("POST", "/roles/billing/reset", admin.accessToken, {
      applyToStaff: true,
    }),
  );
  assert.equal(
    (await api("GET", "/beds/board", billing.accessToken)).status,
    403,
  );
  assert.ok(
    ok(
      await api("GET", `/users/${billing.id}`, admin.accessToken),
    ).data.permissions.includes("inventory.view"),
  );
});

test("US-04: an administrator holding no clinical permission can withdraw one from the doctor role and restore it", async () => {
  const set = (await roleSet("doctor")).permissions;
  ok(
    await api("PUT", "/roles/doctor", admin.accessToken, {
      permissions: set.filter((p) => p !== "lab_request.create"),
    }),
  );
  ok(
    await api("PUT", "/roles/doctor", admin.accessToken, { permissions: set }),
  );
  assert.equal((await roleSet("doctor")).customised, false);
  assert.ok(
    ok(
      await api("GET", `/users/${doctor.id}`, admin.accessToken),
    ).data.permissions.includes("lab_request.create"),
  );
});

// ---- US-23: a nurse's ward ----
test("US-23: only nurses are allocated to wards, and only to this hospital's", async () => {
  const notNurse = await api(
    "PATCH",
    `/users/${reception.id}`,
    admin.accessToken,
    { wardIds: [wardA] },
  );
  assert.equal(notNurse.status, 400);
  assert.equal(code(notNurse), "WARD_ALLOCATION_NURSES_ONLY");
  assert.equal(
    (
      await api("PATCH", `/users/${nurseWard.id}`, admin.accessToken, {
        wardIds: ["5f00000000000000000000aa"],
      })
    ).status,
    404,
  );
  assert.deepEqual(
    ok(
      await api("PATCH", `/users/${nurseWard.id}`, admin.accessToken, {
        wardIds: [wardA],
      }),
    ).data.wardIds,
    [wardA],
  );
});

test("US-23: a nurse sees everyone on their ward as well as the patients named to them, and the care relationship follows", async () => {
  admissions.anita = ok(
    await api("POST", "/admissions", doctor.accessToken, {
      patientId: patients.anita,
      bedId: bedsA[0],
      reason: "Pneumonia",
    }),
    201,
  ).data.id;
  admissions.bhavna = ok(
    await api("POST", "/admissions", doctor.accessToken, {
      patientId: patients.bhavna,
      bedId: bedsB[0],
      reason: "Fractured neck of femur",
    }),
    201,
  ).data.id;
  ok(
    await api(
      "POST",
      `/admissions/${admissions.bhavna}/nurse`,
      doctor.accessToken,
      { nurseId: nurse.id },
    ),
  );

  const wardNurse = ok(
    await api("GET", "/admissions/my-patients", nurseWard.accessToken),
  ).data.map((r) => r.id);
  assert.deepEqual(wardNurse, [admissions.anita]);
  const named = ok(
    await api("GET", "/admissions/my-patients", nurse.accessToken),
  ).data.map((r) => r.id);
  assert.deepEqual(named, [admissions.bhavna]);
  assert.equal(
    ok(await api("GET", "/dashboard/summary", nurseWard.accessToken)).data.tiles
      .myPatients.count,
    1,
  );

  // A restricted record opens to the nurse on the patient's ward without breaking the glass.
  ok(
    await api(
      "POST",
      `/access/patients/${patients.anita}/restriction`,
      doctor.accessToken,
      { restricted: true, reason: "Staff member, asked for privacy" },
    ),
  );
  assert.equal(
    (await api("GET", `/records/${patients.anita}`, nurseWard.accessToken))
      .status,
    200,
  );
  const elsewhere = await api(
    "GET",
    `/records/${patients.anita}`,
    nurse.accessToken,
  );
  assert.equal(elsewhere.status, 403);
  assert.equal(code(elsewhere), "RECORD_RESTRICTED");

  // Moving off nursing takes the ward with it.
  const moved = ok(
    await api("PATCH", `/users/${nurseWard.id}`, admin.accessToken, {
      role: "receptionist",
    }),
  ).data;
  assert.deepEqual(moved.wardIds, []);
  ok(
    await api("PATCH", `/users/${nurseWard.id}`, admin.accessToken, {
      role: "nurse",
      wardIds: [wardA],
    }),
  );
});

// ---- US-17: recommendations to admit ----
test("US-17: a signed recommendation to admit waits at the admission desk with its reason; a draft does not", async () => {
  recommendations.chitra = await recommend(
    patients.chitra,
    "Needs IV diuretics and monitoring",
  );
  const draft = ok(
    await api("POST", "/consultations", doctor.accessToken, {
      patientId: patients.dev,
      type: "opd",
    }),
    201,
  ).data.id;
  ok(
    await api("PATCH", `/consultations/${draft}`, doctor.accessToken, {
      chiefComplaint: "Chest pain",
      admissionRecommended: true,
    }),
  );

  const rows = await openRequests();
  assert.equal(
    rows.some((r) => r.consultationId === draft),
    false,
  );
  const row = rows.find((r) => r.consultationId === recommendations.chitra);
  assert.equal(row.reason, "Needs IV diuretics and monitoring");
  assert.equal(row.diagnosis, "Heart failure");
  assert.equal(row.patient.fullName, "Chitra Case");
  assert.equal(row.doctor.fullName, "Rajesh Test");
  assert.equal(row.department.name, "General Medicine");
  assert.equal(row.restricted, false);

  assert.equal(
    (await api("GET", "/admissions/requests", nurse.accessToken)).status,
    403,
  );
  assert.equal(
    ok(await api("GET", "/dashboard/summary", doctor2.accessToken)).data.tiles
      .admissionRequests.pending,
    1,
  );
});

test("US-17: admitting from the recommendation clears it", async () => {
  admissions.chitra = ok(
    await api("POST", "/admissions", doctor2.accessToken, {
      patientId: patients.chitra,
      bedId: bedsA[1],
      reason: "Decompensated heart failure",
      consultationId: recommendations.chitra,
    }),
    201,
  ).data.id;
  assert.equal(
    (await openRequests()).some(
      (r) => r.consultationId === recommendations.chitra,
    ),
    false,
  );
  const again = await api(
    "POST",
    `/admissions/requests/${recommendations.chitra}/close`,
    doctor2.accessToken,
    { outcome: "duplicate", note: "Already admitted" },
  );
  assert.equal(code(again), "REQUEST_ALREADY_ADMITTED");
});

test("US-17: a recommendation the desk will not act on is closed with a reason, once, and audited", async () => {
  recommendations.dev = await recommend(patients.dev, "Observation overnight");
  const path = `/admissions/requests/${recommendations.dev}/close`;
  assert.equal(
    (
      await api("POST", path, doctor2.accessToken, {
        outcome: "patient_declined",
      })
    ).status,
    400,
  );
  ok(
    await api("POST", path, doctor2.accessToken, {
      outcome: "patient_declined",
      note: "Chose to go home against advice",
    }),
  );
  assert.equal(
    code(
      await api("POST", path, doctor2.accessToken, {
        outcome: "patient_declined",
        note: "Twice",
      }),
    ),
    "REQUEST_ALREADY_CLOSED",
  );
  assert.equal(
    (await openRequests()).some(
      (r) => r.consultationId === recommendations.dev,
    ),
    false,
  );
  assert.equal(
    (
      await api(
        "POST",
        "/admissions/requests/5f00000000000000000000aa/close",
        doctor2.accessToken,
        { outcome: "duplicate", note: "Nothing" },
      )
    ).status,
    404,
  );
  await eventually(() =>
    AuditLogModel.exists({
      hospitalId,
      action: "admission.request.close",
      description: /Patient declined admission: Chose to go home/,
    }),
  );
});

test("US-17: only the newest recommendation per patient is listed, and a restricted record lists no clinical reason", async () => {
  await recommend(patients.esha, "First reason");
  recommendations.esha = await recommend(patients.esha, "Second reason");
  let rows = (await openRequests()).filter(
    (r) => r.patient.id === patients.esha,
  );
  assert.deepEqual(
    rows.map((r) => r.consultationId),
    [recommendations.esha],
  );

  ok(
    await api(
      "POST",
      `/access/patients/${patients.esha}/restriction`,
      doctor.accessToken,
      { restricted: true, reason: "Public figure" },
    ),
  );
  rows = (await openRequests()).filter((r) => r.patient.id === patients.esha);
  assert.equal(rows[0].restricted, true);
  assert.equal(rows[0].reason, "");
  assert.equal(rows[0].diagnosis, "");
  assert.equal(
    rows[0].patient.fullName,
    "Esha Case",
    "the name is not restricted, so the desk can still find a bed",
  );
});

// ---- US-05: dashboard counts ----
test("US-05: reception sees total patients, today's appointments and the OPD queue, and nothing inpatient", async () => {
  ok(
    await api("POST", "/appointments/walk-in", reception.accessToken, {
      patientId: patients.dev,
      doctorId: doctor.id,
      reason: "Fever since morning",
    }),
    201,
  );
  const { tiles } = ok(
    await api("GET", "/dashboard/summary", reception.accessToken),
  ).data;
  assert.deepEqual(tiles.patients, { total: 5, registeredToday: 5 });
  assert.equal(tiles.appointments.mine, false);
  assert.equal(tiles.appointments.date, today);
  assert.equal(tiles.appointments.total, 1);
  assert.equal(tiles.appointments.waiting, 1);
  assert.equal(tiles.inpatients, undefined);
  assert.equal(tiles.admissionRequests, undefined);
});

test("US-05: a doctor's appointments are their own day; admissions and waiting recommendations are counted", async () => {
  const mine = ok(await api("GET", "/dashboard/summary", doctor.accessToken))
    .data.tiles;
  assert.equal(mine.appointments.mine, true);
  assert.equal(mine.appointments.total, 1);
  assert.deepEqual(mine.inpatients, {
    admitted: 3,
    admittedToday: 3,
    dischargedToday: 0,
  });
  assert.equal(mine.admissionRequests.pending, 1);

  const other = ok(await api("GET", "/dashboard/summary", doctor2.accessToken))
    .data.tiles;
  assert.equal(other.appointments.total, 0);
});

test("US-05: administration sees the counts and never a patient", async () => {
  const body = ok(
    await api("GET", "/dashboard/summary", admin.accessToken),
  ).data;
  assert.equal(body.tiles.patients.total, 5);
  assert.equal(body.tiles.appointments.total, 1);
  assert.equal(body.tiles.inpatients.admitted, 3);
  assert.equal(body.tiles.admissionRequests, undefined);
  for (const name of ["Anita", "Bhavna", "Chitra", "Dev", "Esha"])
    assert.ok(!JSON.stringify(body).includes(name));
});

// ---- US-39 / US-41: doctor activity, Excel and PDF ----
test("US-39: doctor activity counts each doctor's work, lists an idle doctor, filters by department and names no patient", async () => {
  const report = ok(
    await api(
      "GET",
      `/reports/doctor_activity?from=${today}&to=${today}`,
      admin.accessToken,
    ),
  ).data;
  assert.equal(report.title, "Doctor activity");
  const rajesh = report.table.rows.find((r) => r.doctor === "Rajesh Test");
  assert.equal(rajesh.department, "General Medicine");
  assert.equal(rajesh.consultations, 4);
  assert.equal(rajesh.admissions, 2);
  assert.equal(rajesh.appointments, 1);
  const farah = report.table.rows.find((r) => r.doctor === "Farah Test");
  assert.equal(farah.admissions, 1);
  assert.equal(farah.consultations, 0);
  assert.equal(
    report.summary.find((s) => s.label === "Consultations signed").value,
    4,
  );
  assert.equal(report.series.at(-1).count, 4);
  for (const name of ["Anita", "Bhavna", "Chitra", "Dev", "Esha"])
    assert.ok(!JSON.stringify(report).includes(name));

  const ortho = ok(
    await api(
      "GET",
      `/reports/doctor_activity?from=${today}&to=${today}&departmentId=${orthoDept}`,
      admin.accessToken,
    ),
  ).data;
  assert.deepEqual(
    ortho.table.rows.map((r) => r.doctor),
    ["Farah Test"],
  );

  assert.equal(
    code(await api("GET", "/reports/doctor_activity", billing.accessToken)),
    "REPORT_NOT_ALLOWED",
  );
});

test("US-41: a report downloads as an Excel workbook and as a PDF, each audited as an export", async () => {
  const xlsx = await download(
    `/reports/doctor_activity?from=${today}&to=${today}&departmentId=${medDept}&format=xlsx`,
    admin.accessToken,
  );
  assert.equal(xlsx.status, 200);
  assert.match(xlsx.type, /spreadsheetml/);
  assert.match(
    xlsx.disposition,
    new RegExp(`doctor_activity_${today}_${today}\\.xlsx`),
  );
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(xlsx.body);
  const summary = workbook
    .getWorksheet("Summary")
    .getSheetValues()
    .flat()
    .filter(Boolean)
    .join("\n");
  assert.match(summary, /Doctor activity/);
  assert.match(summary, /City General Hospital/);
  assert.match(summary, /Department: General Medicine/);
  assert.match(summary, /Generated .* by Asha Menon/);
  assert.equal(
    workbook.getWorksheet("Table").getRow(2).getCell(1).value,
    "Rajesh Test",
  );

  const pdf = await download(
    `/reports/opd?from=${today}&to=${today}&format=pdf`,
    admin.accessToken,
  );
  assert.equal(pdf.status, 200);
  assert.equal(pdf.type, "application/pdf");
  assert.equal(pdf.body.subarray(0, 5).toString("latin1"), "%PDF-");
  assert.match(pdf.disposition, /opd_.*\.pdf/);

  await eventually(
    async () =>
      (await AuditLogModel.exists({
        hospitalId,
        action: "report.export",
        description: /Doctor activity.*\(Excel export\)/,
      })) &&
      (await AuditLogModel.exists({
        hospitalId,
        action: "report.export",
        description: /OPD activity.*\(PDF export\)/,
      })),
  );

  assert.equal(
    (await api("GET", "/reports/opd?format=docx", admin.accessToken)).status,
    400,
  );
  // Billing staff export their own report, and still no one else's.
  assert.equal(
    (await download(`/reports/billing?format=pdf`, billing.accessToken)).status,
    200,
  );
  assert.equal(
    (await download(`/reports/opd?format=xlsx`, billing.accessToken)).status,
    403,
  );
});
