import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { startHarness, ok, eventually } from "./harness.js";

/**
 * Phase 13 gate: the remaining gaps. Credit notes and refunds on finalised bills, a removed
 * charge staying off a refreshed draft, fluid balance, editing rooms and beds, and patient
 * corrections that can clear an ABHA number and are checked for duplicates.
 */
let h;
let admin;
let doctor;
let nurse;
let reception;
let billing;
let deptId;
let patient;
let bill;
let admission;
let beds;
let roomId;

const api = (method, path, token, body) =>
  h.api(method, `/api/v1${path}`, { token, body });
const code = (res) => res.body?.error?.code;

async function provision({ employeeId, firstName, role, departmentId }) {
  const email = `${firstName.toLowerCase()}@cgh.test`;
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
  return { ...live.data, id: created.data.user.id };
}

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
    await h.api("POST", "/api/v1/auth/login", {
      body: {
        identifier: "ADM001",
        password: "AdminPassword123",
        deviceId: "admin-device-01",
      },
    }),
  ).data;

  deptId = ok(
    await api("POST", "/departments", admin.accessToken, {
      name: "General Medicine",
      code: "MED",
      consultationFee: 500,
    }),
    201,
  ).data.id;

  doctor = await provision({
    employeeId: "DOC001",
    firstName: "Rajesh",
    role: "doctor",
    departmentId: deptId,
  });
  nurse = await provision({
    employeeId: "NUR001",
    firstName: "Meera",
    role: "nurse",
    departmentId: deptId,
  });
  reception = await provision({
    employeeId: "REC001",
    firstName: "Deepak",
    role: "receptionist",
  });
  billing = await provision({
    employeeId: "BIL001",
    firstName: "Lakshmi",
    role: "billing",
  });

  patient = ok(
    await api("POST", "/patients", reception.accessToken, {
      firstName: "Sunita",
      lastName: "Sharma",
      gender: "female",
      dateOfBirth: "1991-07-04",
      mobile: "9845023456",
    }),
    201,
  ).data;

  // A signed consultation is the ₹500 charge the bill is built from.
  const consult = ok(
    await api("POST", "/consultations", doctor.accessToken, {
      patientId: patient.id,
      type: "opd",
    }),
    201,
  ).data;
  ok(
    await api("PATCH", `/consultations/${consult.id}`, doctor.accessToken, {
      chiefComplaint: "Epigastric pain",
      diagnoses: [
        { description: "Acute gastritis", type: "provisional", isPrimary: true },
      ],
    }),
  );
  ok(await api("POST", `/consultations/${consult.id}/sign`, doctor.accessToken));

  const ward = ok(
    await api("POST", "/beds/wards", admin.accessToken, {
      name: "Medical Ward A",
      code: "MWA",
      type: "general",
      departmentId: deptId,
      dailyCharge: 1500,
    }),
    201,
  ).data;
  roomId = ok(
    await api("POST", "/beds/rooms", admin.accessToken, {
      wardId: ward.id,
      number: "MWA-01",
      type: "general",
    }),
    201,
  ).data.id;
  ok(
    await api("POST", "/beds/bulk", admin.accessToken, {
      roomId,
      prefix: "MWA-01-",
      from: 1,
      to: 2,
    }),
    201,
  );
  beds = ok(
    await api("GET", `/beds?wardId=${ward.id}&limit=10`, admin.accessToken),
  ).data;
});

after(async () => {
  await h?.stop();
});

// ---- A removed charge stays off a refreshed draft ------------------------------

test("REFRESH: a charge removed from a draft does not come back when the draft is refreshed", async () => {
  const service = ok(
    await api("POST", "/billing/tariff", admin.accessToken, {
      code: "ECG",
      name: "ECG (12-lead)",
      category: "service",
      price: 300,
    }),
    201,
  ).data;
  bill = ok(
    await api("POST", "/billing/bills", billing.accessToken, {
      patientId: patient.id,
      billType: "opd",
    }),
    201,
  ).data;
  bill = ok(
    await api("POST", `/billing/bills/${bill.id}/services`, billing.accessToken, {
      tariffId: service.id,
      quantity: 1,
    }),
  ).data;
  assert.equal(bill.total, 800);

  const consultation = bill.lines.find((l) => l.category === "consultation");
  ok(
    await api(
      "POST",
      `/billing/bills/${bill.id}/lines/${consultation.id}/remove`,
      billing.accessToken,
      { reason: "Review visit, no consultation fee" },
    ),
  );
  const refreshed = ok(
    await api("POST", `/billing/bills/${bill.id}/refresh`, billing.accessToken),
  ).data;
  assert.equal(refreshed.total, 300, "the removed consultation stays off");
  assert.ok(
    !refreshed.lines.some((l) => l.category === "consultation"),
    "and is not re-added",
  );
  bill = refreshed;
});

// ---- Credit notes and refunds ---------------------------------------------------

test("CREDIT NOTE: a draft cannot be credited; billing asks, administration decides", async () => {
  const onDraft = await api(
    "POST",
    `/billing/bills/${bill.id}/credit-notes`,
    billing.accessToken,
    { amount: 100, reason: "ECG charged but not done" },
  );
  assert.equal(onDraft.status, 409);
  assert.equal(code(onDraft), "BILL_NOT_CREDITABLE");

  ok(await api("POST", `/billing/bills/${bill.id}/finalise`, billing.accessToken));
  bill = ok(
    await api("POST", `/billing/bills/${bill.id}/payments`, billing.accessToken, {
      amount: 300,
      method: "cash",
    }),
    201,
  ).data;
  assert.equal(bill.status, "paid");

  const tooMuch = await api(
    "POST",
    `/billing/bills/${bill.id}/credit-notes`,
    billing.accessToken,
    { amount: 400, reason: "ECG charged but not done" },
  );
  assert.equal(tooMuch.status, 400);
  assert.equal(code(tooMuch), "CREDIT_EXCEEDS_BILL");

  const noReason = await api(
    "POST",
    `/billing/bills/${bill.id}/credit-notes`,
    billing.accessToken,
    { amount: 300, reason: "wrong" },
  );
  assert.equal(noReason.status, 400);

  bill = ok(
    await api(
      "POST",
      `/billing/bills/${bill.id}/credit-notes`,
      billing.accessToken,
      { amount: 300, reason: "ECG charged but the machine was down" },
    ),
    201,
  ).data;
  const cn = bill.creditNotes[0];
  assert.match(cn.creditNoteNumber, /^CRN-\d{6}$/);
  assert.equal(cn.status, "pending");
  assert.equal(bill.netTotal, 300, "not applied until approved");
  const pendingRow = ok(
    await api("GET", `/billing/bills?patientId=${patient.id}`, billing.accessToken),
  ).data.find((r) => r.id === bill.id);
  assert.equal(pendingRow.creditNotePending, true);

  const twice = await api(
    "POST",
    `/billing/bills/${bill.id}/credit-notes`,
    billing.accessToken,
    { amount: 50, reason: "Another correction on the same bill" },
  );
  assert.equal(code(twice), "CREDIT_NOTE_PENDING");

  // The admin's dashboard counts it as waiting.
  const dash = ok(await api("GET", "/dashboard/summary", admin.accessToken))
    .data;
  assert.equal(dash.tiles.billing.approvalsWaiting, 1);

  const byBilling = await api(
    "POST",
    `/billing/bills/${bill.id}/credit-notes/${cn.id}/decision`,
    billing.accessToken,
    { approve: true },
  );
  assert.equal(byBilling.status, 403);

  bill = ok(
    await api(
      "POST",
      `/billing/bills/${bill.id}/credit-notes/${cn.id}/decision`,
      admin.accessToken,
      { approve: true, note: "Confirmed with the cardiology tech" },
    ),
  ).data;
  assert.equal(bill.creditNotes[0].status, "approved");
  assert.equal(bill.credited, 300);
  assert.equal(bill.netTotal, 0);
  assert.equal(bill.balanceDue, 0);
  assert.equal(bill.refundDue, 300, "the ₹300 paid is now owed back");
  assert.equal(bill.status, "paid");

  // The bills list carries it too, so the row can say a refund is owed.
  const row = ok(
    await api("GET", `/billing/bills?patientId=${patient.id}`, billing.accessToken),
  ).data.find((r) => r.id === bill.id);
  assert.equal(row.refundDue, 300);
  assert.equal(row.creditNotePending, false);
});

test("REFUND: pays back no more than is owed, with a reference, and leaves a slip", async () => {
  const noRef = await api(
    "POST",
    `/billing/bills/${bill.id}/refunds`,
    billing.accessToken,
    { amount: 300, method: "upi", reason: "ECG not done" },
  );
  assert.equal(noRef.status, 400);
  assert.equal(code(noRef), "REFERENCE_REQUIRED");

  const over = await api(
    "POST",
    `/billing/bills/${bill.id}/refunds`,
    billing.accessToken,
    { amount: 500, method: "cash", reason: "ECG not done" },
  );
  assert.equal(over.status, 409);
  assert.equal(code(over), "REFUND_EXCEEDS_DUE");

  const res = ok(
    await api("POST", `/billing/bills/${bill.id}/refunds`, billing.accessToken, {
      amount: 300,
      method: "upi",
      reference: "UPI-4471",
      reason: "ECG not done",
    }),
    201,
  ).data;
  assert.match(res.refund.refundNumber, /^RFD-\d{6}$/);
  assert.equal(res.refundDue, 0);
  assert.equal(res.refunded, 300);
  assert.equal(res.refunds.length, 1);

  const slip = ok(
    await api(
      "GET",
      `/billing/refunds/${res.refund.id}/receipt`,
      billing.accessToken,
    ),
  ).data;
  assert.equal(slip.refund.amount, 300);
  assert.match(slip.amountInWords, /Three Hundred/);
  assert.equal(slip.patient.fullName ?? slip.patient.name, "Sunita Sharma");

  const again = await api(
    "POST",
    `/billing/bills/${bill.id}/refunds`,
    billing.accessToken,
    { amount: 1, method: "cash", reason: "ECG not done" },
  );
  assert.equal(code(again), "REFUND_EXCEEDS_DUE");

  const { AuditLogModel } =
    await import("../../src/modules/audit/audit.model.js");
  for (const action of [
    "billing.credit_note.request",
    "billing.credit_note.decision",
    "billing.refund.record",
  ]) {
    await eventually(() => AuditLogModel.exists({ action }));
  }
});

test("REPORT: the billing report shows credit notes, refunds and collections after refunds", async () => {
  const report = ok(
    await api("GET", "/reports/billing?preset=today", admin.accessToken),
  ).data;
  const tile = (label) => report.summary.find((s) => s.label === label)?.value;
  assert.equal(tile("Credit notes"), 300);
  assert.equal(tile("Refunded"), 300);
  assert.equal(tile("Collected"), 300);
  assert.equal(tile("Collected after refunds"), 0);
});

test("VOID: a voided payment after a refund is owed again, and the bill takes payment", async () => {
  const payment = bill.payments.find((p) => !p.isVoid);
  const res = ok(
    await api(
      "POST",
      `/billing/payments/${payment.id}/void`,
      billing.accessToken,
      { reason: "UPI transfer reversed by the bank" },
    ),
  ).data;
  // ₹300 billed, ₹300 credited, ₹300 refunded, and the ₹300 paid never arrived.
  assert.equal(res.netTotal, 0);
  assert.equal(res.refundDue, 0);
  assert.equal(res.balanceDue, 300, "the refund was paid out of money never received");
  assert.equal(res.status, "finalised");
});

// ---- Fluid balance --------------------------------------------------------------

test("FLUIDS: intake and output over the last 24 hours reach the bedside chart", async () => {
  admission = ok(
    await api("POST", "/admissions", doctor.accessToken, {
      patientId: patient.id,
      bedId: beds[0].id,
      reason: "Persistent vomiting, needs IV fluids",
    }),
    201,
  ).data;

  const empty = ok(
    await api("GET", `/nursing/bedside/${admission.id}`, nurse.accessToken),
  ).data;
  assert.equal(empty.fluidBalance.intakeMl, null, "nothing recorded is not 0 mL");
  assert.equal(empty.fluidBalance.balanceMl, null);

  for (const set of [
    { oralIntakeMl: 200, ivIntakeMl: 500 },
    { oralIntakeMl: 150, urineOutputMl: 400 },
  ]) {
    ok(
      await api("POST", "/nursing/observations", nurse.accessToken, {
        admissionId: admission.id,
        respiratoryRate: 16,
        ...set,
      }),
      201,
    );
  }
  const chart = ok(
    await api("GET", `/nursing/bedside/${admission.id}`, nurse.accessToken),
  ).data;
  assert.deepEqual(
    {
      oral: chart.fluidBalance.oralIntakeMl,
      iv: chart.fluidBalance.ivIntakeMl,
      intake: chart.fluidBalance.intakeMl,
      output: chart.fluidBalance.outputMl,
      balance: chart.fluidBalance.balanceMl,
    },
    { oral: 350, iv: 500, intake: 850, output: 400, balance: 450 },
  );
  assert.equal(chart.observations[0].vitals.oralIntakeMl, 150);
});

// ---- The ward chooses a nurse by name; a reserved bed says what it is held for ----

test("NURSES: the ward can list its nurses to assign one; reception cannot", async () => {
  const names = (res) => ok(res).data.map((n) => n.fullName);
  assert.deepEqual(names(await api("GET", "/users/nurses", doctor.accessToken)), [
    "Meera Test",
  ]);
  assert.deepEqual(names(await api("GET", "/users/nurses", nurse.accessToken)), [
    "Meera Test",
  ]);
  assert.equal(
    (await api("GET", "/users/nurses", reception.accessToken)).status,
    403,
  );
});

test("RESERVE: a reserved bed keeps its note until it is released", async () => {
  const reserved = ok(
    await api("PATCH", `/beds/${beds[1].id}/status`, admin.accessToken, {
      status: "reserved",
      maintenanceNote: "Held for the ICU step-down at 6 pm",
    }),
  ).data;
  assert.equal(reserved.status, "reserved");
  assert.equal(reserved.maintenanceNote, "Held for the ICU step-down at 6 pm");
  const released = ok(
    await api("PATCH", `/beds/${beds[1].id}/status`, admin.accessToken, {
      status: "available",
    }),
  ).data;
  assert.equal(released.maintenanceNote, "");
});

// ---- Rooms and beds can be corrected after they are built -----------------------

test("BEDS: a bed's charge and equipment and a room's type can be edited; an occupied bed stays in use", async () => {
  const bed = ok(
    await api("PATCH", `/beds/${beds[1].id}`, admin.accessToken, {
      dailyCharge: 2500,
      hasOxygen: true,
    }),
  ).data;
  assert.equal(bed.dailyCharge, 2500);
  assert.equal(bed.features.oxygen, true);

  const renumber = await api("PATCH", `/beds/${beds[1].id}`, admin.accessToken, {
    number: "X-1",
  });
  assert.equal(renumber.status, 400, "a bed number is not editable");

  const occupied = await api("PATCH", `/beds/${beds[0].id}`, admin.accessToken, {
    isActive: false,
  });
  assert.equal(occupied.status, 409);
  assert.equal(code(occupied), "BED_OCCUPIED");

  const room = ok(
    await api("PATCH", `/beds/rooms/${roomId}`, admin.accessToken, {
      type: "semi-private",
      dailyCharge: 1800,
    }),
  ).data;
  assert.equal(room.type, "semi-private");

  const byNurse = await api("PATCH", `/beds/${beds[1].id}`, nurse.accessToken, {
    dailyCharge: 1,
  });
  assert.equal(byNurse.status, 403);
});

// ---- Patient corrections ----------------------------------------------------------

test("PATIENT: an ABHA number can be cleared, and an edit that makes a duplicate needs confirming", async () => {
  const withAbha = ok(
    await api("PATCH", `/patients/${patient.id}`, reception.accessToken, {
      abhaNumber: "12345678901234",
    }),
  ).data;
  assert.equal(withAbha.abhaNumber, "12345678901234");
  const cleared = ok(
    await api("PATCH", `/patients/${patient.id}`, reception.accessToken, {
      abhaNumber: "",
    }),
  ).data;
  assert.equal(cleared.abhaNumber, "");
  // Re-saving a patient's own name and number never matches the patient themself.
  ok(
    await api("PATCH", `/patients/${patient.id}`, reception.accessToken, {
      firstName: "Sunita",
      mobile: "9845023456",
    }),
  );

  const other = ok(
    await api("POST", "/patients", reception.accessToken, {
      firstName: "Kavya",
      lastName: "Reddy",
      gender: "female",
      dateOfBirth: "1991-07-04",
      mobile: "9845099999",
    }),
    201,
  ).data;
  const change = {
    firstName: "Sunita",
    lastName: "Sharma",
    mobile: "9845023456",
  };
  const refused = await api(
    "PATCH",
    `/patients/${other.id}`,
    reception.accessToken,
    change,
  );
  assert.equal(refused.status, 409);
  assert.equal(code(refused), "POSSIBLE_DUPLICATE");
  assert.equal(refused.body.error.details.matches[0].id, patient.id);

  ok(
    await api("PATCH", `/patients/${other.id}`, reception.accessToken, {
      ...change,
      confirmedNotDuplicate: true,
    }),
  );

});
