import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { startHarness, ok, eventually } from "./harness.js";

/**
 * Phase 12 gate: what the owner testing guide found missing or wrong.
 * A seen patient keeps their slot, ICU access follows the ICU staff switch (IP-04),
 * and the formulary can be edited and retired.
 */
let h;
let admin;
let reception;
let pharmacist;
let icuDoctor;
let wardDoctor;
let medDept;
let tomorrow;
let AppointmentModel;
const patients = {};

const api = (method, path, token, body) =>
  h.api(method, `/api/v1${path}`, { token, body });
const code = (res) => res.body?.error?.code;

async function provision({ employeeId, firstName, role, extra = {} }) {
  const email = `${firstName.toLowerCase()}@cgh.test`;
  const created = ok(
    await api("POST", "/users", admin.accessToken, {
      employeeId,
      firstName,
      lastName: "Test",
      email,
      role,
      departmentId: ["doctor", "nurse"].includes(role) ? medDept : undefined,
      ...extra,
    }),
    201,
  );
  const device = `${employeeId.toLowerCase()}-device-01`;
  const first = ok(
    await h.api("POST", "/api/v1/auth/login", {
      body: {
        identifier: email,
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
  const live = ok(
    await h.api("POST", "/api/v1/auth/login", {
      body: {
        identifier: email,
        password: `${firstName}Password123`,
        deviceId: device,
      },
    }),
  );
  return { ...live.data, id: created.data.user.id, user: created.data.user };
}

before(async () => {
  h = await startHarness();
  const { HospitalModel } =
    await import("../../src/modules/hospital/hospital.model.js");
  const { UserModel, hashPassword } =
    await import("../../src/modules/user/user.model.js");
  const { defaultPermissionsFor, ROLES } =
    await import("../../src/config/roles.js");
  const { todayIn, addDays } = await import("../../src/utils/hospitalTime.js");
  ({ AppointmentModel } =
    await import("../../src/modules/appointment/appointment.model.js"));

  const hospital = await HospitalModel.create({
    name: "City General Hospital",
    code: "CGH",
    approvalStatus: "approved",
    approvedAt: new Date(),
    isActive: true,
    timezone: "Asia/Kolkata",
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
    await h.api("POST", "/api/v1/auth/login", {
      body: {
        identifier: "ADM001",
        password: "AdminPassword123",
        deviceId: "admin-device-01",
      },
    }),
  ).data;

  medDept = ok(
    await api("POST", "/departments", admin.accessToken, {
      name: "General Medicine",
      code: "MED",
    }),
    201,
  ).data.id;

  reception = await provision({
    employeeId: "REC001",
    firstName: "Deepak",
    role: "receptionist",
  });
  pharmacist = await provision({
    employeeId: "PHA001",
    firstName: "Imran",
    role: "pharmacy",
  });
  icuDoctor = await provision({
    employeeId: "DOC001",
    firstName: "Rajesh",
    role: "doctor",
    extra: { icuAuthorized: true },
  });
  wardDoctor = await provision({
    employeeId: "DOC002",
    firstName: "Priya",
    role: "doctor",
  });

  for (const [key, firstName, mobile] of [
    ["anita", "Anita", "9876500001"],
    ["bhavna", "Bhavna", "9876500002"],
    ["chitra", "Chitra", "9876500003"],
  ]) {
    patients[key] = ok(
      await api("POST", "/patients", reception.accessToken, {
        firstName,
        lastName: "Case",
        gender: "female",
        dateOfBirth: "1970-01-01",
        mobile,
      }),
      201,
    ).data.id;
  }

  // Tomorrow, so no slot is "already passed" whatever time the suite runs.
  tomorrow = addDays(todayIn("Asia/Kolkata"), 1);
  const dayOfWeek = new Date(`${tomorrow}T00:00:00Z`).getUTCDay();
  ok(
    await api("POST", "/appointments/roster", admin.accessToken, {
      doctorId: wardDoctor.id,
      dayOfWeek,
      startTime: "09:00",
      endTime: "10:00",
      slotMinutes: 15,
      slotCapacity: 1,
      effectiveFrom: "2026-01-01",
    }),
    201,
  );
});

after(async () => {
  await h?.stop();
});

// ---- A seen patient keeps their slot -----------------------------------------

const slotAt = async (time) => {
  const day = ok(
    await api(
      "GET",
      `/appointments/availability?doctorId=${wardDoctor.id}&date=${tomorrow}`,
      reception.accessToken,
    ),
  ).data;
  return day.slots.find((s) => s.time === time);
};

const book = (patientId, time) =>
  api("POST", "/appointments", reception.accessToken, {
    patientId,
    doctorId: wardDoctor.id,
    date: tomorrow,
    time,
    reason: "Review",
  });

test("SLOT: a completed appointment still holds its slot, so it cannot be booked twice", async () => {
  const first = ok(await book(patients.anita, "09:00"), 201).data;
  await AppointmentModel.updateOne(
    { _id: first.id },
    { $set: { status: "completed" } },
  );

  const slot = await slotAt("09:00");
  assert.equal(slot.available, false, "the seen patient's slot stays taken");

  const second = await book(patients.bhavna, "09:00");
  assert.equal(second.status, 409);
  assert.equal(code(second), "SLOT_UNAVAILABLE");
});

test("SLOT: a no-show and a cancellation still free the slot", async () => {
  const noShow = ok(await book(patients.bhavna, "09:15"), 201).data;
  await AppointmentModel.updateOne(
    { _id: noShow.id },
    { $set: { status: "no_show" } },
  );
  assert.equal((await slotAt("09:15")).available, true);

  const cancelled = ok(await book(patients.chitra, "09:30"), 201).data;
  ok(
    await api(
      "POST",
      `/appointments/${cancelled.id}/cancel`,
      reception.accessToken,
      { reason: "Patient rang to cancel" },
    ),
  );
  assert.equal((await slotAt("09:30")).available, true);
  ok(await book(patients.chitra, "09:30"), 201);
});

// ---- IP-04: ICU access follows the ICU staff switch ----------------------------

const icuBoard = (token) =>
  api("GET", "/admissions?status=admitted&acuity=critical", token);

test("ICU: creating ICU staff grants ICU access; other doctors are refused the ICU workspace", async () => {
  assert.ok(icuDoctor.user.permissions.includes("icu.access"));
  assert.ok(!wardDoctor.user.permissions.includes("icu.access"));

  ok(await icuBoard(icuDoctor.accessToken));
  const refused = await icuBoard(wardDoctor.accessToken);
  assert.equal(refused.status, 403);
  assert.equal(code(refused), "ICU_ACCESS_DENIED");

  // The ordinary ward board is unaffected.
  ok(await api("GET", "/admissions?status=admitted", wardDoctor.accessToken));
});

test("ICU: switching ICU staff on and off grants and removes access at once", async () => {
  const on = ok(
    await api("PATCH", `/users/${wardDoctor.id}`, admin.accessToken, {
      icuAuthorized: true,
    }),
  ).data;
  assert.ok(
    on.user?.permissions?.includes("icu.access") ??
      on.permissions?.includes("icu.access"),
  );
  ok(await icuBoard(wardDoctor.accessToken));

  ok(
    await api("PATCH", `/users/${wardDoctor.id}`, admin.accessToken, {
      icuAuthorized: false,
    }),
  );
  assert.equal((await icuBoard(wardDoctor.accessToken)).status, 403);
});

test("ICU: saving a permission list that echoes icu.access is not an escalation, and cannot grant it alone", async () => {
  const doctorDefaults = icuDoctor.user.permissions.filter(
    (p) => p !== "icu.access",
  );

  // The admin does not hold icu.access, but re-saving the ICU doctor's list is allowed.
  ok(
    await api("PATCH", `/users/${icuDoctor.id}`, admin.accessToken, {
      permissions: [...doctorDefaults, "icu.access"],
    }),
  );
  ok(await icuBoard(icuDoctor.accessToken));

  // Only additions are grants: a clinical permission the doctor lacks is still refused.
  const escalate = await api(
    "PATCH",
    `/users/${icuDoctor.id}`,
    admin.accessToken,
    {
      permissions: [...doctorDefaults, "lab.results.manage"],
    },
  );
  assert.equal(escalate.status, 403);
  assert.equal(code(escalate), "PERMISSION_ESCALATION");
  assert.deepEqual(escalate.body.error.details.permissions, [
    "lab.results.manage",
  ]);

  // Sending icu.access for someone without the switch does not give it to them.
  ok(
    await api("PATCH", `/users/${wardDoctor.id}`, admin.accessToken, {
      permissions: [...doctorDefaults, "icu.access"],
    }),
  );
  assert.equal((await icuBoard(wardDoctor.accessToken)).status, 403);
});

test("ICU: leaving a clinical role clears the ICU switch and the access", async () => {
  const res = ok(
    await api("PATCH", `/users/${icuDoctor.id}`, admin.accessToken, {
      role: "receptionist",
    }),
  ).data;
  const user = res.user ?? res;
  assert.equal(user.icuAuthorized, false);
  assert.ok(!user.permissions.includes("icu.access"));

  const receptionIcu = await provision({
    employeeId: "REC002",
    firstName: "Kiran",
    role: "receptionist",
    extra: { icuAuthorized: true },
  });
  assert.equal(receptionIcu.user.icuAuthorized, false);
  assert.ok(!receptionIcu.user.permissions.includes("icu.access"));
});

// ---- Formulary: edit and retire -----------------------------------------------

test("FORMULARY: pharmacy adds, edits and retires a medicine; prescribers stop seeing it", async () => {
  const med = ok(
    await api("POST", "/prescriptions/medicines", pharmacist.accessToken, {
      name: "Pan 40",
      genericName: "Pantoprazole",
      ingredients: ["pantoprazole"],
      strength: "40 mg",
    }),
    201,
  ).data;
  assert.equal(med.isActive, true);

  const dup = await api("POST", "/prescriptions/medicines", admin.accessToken, {
    name: "Pan 40",
    ingredients: ["pantoprazole"],
    strength: "40 mg",
  });
  assert.equal(dup.status, 409);
  assert.equal(code(dup), "MEDICINE_EXISTS");

  const edited = ok(
    await api(
      "PATCH",
      `/prescriptions/medicines/${med.id}`,
      pharmacist.accessToken,
      { defaultFrequency: "1-0-0", cautionNote: "Before breakfast" },
    ),
  ).data;
  assert.equal(edited.defaultFrequency, "1-0-0");
  assert.equal(edited.cautionNote, "Before breakfast");

  const search = (token, extra = "") =>
    api("GET", `/prescriptions/medicines?search=pan${extra}`, token);
  assert.equal(ok(await search(wardDoctor.accessToken)).data.length, 1);

  ok(
    await api(
      "PATCH",
      `/prescriptions/medicines/${med.id}`,
      admin.accessToken,
      { isActive: false },
    ),
  );
  assert.equal(ok(await search(wardDoctor.accessToken)).data.length, 0);
  // A prescriber cannot ask for retired medicines back.
  assert.equal(
    ok(await search(wardDoctor.accessToken, "&includeInactive=true")).data
      .length,
    0,
  );
  const managed = ok(
    await search(pharmacist.accessToken, "&includeInactive=true"),
  ).data;
  assert.equal(managed.length, 1);
  assert.equal(managed[0].isActive, false);
});

test("FORMULARY: edits are validated, audited, and refused for prescribers", async () => {
  const med = ok(
    await api("POST", "/prescriptions/medicines", admin.accessToken, {
      name: "Crocin 650",
      ingredients: ["paracetamol"],
      strength: "650 mg",
    }),
    201,
  ).data;

  const empty = await api(
    "PATCH",
    `/prescriptions/medicines/${med.id}`,
    admin.accessToken,
    {},
  );
  assert.equal(empty.status, 400);

  const noIngredients = await api(
    "PATCH",
    `/prescriptions/medicines/${med.id}`,
    admin.accessToken,
    { ingredients: [] },
  );
  assert.equal(noIngredients.status, 400);

  const denied = await api(
    "PATCH",
    `/prescriptions/medicines/${med.id}`,
    wardDoctor.accessToken,
    { strength: "500 mg" },
  );
  assert.equal(denied.status, 403);

  ok(
    await api(
      "PATCH",
      `/prescriptions/medicines/${med.id}`,
      admin.accessToken,
      { isActive: false },
    ),
  );
  const { AuditLogModel } =
    await import("../../src/modules/audit/audit.model.js");
  // Audit writes are not awaited by the request, so give the entry a moment to land.
  await eventually(() =>
    AuditLogModel.exists({ action: "medicine.deactivate", entityId: med.id }),
  );
});

// ---- Restricted records and deactivated services are visible to who can act on them ----

test("RESTRICTION: the patient page tells clinical staff a record is restricted; only its owners see why", async () => {
  const nurse = await provision({
    employeeId: "NUR001",
    firstName: "Meera",
    role: "nurse",
  });
  ok(
    await api(
      "POST",
      `/access/patients/${patients.anita}/restriction`,
      wardDoctor.accessToken,
      { restricted: true, reason: "Staff member, asked for confidentiality" },
    ),
  );

  const asDoctor = ok(
    await api("GET", `/patients/${patients.anita}`, wardDoctor.accessToken),
  ).data;
  assert.equal(asDoctor.accessRestricted, true);
  assert.equal(
    asDoctor.restrictionReason,
    "Staff member, asked for confidentiality",
  );
  assert.ok(asDoctor.restrictedByName);

  const asNurse = ok(
    await api("GET", `/patients/${patients.anita}`, nurse.accessToken),
  ).data;
  assert.equal(asNurse.accessRestricted, true);
  assert.equal(asNurse.restrictionReason, undefined);

  const asReception = ok(
    await api("GET", `/patients/${patients.anita}`, reception.accessToken),
  ).data;
  assert.equal(asReception.accessRestricted, undefined);
  assert.equal(asReception.restrictionReason, undefined);

  ok(
    await api(
      "POST",
      `/access/patients/${patients.anita}/restriction`,
      wardDoctor.accessToken,
      { restricted: false },
    ),
  );
  const lifted = ok(
    await api("GET", `/patients/${patients.anita}`, wardDoctor.accessToken),
  ).data;
  assert.equal(lifted.accessRestricted, false);
  assert.equal(lifted.restrictionReason, undefined);
});

test("TARIFF: an administrator can list deactivated services to reactivate them; billing cannot", async () => {
  const billing = await provision({
    employeeId: "BIL001",
    firstName: "Lakshmi",
    role: "billing",
  });
  const service = ok(
    await api("POST", "/billing/tariff", admin.accessToken, {
      code: "ECG",
      name: "ECG (12-lead)",
      category: "service",
      price: 300,
    }),
    201,
  ).data;
  ok(
    await api("PATCH", `/billing/tariff/${service.id}`, admin.accessToken, {
      isActive: false,
    }),
  );

  const codes = async (token, query = "") =>
    ok(await api("GET", `/billing/tariff${query}`, token)).data.map(
      (t) => t.code,
    );
  assert.ok(!(await codes(admin.accessToken)).includes("ECG"));
  assert.ok(
    (await codes(admin.accessToken, "?includeInactive=true")).includes("ECG"),
  );
  assert.ok(
    !(await codes(billing.accessToken, "?includeInactive=true")).includes(
      "ECG",
    ),
  );
});
