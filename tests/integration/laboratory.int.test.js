import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { startHarness, ok, eventually } from "./harness.js";

/**
 * Phase 5 gate: the laboratory (Flow 3, LB-01..05, sections 6.3/6.4).
 * Ordering, queue order, forward-only stages, server-side flagging, critical-result escalation,
 * and role limits (doctors cannot enter results; the lab cannot order or read diagnoses).
 */
let h;
let admin;
let doctor;
let colleague;
let nurse;
let lab;
let pharmacist;
let reception;
let deptId;
let patientId;
let otherPatientId;
let consultationId;
let otherConsultationId;
const tests = {};

async function login(email, password, deviceId) {
  return await h.api("POST", "/api/v1/auth/login", {
    body: { email, password, deviceId, deviceName: "Test" },
  });
}

async function provision({ employeeId, firstName, email, role, departmentId }) {
  const created = ok(
    await h.api("POST", "/api/v1/users", {
      token: admin.accessToken,
      body: {
        employeeId,
        firstName,
        lastName: "Test",
        email,
        role,
        departmentId,
      },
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

const api = (method, path, token, body) =>
  h.api(method, `/api/v1${path}`, { token, body });

before(async () => {
  h = await startHarness();

  const { HospitalModel } =
    await import("../../src/modules/hospital/hospital.model.js");
  const { UserModel, hashPassword } =
    await import("../../src/modules/user/user.model.js");
  const { defaultPermissionsFor, ROLES } =
    await import("../../src/config/roles.js");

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
    await login("admin@cgh.test", "AdminPassword123", "admin-device-1"),
  ).data;

  deptId = ok(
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
  colleague = await provision({
    employeeId: "DOC002",
    firstName: "Farah",
    email: "farah@cgh.test",
    role: "doctor",
    departmentId: deptId,
  });
  nurse = await provision({
    employeeId: "NUR001",
    firstName: "Meera",
    email: "meera@cgh.test",
    role: "nurse",
  });
  lab = await provision({
    employeeId: "LAB001",
    firstName: "Sunita",
    email: "sunita@cgh.test",
    role: "lab",
  });
  pharmacist = await provision({
    employeeId: "PHA001",
    firstName: "Imran",
    email: "imran@cgh.test",
    role: "pharmacy",
  });
  reception = await provision({
    employeeId: "REC001",
    firstName: "Deepak",
    email: "deepak@cgh.test",
    role: "receptionist",
  });

  patientId = ok(
    await api("POST", "/patients", reception.accessToken, {
      firstName: "Mohan",
      lastName: "Das",
      gender: "male",
      dateOfBirth: "1966-03-02",
      mobile: "9876543210",
    }),
    201,
  ).data.id;
  otherPatientId = ok(
    await api("POST", "/patients", reception.accessToken, {
      firstName: "Leela",
      lastName: "Nair",
      gender: "female",
      dateOfBirth: "1990-07-19",
      mobile: "9876543299",
    }),
    201,
  ).data.id;

  consultationId = ok(
    await api("POST", "/consultations", doctor.accessToken, {
      patientId,
      type: "opd",
    }),
    201,
  ).data.id;
  otherConsultationId = ok(
    await api("POST", "/consultations", doctor.accessToken, {
      patientId: otherPatientId,
      type: "opd",
    }),
    201,
  ).data.id;

  // A signed consultation carrying a diagnosis the laboratory must never see.
  ok(
    await api("PATCH", `/consultations/${consultationId}`, doctor.accessToken, {
      chiefComplaint: "Breathless and weak for three days",
      diagnoses: [
        {
          description: "Chronic kidney disease stage 4",
          type: "provisional",
          isPrimary: true,
        },
      ],
      treatmentPlan: "Restrict potassium, review dialysis referral",
    }),
  );
  ok(
    await api(
      "POST",
      `/consultations/${consultationId}/sign`,
      doctor.accessToken,
    ),
  );
});

after(async () => {
  await h?.stop();
});

// ---- The catalogue ----
test("the standard catalogue loads once, and loading it again adds nothing", async () => {
  const first = ok(
    await api("POST", "/laboratory/tests/load-standard", admin.accessToken),
  ).data;
  assert.equal(first.added.length, 14);

  const again = ok(
    await api("POST", "/laboratory/tests/load-standard", admin.accessToken),
  ).data;
  assert.equal(again.added.length, 0);

  const list = ok(
    await api("GET", "/laboratory/tests", doctor.accessToken),
  ).data;
  for (const t of list) tests[t.code] = t;
  assert.ok(tests.RFT && tests.CBC && tests.TSH);
});

/** "The doctor never sees the amount." Not hidden — absent. */
test("a doctor's catalogue carries no prices; the administrator's does", async () => {
  const doctorView = ok(
    await api("GET", "/laboratory/tests", doctor.accessToken),
  ).data;
  assert.equal("price" in doctorView[0], false);

  const adminView = ok(
    await api("GET", "/laboratory/tests", admin.accessToken),
  ).data;
  assert.equal(typeof adminView[0].price, "number");
});

test("a catalogue edit with a mistyped range is refused, in words", async () => {
  const rft = ok(
    await api("GET", "/laboratory/tests", admin.accessToken),
  ).data.find((t) => t.code === "RFT");
  const parameters = rft.parameters.map((p) =>
    p.code === "NA"
      ? {
          ...p,
          ranges: [
            {
              sex: "any",
              ageMinYears: 0,
              ageMaxYears: null,
              low: 135,
              high: 14.5,
            },
          ],
        }
      : p,
  );
  const res = await api(
    "PATCH",
    `/laboratory/tests/${rft.id}`,
    admin.accessToken,
    { parameters },
  );
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, "INVALID_TEST_DEFINITION");
  assert.ok(
    res.body.error.details.problems.some((p) =>
      /low 135 is above high 14.5/.test(p),
    ),
  );
});

// ---- LB-01: ordering ----
test("section 6.4: laboratory staff cannot order a test", async () => {
  const res = await api("POST", "/laboratory/orders", lab.accessToken, {
    patientId,
    testIds: [tests.CBC.id],
    clinicalIndication: "Anaemia screen",
  });
  assert.equal(res.status, 403);
});

test("section 6.3: nor can a nurse", async () => {
  const res = await api("POST", "/laboratory/orders", nurse.accessToken, {
    patientId,
    testIds: [tests.CBC.id],
    clinicalIndication: "Anaemia screen",
  });
  assert.equal(res.status, 403);
});

// Refused rather than ignored: dropping the name would hide a client identifying patients by typed text.
test("LB-01: an order carrying a typed patient name is refused", async () => {
  const res = await api("POST", "/laboratory/orders", doctor.accessToken, {
    patientId,
    patientName: "Mohan Das",
    testIds: [tests.CBC.id],
    clinicalIndication: "Anaemia screen",
  });
  assert.equal(res.status, 400);
});

test("LB-01: an order without a clinical indication is refused", async () => {
  const res = await api("POST", "/laboratory/orders", doctor.accessToken, {
    patientId,
    testIds: [tests.CBC.id],
    clinicalIndication: "",
  });
  assert.equal(res.status, 400);
});

test("LB-01: a consultation for a different patient cannot carry the order", async () => {
  const res = await api("POST", "/laboratory/orders", doctor.accessToken, {
    patientId,
    consultationId: otherConsultationId,
    testIds: [tests.CBC.id],
    clinicalIndication: "Anaemia screen",
  });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, "PATIENT_MISMATCH");
});

let tsh;
let rft;
let cbc;

test("LB-01: a routine order is placed first, to prove the queue is not first-come", async () => {
  const body = ok(
    await api("POST", "/laboratory/orders", doctor.accessToken, {
      patientId,
      consultationId,
      testIds: [tests.TSH.id],
      clinicalIndication: "Fatigue, weight gain",
      urgency: "routine",
    }),
    201,
  ).data;
  tsh = body.orders[0];
  assert.equal(tsh.status, "requested");
});

test("LB-01: one order for two tests creates two orders under one request number", async () => {
  const body = ok(
    await api("POST", "/laboratory/orders", doctor.accessToken, {
      patientId,
      consultationId,
      testIds: [tests.RFT.id, tests.CBC.id],
      clinicalIndication:
        "CKD with weakness and breathlessness — check potassium and haemoglobin",
      urgency: "stat",
    }),
    201,
  ).data;

  assert.match(body.groupNumber, /^LRQ-\d{6}$/);
  assert.equal(body.orders.length, 2);
  [rft, cbc] = body.orders;
  assert.match(rft.orderNumber, /^LAB-\d{6}$/);
  assert.equal(rft.test.code, "RFT");
  assert.equal(cbc.test.code, "CBC");
  assert.equal(rft.urgency, "stat");
  assert.equal(
    rft.turnaround.targetMinutes,
    45,
    "the stat target comes from the test, not a global default",
  );
  assert.equal(
    "price" in rft,
    false,
    "no price in the doctor's copy of the order either",
  );
});

// A duplicate is a pause, not a refusal: a repeat RFT after dialysis is legitimate.
test("LB-01: the same test again inside its window is paused with the earlier order", async () => {
  const res = await api("POST", "/laboratory/orders", doctor.accessToken, {
    patientId,
    testIds: [tests.RFT.id],
    clinicalIndication: "Repeat potassium",
    urgency: "urgent",
  });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, "DUPLICATE_ORDER");
  assert.equal(
    res.body.error.details.duplicates[0].orderNumber,
    rft.orderNumber,
  );
  assert.match(res.body.error.message, /already ordered for this patient/);
});

test("LB-01: the doctor can order it anyway, and cancel it before it runs", async () => {
  const body = ok(
    await api("POST", "/laboratory/orders", doctor.accessToken, {
      patientId,
      testIds: [tests.RFT.id],
      clinicalIndication: "Repeat potassium",
      urgency: "urgent",
      acknowledgeDuplicates: true,
    }),
    201,
  ).data;
  const extra = body.orders[0];

  const shortReason = await api(
    "POST",
    `/laboratory/orders/${extra.id}/cancel`,
    doctor.accessToken,
    { reason: "no" },
  );
  assert.equal(shortReason.status, 400);

  const cancelled = ok(
    await api(
      "POST",
      `/laboratory/orders/${extra.id}/cancel`,
      doctor.accessToken,
      {
        reason: "Ordered twice by mistake",
      },
    ),
  ).data;
  assert.equal(cancelled.status, "cancelled");
  assert.match(cancelled.cancelledByName, /Rajesh/);
});

// ---- LB-02: the queue ----
test("section 6.3: a doctor does not work the laboratory queue", async () => {
  assert.equal(
    (await api("GET", "/laboratory/queue", doctor.accessToken)).status,
    403,
  );
});

test("LB-02: stat requests sort above the older routine one, and cancelled ones are gone", async () => {
  const rows = ok(await api("GET", "/laboratory/queue", lab.accessToken)).data;
  const numbers = rows.map((r) => r.orderNumber);

  assert.ok(
    numbers.indexOf(rft.orderNumber) < numbers.indexOf(tsh.orderNumber),
  );
  assert.ok(
    numbers.indexOf(cbc.orderNumber) < numbers.indexOf(tsh.orderNumber),
  );
  assert.equal(
    rows.some((r) => r.status === "cancelled"),
    false,
  );

  const row = rows.find((r) => r.orderNumber === rft.orderNumber);
  assert.equal(row.patient.fullName, "Mohan Das");
  assert.equal(typeof row.turnaround.ageMinutes, "number");
});

// ---- LB-03: stages ----
test("LB-03: a stage cannot be skipped — no result without a collected sample", async () => {
  const res = await api(
    "POST",
    `/laboratory/orders/${rft.id}/stage`,
    lab.accessToken,
    { to: "completed" },
  );
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, "STAGE_SKIPPED");
});

test("LB-04: results cannot be entered before the test is running", async () => {
  const res = await api(
    "PUT",
    `/laboratory/orders/${rft.id}/results`,
    lab.accessToken,
    { values: { K: "4.0" } },
  );
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, "RESULTS_LOCKED");
});

test("Flow 3 step 3: the lab sees the indication and preparation before collecting", async () => {
  const order = ok(
    await api("GET", `/laboratory/orders/${rft.id}`, lab.accessToken),
  ).data;
  assert.match(order.clinicalIndication, /potassium/);
  assert.ok(order.test.container.length > 0);
  assert.ok(order.test.preparation.length > 0);
});

test("LB-03: collecting the sample issues its accession number", async () => {
  const collected = ok(
    await api("POST", `/laboratory/orders/${rft.id}/stage`, lab.accessToken, {
      to: "sample_collected",
    }),
  ).data;
  assert.equal(collected.status, "sample_collected");
  assert.match(collected.sampleId, /^SMP-\d{6}$/);
  assert.match(collected.sampleCollectedByName, /Sunita/);

  const running = ok(
    await api("POST", `/laboratory/orders/${rft.id}/stage`, lab.accessToken, {
      to: "in_progress",
    }),
  ).data;
  assert.equal(running.status, "in_progress");
  assert.deepEqual(
    running.stageHistory.map((s) => s.to),
    ["requested", "sample_collected", "in_progress"],
  );
});

test("section 6.3: the doctor cannot enter results", async () => {
  const res = await api(
    "PUT",
    `/laboratory/orders/${rft.id}/results`,
    doctor.accessToken,
    { values: { K: "4.0" } },
  );
  assert.equal(res.status, 403);
});

// ---- LB-04: results ----
test("LB-04: the entry form shows this patient's range beside each parameter", async () => {
  const order = ok(
    await api("GET", `/laboratory/orders/${rft.id}`, lab.accessToken),
  ).data;
  const creat = order.parameters.find((p) => p.code === "CREAT");
  // A 60-year-old man: the male adult band, not the female or paediatric one.
  assert.equal(creat.range.text, "0.7 – 1.3 mg/dL");
  assert.match(creat.range.basis, /male/);
  const k = order.parameters.find((p) => p.code === "K");
  assert.equal(k.criticalHigh, 6.5);
});

// "6,8" is locale-dependent; a half-saved panel would look complete to the next person.
test("LB-04: an unreadable value refuses the whole save", async () => {
  const res = await api(
    "PUT",
    `/laboratory/orders/${rft.id}/results`,
    lab.accessToken,
    {
      values: { UREA: "40", CREAT: "1.0", NA: "138", K: "6,8" },
    },
  );
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, "INVALID_RESULTS");
  assert.match(res.body.error.message, /Potassium/);

  const order = ok(
    await api("GET", `/laboratory/orders/${rft.id}`, lab.accessToken),
  ).data;
  assert.equal(order.results.length, 0, "nothing was saved");
});

test("LB-04: a critical potassium is flagged by the server, not by the browser", async () => {
  const body = ok(
    await api("PUT", `/laboratory/orders/${rft.id}/results`, lab.accessToken, {
      values: { UREA: "112", CREAT: "3.9", NA: "136", K: "6.9", CL: "" },
      labComment: "Sample not haemolysed. Repeat not required.",
    }),
  ).data;

  const k = body.order.results.find((r) => r.code === "K");
  assert.equal(k.flag, "criticalHigh");
  assert.equal(k.isCritical, true);
  assert.equal(k.rangeText, "3.5 – 5.1 mmol/L");

  const creat = body.order.results.find((r) => r.code === "CREAT");
  assert.equal(creat.flag, "high");

  assert.equal(body.interpretation.hasCritical, true);
  assert.deepEqual(body.interpretation.criticalParameters, ["Potassium"]);
  assert.deepEqual(body.interpretation.missingRequired, []);
  // Chloride left blank is optional, not a zero.
  assert.equal(
    body.order.results.some((r) => r.code === "CL"),
    false,
  );
});

// The one exception to urgency-then-age: a critical value only the lab knows about yet.
test("LB-02: a completed test holding a critical value goes to the very top of the queue", async () => {
  ok(
    await api("POST", `/laboratory/orders/${rft.id}/stage`, lab.accessToken, {
      to: "completed",
    }),
  );
  const rows = ok(await api("GET", "/laboratory/queue", lab.accessToken)).data;
  assert.equal(rows[0].orderNumber, rft.orderNumber);
  assert.equal(rows[0].hasCritical, true);
});

test("Flow 3 step 6: completion records the technician, and freezes the results", async () => {
  const order = ok(
    await api("GET", `/laboratory/orders/${rft.id}`, lab.accessToken),
  ).data;
  assert.equal(order.status, "completed");
  assert.match(order.performedByName, /Sunita/);

  const res = await api(
    "PUT",
    `/laboratory/orders/${rft.id}/results`,
    lab.accessToken,
    { values: { K: "4.1" } },
  );
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, "RESULTS_LOCKED");
});

// ---- The CBC: an incomplete panel and a bad sample -------------------------
test("LB-03: a panel with required values missing cannot be completed", async () => {
  ok(
    await api("POST", `/laboratory/orders/${cbc.id}/stage`, lab.accessToken, {
      to: "sample_collected",
    }),
  );
  ok(
    await api("POST", `/laboratory/orders/${cbc.id}/stage`, lab.accessToken, {
      to: "in_progress",
    }),
  );
  ok(
    await api("PUT", `/laboratory/orders/${cbc.id}/results`, lab.accessToken, {
      values: { HB: "8.1" },
    }),
  );

  const res = await api(
    "POST",
    `/laboratory/orders/${cbc.id}/stage`,
    lab.accessToken,
    { to: "completed" },
  );
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, "RESULTS_INCOMPLETE");
  assert.ok(res.body.error.details.missing.includes("Platelet count"));
});

test("LB-03: reporting straight from in progress is a skipped stage", async () => {
  const res = await api(
    "POST",
    `/laboratory/orders/${cbc.id}/stage`,
    lab.accessToken,
    { to: "reported" },
  );
  assert.equal(res.body.error.code, "STAGE_SKIPPED");
});

// The one sanctioned step back; the rejection stays on the order.
test("LB-03: a clotted sample is rejected back to requested, discarding its results", async () => {
  const before = ok(
    await api("GET", `/laboratory/orders/${cbc.id}`, lab.accessToken),
  ).data;
  const oldSample = before.sampleId;

  const body = ok(
    await api(
      "POST",
      `/laboratory/orders/${cbc.id}/reject-sample`,
      lab.accessToken,
      {
        reason: "Sample clotted in the tube",
      },
    ),
  ).data;

  assert.equal(body.status, "requested");
  assert.equal(body.results.length, 0);
  assert.equal(body.sampleId, "");
  assert.equal(body.sampleRejections.length, 1);
  assert.equal(body.sampleRejections[0].sampleId, oldSample);
  assert.match(body.stageHistory.at(-1).note, /1 entered result discarded/);
});

test("LB-03: a completed test cannot have its sample rejected", async () => {
  const res = await api(
    "POST",
    `/laboratory/orders/${rft.id}/reject-sample`,
    lab.accessToken,
    {
      reason: "Changed my mind about it",
    },
  );
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, "CANNOT_REJECT_SAMPLE");
});

// ---- LB-05: reporting, the record, and critical results ----
test("LB-05: a result is not in the record until it is reported", async () => {
  const record = ok(
    await api("GET", `/records/${patientId}`, doctor.accessToken),
  ).data;
  assert.equal(record.labResults.length, 0);
  assert.ok(
    record.pendingLabOrders.some((o) => o.orderNumber === rft.orderNumber),
  );
});

test("LB-05: reporting a critical result raises it to the ordering doctor", async () => {
  const body = ok(
    await api("POST", `/laboratory/orders/${rft.id}/stage`, lab.accessToken, {
      to: "reported",
    }),
  ).data;
  assert.equal(body.status, "reported");
  assert.match(body.reportedByName, /Sunita/);
  assert.equal(body.critical.status, "unacknowledged");
  assert.equal(body.critical.escalationLevel, 1);
  assert.match(
    body.critical.escalations[0].notified[0],
    /Rajesh.*ordering doctor/,
  );
});

test("section 7.3: a reported result cannot be returned to an earlier state", async () => {
  const back = await api(
    "POST",
    `/laboratory/orders/${rft.id}/stage`,
    lab.accessToken,
    { to: "in_progress" },
  );
  assert.equal(back.status, 409);
  assert.equal(back.body.error.code, "REPORTED_IS_FINAL");

  const edit = await api(
    "PUT",
    `/laboratory/orders/${rft.id}/results`,
    lab.accessToken,
    { values: { K: "4.0" } },
  );
  assert.equal(edit.body.error.code, "RESULTS_LOCKED");

  const cancel = await api(
    "POST",
    `/laboratory/orders/${rft.id}/cancel`,
    doctor.accessToken,
    {
      reason: "Result looks wrong to me",
    },
  );
  assert.equal(cancel.body.error.code, "CANNOT_CANCEL");
});

test("section 7.3, defence in depth: the model itself refuses to change a reported result", async () => {
  const { LabOrderModel } =
    await import("../../src/modules/laboratory/laboratory.model.js");
  const doc = await LabOrderModel.findById(rft.id);
  doc.results[0].valueText = "4.0";
  doc.markModified("results");
  await assert.rejects(() => doc.save(), /reported result is final/);
});

test("LB-05: the reported result is in the doctor's record, flagged", async () => {
  const record = ok(
    await api("GET", `/records/${patientId}`, doctor.accessToken),
  ).data;
  const r = record.labResults.find((x) => x.orderNumber === rft.orderNumber);
  assert.ok(r);
  assert.equal(r.results.find((x) => x.code === "K").flag, "criticalHigh");
  assert.equal(r.criticalStatus, "unacknowledged");
});

test("OP-01: the consultation context shows recent results and what is still pending", async () => {
  const ctx = ok(
    await api("GET", `/consultations/context/${patientId}`, doctor.accessToken),
  ).data;
  assert.ok(
    ctx.recentLabResults.some((r) => r.orderNumber === rft.orderNumber),
  );
  assert.ok(
    ctx.pendingLabOrders.some((r) => r.orderNumber === cbc.orderNumber),
  );
});

test("MR-02: the nurse's record includes lab results", async () => {
  const record = ok(
    await api("GET", `/records/${patientId}`, nurse.accessToken),
  ).data;
  assert.equal(record.scope, "nursing");
  assert.ok(record.labResults.length > 0);
});

// Section 6.4: laboratory staff cannot read diagnoses or treatment plans.
test("MR-03: the laboratory's record has prior results and no diagnosis or plan", async () => {
  const res = await api("GET", `/records/${patientId}`, lab.accessToken);
  const record = ok(res).data;
  assert.equal(record.scope, "laboratory");
  assert.ok(record.labResults.length > 0);
  assert.equal(record.consultations.length, 0);
  assert.deepEqual(record.diagnosisHistory, []);

  const raw = JSON.stringify(res.body);
  assert.equal(raw.includes("Chronic kidney disease"), false);
  assert.equal(raw.includes("dialysis referral"), false);
});

test("MR-04: the pharmacist's record carries no lab results", async () => {
  const record = ok(
    await api("GET", `/records/${patientId}`, pharmacist.accessToken),
  ).data;
  assert.deepEqual(record.labResults, []);
});

test("LB-05: the critical result is at the top of the doctor's inbox", async () => {
  const inbox = ok(
    await api("GET", "/laboratory/inbox", doctor.accessToken),
  ).data;
  assert.equal(inbox.scope, "mine");
  assert.equal(inbox.critical[0].orderNumber, rft.orderNumber);
  assert.ok(inbox.pending.some((o) => o.orderNumber === cbc.orderNumber));
});

test("the lab can record the telephone call, including whether it was read back", async () => {
  const body = ok(
    await api(
      "POST",
      `/laboratory/orders/${rft.id}/communications`,
      lab.accessToken,
      {
        to: "Dr Rajesh",
        method: "phone",
        readBack: true,
        note: "Read back 6.9 correctly",
      },
    ),
  ).data;
  assert.equal(body.critical.communications.length, 1);
  assert.equal(body.critical.communications[0].readBack, true);
  // Telling someone is not the same as them taking responsibility.
  assert.equal(body.critical.status, "unacknowledged");
});

test("the laboratory cannot close its own critical call, and neither can a nurse", async () => {
  const note = { note: "Informed the ward about the potassium" };
  assert.equal(
    (
      await api(
        "POST",
        `/laboratory/orders/${rft.id}/acknowledge`,
        lab.accessToken,
        note,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await api(
        "POST",
        `/laboratory/orders/${rft.id}/acknowledge`,
        nurse.accessToken,
        note,
      )
    ).status,
    403,
  );
});

// ---- Escalation -------------------------------------------------------------
test("an unacknowledged critical result is not escalated before its window", async () => {
  const { sweep } =
    await import("../../src/modules/laboratory/labEscalation.js");
  const escalated = await sweep({ now: new Date(Date.now() + 5 * 60000) });
  assert.equal(escalated.length, 0);
});

test("after the window it widens to the department", async () => {
  const { sweep } =
    await import("../../src/modules/laboratory/labEscalation.js");
  const at = new Date(Date.now() + 31 * 60000);
  const escalated = await sweep({ now: at });
  assert.equal(escalated.length, 1);
  assert.equal(escalated[0].critical.escalationLevel, 2);
  const notified = escalated[0].critical.escalations
    .at(-1)
    .notified.join(" | ");
  assert.match(notified, /ordering doctor/);
  assert.match(notified, /1 doctor in the department/);

  // A second sweep at the same moment — another API instance — does nothing.
  assert.equal((await sweep({ now: at })).length, 0);
});

test("and keeps widening, to every doctor, until someone acknowledges it", async () => {
  const { sweep } =
    await import("../../src/modules/laboratory/labEscalation.js");
  const escalated = await sweep({ now: new Date(Date.now() + 62 * 60000) });
  assert.equal(escalated.length, 1);
  assert.equal(escalated[0].critical.escalationLevel, 3);
  assert.match(
    escalated[0].critical.escalations.at(-1).notified.join(" "),
    /every doctor in the hospital/,
  );
});

test('LB-05: acknowledging needs a sentence, not "seen"', async () => {
  const res = await api(
    "POST",
    `/laboratory/orders/${rft.id}/acknowledge`,
    doctor.accessToken,
    { note: "seen" },
  );
  assert.equal(res.status, 400);
});

test("LB-05: a doctor in the department acknowledges it with what they are doing", async () => {
  const body = ok(
    await api(
      "POST",
      `/laboratory/orders/${rft.id}/acknowledge`,
      colleague.accessToken,
      {
        note: "Patient recalled. ECG, calcium gluconate and insulin-dextrose given; repeat potassium in 2 hours.",
      },
    ),
  ).data;
  assert.equal(body.critical.status, "acknowledged");
  assert.match(body.critical.acknowledgedByName, /Farah/);

  const again = await api(
    "POST",
    `/laboratory/orders/${rft.id}/acknowledge`,
    doctor.accessToken,
    {
      note: "Also seen by the ordering doctor",
    },
  );
  assert.equal(again.body.error.code, "ALREADY_ACKNOWLEDGED");
});

test("an acknowledged result stops escalating", async () => {
  const { sweep } =
    await import("../../src/modules/laboratory/labEscalation.js");
  assert.equal(
    (await sweep({ now: new Date(Date.now() + 200 * 60000) })).length,
    0,
  );
});

// ---- Abnormal but not critical, and trends ---------------------------------
test("an abnormal result waits in the doctor's inbox until reviewed", async () => {
  for (const to of ["sample_collected", "in_progress"]) {
    ok(
      await api("POST", `/laboratory/orders/${tsh.id}/stage`, lab.accessToken, {
        to,
      }),
    );
  }
  ok(
    await api("PUT", `/laboratory/orders/${tsh.id}/results`, lab.accessToken, {
      values: { TSH: "7.8" },
    }),
  );
  ok(
    await api("POST", `/laboratory/orders/${tsh.id}/stage`, lab.accessToken, {
      to: "completed",
    }),
  );
  const reported = ok(
    await api("POST", `/laboratory/orders/${tsh.id}/stage`, lab.accessToken, {
      to: "reported",
    }),
  ).data;
  assert.equal(reported.critical.status, "none", "high but not a panic value");

  let inbox = ok(
    await api("GET", "/laboratory/inbox", doctor.accessToken),
  ).data;
  assert.ok(inbox.needsReview.some((o) => o.orderNumber === tsh.orderNumber));

  ok(
    await api(
      "POST",
      `/laboratory/orders/${tsh.id}/review`,
      doctor.accessToken,
    ),
  );
  inbox = ok(await api("GET", "/laboratory/inbox", doctor.accessToken)).data;
  assert.equal(
    inbox.needsReview.some((o) => o.orderNumber === tsh.orderNumber),
    false,
  );
  assert.ok(inbox.reported.some((o) => o.orderNumber === tsh.orderNumber));
});

// Delta check: a repeat renal panel shows the prior result and flags the 41% creatinine rise.
test("MR-03 and the delta check: a repeat test shows the prior result and the change", async () => {
  const repeat = ok(
    await api("POST", "/laboratory/orders", doctor.accessToken, {
      patientId,
      testIds: [tests.RFT.id],
      clinicalIndication: "Repeat after treatment",
      urgency: "urgent",
      acknowledgeDuplicates: true,
    }),
    201,
  ).data.orders[0];

  for (const to of ["sample_collected", "in_progress"]) {
    ok(
      await api(
        "POST",
        `/laboratory/orders/${repeat.id}/stage`,
        lab.accessToken,
        { to },
      ),
    );
  }
  const saved = ok(
    await api(
      "PUT",
      `/laboratory/orders/${repeat.id}/results`,
      lab.accessToken,
      {
        values: { UREA: "118", CREAT: "5.5", NA: "137", K: "5.0" },
      },
    ),
  ).data;

  assert.equal(saved.order.prior.length, 1);
  assert.equal(saved.order.prior[0].orderNumber, rft.orderNumber);

  // Ordered without a consultation, it must still carry the doctor's department,
  // or level-2 escalation would reach nobody beyond the ordering doctor.
  const { LabOrderModel } =
    await import("../../src/modules/laboratory/laboratory.model.js");
  const stored = await LabOrderModel.findById(repeat.id);
  assert.equal(String(stored.departmentId), deptId);

  const creat = saved.order.results.find((r) => r.code === "CREAT");
  assert.equal(creat.delta.previousValue, 3.9);
  assert.equal(creat.delta.significant, true);
  assert.ok(saved.interpretation.significantDeltas.includes("Creatinine"));

  const k = saved.order.results.find((r) => r.code === "K");
  assert.equal(k.flag, "normal");
  assert.equal(k.delta.direction, "down");
});

test("an order keeps the definition it was placed against when the catalogue changes", async () => {
  const rftDef = ok(
    await api("GET", "/laboratory/tests", admin.accessToken),
  ).data.find((t) => t.code === "RFT");
  const parameters = rftDef.parameters.map((p) =>
    p.code === "K"
      ? {
          ...p,
          ranges: [
            {
              sex: "any",
              ageMinYears: 0,
              ageMaxYears: null,
              low: 3.6,
              high: 5.3,
            },
          ],
        }
      : p,
  );
  ok(
    await api("PATCH", `/laboratory/tests/${rftDef.id}`, admin.accessToken, {
      parameters,
    }),
  );

  const old = ok(
    await api("GET", `/laboratory/orders/${rft.id}`, doctor.accessToken),
  ).data;
  assert.equal(
    old.results.find((r) => r.code === "K").rangeText,
    "3.5 – 5.1 mmol/L",
  );
  assert.equal(
    old.parameters.find((p) => p.code === "K").range.text,
    "3.5 – 5.1 mmol/L",
  );
});

// ---- Dashboard and audit ----
test("the dashboard shows pending tests to the lab and doctors, and not to reception", async () => {
  const labTiles = ok(await api("GET", "/dashboard/summary", lab.accessToken))
    .data.tiles;
  assert.equal(typeof labTiles.lab.pending, "number");
  assert.ok(labTiles.lab.pending >= 2);

  const receptionTiles = ok(
    await api("GET", "/dashboard/summary", reception.accessToken),
  ).data.tiles;
  assert.equal(receptionTiles.lab, undefined);
});

test("every laboratory event is in the audit trail", async () => {
  const wanted = [
    "lab.order",
    "lab.order.cancel",
    "lab.stage",
    "lab.sample.reject",
    "lab.results.save",
    "lab.report",
    "lab.critical.communicated",
    "lab.critical.acknowledged",
    "lab.catalogue.update",
  ];
  await eventually(async () => {
    const body = ok(await api("GET", "/audit?limit=200", admin.accessToken));
    const actions = new Set(body.data.map((e) => e.action));
    return wanted.every((a) => actions.has(a));
  });
});

test("MR-05: a laboratory order cannot be deleted", async () => {
  const { LabOrderModel } =
    await import("../../src/modules/laboratory/laboratory.model.js");
  await assert.rejects(
    () => LabOrderModel.findOneAndDelete({ _id: rft.id }),
    /append-only/,
  );
});
