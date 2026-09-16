import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { startHarness, ok, eventually } from "./harness.js";

/**
 * Integration tests for emergency (acuity-sorted triage, overrides, unidentified patients, pre-alerts),
 * reports (AD-03: date/department filters, CSV, no patient names) and break-the-glass access and review.
 */
let h;
let admin;
let doctor;
let orthoDoctor;
let nurse;
let nurse2;
let reception;
let billing;
let store;
let medDept;
let orthoDept;
let today;
let yesterday;
let GrantModel;
const patients = {};

const api = (method, path, token, body) =>
  h.api(method, `/api/v1${path}`, { token, body });
const code = (res) => res.body?.error?.code;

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

before(async () => {
  h = await startHarness();
  const { HospitalModel } =
    await import("../../src/modules/hospital/hospital.model.js");
  const { UserModel, hashPassword } =
    await import("../../src/modules/user/user.model.js");
  const { defaultPermissionsFor, ROLES } =
    await import("../../src/config/roles.js");
  const { todayIn, addDays } = await import("../../src/utils/hospitalTime.js");
  ({ BreakGlassGrantModel: GrantModel } =
    await import("../../src/modules/breakglass/breakglass.model.js"));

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
  today = todayIn("Asia/Kolkata");
  yesterday = addDays(today, -1);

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
  orthoDoctor = await provision({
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
  nurse2 = await provision({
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
  store = await provision({
    employeeId: "INV001",
    firstName: "Kavya",
    email: "kavya@cgh.test",
    role: "inventory",
  });

  const register = async (firstName, mobile, gender = "female") =>
    ok(
      await api("POST", "/patients", reception.accessToken, {
        firstName,
        lastName: "Case",
        gender,
        dateOfBirth: "1980-01-01",
        mobile,
      }),
      201,
    ).data.id;
  patients.anita = await register("Anita", "9876500001");
  patients.bhavna = await register("Bhavna", "9876500002");
  patients.chitra = await register("Chitra", "9876500003");
  patients.rina = await register("Rina", "9876500004");
  patients.suresh = await register("Suresh", "9876500005", "male");

  // Beds only in the medical ward, so the bed report's department filter is testable.
  const wardId = ok(
    await api("POST", "/beds/wards", admin.accessToken, {
      name: "Medical Ward A",
      code: "MWA",
      type: "general",
      departmentId: medDept,
    }),
    201,
  ).data.id;
  ok(
    await api("POST", "/beds/wards", admin.accessToken, {
      name: "Ortho Ward",
      code: "ORW",
      type: "general",
      departmentId: orthoDept,
    }),
    201,
  );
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
      to: 3,
    }),
    201,
  );
});

after(async () => {
  await h?.stop();
});

// ---- Emergency — triage by acuity ----
const visits = {};

test("ER: reception registers arrivals; a nurse, not reception, triages them", async () => {
  for (const [key, complaint] of [
    ["anita", "Sprained ankle"],
    ["bhavna", "Chest pain radiating to left arm"],
    ["chitra", "Collapsed at home"],
  ]) {
    visits[key] = ok(
      await api("POST", "/emergency/visits", reception.accessToken, {
        patientId: patients[key],
        arrivalMode: "walk_in",
        chiefComplaint: complaint,
      }),
      201,
    ).data;
    assert.equal(visits[key].status, "waiting_triage");
    assert.match(visits[key].visitNumber, /^ED-\d{6}$/);
  }

  const refused = await api(
    "POST",
    `/emergency/visits/${visits.anita.id}/triage`,
    reception.accessToken,
    { answers: {}, vitals: {} },
  );
  assert.equal(refused.status, 403);
});

test("ER: the nurse can list doctors to assign an arrival to", async () => {
  const doctors = ok(
    await api("GET", "/users/doctors", nurse.accessToken),
  ).data;
  assert.ok(doctors.some((d) => d.id === doctor.id));
});

test("ER: the same patient cannot be in the department twice", async () => {
  const res = await api("POST", "/emergency/visits", reception.accessToken, {
    patientId: patients.anita,
    chiefComplaint: "Still hurts",
  });
  assert.equal(res.status, 409);
  assert.equal(code(res), "ALREADY_IN_ED");
});

test("ER: the board sorts by acuity, not by who arrived first", async () => {
  // Arrived first, least urgent.
  const a = ok(
    await api(
      "POST",
      `/emergency/visits/${visits.anita.id}/triage`,
      nurse.accessToken,
      { answers: { expectedResources: [] }, vitals: { painScore: 3 } },
    ),
  ).data;
  assert.equal(a.esiLevel, 5);
  assert.equal(a.suggestion.level, 5);

  const b = ok(
    await api(
      "POST",
      `/emergency/visits/${visits.bhavna.id}/triage`,
      nurse.accessToken,
      { answers: { highRisk: true }, vitals: {} },
    ),
  ).data;
  assert.equal(b.esiLevel, 2);

  let board = ok(await api("GET", "/emergency/board", nurse.accessToken)).data;
  // Untriaged first — an unknown acuity may be the sickest person in the room.
  assert.deepEqual(
    board.active.map((r) => r.id),
    [visits.chitra.id, visits.bhavna.id, visits.anita.id],
  );

  ok(
    await api(
      "POST",
      `/emergency/visits/${visits.chitra.id}/triage`,
      nurse.accessToken,
      { answers: { lifeSavingIntervention: true }, vitals: {} },
    ),
  );
  board = ok(await api("GET", "/emergency/board", nurse.accessToken)).data;
  assert.deepEqual(
    board.active.map((r) => r.esiLevel),
    [1, 2, 5],
  );
  assert.deepEqual(
    board.active.map((r) => r.id),
    [visits.chitra.id, visits.bhavna.id, visits.anita.id],
  );
});

test("ER: reception sees the acuity but not the triage reasoning or vital signs", async () => {
  const rec = ok(await api("GET", "/emergency/board", reception.accessToken))
    .data.active;
  const clin = ok(await api("GET", "/emergency/board", nurse.accessToken)).data
    .active;
  assert.equal(rec[0].esiLevel, 1);
  assert.equal(rec[0].triage, undefined);
  assert.ok(clin[0].triage.reasons.length > 0);
});

test("ER: overriding the algorithm's level needs a reason, and both levels are kept", async () => {
  const refused = await api(
    "POST",
    `/emergency/visits/${visits.anita.id}/triage`,
    nurse.accessToken,
    { answers: {}, vitals: {}, esiLevel: 3 },
  );
  assert.equal(refused.status, 400);
  assert.equal(code(refused), "OVERRIDE_REASON_REQUIRED");

  const done = ok(
    await api(
      "POST",
      `/emergency/visits/${visits.anita.id}/triage`,
      nurse.accessToken,
      {
        answers: {},
        vitals: {},
        esiLevel: 3,
        overrideReason: "Diabetic, foot is cold and pale below the injury",
      },
    ),
  ).data;
  assert.equal(done.esiLevel, 3);
  assert.equal(done.triage.suggestedLevel, 5);
  assert.equal(done.triage.overridden, true);
  assert.equal(done.triageCount, 2);
});

test("ER: an unidentified patient is registered with a placeholder that cannot collide", async () => {
  const one = ok(
    await api("POST", "/emergency/visits", reception.accessToken, {
      unidentified: { gender: "male", approximateAgeYears: 40 },
      arrivalMode: "ambulance",
      chiefComplaint: "Road traffic accident, unconscious",
      broughtBy: "108 ambulance",
      ambulance: { service: "108", vehicleNumber: "KA01AB1234" },
      isMlc: true,
    }),
    201,
  ).data;
  const two = ok(
    await api("POST", "/emergency/visits", reception.accessToken, {
      unidentified: { gender: "male" },
      chiefComplaint: "Found collapsed on the street",
    }),
    201,
  ).data;
  assert.equal(one.unidentified, true);
  assert.equal(one.isMlc, true);
  assert.notEqual(one.patient.id, two.patient.id);
  assert.match(one.patient.fullName, /Unidentified/);
  assert.notEqual(one.patient.fullName, two.patient.fullName);

  const both = await api("POST", "/emergency/visits", reception.accessToken, {
    patientId: patients.suresh,
    unidentified: { gender: "male" },
    chiefComplaint: "Confusing request",
  });
  assert.equal(both.status, 400);
  visits.unknown = one;
});

test("ER: an ambulance pre-alert waits for arrival before it can be triaged", async () => {
  const alert = ok(
    await api("POST", "/emergency/visits", reception.accessToken, {
      patientId: patients.suresh,
      arrivalMode: "ambulance",
      chiefComplaint: "Suspected stroke, 20 minutes out",
      expected: true,
    }),
    201,
  ).data;
  assert.equal(alert.status, "expected");
  assert.equal(alert.arrivedAt, null);

  const early = await api(
    "POST",
    `/emergency/visits/${alert.id}/triage`,
    nurse.accessToken,
    { answers: {}, vitals: {} },
  );
  assert.equal(code(early), "NOT_ARRIVED");

  const board = ok(
    await api("GET", "/emergency/board", reception.accessToken),
  ).data;
  assert.ok(board.expected.some((r) => r.id === alert.id));
  assert.ok(!board.active.some((r) => r.id === alert.id));

  const arrived = ok(
    await api(
      "POST",
      `/emergency/visits/${alert.id}/arrive`,
      reception.accessToken,
    ),
  ).data;
  assert.equal(arrived.status, "waiting_triage");
  assert.ok(arrived.arrivedAt);
  visits.suresh = arrived;
});

test("ER: a doctor takes the patient; door-to-doctor is recorded and a note opened", async () => {
  const seen = ok(
    await api(
      "POST",
      `/emergency/visits/${visits.chitra.id}/start`,
      doctor.accessToken,
    ),
  ).data;
  assert.equal(seen.status, "in_treatment");
  assert.ok(seen.seenByDoctorAt);
  assert.ok(seen.consultationId);

  const lwbs = await api(
    "POST",
    `/emergency/visits/${visits.chitra.id}/left`,
    reception.accessToken,
    {},
  );
  assert.equal(code(lwbs), "ALREADY_SEEN");

  const noBed = await api(
    "POST",
    `/emergency/visits/${visits.chitra.id}/dispose`,
    doctor.accessToken,
    { type: "admitted" },
  );
  assert.equal(code(noBed), "NO_ADMISSION");

  const home = ok(
    await api(
      "POST",
      `/emergency/visits/${visits.chitra.id}/dispose`,
      doctor.accessToken,
      { type: "discharged", note: "Syncope, ECG normal" },
    ),
  ).data;
  assert.equal(home.status, "disposed");
  assert.equal(home.disposition.type, "discharged");

  ok(
    await api(
      "POST",
      `/emergency/visits/${visits.bhavna.id}/start`,
      orthoDoctor.accessToken,
    ),
  );
  ok(
    await api(
      "POST",
      `/emergency/visits/${visits.suresh.id}/left`,
      reception.accessToken,
      { note: "Family took him to another hospital" },
    ),
  );

  const board = ok(
    await api("GET", "/emergency/board", nurse.accessToken),
  ).data;
  assert.ok(!board.active.some((r) => r.id === visits.chitra.id));
  assert.ok(!board.active.some((r) => r.id === visits.suresh.id));
});

test("ER: the dashboard shows the department to those who work it", async () => {
  const tiles = ok(await api("GET", "/dashboard/summary", nurse.accessToken))
    .data.tiles;
  assert.ok(tiles.emergency);
  assert.ok(tiles.emergency.inDepartment >= 2);
  const billingTiles = ok(
    await api("GET", "/dashboard/summary", billing.accessToken),
  ).data.tiles;
  assert.equal(billingTiles.emergency, undefined);
});

// ---- Break-the-glass ----
let grant;

test("Restriction: the treating doctor restricts a record, with a reason", async () => {
  ok(
    await api("POST", "/consultations", doctor.accessToken, {
      patientId: patients.rina,
      type: "opd",
    }),
    201,
  );

  const noReason = await api(
    "POST",
    `/access/patients/${patients.rina}/restriction`,
    doctor.accessToken,
    { restricted: true, reason: "VIP" },
  );
  assert.equal(noReason.status, 400);

  const restricted = ok(
    await api(
      "POST",
      `/access/patients/${patients.rina}/restriction`,
      doctor.accessToken,
      { restricted: true, reason: "Staff member, requested confidentiality" },
    ),
  ).data;
  assert.equal(restricted.accessRestricted, true);

  const own = ok(
    await api("GET", `/records/${patients.rina}`, doctor.accessToken),
  ).data;
  assert.equal(own.access.restricted, true);
  assert.equal(own.access.viaBreakGlass, false);

  const billingTry = await api(
    "POST",
    `/access/patients/${patients.rina}/restriction`,
    billing.accessToken,
    { restricted: false },
  );
  assert.equal(billingTry.status, 403);
});

test("Restriction: a clinician outside the treating team is refused, and told they can break the glass", async () => {
  for (const path of [
    `/records/${patients.rina}`,
    `/consultations/context/${patients.rina}`,
  ]) {
    const res = await api("GET", path, orthoDoctor.accessToken);
    assert.equal(res.status, 403, path);
    assert.equal(code(res), "RECORD_RESTRICTED");
    assert.equal(res.body.error.details.canBreakGlass, true);
  }
});

test("Break-glass: the treating team and unrestricted records have nothing to break", async () => {
  const onTeam = await api(
    "POST",
    `/access/patients/${patients.rina}/break-glass`,
    doctor.accessToken,
    {
      category: "emergency_treatment",
      reason: "I am the treating doctor but testing this anyway",
    },
  );
  assert.equal(code(onTeam), "ALREADY_ON_TREATING_TEAM");

  const open = await api(
    "POST",
    `/access/patients/${patients.anita}/break-glass`,
    orthoDoctor.accessToken,
    {
      category: "emergency_treatment",
      reason: "Patient deteriorating in the emergency room",
    },
  );
  assert.equal(code(open), "NOT_RESTRICTED");
});

test("Break-glass: a role with no clinical access cannot break the glass, and the attempt is logged", async () => {
  for (const user of [admin, billing, reception]) {
    const res = await api(
      "POST",
      `/access/patients/${patients.rina}/break-glass`,
      user.accessToken,
      {
        category: "other",
        reason: "I would like to see this record for a while please",
      },
    );
    assert.equal(res.status, 403);
    assert.equal(code(res), "NO_CLINICAL_SCOPE");
  }
  await eventually(async () => {
    const list = ok(
      await h.api("GET", "/api/v1/audit?breakGlass=true&outcome=denied", {
        token: admin.accessToken,
      }),
    ).data;
    return list.filter((e) => e.action === "record.breakglass").length >= 3;
  });
});

test("Break-glass: a reason is required", async () => {
  const res = await api(
    "POST",
    `/access/patients/${patients.rina}/break-glass`,
    orthoDoctor.accessToken,
    { category: "emergency_treatment", reason: "urgent" },
  );
  assert.equal(res.status, 400);
  assert.equal(code(res), "REASON_REQUIRED");
});

test("Break-glass: grants sixty minutes of access, reused rather than stacked", async () => {
  const before = Date.now();
  grant = ok(
    await api(
      "POST",
      `/access/patients/${patients.rina}/break-glass`,
      orthoDoctor.accessToken,
      {
        category: "emergency_treatment",
        reason:
          "Brought to ED unconscious, need allergy and medication history",
      },
    ),
    201,
  ).data;
  const minutes = (new Date(grant.expiresAt) - before) / 60000;
  assert.ok(
    minutes > 59 && minutes <= 61,
    `expected ~60 minutes, got ${minutes}`,
  );
  assert.equal(grant.reused, false);

  const again = ok(
    await api(
      "POST",
      `/access/patients/${patients.rina}/break-glass`,
      orthoDoctor.accessToken,
      {
        category: "emergency_treatment",
        reason:
          "Brought to ED unconscious, need allergy and medication history",
      },
    ),
  ).data;
  assert.equal(again.reused, true);
  assert.equal(again.id, grant.id);
  assert.equal(again.expiresAt, grant.expiresAt);
});

test("Break-glass: access is the same scope the role always had — never more", async () => {
  const viaGlass = ok(
    await api("GET", `/records/${patients.rina}`, orthoDoctor.accessToken),
  ).data;
  assert.equal(viaGlass.access.viaBreakGlass, true);
  assert.equal(viaGlass.access.expiresAt, grant.expiresAt);
  const normal = ok(
    await api("GET", `/records/${patients.anita}`, orthoDoctor.accessToken),
  ).data;
  assert.equal(viaGlass.scope, normal.scope);
  ok(
    await api(
      "GET",
      `/consultations/context/${patients.rina}`,
      orthoDoctor.accessToken,
    ),
  );

  // The nurse breaks the glass too, and gets a nurse's view.
  const nurseGrant = ok(
    await api(
      "POST",
      `/access/patients/${patients.rina}/break-glass`,
      nurse.accessToken,
      {
        category: "patient_unconscious",
        reason:
          "Patient unresponsive, checking recorded allergies before drugs",
      },
    ),
    201,
  ).data;
  assert.ok(nurseGrant.id);
  const nurseGlass = ok(
    await api("GET", `/records/${patients.rina}`, nurse.accessToken),
  ).data;
  const nurseNormal = ok(
    await api("GET", `/records/${patients.anita}`, nurse.accessToken),
  ).data;
  assert.equal(nurseGlass.scope, nurseNormal.scope);
  assert.notEqual(nurseGlass.scope, viaGlass.scope);
});

test("Break-glass: the grant and every read under it are flagged in the audit trail", async () => {
  await eventually(async () => {
    const list = ok(
      await h.api(
        "GET",
        `/api/v1/audit?breakGlass=true&patientId=${patients.rina}&outcome=success`,
        { token: admin.accessToken },
      ),
    ).data;
    const granted = list.find(
      (e) =>
        e.action === "record.breakglass" && e.user?.name?.startsWith("Farah"),
    );
    const read = list.find(
      (e) => e.action === "record.view" && e.user?.name?.startsWith("Farah"),
    );
    return (
      granted &&
      read &&
      /unconscious/.test(granted.reason) &&
      /EMERGENCY ACCESS/.test(read.description)
    );
  });
  const views = await GrantModel.findById(grant.id);
  assert.ok(views.viewCount >= 2);
});

test("Break-glass: access ends when the grant expires", async () => {
  await GrantModel.updateOne(
    { _id: grant.id },
    { $set: { expiresAt: new Date(Date.now() - 1000) } },
  );
  const res = await api(
    "GET",
    `/records/${patients.rina}`,
    orthoDoctor.accessToken,
  );
  assert.equal(res.status, 403);
  assert.equal(code(res), "RECORD_RESTRICTED");
});

test("Break-glass: the administrator works a review queue; an inappropriate finding needs a note", async () => {
  const doctorTry = await api("GET", "/access/grants", doctor.accessToken);
  assert.equal(doctorTry.status, 403);

  const pending = ok(
    await api("GET", "/access/grants?status=pending", admin.accessToken),
  );
  const row = pending.data.find((g) => g.id === grant.id);
  assert.ok(row);
  assert.equal(row.userName.startsWith("Farah"), true);
  assert.equal(row.patient.patientId.startsWith("CGH-"), true);
  assert.equal(row.active, false);

  const bare = await api(
    "POST",
    `/access/grants/${grant.id}/review`,
    admin.accessToken,
    { outcome: "inappropriate" },
  );
  assert.equal(code(bare), "NOTE_REQUIRED");

  const reviewed = ok(
    await api("POST", `/access/grants/${grant.id}/review`, admin.accessToken, {
      outcome: "appropriate",
      note: "Confirmed ED attendance at that time",
    }),
  ).data;
  assert.equal(reviewed.review.status, "appropriate");

  const twice = await api(
    "POST",
    `/access/grants/${grant.id}/review`,
    admin.accessToken,
    { outcome: "inappropriate", note: "Changed my mind about this one" },
  );
  assert.equal(code(twice), "ALREADY_REVIEWED");

  const stillPending = ok(
    await api("GET", "/access/grants?status=pending", admin.accessToken),
  ).data;
  assert.ok(!stillPending.some((g) => g.id === grant.id));
});

// ---- Restricted records on the ward — the chart is part of the record ----
let wardAdmissionId;

test("Restriction: the ward chart is closed to anyone off the treating team, but charting is not", async () => {
  const { BedModel } = await import("../../src/modules/ward/ward.model.js");
  const bed = await BedModel.findOne({ status: "available" });
  wardAdmissionId = ok(
    await api("POST", "/admissions", doctor.accessToken, {
      patientId: patients.rina,
      bedId: String(bed._id),
      reason: "Observation after syncope, restricted record",
    }),
    201,
  ).data.id;

  const reads = [
    `/nursing/bedside/${wardAdmissionId}`,
    `/nursing/observations?admissionId=${wardAdmissionId}`,
    `/nursing/notes?admissionId=${wardAdmissionId}`,
    `/nursing/drug-round?admissionId=${wardAdmissionId}`,
    `/nursing/handovers?admissionId=${wardAdmissionId}`,
    `/admissions/${wardAdmissionId}`,
  ];
  for (const path of reads) {
    const res = await api("GET", path, nurse2.accessToken);
    assert.equal(res.status, 403, path);
    assert.equal(code(res), "RECORD_RESTRICTED", path);
    assert.equal(res.body.error.details.patientId, patients.rina, path);
  }

  // A nurse must always be able to chart on the patient in front of her.
  ok(
    await api("POST", "/nursing/observations", nurse2.accessToken, {
      admissionId: wardAdmissionId,
      respiratoryRate: 16,
      spo2: 97,
      onOxygen: false,
      systolic: 120,
      pulse: 76,
      consciousness: "alert",
      temperatureC: 37,
    }),
    201,
  );
  // The consultant is on the team.
  const own = ok(
    await api("GET", `/nursing/bedside/${wardAdmissionId}`, doctor.accessToken),
  ).data;
  assert.equal(own.access.viaBreakGlass, false);
});

test("Restriction: the assigned nurse reads the chart; anyone else breaks the glass, and it is flagged", async () => {
  ok(
    await api(
      "POST",
      `/admissions/${wardAdmissionId}/nurse`,
      doctor.accessToken,
      { nurseId: nurse2.id },
    ),
  );
  const assigned = ok(
    await api("GET", `/nursing/bedside/${wardAdmissionId}`, nurse2.accessToken),
  ).data;
  assert.equal(assigned.access.viaBreakGlass, false);

  const refused = await api(
    "GET",
    `/nursing/bedside/${wardAdmissionId}`,
    orthoDoctor.accessToken,
  );
  assert.equal(code(refused), "RECORD_RESTRICTED");
  ok(
    await api(
      "POST",
      `/access/patients/${patients.rina}/break-glass`,
      orthoDoctor.accessToken,
      {
        category: "emergency_treatment",
        reason: "Called to the ward for a deteriorating restricted patient",
      },
    ),
    201,
  );
  const opened = ok(
    await api(
      "GET",
      `/nursing/bedside/${wardAdmissionId}`,
      orthoDoctor.accessToken,
    ),
  ).data;
  assert.equal(opened.access.viaBreakGlass, true);

  await eventually(async () => {
    const list = ok(
      await h.api(
        "GET",
        `/api/v1/audit?breakGlass=true&patientId=${patients.rina}`,
        { token: admin.accessToken },
      ),
    ).data;
    return list.some(
      (e) => e.description === "EMERGENCY ACCESS: viewed bedside chart",
    );
  });
});

// ---- Reports — AD-03 ----
const ALL_REPORTS = [
  "registrations",
  "opd",
  "admissions",
  "bed_occupancy",
  "laboratory",
  "pharmacy",
  "billing",
  "inventory",
  "emergency",
  "doctor_activity",
];
const PATIENT_NAMES = ["Anita", "Bhavna", "Chitra", "Rina", "Suresh"];

test("AD-03: each role sees only the reports it runs", async () => {
  assert.deepEqual(
    ok(await api("GET", "/reports", admin.accessToken)).data.map((r) => r.key),
    ALL_REPORTS,
  );
  assert.deepEqual(
    ok(await api("GET", "/reports", billing.accessToken)).data.map(
      (r) => r.key,
    ),
    ["billing"],
  );
  assert.deepEqual(
    ok(await api("GET", "/reports", store.accessToken)).data.map((r) => r.key),
    ["inventory"],
  );
  assert.equal((await api("GET", "/reports", doctor.accessToken)).status, 403);

  const billingOpd = await api("GET", "/reports/opd", billing.accessToken);
  assert.equal(billingOpd.status, 403);
  assert.equal(code(billingOpd), "REPORT_NOT_ALLOWED");
  ok(await api("GET", "/reports/billing", billing.accessToken));
  ok(await api("GET", "/reports/inventory", store.accessToken));
});

test("AD-03: every report filters by date and department, says what the filter means, and names no patient", async () => {
  for (const key of ALL_REPORTS) {
    const res = ok(
      await api(
        "GET",
        `/reports/${key}?from=${yesterday}&to=${today}&departmentId=${medDept}`,
        admin.accessToken,
      ),
    ).data;
    assert.equal(res.key, key);
    assert.equal(res.range.from, yesterday, key);
    assert.equal(res.range.to, today, key);
    assert.equal(res.range.days, 2, key);
    assert.equal(res.department.name, "General Medicine", key);
    assert.ok(res.departmentBasis.length > 10, key);
    assert.ok(Array.isArray(res.summary) && res.summary.length > 0, key);
    assert.ok(Array.isArray(res.table.columns), key);

    const text = JSON.stringify(res);
    for (const name of PATIENT_NAMES)
      assert.ok(!text.includes(name), `${key} report mentions ${name}`);
  }
});

test("AD-03: the department filter changes the numbers", async () => {
  const value = (report, label) =>
    report.summary.find((s) => s.label === label).value;
  const run = async (key, dept) =>
    ok(
      await api(
        "GET",
        `/reports/${key}?from=${yesterday}&to=${today}${dept ? `&departmentId=${dept}` : ""}`,
        admin.accessToken,
      ),
    ).data;

  const edAll = await run("emergency");
  const edMed = await run("emergency", medDept);
  const edOrtho = await run("emergency", orthoDept);
  // Three walk-ins, two unidentified, and the pre-alerted ambulance once it arrived.
  assert.equal(value(edAll, "Arrivals"), 6);
  assert.equal(value(edMed, "Arrivals"), 1);
  assert.equal(value(edOrtho, "Arrivals"), 1);
  assert.equal(value(edAll, "By ambulance"), 2);
  assert.equal(value(edAll, "Triage overridden"), 1);

  assert.equal(value(await run("bed_occupancy", medDept), "Beds"), 3);
  assert.equal(value(await run("bed_occupancy", orthoDept), "Beds"), 0);
});

test("AD-03: a date range outside the activity finds none of it", async () => {
  const lastYear = ok(
    await api(
      "GET",
      `/reports/emergency?from=2025-01-01&to=2025-01-31`,
      admin.accessToken,
    ),
  ).data;
  assert.equal(lastYear.summary.find((s) => s.label === "Arrivals").value, 0);

  const defaulted = ok(
    await api("GET", "/reports/registrations", admin.accessToken),
  ).data;
  assert.equal(defaulted.range.to, today);
  assert.equal(defaulted.range.days, 30);
  // Five registered at the desk, two unidentified in the ED.
  assert.equal(
    defaulted.summary.find((s) => s.label === "Registered").value,
    7,
  );
  assert.equal(
    defaulted.summary.find((s) => s.label === "Unidentified (emergency)").value,
    2,
  );

  const backwards = await api(
    "GET",
    `/reports/opd?from=${today}&to=${yesterday}`,
    admin.accessToken,
  );
  assert.equal(backwards.status, 400);
  assert.equal(code(backwards), "INVALID_RANGE");
  const tooLong = await api(
    "GET",
    "/reports/opd?from=2024-01-01&to=2025-06-01",
    admin.accessToken,
  );
  assert.equal(code(tooLong), "RANGE_TOO_LONG");
});

test("AD-03: CSV export, audited", async () => {
  const res = await fetch(
    `${h.baseUrl}/api/v1/reports/emergency?from=${yesterday}&to=${today}&format=csv`,
    {
      headers: { Authorization: `Bearer ${admin.accessToken}` },
    },
  );
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /text\/csv/);
  assert.match(
    res.headers.get("content-disposition"),
    new RegExp(`emergency_${yesterday}_${today}\\.csv`),
  );
  const body = Buffer.from(await res.arrayBuffer()).toString("utf8");
  assert.equal(body.charCodeAt(0), 0xfeff);
  const lines = body.slice(1).trim().split(/\r?\n/);
  assert.match(lines[0], /Triage level/);
  assert.equal(lines.length, 6);

  await eventually(async () => {
    const list = ok(
      await h.api("GET", "/api/v1/audit?action=report.export", {
        token: admin.accessToken,
      }),
    ).data;
    return list.length >= 1;
  });
});
