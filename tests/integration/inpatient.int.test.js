import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { startHarness, ok, eventually } from "./harness.js";

/**
 * Phase 4 gate — the inpatient ward.
 *
 *   IP-01  admit to a bed, and only to a free one
 *   IP-03  bed status is a CONSEQUENCE: admit occupies, transfer moves,
 *          discharge frees, and nothing else writes it
 *   IP-04  the ICU workspace is a filtered view, sickest first
 *   IP-05  a discharge without summary, medication and follow-up is refused
 *   NU-01  a nurse's own patients for the shift
 *   NU-02  observations recorded and scored
 *   NU-03  deterioration escalates by itself, and cannot be closed by whoever
 *          raised it
 *   NU-04  the drug round, and the double-dose guard at shift change
 *   NU-05  SBAR handover
 */

let h;
let admin;
let doctor;
let nurse;
let otherNurse;
let reception;
let deptId;
let wardId;
let icuWardId;
let beds = [];
let icuBeds = [];
let patientA;
let patientB;
let paracetamolId;
let enalaprilId;

async function login(email, password, deviceId) {
  return await h.api("POST", "/api/v1/auth/login", {
    body: { email, password, deviceId, deviceName: "Test" },
  });
}

async function provision({ employeeId, firstName, email, role, departmentId }) {
  const created = ok(
    await h.api("POST", "/api/v1/users", {
      token: admin.accessToken,
      body: { employeeId, firstName, lastName: "Test", email, role, departmentId },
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
  const live = ok(await login(email, `${firstName}Password123`, device));
  return { ...live.data, id: created.data.user.id };
}

async function registerPatient({ firstName, gender, mobile }) {
  return ok(
    await h.api("POST", "/api/v1/patients", {
      token: reception.accessToken,
      body: {
        firstName,
        lastName: "Ward",
        gender,
        dateOfBirth: "1970-04-02",
        mobile,
      },
    }),
    201,
  ).data;
}

async function bedsIn(wardIdValue) {
  const body = ok(
    await h.api("GET", `/api/v1/beds?wardId=${wardIdValue}&limit=50`, {
      token: admin.accessToken,
    }),
  );
  return body.data;
}

before(async () => {
  h = await startHarness();

  const { HospitalModel } = await import("../../src/modules/hospital/hospital.model.js");
  const { UserModel, hashPassword } = await import("../../src/modules/user/user.model.js");
  const { defaultPermissionsFor, ROLES } = await import("../../src/config/roles.js");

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

  admin = ok(await login("admin@cgh.test", "AdminPassword123", "admin-device-1")).data;

  deptId = ok(
    await h.api("POST", "/api/v1/departments", {
      token: admin.accessToken,
      body: { name: "General Medicine", code: "MED" },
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
    firstName: "Meera",
    email: "meera@cgh.test",
    role: "nurse",
  });
  otherNurse = await provision({
    employeeId: "NUR002",
    firstName: "Latha",
    email: "latha@cgh.test",
    role: "nurse",
  });
  reception = await provision({
    employeeId: "REC001",
    firstName: "Deepak",
    email: "deepak@cgh.test",
    role: "receptionist",
  });

  // ---- The ward -----------------------------------------------------------
  wardId = ok(
    await h.api("POST", "/api/v1/beds/wards", {
      token: admin.accessToken,
      body: { name: "Medical Ward A", code: "MWA", type: "general", departmentId: deptId },
    }),
    201,
  ).data.id;

  icuWardId = ok(
    await h.api("POST", "/api/v1/beds/wards", {
      token: admin.accessToken,
      body: { name: "Intensive Care", code: "ICU", type: "icu", departmentId: deptId },
    }),
    201,
  ).data.id;

  const roomId = ok(
    await h.api("POST", "/api/v1/beds/rooms", {
      token: admin.accessToken,
      body: { wardId, number: "101", type: "general" },
    }),
    201,
  ).data.id;

  const icuRoomId = ok(
    await h.api("POST", "/api/v1/beds/rooms", {
      token: admin.accessToken,
      body: { wardId: icuWardId, number: "ICU-1", type: "icu" },
    }),
    201,
  ).data.id;

  ok(
    await h.api("POST", "/api/v1/beds/bulk", {
      token: admin.accessToken,
      body: { roomId, prefix: "A", from: 1, to: 4 },
    }),
    201,
  );
  ok(
    await h.api("POST", "/api/v1/beds/bulk", {
      token: admin.accessToken,
      body: { roomId: icuRoomId, prefix: "I", from: 1, to: 2 },
    }),
    201,
  );

  beds = await bedsIn(wardId);
  icuBeds = await bedsIn(icuWardId);

  patientA = await registerPatient({ firstName: "Sanjay", gender: "male", mobile: "9876543210" });
  patientB = await registerPatient({ firstName: "Rekha", gender: "female", mobile: "9876543211" });

  const mk = async (body) =>
    ok(
      await h.api("POST", "/api/v1/prescriptions/medicines", { token: admin.accessToken, body }),
      201,
    ).data.id;

  paracetamolId = await mk({
    name: "Dolo 650",
    genericName: "Paracetamol",
    ingredients: ["paracetamol"],
    form: "tablet",
    strength: "650mg",
  });
  enalaprilId = await mk({
    name: "Envas 5",
    genericName: "Enalapril",
    ingredients: ["enalapril"],
    form: "tablet",
    strength: "5mg",
  });
});

after(async () => {
  await h?.stop();
});

// ---------------------------------------------------------------------------
// IP-01 / IP-03 — admission occupies a bed
// ---------------------------------------------------------------------------

let admissionA;

test("IP-01: admitting a patient occupies the bed, without anyone typing that", async () => {
  const bed = beds[0];
  assert.equal(bed.status, "available");

  admissionA = ok(
    await h.api("POST", "/api/v1/admissions", {
      token: doctor.accessToken,
      body: {
        patientId: patientA.id,
        bedId: bed.id,
        reason: "Community acquired pneumonia, needs IV antibiotics",
        provisionalDiagnosis: "CAP",
        admissionType: "planned",
      },
    }),
    201,
  ).data;

  assert.match(admissionA.admissionNumber, /^IPD-\d{6}$/);
  assert.equal(admissionA.status, "admitted");
  assert.equal(admissionA.bed.number, bed.number);

  const after = (await bedsIn(wardId)).find((b) => b.id === bed.id);
  assert.equal(after.status, "occupied");
});

test("IP-01: the patient's own status follows the admission", async () => {
  const patient = ok(
    await h.api("GET", `/api/v1/patients/${patientA.id}`, { token: reception.accessToken }),
  ).data;
  assert.equal(patient.status, "admitted");
});

/**
 * The race this guards.
 *
 * Two admissions arriving together for the last bed both read "available". The
 * conditional update means only one of them wins — the other is told to pick
 * another bed rather than silently placing a second patient in the same bed.
 */
test("IP-03: an occupied bed cannot be admitted into twice", async () => {
  const res = await h.api("POST", "/api/v1/admissions", {
    token: doctor.accessToken,
    body: {
      patientId: patientB.id,
      bedId: beds[0].id,
      reason: "Needs observation overnight",
    },
  });
  assert.equal(res.status, 409);
  assert.equal(res.body.error?.code, "BED_UNAVAILABLE");
});

test("IP-01: one patient cannot hold two beds", async () => {
  const res = await h.api("POST", "/api/v1/admissions", {
    token: doctor.accessToken,
    body: {
      patientId: patientA.id,
      bedId: beds[1].id,
      reason: "Duplicate admission attempt",
    },
  });
  assert.equal(res.status, 409);
  assert.equal(res.body.error?.code, "ALREADY_ADMITTED");
});

test("IP-03: the bed the failed admission targeted is still free", async () => {
  const bed = (await bedsIn(wardId)).find((b) => b.id === beds[1].id);
  assert.equal(bed.status, "available");
});

/**
 * IP-03 in its strongest form: there is no route that edits a bed into
 * `occupied`. If one existed, the ward could mark a bed full by hand and the
 * board would disagree with the admission list — which is how a patient ends up
 * in a bed the system says is empty.
 */
test("IP-03: an administrator cannot set a bed to occupied by hand", async () => {
  const res = await h.api("PATCH", `/api/v1/beds/${beds[2].id}/status`, {
    token: admin.accessToken,
    body: { status: "occupied" },
  });
  assert.notEqual(res.status, 200);
});

test("IP-03: nor can an administrator free an occupied bed by hand", async () => {
  const res = await h.api("PATCH", `/api/v1/beds/${beds[0].id}/status`, {
    token: admin.accessToken,
    body: { status: "available" },
  });
  assert.notEqual(res.status, 200);

  const bed = (await bedsIn(wardId)).find((b) => b.id === beds[0].id);
  assert.equal(bed.status, "occupied");
});

// ---------------------------------------------------------------------------
// NU-02 / NU-03 — observations, scoring and escalation
// ---------------------------------------------------------------------------

test("NU-02: a normal set of observations scores zero and does not escalate", async () => {
  const body = ok(
    await h.api("POST", "/api/v1/nursing/observations", {
      token: nurse.accessToken,
      body: {
        admissionId: admissionA.id,
        respiratoryRate: 16,
        spo2: 98,
        onOxygen: false,
        systolic: 120,
        pulse: 72,
        consciousness: "alert",
        temperatureC: 36.8,
      },
    }),
    201,
  ).data;

  assert.equal(body.news2.complete, true);
  assert.equal(body.news2.total, 0);
  assert.equal(body.news2.band.key, "none");
  assert.equal(body.escalation.required, false);
});

/**
 * THE CASE this phase exists for.
 *
 * Six values, none of them dramatic. A respiratory rate of 22 is "a bit fast".
 * A systolic of 98 is "fine, she's small". A temperature of 38.2 is "a low
 * grade fever". Checked one at a time, every one of them passes. Together they
 * are 7 — high risk, emergency assessment — and this is the patient who is
 * found in arrest at 4am on wards that check ranges instead of scoring.
 */
test("NU-03: six survivable-looking values add up to an emergency", async () => {
  const body = ok(
    await h.api("POST", "/api/v1/nursing/observations", {
      token: nurse.accessToken,
      body: {
        admissionId: admissionA.id,
        respiratoryRate: 22, // 2
        spo2: 94, // 1
        onOxygen: false, // 0
        systolic: 98, // 2
        pulse: 102, // 1
        consciousness: "alert", // 0
        temperatureC: 38.2, // 1
      },
    }),
    201,
  ).data;

  assert.equal(body.news2.total, 7);
  assert.equal(body.news2.band.key, "high");
  assert.equal(body.escalation.required, true);
  assert.match(body.escalation.reason, /High/);
  // And the rise since the last set is called out on its own.
  assert.equal(body.news2.significantRise, true);
});

test("NU-03: the escalation reaches the ward's escalation list", async () => {
  const rows = ok(
    await h.api("GET", "/api/v1/nursing/escalations", { token: nurse.accessToken }),
  ).data;

  const row = rows.find((r) => r.admissionNumber === admissionA.admissionNumber);
  assert.ok(row, "the deteriorating patient is on the escalation list");
  assert.equal(row.escalation.acknowledged, false);
  assert.equal(row.ward, "Medical Ward A");
});

/**
 * An escalation that the person who raised it can close is not an escalation.
 */
test("NU-03: the nurse who raised the escalation cannot close it", async () => {
  const rows = ok(
    await h.api("GET", "/api/v1/nursing/escalations", { token: nurse.accessToken }),
  ).data;
  const row = rows.find((r) => r.admissionNumber === admissionA.admissionNumber);

  const res = await h.api(`POST`, `/api/v1/nursing/escalations/${row.id}/acknowledge`, {
    token: nurse.accessToken,
    body: { note: "Reviewed, patient looks the same as earlier" },
  });
  assert.equal(res.status, 403);
});

test("NU-03: a doctor acknowledges it, and must say what they are doing", async () => {
  const rows = ok(
    await h.api("GET", "/api/v1/nursing/escalations", { token: doctor.accessToken }),
  ).data;
  const row = rows.find((r) => r.admissionNumber === admissionA.admissionNumber);

  const empty = await h.api("POST", `/api/v1/nursing/escalations/${row.id}/acknowledge`, {
    token: doctor.accessToken,
    body: { note: "ok" },
  });
  assert.equal(empty.status, 400);

  const body = ok(
    await h.api("POST", `/api/v1/nursing/escalations/${row.id}/acknowledge`, {
      token: doctor.accessToken,
      body: {
        note: "Seen. Sepsis six started, blood cultures sent, IV fluids running, ICU informed.",
      },
    }),
  ).data;

  assert.equal(body.escalation.acknowledged, true);
  assert.match(body.escalation.acknowledgedBy, /Rajesh/);
});

test("NU-03: an acknowledged escalation leaves the open list", async () => {
  const rows = ok(
    await h.api("GET", "/api/v1/nursing/escalations", { token: doctor.accessToken }),
  ).data;
  assert.equal(
    rows.some((r) => r.admissionNumber === admissionA.admissionNumber),
    false,
  );
});

/**
 * A partial set is not a NEWS2 score and must never be shown as one — but a
 * severely abnormal value in it still escalates. Waiting for the full set
 * would hold back exactly the observation that most needed passing on.
 */
test("NU-02: an incomplete set reports no total, and still escalates on a red flag", async () => {
  const body = ok(
    await h.api("POST", "/api/v1/nursing/observations", {
      token: nurse.accessToken,
      body: {
        admissionId: admissionA.id,
        respiratoryRate: 7,
        spo2: 96,
        onOxygen: false,
        pulse: 80,
        consciousness: "alert",
        // systolic and temperature not taken
      },
    }),
    201,
  ).data;

  assert.equal(body.news2.complete, false);
  assert.equal(body.news2.total, null);
  assert.ok(body.news2.missing.includes("systolic"));
  assert.equal(body.escalation.required, true);
  assert.match(body.escalation.reason, /respiratory rate/);
});

test("NU-02: the incomplete score is not written onto the ward board", async () => {
  const list = ok(
    await h.api("GET", `/api/v1/admissions?status=admitted&wardId=${wardId}`, {
      token: nurse.accessToken,
    }),
  ).data;
  const row = list.find((a) => a.admissionNumber === admissionA.admissionNumber);
  // Still the last COMPLETE score, not a partial one.
  assert.equal(row.earlyWarning.score, 7);
});

test("NU-02: a nurse's stated concern escalates on its own", async () => {
  const body = ok(
    await h.api("POST", "/api/v1/nursing/observations", {
      token: nurse.accessToken,
      body: {
        admissionId: admissionA.id,
        respiratoryRate: 16,
        spo2: 98,
        onOxygen: false,
        systolic: 122,
        pulse: 74,
        consciousness: "alert",
        temperatureC: 36.9,
        clinicalConcern: "Numbers are fine but she does not look right to me",
      },
    }),
    201,
  ).data;

  assert.equal(body.news2.total, 0);
  assert.equal(body.escalation.required, true);
  assert.match(body.escalation.reason, /Nursing concern/);
});

/**
 * Scale 2 is a prescribing decision and lives on the admission. A nurse's
 * screen must not be able to apply the CO2-retainer scale to a patient who is
 * not one, because that scores a falling saturation as normal.
 */
test("NU-02: a nurse cannot switch the patient to NEWS2 Scale 2", async () => {
  const res = await h.api("POST", `/api/v1/admissions/${admissionA.id}/news2-scale`, {
    token: nurse.accessToken,
    body: { useScale2: true },
  });
  assert.equal(res.status, 403);
});

test("NU-02: sending useScale2 in the observation body does not change the scale", async () => {
  const body = ok(
    await h.api("POST", "/api/v1/nursing/observations", {
      token: nurse.accessToken,
      body: {
        admissionId: admissionA.id,
        respiratoryRate: 16,
        spo2: 96,
        onOxygen: true,
        systolic: 122,
        pulse: 74,
        consciousness: "alert",
        temperatureC: 36.9,
        useScale2: true,
      },
    }),
    201,
  ).data;

  // Scale 1, as prescribed — on Scale 2 with oxygen, 96 would have scored 2.
  assert.equal(body.news2.scale, 1);
  assert.equal(body.news2.parameters.spo2.score, 0);
});

// ---------------------------------------------------------------------------
// NU-01 — a nurse's own patients
// ---------------------------------------------------------------------------

test("NU-01: a nurse sees the patients assigned to them, not the whole hospital", async () => {
  const before = ok(
    await h.api("GET", "/api/v1/admissions/my-patients", { token: nurse.accessToken }),
  );
  assert.equal(before.data.length, 0);

  /**
   * The administrator cannot do this, and that is deliberate. Nursing
   * allocation is a clinical decision about who is looking after whom, and the
   * admin role holds no clinical permission anywhere in this system.
   */
  const byAdmin = await h.api("POST", `/api/v1/admissions/${admissionA.id}/nurse`, {
    token: admin.accessToken,
    body: { nurseId: nurse.id },
  });
  assert.equal(byAdmin.status, 403);

  // The charge nurse allocates the shift.
  ok(
    await h.api("POST", `/api/v1/admissions/${admissionA.id}/nurse`, {
      token: otherNurse.accessToken,
      body: { nurseId: nurse.id },
    }),
  );

  const mine = ok(
    await h.api("GET", "/api/v1/admissions/my-patients", { token: nurse.accessToken }),
  ).data;
  assert.equal(mine.length, 1);
  assert.equal(mine[0].admissionNumber, admissionA.admissionNumber);

  const theirs = ok(
    await h.api("GET", "/api/v1/admissions/my-patients", { token: otherNurse.accessToken }),
  ).data;
  assert.equal(theirs.length, 0);
});

// ---------------------------------------------------------------------------
// NU-04 — the drug round
// ---------------------------------------------------------------------------


test("NU-04: prescribed drugs appear on the round at the right times", async () => {
  const consultation = ok(
    await h.api("POST", "/api/v1/consultations", {
      token: doctor.accessToken,
      body: { patientId: patientA.id, admissionId: admissionA.id, type: "ward_round" },
    }),
    201,
  ).data;

  ok(
    await h.api("POST", "/api/v1/prescriptions", {
      token: doctor.accessToken,
      body: {
        patientId: patientA.id,
        consultationId: consultation.id,
        lines: [
          { medicineId: enalaprilId, dose: "1 tab", frequency: "bd", durationDays: 5 },
          { medicineId: paracetamolId, dose: "2 tab", frequency: "prn", durationDays: 5 },
        ],
      },
    }),
    201,
  ).data;

  const round = ok(
    await h.api("GET", `/api/v1/nursing/drug-round?admissionId=${admissionA.id}`, {
      token: nurse.accessToken,
    }),
  ).data;

  const enalapril = round.slots.filter((s) => s.drugName === "Envas 5");
  assert.equal(enalapril.length, 2, "bd is two rounds, not one");
  assert.deepEqual(
    enalapril.map((s) => s.time),
    ["08:00", "20:00"],
  );

  const paracetamol = round.slots.filter((s) => s.drugName === "Dolo 650");
  assert.equal(paracetamol.length, 1);
  assert.equal(paracetamol[0].asNeeded, true, "PRN gets no invented slot");
  assert.equal(paracetamol[0].time, null);
});

test("NU-04: signing for a dose records who gave it", async () => {
  const round = ok(
    await h.api("GET", `/api/v1/nursing/drug-round?admissionId=${admissionA.id}`, {
      token: nurse.accessToken,
    }),
  ).data;
  const slot = round.slots.find((s) => s.time === "08:00");

  const body = ok(
    await h.api("POST", "/api/v1/nursing/administrations", {
      token: nurse.accessToken,
      body: {
        admissionId: admissionA.id,
        prescriptionId: slot.prescriptionId,
        prescriptionItemId: slot.prescriptionItemId,
        status: "given",
        dueDate: round.date,
        dueTime: slot.time,
      },
    }),
    201,
  ).data;

  assert.equal(body.status, "given");
  assert.match(body.administeredBy, /Meera/);
});

/**
 * THE SHIFT-CHANGE DOUBLE DOSE.
 *
 * The 08:00 dose is given; the nurse is pulled away before signing; the next
 * nurse sees an unsigned dose and gives it again. The unique index on
 * (prescriptionItemId, dueAt) makes the second one a refusal — and the refusal
 * says who gave the first, which is what the second nurse actually needs to
 * know.
 */
test("NU-04: the same dose cannot be signed twice, even by a different nurse", async () => {
  const round = ok(
    await h.api("GET", `/api/v1/nursing/drug-round?admissionId=${admissionA.id}`, {
      token: otherNurse.accessToken,
    }),
  ).data;
  const slot = round.slots.find((s) => s.time === "08:00");

  const res = await h.api("POST", "/api/v1/nursing/administrations", {
    token: otherNurse.accessToken,
    body: {
      admissionId: admissionA.id,
      prescriptionId: slot.prescriptionId,
      prescriptionItemId: slot.prescriptionItemId,
      status: "given",
      dueDate: round.date,
      dueTime: slot.time,
    },
  });

  assert.equal(res.status, 409);
  assert.equal(res.body.error?.code, "ALREADY_ADMINISTERED");
  assert.match(res.body.error.message, /Meera/);
  assert.match(res.body.error.message, /Do not give it again/);
});

test("NU-04: the round shows the dose as already given", async () => {
  const round = ok(
    await h.api("GET", `/api/v1/nursing/drug-round?admissionId=${admissionA.id}`, {
      token: nurse.accessToken,
    }),
  ).data;
  const slot = round.slots.find((s) => s.time === "08:00");
  assert.equal(slot.administration.status, "given");
  assert.equal(slot.overdue, false, "a signed dose is never overdue");
});

/**
 * "Nothing written" and "the patient refused" are wildly different facts, and
 * only one of them is visible on a chart where omissions are simply absent.
 */
test("NU-04: an omission needs a reason and is recorded as carefully as a dose", async () => {
  const round = ok(
    await h.api("GET", `/api/v1/nursing/drug-round?admissionId=${admissionA.id}`, {
      token: nurse.accessToken,
    }),
  ).data;
  const slot = round.slots.find((s) => s.time === "20:00");

  const noReason = await h.api("POST", "/api/v1/nursing/administrations", {
    token: nurse.accessToken,
    body: {
      admissionId: admissionA.id,
      prescriptionId: slot.prescriptionId,
      prescriptionItemId: slot.prescriptionItemId,
      status: "refused",
      dueDate: round.date,
      dueTime: slot.time,
    },
  });
  assert.equal(noReason.status, 400);
  assert.equal(noReason.body.error?.code, "OMISSION_REASON_REQUIRED");

  const body = ok(
    await h.api("POST", "/api/v1/nursing/administrations", {
      token: nurse.accessToken,
      body: {
        admissionId: admissionA.id,
        prescriptionId: slot.prescriptionId,
        prescriptionItemId: slot.prescriptionItemId,
        status: "refused",
        reason: "Patient declined, says it makes her dizzy. Doctor informed.",
        dueDate: round.date,
        dueTime: slot.time,
      },
    }),
    201,
  ).data;

  assert.equal(body.status, "refused");
  assert.match(body.reason, /dizzy/);
});

// ---------------------------------------------------------------------------
// Nursing notes
// ---------------------------------------------------------------------------

test("nursing notes are recorded with the shift and the author's role", async () => {
  const body = ok(
    await h.api("POST", "/api/v1/nursing/notes", {
      token: nurse.accessToken,
      body: {
        admissionId: admissionA.id,
        category: "assessment",
        note: "Chest clear on the right, crackles at the left base. Tolerating oral fluids.",
      },
    }),
    201,
  ).data;

  assert.equal(body.category, "assessment");
  assert.match(body.recordedBy, /Meera/);
  assert.ok(["morning", "evening", "night"].includes(body.shift));
});

// ---------------------------------------------------------------------------
// NU-05 — SBAR handover
// ---------------------------------------------------------------------------

let handoverId;

test("NU-05: SBAR refuses a handover with a part missing", async () => {
  const res = await h.api("POST", "/api/v1/nursing/handovers", {
    token: nurse.accessToken,
    body: {
      admissionId: admissionA.id,
      fromShift: "morning",
      toShift: "evening",
      situation: "Day 2 of admission for pneumonia",
      background: "Admitted with CAP, on IV co-amoxiclav",
      assessment: "Improving, still spiking temperatures",
      // recommendation deliberately absent — the part people leave out
    },
  });
  assert.equal(res.status, 400);
});

test("NU-05: a complete SBAR handover carries the score at the time", async () => {
  const body = ok(
    await h.api("POST", "/api/v1/nursing/handovers", {
      token: nurse.accessToken,
      body: {
        admissionId: admissionA.id,
        fromShift: "morning",
        toShift: "evening",
        situation: "Day 2 of admission for community acquired pneumonia",
        background: "Previously well. Admitted yesterday, IV antibiotics started.",
        assessment: "NEWS came down after fluids but she is still febrile.",
        recommendation: "Repeat observations hourly. Chase the blood cultures at 6pm.",
        outstandingTasks: ["Chase blood cultures", "Repeat CRP in the morning"],
        alerts: ["Poor IV access — single cannula in left ACF"],
      },
    }),
    201,
  ).data;

  handoverId = body.id;
  assert.equal(body.outstanding, true, "a handover nobody received has not happened");
  assert.equal(body.outstandingTasks.length, 2);
  assert.equal(typeof body.news2AtHandover, "number");
});

test("NU-05: the incoming nurse receives it", async () => {
  const body = ok(
    await h.api("POST", `/api/v1/nursing/handovers/${handoverId}/receive`, {
      token: otherNurse.accessToken,
    }),
  ).data;

  assert.equal(body.outstanding, false);
  assert.match(body.receivedBy, /Latha/);
});

// ---------------------------------------------------------------------------
// IP-03 — transfer moves the bed
// ---------------------------------------------------------------------------

test("IP-03: a transfer frees the old bed and takes the new one, together", async () => {
  const from = beds[0].id;
  const to = icuBeds[0].id;

  const body = ok(
    await h.api("POST", `/api/v1/admissions/${admissionA.id}/transfer`, {
      token: doctor.accessToken,
      body: { bedId: to, reason: "Deteriorating, needs level 2 care" },
    }),
  ).data;

  assert.equal(body.bed.id, to);

  const wardBeds = await bedsIn(wardId);
  const icu = await bedsIn(icuWardId);
  assert.equal(wardBeds.find((b) => b.id === from).status, "available");
  assert.equal(icu.find((b) => b.id === to).status, "occupied");
});

test("IP-03: the movement history keeps both beds with their times", async () => {
  const body = ok(
    await h.api("GET", `/api/v1/admissions/${admissionA.id}`, { token: doctor.accessToken }),
  ).data;

  assert.equal(body.bedMovements.length, 2);
  const [first, second] = body.bedMovements;
  assert.ok(first.to, "the first stay is closed off");
  assert.equal(second.to, null, "the current stay is open");
  assert.match(second.reason, /level 2 care/);
});

test("IP-03: transferring to the bed the patient is already in is refused", async () => {
  const res = await h.api("POST", `/api/v1/admissions/${admissionA.id}/transfer`, {
    token: doctor.accessToken,
    body: { bedId: icuBeds[0].id, reason: "No move" },
  });
  assert.equal(res.status, 409);
  assert.equal(res.body.error?.code, "SAME_BED");
});

// ---------------------------------------------------------------------------
// IP-04 — the ICU workspace
// ---------------------------------------------------------------------------

test("IP-04: the critical-care board shows ICU and HDU patients only", async () => {
  const rows = ok(
    await h.api("GET", "/api/v1/admissions?status=admitted&acuity=critical", {
      token: doctor.accessToken,
    }),
  ).data;

  assert.equal(rows.length, 1);
  assert.equal(rows[0].admissionNumber, admissionA.admissionNumber);
  assert.equal(rows[0].ward.name, "Intensive Care");
});

test("IP-04: the bedside chart is one request, not five", async () => {
  const body = ok(
    await h.api("GET", `/api/v1/nursing/bedside/${admissionA.id}`, {
      token: nurse.accessToken,
    }),
  ).data;

  assert.ok(body.admission);
  assert.ok(body.observations.length >= 4);
  assert.ok(body.notes.length >= 1);
  assert.ok(body.handovers.length >= 1);
  assert.ok(body.round);
  assert.ok(body.current, "the current score and its response band travel together");
  assert.ok(body.current.band.response.length > 0);
});

// ---------------------------------------------------------------------------
// IP-05 — discharge
// ---------------------------------------------------------------------------

test("IP-05: a discharge without a summary is refused", async () => {
  const res = await h.api("POST", `/api/v1/admissions/${admissionA.id}/discharge`, {
    token: doctor.accessToken,
    body: {
      dischargeSummary: "",
      dischargeMedication: "Amoxicillin 500mg tds for 3 more days",
      followUpInstructions: "GP in one week",
    },
  });
  assert.equal(res.status, 400);
});

test("IP-05: a discharge without follow-up instructions is refused", async () => {
  const res = await h.api("POST", `/api/v1/admissions/${admissionA.id}/discharge`, {
    token: doctor.accessToken,
    body: {
      dischargeSummary:
        "Admitted with community acquired pneumonia. Treated with IV co-amoxiclav, switched to oral. Afebrile 48 hours.",
      dischargeMedication: "Amoxicillin 500mg tds for 3 more days",
      followUpInstructions: "",
    },
  });
  assert.equal(res.status, 400);
});

test("IP-05: the bed is still occupied after a refused discharge", async () => {
  const bed = (await bedsIn(icuWardId)).find((b) => b.id === icuBeds[0].id);
  assert.equal(bed.status, "occupied");
});

test("IP-05: a complete discharge frees the bed and releases the patient", async () => {
  const body = ok(
    await h.api("POST", `/api/v1/admissions/${admissionA.id}/discharge`, {
      token: doctor.accessToken,
      body: {
        dischargeSummary:
          "Admitted with community acquired pneumonia. Treated with IV co-amoxiclav, switched to oral on day 3. Afebrile 48 hours, CRP falling, chest clear.",
        dischargeMedication: "Amoxicillin 500mg tds for 3 more days. Continue usual enalapril 5mg bd.",
        followUpInstructions:
          "GP review in one week. Return immediately if breathless, confused, or fever returns.",
        dischargeDiagnosis: "Community acquired pneumonia, resolved",
        dischargeType: "routine",
      },
    }),
  ).data;

  assert.equal(body.status, "discharged");
  assert.ok(body.dischargedAt);

  const bed = (await bedsIn(icuWardId)).find((b) => b.id === icuBeds[0].id);
  assert.equal(bed.status, "available", "IP-03: discharge frees the bed, nobody types it");

  const patient = ok(
    await h.api("GET", `/api/v1/patients/${patientA.id}`, { token: reception.accessToken }),
  ).data;
  assert.equal(patient.status, "discharged");
});

test("IP-05: a discharged patient cannot be discharged again", async () => {
  const res = await h.api("POST", `/api/v1/admissions/${admissionA.id}/discharge`, {
    token: doctor.accessToken,
    body: {
      dischargeSummary: "A second attempt at the same discharge, long enough to pass validation",
      dischargeMedication: "None",
      followUpInstructions: "None",
    },
  });
  assert.equal(res.status, 409);
  assert.equal(res.body.error?.code, "NOT_ADMITTED");
});

test("nothing can be recorded against a discharged admission", async () => {
  const res = await h.api("POST", "/api/v1/nursing/observations", {
    token: nurse.accessToken,
    body: {
      admissionId: admissionA.id,
      respiratoryRate: 16,
      spo2: 98,
      onOxygen: false,
      systolic: 120,
      pulse: 72,
      consciousness: "alert",
      temperatureC: 36.8,
    },
  });
  assert.equal(res.status, 409);
});

test("the freed bed can be admitted into again", async () => {
  const body = ok(
    await h.api("POST", "/api/v1/admissions", {
      token: doctor.accessToken,
      body: {
        patientId: patientB.id,
        bedId: icuBeds[0].id,
        reason: "Post-operative monitoring",
        admissionType: "planned",
      },
    }),
    201,
  ).data;

  assert.equal(body.status, "admitted");
  assert.equal(body.bed.id, icuBeds[0].id);
});

// ---------------------------------------------------------------------------
// The audit trail
// ---------------------------------------------------------------------------

test("every inpatient event is in the audit log", async () => {
  const wanted = [
    "admission.admit",
    "admission.transfer",
    "admission.discharge",
    "nursing.vitals.record",
    "nursing.escalation.raised",
    "nursing.escalation.acknowledged",
    "nursing.medication.administer",
    "nursing.handover.submit",
  ];

  await eventually(async () => {
    const body = ok(
      await h.api("GET", "/api/v1/audit?limit=200", { token: admin.accessToken }),
    );
    const actions = new Set(body.data.map((e) => e.action));
    return wanted.every((a) => actions.has(a));
  });
});

/**
 * The clinical record is append-only, and an admission is part of it.
 */
test("MR-05: an admission cannot be deleted", async () => {
  const { AdmissionModel } = await import("../../src/modules/admission/admission.model.js");
  await assert.rejects(
    () => AdmissionModel.findOneAndDelete({ admissionNumber: admissionA.admissionNumber }),
    /append-only/,
  );
});

test("MR-05: an observation cannot be deleted", async () => {
  const { ObservationModel } = await import("../../src/modules/nursing/nursing.model.js");
  const one = await ObservationModel.findOne({});
  await assert.rejects(() => ObservationModel.findOneAndDelete({ _id: one._id }), /append-only/);
});
