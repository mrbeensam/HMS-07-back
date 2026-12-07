import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { startHarness, ok } from "./harness.js";

/**
 * Tenant isolation: hospital A's users hit every id route, list filter and body reference with
 * hospital B's real ids; each must be refused and leave B's data unchanged. B's names carry
 * sentinel words so a leak shows as text. A route missing from the tables fails the coverage test.
 */
let h;
const A = {};
const B = {};

const api = (method, p, token, body) =>
  h.api(method, `/api/v1${p}`, { token, body });

const CALM = {
  respiratoryRate: 16,
  spo2: 97,
  onOxygen: false,
  systolic: 120,
  pulse: 75,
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
const SBAR = {
  fromShift: "morning",
  toShift: "evening",
  situation: "Day two of admission for pneumonia",
  background: "Admitted yesterday, on IV antibiotics",
  assessment: "Improving, still febrile in the evenings",
  recommendation: "Hourly observations, chase blood cultures",
};

const SPEC = {
  A: {
    name: "Alpha General Hospital",
    code: "AGH",
    word: "Alpha",
    mobile: "987650000",
    staff: {
      admin: "Arvind",
      doctor: "Arjun",
      nurse: "Anjali",
      lab: "Aditya",
      pharmacist: "Amir",
      reception: "Aarti",
      store: "Akash",
      billing: "Asha",
      spare: "Asif",
    },
    patients: ["Anita", "Ajay", "Amala", "Arun", "Avani"],
  },
  B: {
    name: "Bravo General Hospital",
    code: "BGH",
    word: "Bravo",
    mobile: "987651000",
    extraSample: true,
    staff: {
      admin: "Bosco",
      doctor: "Bharat",
      nurse: "Bhavna",
      lab: "Bhushan",
      pharmacist: "Bilal",
      reception: "Bina",
      store: "Brij",
      billing: "Bela",
      spare: "Balwant",
    },
    patients: ["Bakul", "Bhanu", "Bijoy", "Brinda", "Babita"],
  },
};

/** Text that can only have come from hospital B. */
const SENTINELS = [
  SPEC.B.word,
  SPEC.B.code,
  ...Object.values(SPEC.B.staff),
  ...SPEC.B.patients,
];

async function login(email, password, deviceId) {
  return await h.api("POST", "/api/v1/auth/login", {
    body: { email, password, deviceId, deviceName: "Test" },
  });
}

async function seedHospital(into, s) {
  const { HospitalModel } =
    await import("../../src/modules/hospital/hospital.model.js");
  const { UserModel, hashPassword } =
    await import("../../src/modules/user/user.model.js");
  const { defaultPermissionsFor, ROLES } =
    await import("../../src/config/roles.js");
  const { todayIn, addDays } = await import("../../src/utils/hospitalTime.js");
  const code = s.code.toLowerCase();
  const call = async (method, p, token, body, status = 200) =>
    ok(await api(method, p, token, body), status).data;

  const hospital = await HospitalModel.create({
    name: s.name,
    code: s.code,
    approvalStatus: "approved",
    approvedAt: new Date(),
    isActive: true,
    timezone: "Asia/Kolkata",
  });
  const adminEmail = `admin@${code}.test`;
  await UserModel.create({
    hospitalId: hospital._id,
    employeeId: "ADM001",
    firstName: s.staff.admin,
    lastName: s.word,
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
  const admin = into.admin.accessToken;

  into.dept = (
    await call(
      "POST",
      "/departments",
      admin,
      { name: `${s.word} Medicine`, code: "MED", consultationFee: 500 },
      201,
    )
  ).id;

  const provision = async (key, employeeId, role, departmentId) => {
    const firstName = s.staff[key];
    const email = `${firstName.toLowerCase()}@${code}.test`;
    const created = ok(
      await api("POST", "/users", admin, {
        employeeId,
        firstName,
        lastName: s.word,
        email,
        role,
        departmentId,
      }),
      201,
    ).data;
    const device = `${code}-${employeeId}-device`.toLowerCase();
    const first = ok(
      await login(email, created.temporaryPassword, device),
    ).data;
    ok(
      await api("POST", "/auth/change-password", first.accessToken, {
        currentPassword: created.temporaryPassword,
        newPassword: `${firstName}Password123`,
        deviceId: device,
      }),
    );
    into[key] = ok(await login(email, `${firstName}Password123`, device)).data;
    into[`${key}Id`] = created.user.id;
  };
  await provision("doctor", "DOC001", "doctor", into.dept);
  await provision("nurse", "NUR001", "nurse");
  await provision("lab", "LAB001", "lab");
  await provision("pharmacist", "PHA001", "pharmacy");
  await provision("reception", "REC001", "receptionist");
  await provision("store", "INV001", "inventory");
  await provision("billing", "BIL001", "billing");
  const { doctor, nurse, lab, pharmacist, reception, store, billing } =
    Object.fromEntries(
      [
        "doctor",
        "nurse",
        "lab",
        "pharmacist",
        "reception",
        "store",
        "billing",
      ].map((k) => [k, into[k].accessToken]),
    );

  into.spare = (
    await call(
      "POST",
      "/users",
      admin,
      {
        employeeId: "SPR001",
        firstName: s.staff.spare,
        lastName: s.word,
        email: `${s.staff.spare.toLowerCase()}@${code}.test`,
        role: "receptionist",
      },
      201,
    )
  ).user.id;
  into.adminSession = (await call("GET", "/auth/sessions", admin))[0].id;

  // ---- Beds -----------------------------------------------------------------
  into.ward = (
    await call(
      "POST",
      "/beds/wards",
      admin,
      {
        name: `${s.word} Ward`,
        code: "GW",
        type: "general",
        departmentId: into.dept,
        dailyCharge: 1000,
      },
      201,
    )
  ).id;
  into.room = (
    await call(
      "POST",
      "/beds/rooms",
      admin,
      { wardId: into.ward, number: "101", type: "general" },
      201,
    )
  ).id;
  await call(
    "POST",
    "/beds/bulk",
    admin,
    { roomId: into.room, prefix: "B", from: 1, to: 3 },
    201,
  );
  [into.bedAdmit, into.bedFree] = (
    await call("GET", `/beds?wardId=${into.ward}&limit=10`, admin)
  ).map((b) => b.id);

  // ---- Patients ---------------------------------------------------------------
  const register = (firstName, n) =>
    call(
      "POST",
      "/patients",
      reception,
      {
        firstName,
        lastName: s.word,
        gender: "female",
        dateOfBirth: "1975-01-01",
        mobile: `${s.mobile}${n}`,
      },
      201,
    );
  const p1 = await register(s.patients[0], 1);
  into.patient = p1.id;
  into.patientNumber = p1.patientId;
  into.patient2 = (await register(s.patients[1], 2)).id;
  into.patient3 = (await register(s.patients[2], 3)).id;
  into.restricted = (await register(s.patients[3], 4)).id;
  into.patient5 = (await register(s.patients[4], 5)).id;
  for (const id of [into.patient, into.patient2]) {
    await call("PUT", `/patients/${id}/allergies`, doctor, {
      allergies: [],
      recorded: true,
    });
  }

  // ---- Roster and an appointment ---------------------------------------------
  into.apptDate = addDays(todayIn("Asia/Kolkata"), 7);
  const dayOfWeek = new Date(`${into.apptDate}T12:00:00Z`).getUTCDay();
  into.rosterRow = (
    await call(
      "POST",
      "/appointments/roster",
      admin,
      {
        doctorId: into.doctorId,
        departmentId: into.dept,
        dayOfWeek,
        startTime: "10:00",
        endTime: "13:00",
        slotMinutes: 15,
        slotCapacity: 1,
      },
      201,
    )
  ).id;
  into.appointment = (
    await call(
      "POST",
      "/appointments",
      reception,
      {
        patientId: into.patient2,
        doctorId: into.doctorId,
        date: into.apptDate,
        time: "10:30",
      },
      201,
    )
  ).id;
  const exception = await call(
    "POST",
    "/appointments/exceptions",
    admin,
    {
      doctorId: into.doctorId,
      date: addDays(into.apptDate, 21),
      type: "leave",
      reason: "Conference",
    },
    201,
  );
  into.exception = exception.id ?? exception.exception?.id;

  // ---- Consultations ------------------------------------------------------------
  const signed = async (patientId) => {
    const id = (
      await call(
        "POST",
        "/consultations",
        doctor,
        { patientId, type: "opd" },
        201,
      )
    ).id;
    await call("PATCH", `/consultations/${id}`, doctor, {
      chiefComplaint: "Cough for a week",
      diagnoses: [
        {
          description: "Acute bronchitis",
          type: "provisional",
          isPrimary: true,
        },
      ],
    });
    await call("POST", `/consultations/${id}/sign`, doctor);
    return id;
  };
  into.consultSigned = await signed(into.patient);
  into.consultDraft = (
    await call(
      "POST",
      "/consultations",
      doctor,
      { patientId: into.patient, type: "follow_up" },
      201,
    )
  ).id;
  await signed(into.patient2);

  // ---- Laboratory ---------------------------------------------------------------
  await call("POST", "/laboratory/tests/load-standard", admin);
  const tests = await call("GET", "/laboratory/tests", doctor);
  into.cbc = tests.find((t) => t.code === "CBC").id;
  into.rft = tests.find((t) => t.code === "RFT").id;
  const sampled = async (patientId, testId) => {
    const order = (
      await call(
        "POST",
        "/laboratory/orders",
        doctor,
        {
          patientId,
          testIds: [testId],
          clinicalIndication: "Suspected anaemia",
          urgency: "routine",
        },
        201,
      )
    ).orders[0];
    const staged = await call(
      "POST",
      `/laboratory/orders/${order.id}/stage`,
      lab,
      { to: "sample_collected" },
    );
    return { id: order.id, sampleId: staged.sampleId };
  };
  ({ id: into.order, sampleId: into.sampleId } = await sampled(
    into.patient,
    into.cbc,
  ));
  // A sample number hospital A has never issued, so a specimen scan miss in A
  // cannot be explained by A simply having no such tube.
  if (s.extraSample) {
    await sampled(into.patient2, into.rft);
    into.extraSampleId = (await sampled(into.patient3, into.rft)).sampleId;
  }

  // ---- Formulary, stock and a dispensing ---------------------------------------
  const medicine = (name, ingredient) =>
    call(
      "POST",
      "/prescriptions/medicines",
      admin,
      {
        name,
        genericName: ingredient,
        ingredients: [ingredient],
        form: "tablet",
        strength: "500mg",
      },
      201,
    );
  into.medicine = (await medicine(`${s.word}mox`, "amoxicillin")).id;
  into.medicine2 = (await medicine(`${s.word}cet`, "paracetamol")).id;
  into.item = (
    await call(
      "POST",
      "/inventory/items",
      store,
      {
        code: "AMOX500",
        name: `${s.word}mox 500`,
        medicineId: into.medicine,
        unit: "tablet",
        reorderLevel: 0,
      },
      201,
    )
  ).id;
  await call("PATCH", `/inventory/items/${into.item}`, admin, { unitPrice: 5 });
  into.supplier = (
    await call(
      "POST",
      "/inventory/suppliers",
      store,
      { name: `${s.word} Supplies` },
      201,
    )
  ).id;
  await call(
    "POST",
    "/inventory/receipts",
    pharmacist,
    {
      location: "pharmacy",
      supplierId: into.supplier,
      invoiceNumber: "INV-1",
      lines: [
        {
          itemId: into.item,
          batchNumber: "M1",
          expiry: "12/2031",
          quantity: 100,
        },
      ],
    },
    201,
  );
  into.batch = (
    await call("GET", `/inventory/items/${into.item}`, store)
  ).batches[0].id;

  into.rx = (
    await call(
      "POST",
      "/prescriptions",
      doctor,
      {
        patientId: into.patient,
        lines: [
          {
            medicineId: into.medicine,
            dose: "1 tab",
            frequency: "bd",
            durationDays: 5,
          },
        ],
      },
      201,
    )
  ).prescription.id;
  const ctx = await call(
    "GET",
    `/pharmacy/prescriptions/${into.rx}/dispense-context`,
    pharmacist,
  );
  into.dispensing = (
    await call(
      "POST",
      `/pharmacy/prescriptions/${into.rx}/dispense`,
      pharmacist,
      {
        allergiesAcknowledged: true,
        allergyFingerprint: ctx.allergyFingerprint,
        lines: ctx.lines.map((l) => ({
          lineId: l.id,
          allocations: [{ batchId: l.batches[0].id, quantity: l.remaining }],
        })),
      },
      201,
    )
  ).dispensing.id;
  into.rxOpen = (
    await call(
      "POST",
      "/prescriptions",
      doctor,
      {
        patientId: into.patient,
        lines: [
          {
            medicineId: into.medicine2,
            dose: "1 tab",
            frequency: "tds",
            durationDays: 3,
          },
        ],
      },
      201,
    )
  ).prescription.id;
  into.rxOpenLine = (
    await call(
      "GET",
      `/pharmacy/prescriptions/${into.rxOpen}/dispense-context`,
      pharmacist,
    )
  ).lines[0].id;

  // ---- The ward -----------------------------------------------------------------
  into.admission = (
    await call(
      "POST",
      "/admissions",
      doctor,
      {
        patientId: into.patient,
        bedId: into.bedAdmit,
        reason: "Community acquired pneumonia",
      },
      201,
    )
  ).id;
  await call(
    "POST",
    "/nursing/observations",
    nurse,
    { admissionId: into.admission, ...CALM },
    201,
  );
  into.escalation = (
    await call(
      "POST",
      "/nursing/observations",
      nurse,
      { admissionId: into.admission, ...HIGH },
      201,
    )
  ).id;
  into.note = (
    await call(
      "POST",
      "/nursing/notes",
      nurse,
      {
        admissionId: into.admission,
        category: "assessment",
        note: "Settled overnight, eating well",
      },
      201,
    )
  ).id;
  into.handover = (
    await call(
      "POST",
      "/nursing/handovers",
      nurse,
      { admissionId: into.admission, ...SBAR },
      201,
    )
  ).id;

  // ---- Emergency ----------------------------------------------------------------
  into.edVisit = (
    await call(
      "POST",
      "/emergency/visits",
      reception,
      {
        patientId: into.patient3,
        arrivalMode: "walk_in",
        chiefComplaint: "Twisted ankle on the stairs",
      },
      201,
    )
  ).id;
  await call("POST", `/emergency/visits/${into.edVisit}/triage`, nurse, {
    answers: { expectedResources: [] },
    vitals: { painScore: 3 },
  });

  // ---- A restricted record, and an emergency grant to it -----------------------
  await call(
    "POST",
    "/consultations",
    doctor,
    { patientId: into.restricted, type: "opd" },
    201,
  );
  await call(
    "POST",
    `/access/patients/${into.restricted}/restriction`,
    doctor,
    { restricted: true, reason: "Staff member, requested confidentiality" },
  );
  into.grant = (
    await call(
      "POST",
      `/access/patients/${into.restricted}/break-glass`,
      nurse,
      {
        category: "patient_unconscious",
        reason: "Unresponsive on arrival, checking allergies before drugs",
      },
      201,
    )
  ).id;

  // ---- Billing ------------------------------------------------------------------
  into.tariff = (
    await call(
      "POST",
      "/billing/tariff",
      admin,
      {
        code: "DRESS",
        name: `${s.word} dressing`,
        category: "procedure",
        price: 150,
      },
      201,
    )
  ).id;
  into.finalBill = (
    await call(
      "POST",
      "/billing/bills",
      billing,
      { patientId: into.patient2, billType: "opd" },
      201,
    )
  ).id;
  await call("POST", `/billing/bills/${into.finalBill}/finalise`, billing);
  into.payment = (
    await call(
      "POST",
      `/billing/bills/${into.finalBill}/payments`,
      billing,
      { amount: 100, method: "cash" },
      201,
    )
  ).payment.id;
  // A credit note that leaves money owed back, a refund of part of it, and one still pending.
  const paidBill = await call("GET", `/billing/bills/${into.finalBill}`, billing);
  const credited = await call(
    "POST",
    `/billing/bills/${into.finalBill}/credit-notes`,
    billing,
    { amount: paidBill.total - 50, reason: `${s.word} charge entered in error` },
    201,
  );
  await call(
    "POST",
    `/billing/bills/${into.finalBill}/credit-notes/${credited.creditNotes[0].id}/decision`,
    admin,
    { approve: true },
  );
  into.refund = (
    await call(
      "POST",
      `/billing/bills/${into.finalBill}/refunds`,
      billing,
      { amount: 10, method: "cash", reason: `${s.word} overpayment` },
      201,
    )
  ).refund.id;
  into.creditNotePending = (
    await call(
      "POST",
      `/billing/bills/${into.finalBill}/credit-notes`,
      billing,
      { amount: 1, reason: `${s.word} rounding correction` },
      201,
    )
  ).creditNotes.find((c) => c.status === "pending").id;
  into.draftBill = (
    await call(
      "POST",
      "/billing/bills",
      billing,
      { patientId: into.patient, billType: "opd" },
      201,
    )
  ).id;
  const withService = await call(
    "POST",
    `/billing/bills/${into.draftBill}/services`,
    billing,
    { tariffId: into.tariff, quantity: 1 },
  );
  into.draftBillLine = withService.lines.find(
    (l) => l.description === `${s.word} dressing`,
  ).id;
}

// ---- Shared assertions ----
const OBJECT_ID = /^[a-f\d]{24}$/i;
let foreignIds = [];

/** Fails if a response carries any name or id that exists only in hospital B. */
function assertNothingOfB(res, label, { allow = [] } = {}) {
  const text = JSON.stringify(res.body);
  for (const word of SENTINELS) {
    assert.ok(
      !text.includes(word),
      `${label}: response carries "${word}" from the other hospital: ${text.slice(0, 400)}`,
    );
  }
  for (const id of foreignIds) {
    if (allow.includes(id)) continue;
    assert.ok(
      !text.includes(id),
      `${label}: response carries the other hospital's id ${id}: ${text.slice(0, 400)}`,
    );
  }
}

/** Per-collection snapshot of a hospital's data, to catch a refused write that still touched it. */
async function tenantState(hospitalId, { skip = /^$/ } = {}) {
  const oid = new h.mongoose.Types.ObjectId(hospitalId);
  const db = h.mongoose.connection.db;
  const state = {};
  for (const { name } of await db.listCollections().toArray()) {
    if (skip.test(name)) continue;
    const filter = name === "hospitals" ? { _id: oid } : { hospitalId: oid };
    state[name] = JSON.stringify(
      await db.collection(name).find(filter).sort({ _id: 1 }).toArray(),
    );
  }
  return state;
}

function changedCollections(before, afterState) {
  return [
    ...new Set([...Object.keys(before), ...Object.keys(afterState)]),
  ].filter((k) => (before[k] ?? "[]") !== (afterState[k] ?? "[]"));
}

// The caller's own audit, sessions, counters and billing settings may change on a refused request.
const OWN_BOOKKEEPING = /audit|session|counter|billingsettings/i;

before(async () => {
  h = await startHarness();
  await seedHospital(A, SPEC.A);
  await seedHospital(B, SPEC.B);
  const collect = (obj) =>
    Object.values(obj).flatMap((v) =>
      typeof v === "string" && OBJECT_ID.test(v) ? [v] : [],
    );
  foreignIds = collect(B);
});

after(async () => {
  await h?.stop();
});

// ---- The route table ----

/**
 * Id routes called by A with B's ids (`ids` maps params to B's seed keys). Bodies are valid so the
 * lookup is reached. `last` rows end a document's life, so they run after the rest.
 */
const SWEEP = [
  // admissions
  {
    method: "GET",
    route: "/admissions/:id",
    as: "doctor",
    ids: { id: "admission" },
  },
  {
    method: "POST",
    route: "/admissions/:id/transfer",
    as: "doctor",
    ids: { id: "admission" },
    body: () => ({ bedId: A.bedFree, reason: "Needs a side room" }),
  },
  {
    method: "POST",
    route: "/admissions/:id/nurse",
    as: "nurse",
    ids: { id: "admission" },
    body: () => ({ nurseId: A.nurseId }),
  },
  {
    method: "POST",
    route: "/admissions/:id/news2-scale",
    as: "doctor",
    ids: { id: "admission" },
    body: { useScale2: true, indication: "COPD with known CO2 retention" },
  },
  {
    method: "POST",
    route: "/admissions/:id/discharge",
    as: "doctor",
    ids: { id: "admission" },
    last: true,
    body: {
      dischargeSummary:
        "Treated for pneumonia, afebrile for two days, going home.",
      dischargeMedication: "None",
      followUpInstructions: "GP in a week",
    },
  },
  {
    method: "POST",
    route: "/admissions/requests/:consultationId/close",
    as: "doctor",
    ids: { consultationId: "consultSigned" },
    body: { outcome: "patient_declined", note: "Patient chose to go home" },
  },

  // appointments, roster
  {
    method: "PATCH",
    route: "/appointments/roster/:id",
    as: "admin",
    ids: { id: "rosterRow" },
    body: { slotCapacity: 2 },
  },
  {
    method: "DELETE",
    route: "/appointments/roster/:id",
    as: "admin",
    ids: { id: "rosterRow" },
    last: true,
  },
  {
    method: "DELETE",
    route: "/appointments/exceptions/:id",
    as: "admin",
    ids: { id: "exception" },
    last: true,
  },
  {
    method: "GET",
    route: "/appointments/:id",
    as: "reception",
    ids: { id: "appointment" },
  },
  {
    method: "POST",
    route: "/appointments/:id/reschedule",
    as: "reception",
    ids: { id: "appointment" },
    body: () => ({ date: A.apptDate, time: "11:00" }),
  },
  {
    method: "POST",
    route: "/appointments/:id/arrived",
    as: "reception",
    ids: { id: "appointment" },
  },
  {
    method: "POST",
    route: "/appointments/:id/no-show",
    as: "reception",
    ids: { id: "appointment" },
    last: true,
  },
  {
    method: "POST",
    route: "/appointments/:id/cancel",
    as: "reception",
    ids: { id: "appointment" },
    body: { reason: "Patient rang to cancel" },
    last: true,
  },

  // audit
  {
    method: "GET",
    route: "/audit/patient/:patientId",
    as: "admin",
    ids: { patientId: "patient" },
  },

  // auth
  {
    method: "DELETE",
    route: "/auth/sessions/:id",
    as: "admin",
    ids: { id: "adminSession" },
  },

  // billing
  {
    method: "PATCH",
    route: "/billing/tariff/:id",
    as: "admin",
    ids: { id: "tariff" },
    body: { price: 1 },
  },
  {
    method: "GET",
    route: "/billing/preview/:patientId",
    as: "billing",
    ids: { patientId: "patient" },
  },
  {
    method: "GET",
    route: "/billing/bills/:id",
    as: "billing",
    ids: { id: "draftBill" },
  },
  {
    method: "POST",
    route: "/billing/bills/:id/refresh",
    as: "billing",
    ids: { id: "draftBill" },
  },
  {
    method: "POST",
    route: "/billing/bills/:id/services",
    as: "billing",
    ids: { id: "draftBill" },
    body: () => ({ tariffId: A.tariff, quantity: 1 }),
  },
  {
    method: "POST",
    route: "/billing/bills/:id/lines/:lineId/remove",
    as: "billing",
    ids: { id: "draftBill", lineId: "draftBillLine" },
    body: { reason: "Charged by mistake" },
  },
  {
    method: "POST",
    route: "/billing/bills/:id/discount",
    as: "billing",
    ids: { id: "draftBill" },
    body: { amount: 10, reason: "Staff family concession" },
  },
  {
    method: "POST",
    route: "/billing/bills/:id/discount/decision",
    as: "admin",
    ids: { id: "draftBill" },
    body: { approve: true },
  },
  {
    method: "POST",
    route: "/billing/bills/:id/payments",
    as: "billing",
    ids: { id: "finalBill" },
    body: { amount: 1, method: "cash" },
  },
  {
    method: "GET",
    route: "/billing/payments/:paymentId/receipt",
    as: "billing",
    ids: { paymentId: "payment" },
  },
  {
    method: "POST",
    route: "/billing/bills/:id/credit-notes",
    as: "billing",
    ids: { id: "finalBill" },
    body: { amount: 1, reason: "Tenant probe correction" },
  },
  {
    method: "POST",
    route: "/billing/bills/:id/credit-notes/:creditNoteId/decision",
    as: "admin",
    ids: { id: "finalBill", creditNoteId: "creditNotePending" },
    body: { approve: true },
  },
  {
    method: "POST",
    route: "/billing/bills/:id/refunds",
    as: "billing",
    ids: { id: "finalBill" },
    body: { amount: 1, method: "cash", reason: "Tenant probe refund" },
  },
  {
    method: "GET",
    route: "/billing/refunds/:refundId/receipt",
    as: "billing",
    ids: { refundId: "refund" },
  },
  {
    method: "POST",
    route: "/billing/payments/:paymentId/void",
    as: "billing",
    ids: { paymentId: "payment" },
    body: { reason: "Entered twice by mistake" },
    last: true,
  },
  {
    method: "POST",
    route: "/billing/bills/:id/finalise",
    as: "billing",
    ids: { id: "draftBill" },
    last: true,
  },
  {
    method: "POST",
    route: "/billing/bills/:id/cancel",
    as: "billing",
    ids: { id: "draftBill" },
    body: { reason: "Raised against the wrong visit" },
    last: true,
  },

  // break-the-glass
  {
    method: "POST",
    route: "/access/patients/:patientId/break-glass",
    as: "doctor",
    ids: { patientId: "restricted" },
    body: {
      category: "emergency_treatment",
      reason: "Collapsed in the car park, need allergy history",
    },
  },
  {
    method: "GET",
    route: "/access/patients/:patientId/grant",
    as: "admin",
    ids: { patientId: "restricted" },
  },
  {
    method: "POST",
    route: "/access/patients/:patientId/restriction",
    as: "doctor",
    ids: { patientId: "patient" },
    body: { restricted: true, reason: "Staff member asked for privacy" },
  },
  {
    method: "POST",
    route: "/access/grants/:id/review",
    as: "admin",
    ids: { id: "grant" },
    body: { outcome: "appropriate", note: "Confirmed at the time" },
  },

  // consultations
  {
    method: "GET",
    route: "/consultations/context/:patientId",
    as: "doctor",
    ids: { patientId: "patient" },
  },
  {
    method: "GET",
    route: "/consultations/:id",
    as: "doctor",
    ids: { id: "consultSigned" },
  },
  {
    method: "PATCH",
    route: "/consultations/:id",
    as: "doctor",
    ids: { id: "consultDraft" },
    body: { chiefComplaint: "Headache since morning" },
  },
  {
    method: "POST",
    route: "/consultations/:id/addendum",
    as: "doctor",
    ids: { id: "consultSigned" },
    body: {
      text: "Result reviewed with the patient today",
      reason: "late_result",
    },
  },
  {
    method: "POST",
    route: "/consultations/:id/sign",
    as: "doctor",
    ids: { id: "consultDraft" },
    last: true,
  },

  // departments
  {
    method: "GET",
    route: "/departments/:id",
    as: "admin",
    ids: { id: "dept" },
  },
  {
    method: "PATCH",
    route: "/departments/:id",
    as: "admin",
    ids: { id: "dept" },
    body: { opdTimings: "09:00 to 17:00" },
  },
  {
    method: "POST",
    route: "/departments/:id/activate",
    as: "admin",
    ids: { id: "dept" },
  },
  {
    method: "DELETE",
    route: "/departments/:id",
    as: "admin",
    ids: { id: "dept" },
    last: true,
  },

  // emergency
  {
    method: "GET",
    route: "/emergency/visits/:id",
    as: "nurse",
    ids: { id: "edVisit" },
  },
  {
    method: "POST",
    route: "/emergency/visits/:id/arrive",
    as: "reception",
    ids: { id: "edVisit" },
  },
  {
    method: "POST",
    route: "/emergency/visits/:id/triage",
    as: "nurse",
    ids: { id: "edVisit" },
    body: { answers: {}, vitals: {} },
  },
  {
    method: "POST",
    route: "/emergency/visits/:id/assign",
    as: "nurse",
    ids: { id: "edVisit" },
    body: () => ({ doctorId: A.doctorId }),
  },
  {
    method: "POST",
    route: "/emergency/visits/:id/start",
    as: "doctor",
    ids: { id: "edVisit" },
  },
  {
    method: "POST",
    route: "/emergency/visits/:id/dispose",
    as: "doctor",
    ids: { id: "edVisit" },
    body: { type: "discharged", note: "Home with advice" },
    last: true,
  },
  {
    method: "POST",
    route: "/emergency/visits/:id/left",
    as: "reception",
    ids: { id: "edVisit" },
    body: { note: "Left before being seen" },
    last: true,
  },

  // inventory
  {
    method: "GET",
    route: "/inventory/items/:id",
    as: "store",
    ids: { id: "item" },
  },
  {
    method: "PATCH",
    route: "/inventory/items/:id",
    as: "store",
    ids: { id: "item" },
    body: { reorderLevel: 99 },
  },

  // laboratory
  {
    method: "PATCH",
    route: "/laboratory/tests/:id",
    as: "admin",
    ids: { id: "cbc" },
    body: { name: "Renamed blood count" },
  },
  {
    method: "GET",
    route: "/laboratory/orders/:id",
    as: "doctor",
    ids: { id: "order" },
  },
  {
    method: "POST",
    route: "/laboratory/orders/:id/stage",
    as: "lab",
    ids: { id: "order" },
    body: { to: "in_progress" },
  },
  {
    method: "PUT",
    route: "/laboratory/orders/:id/results",
    as: "lab",
    ids: { id: "order" },
    body: { values: { HB: "12.1" } },
  },
  {
    method: "POST",
    route: "/laboratory/orders/:id/communications",
    as: "lab",
    ids: { id: "order" },
    body: { to: "Dr on call", method: "phone", readBack: true },
  },
  {
    method: "POST",
    route: "/laboratory/orders/:id/review",
    as: "doctor",
    ids: { id: "order" },
  },
  {
    method: "POST",
    route: "/laboratory/orders/:id/acknowledge",
    as: "doctor",
    ids: { id: "order" },
    body: { note: "Seen, repeating the test this afternoon" },
  },
  {
    method: "POST",
    route: "/laboratory/orders/:id/reject-sample",
    as: "lab",
    ids: { id: "order" },
    body: { reason: "Haemolysed sample" },
    last: true,
  },
  {
    method: "POST",
    route: "/laboratory/orders/:id/cancel",
    as: "doctor",
    ids: { id: "order" },
    body: { reason: "Ordered in error" },
    last: true,
  },

  // nursing
  {
    method: "POST",
    route: "/nursing/escalations/:id/acknowledge",
    as: "doctor",
    ids: { id: "escalation" },
    body: { note: "Reviewed at the bedside, fluids started" },
  },
  {
    method: "POST",
    route: "/nursing/handovers/:id/receive",
    as: "nurse",
    ids: { id: "handover" },
  },
  {
    method: "GET",
    route: "/nursing/bedside/:id",
    as: "nurse",
    ids: { id: "admission" },
  },

  // patients
  {
    method: "GET",
    route: "/patients/by-patient-id/:patientId",
    as: "reception",
    ids: { patientId: "patientNumber" },
  },
  {
    method: "GET",
    route: "/patients/scan/:code",
    as: "nurse",
    ids: { code: "patientNumber" },
    code: "SCAN_NOT_FOUND",
  },
  {
    method: "GET",
    route: "/patients/:id",
    as: "reception",
    ids: { id: "patient" },
  },
  {
    method: "GET",
    route: "/patients/:id/banner",
    as: "reception",
    ids: { id: "patient" },
  },
  {
    method: "PATCH",
    route: "/patients/:id",
    as: "reception",
    ids: { id: "patient" },
    body: { mobile: "9000000009" },
  },
  {
    method: "PUT",
    route: "/patients/:id/allergies",
    as: "doctor",
    ids: { id: "patient" },
    body: { allergies: [], recorded: true },
  },

  // pharmacy
  {
    method: "GET",
    route: "/pharmacy/prescriptions/:id/dispense-context",
    as: "pharmacist",
    ids: { id: "rxOpen" },
  },
  {
    method: "POST",
    route: "/pharmacy/prescriptions/:id/dispense",
    as: "pharmacist",
    ids: { id: "rxOpen" },
    body: () => ({
      allergiesAcknowledged: true,
      allergyFingerprint: "0000000000000000",
      lines: [
        {
          lineId: A.rxOpenLine,
          allocations: [{ batchId: A.batch, quantity: 1 }],
        },
      ],
    }),
  },
  {
    method: "GET",
    route: "/pharmacy/prescriptions/:id/dispensings",
    as: "pharmacist",
    ids: { id: "rx" },
  },

  // prescriptions
  {
    method: "PATCH",
    route: "/prescriptions/medicines/:id",
    as: "admin",
    ids: { id: "medicine" },
    body: { cautionNote: "Tenant probe" },
  },
  {
    method: "GET",
    route: "/prescriptions/:id",
    as: "doctor",
    ids: { id: "rx" },
  },
  {
    method: "POST",
    route: "/prescriptions/:id/cancel",
    as: "doctor",
    ids: { id: "rxOpen" },
    body: { reason: "Changed the plan" },
    last: true,
  },

  // record
  {
    method: "GET",
    route: "/records/:patientId",
    as: "doctor",
    ids: { patientId: "patient" },
  },

  // users
  { method: "GET", route: "/users/:id", as: "admin", ids: { id: "spare" } },
  {
    method: "PATCH",
    route: "/users/:id",
    as: "admin",
    ids: { id: "spare" },
    body: { designation: "Front desk" },
  },
  {
    method: "POST",
    route: "/users/:id/activate",
    as: "admin",
    ids: { id: "spare" },
  },
  {
    method: "POST",
    route: "/users/:id/reset-credential",
    as: "admin",
    ids: { id: "spare" },
  },
  {
    method: "DELETE",
    route: "/users/:id",
    as: "admin",
    ids: { id: "spare" },
    last: true,
  },

  // beds
  {
    method: "PATCH",
    route: "/beds/wards/:id",
    as: "admin",
    ids: { id: "ward" },
    body: { floor: "2" },
  },
  {
    method: "PATCH",
    route: "/beds/:id/status",
    as: "admin",
    ids: { id: "bedFree" },
    body: { status: "maintenance", maintenanceNote: "Broken rail" },
  },
  {
    method: "PATCH",
    route: "/beds/:id",
    as: "admin",
    ids: { id: "bedFree" },
    body: { dailyCharge: 1 },
  },
  {
    method: "PATCH",
    route: "/beds/rooms/:id",
    as: "admin",
    ids: { id: "room" },
    body: { dailyCharge: 1 },
  },
];

/** Routes with an id-like path parameter that the sweep deliberately does not call. */
const EXCLUDED = {
  "GET /reports/:key":
    "`key` names a report from a fixed enum, not a tenant resource. Its tenant-bearing input is ?departmentId=, covered by the reports test below.",
  "PUT /roles/:role":
    "`role` names a role from a fixed enum, not a tenant resource. The set is stored per hospital; the roles test below shows one hospital's edit leaves the other's staff and roles untouched.",
  "POST /roles/:role/reset":
    "`role` names a role from a fixed enum, not a tenant resource; covered by the roles test below.",
};

/** Routes with no id in the path: GETs are checked for B's data; writes state how they are scoped. */
const NO_ID_READS = [
  {
    route: "/dashboard/summary",
    as: ["admin", "doctor", "nurse", "pharmacist", "store", "billing"],
  },
  { route: "/hospital", as: "admin" },
  { route: "/departments", as: "admin", query: "?search=Bravo" },
  { route: "/beds/wards", as: "admin", query: "?search=Bravo" },
  { route: "/beds/rooms", as: "admin" },
  { route: "/beds/board", as: "admin" },
  { route: "/beds/selectable", as: "admin" },
  { route: "/beds", as: "admin" },
  { route: "/users/doctors", as: "reception" },
  { route: "/users/nurses", as: "doctor" },
  { route: "/users/permissions", as: "admin" },
  { route: "/users", as: "admin", query: "?search=Balwant" },
  { route: "/patients", as: "reception", query: "?search=Bakul" },
  { route: "/appointments/roster", as: "admin" },
  { route: "/appointments/exceptions", as: "admin" },
  {
    route: "/appointments/availability",
    as: "reception",
    query: () => `?doctorId=${A.doctorId}&date=${A.apptDate}`,
  },
  {
    route: "/appointments/doctors-available",
    as: "reception",
    query: () => `?date=${A.apptDate}`,
  },
  { route: "/appointments/queue", as: "reception" },
  { route: "/appointments/my-schedule", as: "doctor" },
  { route: "/appointments/stale", as: "reception" },
  { route: "/appointments", as: "reception", query: "?search=Bhanu" },
  { route: "/consultations/my-drafts", as: "doctor" },
  { route: "/consultations", as: "doctor" },
  { route: "/admissions/my-patients", as: "nurse" },
  { route: "/admissions/requests", as: "doctor" },
  { route: "/admissions", as: "doctor" },
  { route: "/roles", as: "admin" },
  {
    route: "/nursing/observations",
    as: "nurse",
    query: () => `?admissionId=${A.admission}`,
  },
  { route: "/nursing/escalations", as: "nurse" },
  {
    route: "/nursing/notes",
    as: "nurse",
    query: () => `?admissionId=${A.admission}`,
  },
  {
    route: "/nursing/drug-round",
    as: "nurse",
    query: () => `?admissionId=${A.admission}`,
  },
  {
    route: "/nursing/handovers",
    as: "nurse",
    query: () => `?admissionId=${A.admission}`,
  },
  { route: "/laboratory/tests", as: "doctor" },
  { route: "/laboratory/queue", as: "lab", query: "?search=Bakul" },
  { route: "/laboratory/inbox", as: "doctor", query: "?scope=all" },
  { route: "/pharmacy/queue", as: "pharmacist", query: "?search=Bakul" },
  { route: "/inventory/items", as: "store", query: "?search=Bravo" },
  { route: "/inventory/suppliers", as: "store", query: "?search=Bravo" },
  { route: "/inventory/low-stock", as: "store" },
  { route: "/inventory/movements", as: "store" },
  { route: "/billing/settings", as: "billing" },
  { route: "/billing/tariff", as: "billing" },
  { route: "/billing/outstanding", as: "billing" },
  { route: "/billing/bills", as: "billing", query: "?search=Bakul" },
  { route: "/emergency/meta", as: "nurse" },
  { route: "/emergency/board", as: "nurse" },
  { route: "/reports", as: "admin" },
  { route: "/access/grants", as: "admin" },
  { route: "/prescriptions/medicines", as: "doctor", query: "?search=Bravo" },
  { route: "/prescriptions", as: "doctor" },
  // A's own log records A's own refused attempts on B's ids (entityId), so ids
  // are expected in it; B's names and B's entries are not.
  { route: "/audit", as: "admin", ownAttempts: true },
  { route: "/auth/me", as: "admin" },
  { route: "/auth/sessions", as: "admin" },
];

const NO_ID_WRITES = {
  "POST /auth/hospitals":
    "pre-tenant: answers which hospitals an email belongs to (auth lane, security suite)",
  "POST /auth/login":
    "pre-tenant; hospitalId in the body only chooses among the email's own accounts (auth lane)",
  "POST /auth/refresh": "token rotation, keyed to the session (auth lane)",
  "POST /auth/logout": "token rotation, keyed to the session (auth lane)",
  "POST /auth/forgot-password": "pre-tenant (auth lane)",
  "POST /auth/reset-password": "pre-tenant (auth lane)",
  "POST /auth/register/code": "pre-tenant: emails a code, no hospital yet",
  "POST /auth/register":
    "pre-tenant: creates a new hospital, references no existing one (registration suite)",
  "POST /auth/change-password": "own account only (auth lane)",
  "POST /auth/sessions/sign-out-others": "own sessions only (auth lane)",
  "PATCH /hospital": "the hospital test",
  "POST /departments": "body references: headOfDepartmentId",
  "POST /beds/wards": "body references: departmentId",
  "POST /beds/rooms": "body references: wardId",
  "POST /beds": "body references: roomId",
  "POST /beds/bulk": "body references: roomId",
  "POST /users": "body references: departmentId",
  "POST /patients/check-duplicates":
    "body references: another hospital's patient details",
  "POST /patients":
    "no foreign references; its duplicate check is the check-duplicates case",
  "POST /appointments/roster": "body references: doctorId, departmentId",
  "POST /appointments/exceptions": "body references: doctorId",
  "POST /appointments": "body references: patientId, doctorId, departmentId",
  "POST /appointments/walk-in": "body references: doctorId",
  "POST /consultations":
    "body references: patientId, admissionId, appointmentId",
  "POST /admissions":
    "body references: patientId, bedId, doctorId, departmentId, consultationId",
  "POST /nursing/observations":
    "body references: admissionId, patientId; offline replay test",
  "POST /nursing/notes":
    "body references: admissionId, correctsNoteId; offline replay test",
  "POST /nursing/administrations":
    "body references: prescriptionId, witnessedBy",
  "POST /nursing/handovers": "body references: admissionId",
  "POST /laboratory/tests": "no foreign references",
  "POST /laboratory/tests/load-standard": "no foreign references",
  "POST /laboratory/orders":
    "body references: patientId, testIds, consultationId, admissionId",
  "POST /inventory/items": "body references: medicineId",
  "POST /inventory/suppliers": "no foreign references",
  "POST /inventory/receipts": "body references: itemId, supplierId",
  "POST /inventory/issues": "body references: batchId, departmentId",
  "POST /inventory/disposals": "body references: batchId",
  "PUT /billing/settings": "no foreign references",
  "POST /billing/tariff": "no foreign references",
  "POST /billing/bills": "body references: patientId, admissionId",
  "POST /emergency/esi/preview": "body references: patientId",
  "POST /emergency/visits": "body references: patientId",
  "POST /prescriptions/medicines": "no foreign references",
  "POST /prescriptions/check": "body references: patientId",
  "POST /prescriptions":
    "body references: patientId, consultationId, admissionId, medicineId",
};

/** Every route the API serves, as "METHOD /path" under /api/v1, read from the mounted routers. */
async function mountedRoutes() {
  const src = fileURLToPath(new URL("../../src/", import.meta.url));
  const index = await readFile(path.join(src, "routes", "index.js"), "utf8");
  const files = new Map(
    [
      ...index.matchAll(
        /import (\w+) from "\.\.\/modules\/([^"]+\.routes\.js)"/g,
      ),
    ].map((m) => [m[1], m[2]]),
  );
  const mounted = new Set();
  const routes = [];
  for (const [, prefix, name] of index.matchAll(
    /(?:gated|router)\.use\("([^"]+)",\s*(\w+)\)/g,
  )) {
    const file = files.get(name);
    if (!file) continue;
    mounted.add(file);
    const router = (await import(`../../src/modules/${file}`)).default;
    for (const layer of router.stack) {
      if (!layer.route) continue;
      for (const [method, on] of Object.entries(layer.route.methods)) {
        if (on && method !== "_all")
          routes.push(
            `${method.toUpperCase()} ${prefix}${layer.route.path === "/" ? "" : layer.route.path}`,
          );
      }
    }
  }

  const onDisk = [];
  for (const dir of await readdir(path.join(src, "modules"), {
    withFileTypes: true,
  })) {
    if (!dir.isDirectory()) continue;
    for (const f of await readdir(path.join(src, "modules", dir.name))) {
      if (f.endsWith(".routes.js")) onDisk.push(`${dir.name}/${f}`);
    }
  }
  return { routes, onDisk, mounted };
}

test("coverage: every mounted route is in the table, and every table row is a real route", async () => {
  const { routes, onDisk, mounted } = await mountedRoutes();
  assert.deepEqual(
    onDisk.filter((f) => !mounted.has(f)),
    [],
    "a routes file is not mounted in src/routes/index.js, so the sweep cannot see it",
  );
  assert.ok(
    routes.length > 100,
    `only ${routes.length} routes found; the router introspection is broken`,
  );

  const swept = SWEEP.map((r) => `${r.method} ${r.route}`);
  const reads = NO_ID_READS.map((r) => `GET ${r.route}`);
  const classified = new Set([
    ...swept,
    ...Object.keys(EXCLUDED),
    ...reads,
    ...Object.keys(NO_ID_WRITES),
  ]);

  assert.deepEqual(
    routes.filter((r) => !classified.has(r)),
    [],
    "routes missing from the tenant-isolation table",
  );
  assert.deepEqual(
    [...classified].filter((r) => !routes.includes(r)),
    [],
    "table rows naming routes that no longer exist",
  );
  assert.equal(new Set(swept).size, swept.length, "a route is swept twice");

  const idRoutes = routes.filter((r) => r.includes("/:"));
  assert.deepEqual(
    idRoutes.filter((r) => !swept.includes(r) && !EXCLUDED[r]),
    [],
    "a route addressing a resource by id must be swept or explicitly excluded",
  );
});

// ---- The sweep ----
test("sweep: another hospital's id is not found on any route, and nothing of theirs changes", async (t) => {
  const rows = [
    ...SWEEP.filter((r) => !r.last),
    ...SWEEP.filter((r) => r.last),
  ];
  for (const row of rows) {
    await t.test(`${row.method} ${row.route}`, async () => {
      const used = Object.values(row.ids).map((key) => B[key]);
      let p = row.route;
      for (const [param, key] of Object.entries(row.ids)) {
        assert.ok(B[key], `seed is missing B.${key}`);
        p = p.replace(`:${param}`, encodeURIComponent(B[key]));
      }
      const body = typeof row.body === "function" ? row.body() : row.body;
      const token = A[row.as].accessToken;

      const before = await tenantState(B.hospitalId);
      const res = await api(row.method, p, token, body);
      const afterState = await tenantState(B.hospitalId);

      assert.deepEqual(
        changedCollections(before, afterState),
        [],
        `B's data changed: ${JSON.stringify(res.body)}`,
      );
      if (row.expect === "sameAsMissing") {
        let missing = row.route;
        for (const param of Object.keys(row.ids))
          missing = missing.replace(
            `:${param}`,
            new h.mongoose.Types.ObjectId().toString(),
          );
        const control = await api(row.method, missing, token, body);
        assert.equal(res.status, control.status, JSON.stringify(res.body));
        assert.deepEqual(res.body, control.body);
      } else {
        assert.equal(res.status, 404, JSON.stringify(res.body));
      }
      if (row.code) assert.equal(res.body.error?.code, row.code);
      assertNothingOfB(res, row.route, { allow: used });
    });
  }
});

// ---- Lists filtered by a foreign id ----
const LIST_FILTERS = [
  { as: "doctor", path: () => `/admissions?wardId=${B.ward}` },
  { as: "doctor", path: () => `/admissions?doctorId=${B.doctorId}` },
  { as: "doctor", path: () => `/admissions?nurseId=${B.nurseId}` },
  { as: "doctor", path: () => `/admissions?patientId=${B.patient}` },
  { as: "reception", path: () => `/appointments?patientId=${B.patient2}` },
  { as: "reception", path: () => `/appointments?doctorId=${B.doctorId}` },
  { as: "reception", path: () => `/appointments?departmentId=${B.dept}` },
  { as: "admin", path: () => `/appointments/roster?doctorId=${B.doctorId}` },
  {
    as: "admin",
    path: () => `/appointments/exceptions?doctorId=${B.doctorId}`,
  },
  {
    as: "reception",
    path: () =>
      `/appointments/availability?doctorId=${B.doctorId}&date=${B.apptDate}`,
  },
  {
    as: "reception",
    path: () =>
      `/appointments/doctors-available?date=${B.apptDate}&departmentId=${B.dept}`,
  },
  {
    as: "reception",
    path: () => `/appointments/queue?doctorId=${B.doctorId}&date=${B.apptDate}`,
  },
  {
    as: "reception",
    path: () => `/appointments/queue?departmentId=${B.dept}&date=${B.apptDate}`,
  },
  // The doctor's own schedule whatever doctorId says, so rows are expected — just never B's.
  {
    as: "doctor",
    path: () =>
      `/appointments/my-schedule?doctorId=${B.doctorId}&date=${B.apptDate}`,
    ownRows: true,
  },
  { as: "admin", path: () => `/audit?userId=${B.doctorId}` },
  { as: "admin", path: () => `/audit?patientId=${B.patient}` },
  { as: "billing", path: () => `/billing/bills?patientId=${B.patient2}` },
  { as: "doctor", path: () => `/consultations?patientId=${B.patient}` },
  { as: "doctor", path: () => `/consultations?doctorId=${B.doctorId}` },
  { as: "admin", path: () => `/users?departmentId=${B.dept}` },
  { as: "reception", path: () => `/users/doctors?departmentId=${B.dept}` },
  { as: "admin", path: () => `/beds/rooms?wardId=${B.ward}` },
  { as: "admin", path: () => `/beds?wardId=${B.ward}` },
  { as: "admin", path: () => `/beds?roomId=${B.room}` },
  { as: "admin", path: () => `/beds/selectable?wardId=${B.ward}` },
  { as: "store", path: () => `/inventory/movements?itemId=${B.item}` },
  { as: "store", path: () => `/inventory/movements?batchId=${B.batch}` },
  {
    as: "doctor",
    path: () => `/laboratory/inbox?scope=all&patientId=${B.patient}`,
  },
  {
    as: "nurse",
    path: () => `/nursing/observations?admissionId=${B.admission}`,
  },
  { as: "nurse", path: () => `/nursing/observations?patientId=${B.patient}` },
  { as: "nurse", path: () => `/nursing/escalations?wardId=${B.ward}` },
  { as: "nurse", path: () => `/nursing/notes?admissionId=${B.admission}` },
  { as: "nurse", path: () => `/nursing/drug-round?admissionId=${B.admission}` },
  { as: "nurse", path: () => `/nursing/handovers?admissionId=${B.admission}` },
  { as: "doctor", path: () => `/prescriptions?patientId=${B.patient}` },
  { as: "doctor", path: () => `/prescriptions?doctorId=${B.doctorId}` },
];

test("lists filtered by another hospital's id return none of its data", async (t) => {
  for (const row of LIST_FILTERS) {
    const p = row.path();
    await t.test(p.replace(OBJECT_ID_IN_PATH, ":id"), async () => {
      const res = await api("GET", p, A[row.as].accessToken);
      assert.ok(
        [200, 404].includes(res.status),
        `${p}: ${res.status} ${JSON.stringify(res.body)}`,
      );
      if (res.status === 200 && Array.isArray(res.body.data) && !row.ownRows) {
        assert.equal(
          res.body.data.length,
          0,
          `${p} returned rows: ${JSON.stringify(res.body.data).slice(0, 300)}`,
        );
      }
      const used = [...p.matchAll(/[a-f\d]{24}/gi)].map((m) => m[0]);
      assertNothingOfB(res, p, { allow: used });
    });
  }
});
const OBJECT_ID_IN_PATH = /[a-f\d]{24}/gi;

test("lists with no id in the path show nothing of the other hospital, even when searched for by name", async (t) => {
  for (const row of NO_ID_READS) {
    for (const role of [row.as].flat()) {
      const query =
        typeof row.query === "function" ? row.query() : row.query || "";
      await t.test(`GET ${row.route} as ${role}`, async () => {
        const res = await api(
          "GET",
          `${row.route}${query}`,
          A[role].accessToken,
        );
        assert.equal(res.status, 200, JSON.stringify(res.body));
        // The search term itself may be echoed back; the check is for B's records.
        const echoed = {
          ...res,
          body: JSON.parse(
            JSON.stringify(res.body).replaceAll(/search=[^"&]*/g, ""),
          ),
        };
        assertNothingOfB(echoed, row.route, {
          allow: row.ownAttempts ? foreignIds : [],
        });
      });
    }
  }
});

// ---- Body references to another hospital's documents ----

/**
 * Writes naming B's document in the body: refused with both hospitals unchanged.
 * `ref` must match the refusal, so a refusal for an unrelated reason does not pass.
 */
const BODY_REFS = [
  {
    as: "doctor",
    method: "POST",
    path: "/consultations",
    ref: /patient/i,
    body: () => ({ patientId: B.patient, type: "opd" }),
  },
  {
    as: "doctor",
    method: "POST",
    path: "/consultations",
    ref: /admission/i,
    body: () => ({ patientId: A.patient5, admissionId: B.admission }),
  },
  {
    as: "doctor",
    method: "POST",
    path: "/consultations",
    ref: /appointment/i,
    body: () => ({ patientId: A.patient5, appointmentId: B.appointment }),
  },

  {
    as: "doctor",
    method: "POST",
    path: "/laboratory/orders",
    ref: /patient/i,
    body: () => ({
      patientId: B.patient,
      testIds: [A.rft],
      clinicalIndication: "Check renal function",
      acknowledgeDuplicates: true,
    }),
  },
  {
    as: "doctor",
    method: "POST",
    path: "/laboratory/orders",
    ref: /test/i,
    body: () => ({
      patientId: A.patient5,
      testIds: [B.rft],
      clinicalIndication: "Check renal function",
      acknowledgeDuplicates: true,
    }),
  },
  {
    as: "doctor",
    method: "POST",
    path: "/laboratory/orders",
    ref: /consultation/i,
    body: () => ({
      patientId: A.patient5,
      consultationId: B.consultSigned,
      testIds: [A.rft],
      clinicalIndication: "Check renal function",
      acknowledgeDuplicates: true,
    }),
  },
  {
    as: "doctor",
    method: "POST",
    path: "/laboratory/orders",
    ref: /admission/i,
    body: () => ({
      patientId: A.patient5,
      admissionId: B.admission,
      testIds: [A.rft],
      clinicalIndication: "Check renal function",
      acknowledgeDuplicates: true,
    }),
  },

  {
    as: "doctor",
    method: "POST",
    path: "/prescriptions",
    ref: /patient/i,
    body: () => ({
      patientId: B.patient,
      lines: [
        {
          medicineId: A.medicine2,
          dose: "1 tab",
          frequency: "od",
          durationDays: 3,
        },
      ],
    }),
  },
  {
    as: "doctor",
    method: "POST",
    path: "/prescriptions",
    ref: /medicine/i,
    body: () => ({
      patientId: A.patient5,
      lines: [
        {
          medicineId: B.medicine2,
          dose: "1 tab",
          frequency: "od",
          durationDays: 3,
        },
      ],
    }),
  },
  {
    as: "doctor",
    method: "POST",
    path: "/prescriptions",
    ref: /consultation/i,
    body: () => ({
      patientId: A.patient5,
      consultationId: B.consultSigned,
      lines: [
        {
          medicineId: A.medicine2,
          dose: "1 tab",
          frequency: "od",
          durationDays: 3,
        },
      ],
    }),
  },
  {
    as: "doctor",
    method: "POST",
    path: "/prescriptions",
    ref: /admission/i,
    body: () => ({
      patientId: A.patient5,
      admissionId: B.admission,
      lines: [
        {
          medicineId: A.medicine2,
          dose: "1 tab",
          frequency: "od",
          durationDays: 3,
        },
      ],
    }),
  },
  {
    as: "doctor",
    method: "POST",
    path: "/prescriptions/check",
    ref: /patient/i,
    body: () => ({
      patientId: B.patient,
      lines: [{ medicineId: A.medicine2 }],
    }),
  },

  {
    as: "doctor",
    method: "POST",
    path: "/admissions",
    ref: /patient/i,
    body: () => ({
      patientId: B.patient5,
      bedId: A.bedFree,
      reason: "Observation overnight",
    }),
  },
  {
    as: "doctor",
    method: "POST",
    path: "/admissions",
    ref: /bed/i,
    body: () => ({
      patientId: A.patient5,
      bedId: B.bedFree,
      reason: "Observation overnight",
    }),
  },
  {
    as: "doctor",
    method: "POST",
    path: "/admissions",
    ref: /doctor/i,
    body: () => ({
      patientId: A.patient5,
      bedId: A.bedFree,
      doctorId: B.doctorId,
      reason: "Observation overnight",
    }),
  },
  {
    as: "doctor",
    method: "POST",
    path: "/admissions",
    ref: /department/i,
    body: () => ({
      patientId: A.patient5,
      bedId: A.bedFree,
      departmentId: B.dept,
      reason: "Observation overnight",
    }),
  },
  {
    as: "doctor",
    method: "POST",
    path: "/admissions",
    ref: /consultation/i,
    body: () => ({
      patientId: A.patient5,
      bedId: A.bedFree,
      consultationId: B.consultSigned,
      reason: "Observation overnight",
    }),
  },
  {
    as: "doctor",
    method: "POST",
    path: () => `/admissions/${A.admission}/transfer`,
    ref: /bed/i,
    body: () => ({ bedId: B.bedFree, reason: "Needs a side room" }),
  },
  {
    as: "nurse",
    method: "POST",
    path: () => `/admissions/${A.admission}/nurse`,
    ref: /nurse/i,
    body: () => ({ nurseId: B.nurseId }),
  },

  {
    as: "reception",
    method: "POST",
    path: "/appointments",
    ref: /doctor/i,
    body: () => ({
      patientId: A.patient5,
      doctorId: B.doctorId,
      date: A.apptDate,
      time: "11:15",
    }),
  },
  {
    as: "reception",
    method: "POST",
    path: "/appointments",
    ref: /patient/i,
    body: () => ({
      patientId: B.patient5,
      doctorId: A.doctorId,
      date: A.apptDate,
      time: "11:15",
    }),
  },
  {
    as: "reception",
    method: "POST",
    path: "/appointments",
    ref: /department/i,
    body: () => ({
      patientId: A.patient5,
      doctorId: A.doctorId,
      departmentId: B.dept,
      date: A.apptDate,
      time: "11:30",
    }),
  },
  {
    as: "reception",
    method: "POST",
    path: "/appointments/walk-in",
    ref: /doctor/i,
    body: () => ({ patientId: A.patient5, doctorId: B.doctorId }),
  },
  {
    as: "reception",
    method: "POST",
    path: () => `/appointments/${A.appointment}/reschedule`,
    ref: /doctor/i,
    body: () => ({ date: A.apptDate, time: "12:00", doctorId: B.doctorId }),
  },
  {
    as: "reception",
    method: "POST",
    path: () => `/appointments/${A.appointment}/reschedule`,
    ref: /department/i,
    body: () => ({ date: A.apptDate, time: "12:15", departmentId: B.dept }),
  },
  {
    as: "admin",
    method: "POST",
    path: "/appointments/roster",
    ref: /doctor/i,
    body: () => ({
      doctorId: B.doctorId,
      dayOfWeek: 1,
      startTime: "14:00",
      endTime: "16:00",
    }),
  },
  {
    as: "admin",
    method: "POST",
    path: "/appointments/roster",
    ref: /department/i,
    body: () => ({
      doctorId: A.doctorId,
      departmentId: B.dept,
      dayOfWeek: 1,
      startTime: "14:00",
      endTime: "16:00",
    }),
  },
  {
    as: "admin",
    method: "POST",
    path: "/appointments/exceptions",
    ref: /doctor/i,
    body: () => ({ doctorId: B.doctorId, date: A.apptDate, type: "leave" }),
  },

  {
    as: "store",
    method: "POST",
    path: "/inventory/receipts",
    ref: /item/i,
    body: () => ({
      location: "main_store",
      supplierId: A.supplier,
      invoiceNumber: "X-1",
      lines: [
        { itemId: B.item, batchNumber: "X1", expiry: "12/2031", quantity: 5 },
      ],
    }),
  },
  {
    as: "store",
    method: "POST",
    path: "/inventory/receipts",
    ref: /supplier/i,
    body: () => ({
      location: "main_store",
      supplierId: B.supplier,
      invoiceNumber: "X-2",
      lines: [
        { itemId: A.item, batchNumber: "X2", expiry: "12/2031", quantity: 5 },
      ],
    }),
  },
  {
    as: "store",
    method: "POST",
    path: "/inventory/issues",
    ref: /batch/i,
    body: () => ({
      fromLocation: "pharmacy",
      destination: { type: "department", departmentId: A.dept },
      receivedByName: "Ward clerk",
      lines: [{ batchId: B.batch, quantity: 1 }],
    }),
  },
  {
    as: "store",
    method: "POST",
    path: "/inventory/issues",
    ref: /department/i,
    body: () => ({
      fromLocation: "pharmacy",
      destination: { type: "department", departmentId: B.dept },
      receivedByName: "Ward clerk",
      lines: [{ batchId: A.batch, quantity: 1 }],
    }),
  },
  {
    as: "store",
    method: "POST",
    path: "/inventory/disposals",
    ref: /batch/i,
    body: () => ({
      batchId: B.batch,
      quantity: 1,
      reason: "Damaged in transit",
    }),
  },
  {
    as: "store",
    method: "POST",
    path: "/inventory/items",
    ref: /medicine/i,
    body: () => ({
      code: "XREF1",
      name: "Cross reference",
      medicineId: B.medicine2,
    }),
  },
  {
    as: "pharmacist",
    method: "POST",
    path: () => `/pharmacy/prescriptions/${A.rx}/dispense`,
    ref: /batch/i,
    body: async () => {
      // A's own prescription with its real fingerprint, so the only thing wrong
      // with the request is the batch it names.
      const rx = ok(
        await api("POST", "/prescriptions", A.doctor.accessToken, {
          patientId: A.patient,
          lines: [
            {
              medicineId: A.medicine,
              dose: "1 tab",
              frequency: "od",
              durationDays: 2,
            },
          ],
        }),
        201,
      ).data.prescription;
      const ctx = ok(
        await api(
          "GET",
          `/pharmacy/prescriptions/${rx.id}/dispense-context`,
          A.pharmacist.accessToken,
        ),
      ).data;
      A.rxForBatch = rx.id;
      return {
        allergiesAcknowledged: true,
        allergyFingerprint: ctx.allergyFingerprint,
        lines: [
          {
            lineId: ctx.lines[0].id,
            allocations: [{ batchId: B.batch, quantity: 1 }],
          },
        ],
      };
    },
    pathAfterBody: () => `/pharmacy/prescriptions/${A.rxForBatch}/dispense`,
  },

  {
    as: "billing",
    method: "POST",
    path: () => `/billing/bills/${A.draftBill}/services`,
    ref: /tariff|service/i,
    body: () => ({ tariffId: B.tariff, quantity: 1 }),
  },
  {
    as: "billing",
    method: "POST",
    path: () => `/billing/bills/${A.draftBill}/lines/${B.draftBillLine}/remove`,
    ref: /line|charge/i,
    body: { reason: "Charged by mistake" },
  },
  {
    as: "billing",
    method: "POST",
    path: "/billing/bills",
    ref: /patient/i,
    body: () => ({ patientId: B.patient2, billType: "opd" }),
  },
  {
    as: "billing",
    method: "POST",
    path: "/billing/bills",
    ref: /admission/i,
    body: () => ({
      patientId: A.patient,
      billType: "ipd",
      admissionId: B.admission,
    }),
  },

  {
    as: "nurse",
    method: "POST",
    path: "/nursing/observations",
    ref: /admission/i,
    body: () => ({ admissionId: B.admission, ...CALM }),
  },
  {
    as: "nurse",
    method: "POST",
    path: "/nursing/observations",
    ref: /patient/i,
    body: () => ({ patientId: B.patient3, source: "opd", ...HIGH }),
  },
  {
    as: "nurse",
    method: "POST",
    path: "/nursing/notes",
    ref: /admission/i,
    body: () => ({ admissionId: B.admission, note: "Settled overnight" }),
  },
  {
    as: "nurse",
    method: "POST",
    path: "/nursing/notes",
    ref: /note/i,
    body: () => ({
      admissionId: A.admission,
      note: "Correction: pulse was 88",
      correctsNoteId: B.note,
    }),
  },
  {
    as: "nurse",
    method: "POST",
    path: "/nursing/handovers",
    ref: /admission/i,
    body: () => ({ admissionId: B.admission, ...SBAR }),
  },
  {
    as: "nurse",
    method: "POST",
    path: "/nursing/administrations",
    ref: /prescription/i,
    body: () => ({
      admissionId: A.admission,
      prescriptionId: B.rxOpen,
      prescriptionItemId: B.rxOpenLine,
      status: "given",
    }),
  },
  {
    as: "nurse",
    method: "POST",
    path: "/nursing/administrations",
    ref: /witness/i,
    body: () => ({
      admissionId: A.admission,
      prescriptionId: A.rxOpen,
      prescriptionItemId: A.rxOpenLine,
      status: "given",
      witnessedBy: B.nurseId,
    }),
  },

  {
    as: "nurse",
    method: "POST",
    path: () => `/emergency/visits/${A.edVisit}/assign`,
    ref: /doctor/i,
    body: () => ({ doctorId: B.doctorId }),
  },
  {
    as: "reception",
    method: "POST",
    path: "/emergency/visits",
    ref: /patient/i,
    body: () => ({
      patientId: B.patient5,
      chiefComplaint: "Chest pain for an hour",
    }),
  },

  {
    as: "admin",
    method: "POST",
    path: "/users",
    ref: /department/i,
    body: () => ({
      employeeId: "XREF01",
      firstName: "Crossref",
      email: "crossref@agh.test",
      role: "receptionist",
      departmentId: B.dept,
    }),
  },
  {
    as: "admin",
    method: "PATCH",
    path: () => `/users/${A.spare}`,
    ref: /department/i,
    body: () => ({ departmentId: B.dept }),
  },
  {
    as: "admin",
    method: "POST",
    path: "/departments",
    ref: /head|user|doctor/i,
    body: () => ({
      name: "Cardiology",
      code: "CAR",
      headOfDepartmentId: B.doctorId,
    }),
  },
  {
    as: "admin",
    method: "PATCH",
    path: () => `/departments/${A.dept}`,
    ref: /head|user|doctor/i,
    body: () => ({ headOfDepartmentId: B.doctorId }),
  },
  {
    as: "admin",
    method: "POST",
    path: "/beds/wards",
    ref: /department/i,
    body: () => ({ name: "Cross Ward", code: "XW", departmentId: B.dept }),
  },
  {
    as: "admin",
    method: "PATCH",
    path: () => `/beds/wards/${A.ward}`,
    ref: /department/i,
    body: () => ({ departmentId: B.dept }),
  },
  {
    as: "admin",
    method: "POST",
    path: "/beds/rooms",
    ref: /ward/i,
    body: () => ({ wardId: B.ward, number: "999" }),
  },
  {
    as: "admin",
    method: "POST",
    path: "/beds",
    ref: /room/i,
    body: () => ({ roomId: B.room, number: "Z9" }),
  },
  {
    as: "admin",
    method: "POST",
    path: "/beds/bulk",
    ref: /room/i,
    body: () => ({ roomId: B.room, prefix: "Z", from: 50, to: 51 }),
  },
];

test("a body naming another hospital's document is refused, and nothing is created or changed in either hospital", async (t) => {
  for (const row of BODY_REFS) {
    const label = `${row.as} ${row.method} ${(typeof row.path === "function" ? row.path() : row.path).replace(OBJECT_ID_IN_PATH, ":id")} (${row.ref.source})`;
    await t.test(label, async () => {
      const body = typeof row.body === "function" ? await row.body() : row.body;
      const p = row.pathAfterBody
        ? row.pathAfterBody()
        : typeof row.path === "function"
          ? row.path()
          : row.path;

      const beforeA = await tenantState(A.hospitalId, {
        skip: OWN_BOOKKEEPING,
      });
      const beforeB = await tenantState(B.hospitalId);
      const res = await api(row.method, p, A[row.as].accessToken, body);
      const afterA = await tenantState(A.hospitalId, { skip: OWN_BOOKKEEPING });
      const afterB = await tenantState(B.hospitalId);

      // Stock movements answer 409 BATCH_NOT_FOUND for any unknown batch; that reveals nothing.
      const notFoundConflict =
        res.status === 409 && /_NOT_FOUND$/.test(res.body.error?.code || "");
      assert.ok(
        [400, 404].includes(res.status) || notFoundConflict,
        `expected a refusal, got ${res.status}: ${JSON.stringify(res.body)}`,
      );
      assert.match(
        JSON.stringify(res.body.error),
        row.ref,
        "refused, but not because of the foreign reference",
      );
      assert.deepEqual(
        changedCollections(beforeA, afterA),
        [],
        "the caller's hospital changed",
      );
      assert.deepEqual(
        changedCollections(beforeB, afterB),
        [],
        "the other hospital changed",
      );
      assertNothingOfB(res, label, {
        allow: JSON.stringify(body).match(OBJECT_ID_IN_PATH) || [],
      });
    });
  }
});

test("read-only checks given another hospital's patient answer nothing about them", async () => {
  const preview = await api(
    "POST",
    "/emergency/esi/preview",
    A.nurse.accessToken,
    { patientId: B.patient, answers: {}, vitals: {} },
  );
  assert.ok([200, 404].includes(preview.status), JSON.stringify(preview.body));
  assertNothingOfB(preview, "esi preview", { allow: [B.patient] });

  const duplicates = await api(
    "POST",
    "/patients/check-duplicates",
    A.reception.accessToken,
    {
      firstName: SPEC.B.patients[0],
      lastName: SPEC.B.word,
      mobile: `${SPEC.B.mobile}1`,
      gender: "female",
      dateOfBirth: "1975-01-01",
    },
  );
  assert.equal(duplicates.status, 200, JSON.stringify(duplicates.body));
  assert.deepEqual(duplicates.body.data.matches, []);
});

// ---- Reports, audit, break-the-glass, scanning ----
const REPORT_KEYS = [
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

test("reports refuse another hospital's department, as JSON, CSV, Excel and PDF", async () => {
  for (const key of REPORT_KEYS) {
    for (const format of ["json", "csv", "xlsx", "pdf"]) {
      const res = await api(
        "GET",
        `/reports/${key}?departmentId=${B.dept}&format=${format}`,
        A.admin.accessToken,
      );
      assert.equal(
        res.status,
        404,
        `${key} ${format}: ${JSON.stringify(res.body).slice(0, 300)}`,
      );
      assertNothingOfB(res, `${key} ${format}`, { allow: [B.dept] });
    }
  }
});

test("roles: one hospital's role sets change nothing in another, and a report of theirs names no one of ours", async () => {
  const before = await tenantState(B.hospitalId);
  const billingRole = ok(
    await api("GET", "/roles", A.admin.accessToken),
  ).data.find((r) => r.role === "billing");
  ok(
    await api("PUT", "/roles/billing", A.admin.accessToken, {
      permissions: [...billingRole.permissions, "beds.view"],
      applyToStaff: true,
    }),
  );
  ok(
    await api("POST", "/roles/nurse/reset", A.admin.accessToken, {
      applyToStaff: true,
    }),
  );
  assert.deepEqual(
    changedCollections(before, await tenantState(B.hospitalId)),
    [],
    "B's roles or staff changed",
  );

  const theirs = ok(await api("GET", "/roles", B.admin.accessToken)).data;
  assert.equal(theirs.find((r) => r.role === "billing").customised, false);
  assert.equal(
    ok(
      await api("GET", `/users/${B.billingId}`, B.admin.accessToken),
    ).data.permissions.includes("beds.view"),
    false,
  );
  assert.equal(
    ok(
      await api("GET", `/users/${A.billingId}`, A.admin.accessToken),
    ).data.permissions.includes("beds.view"),
    true,
  );

  // Staff counts are per hospital.
  assert.equal(
    ok(await api("GET", "/roles", A.admin.accessToken)).data.find(
      (r) => r.role === "billing",
    ).staff.total,
    1,
  );
  ok(
    await api("POST", "/roles/billing/reset", A.admin.accessToken, {
      applyToStaff: true,
    }),
  );
});

test("the admission desk sees only its own hospital's recommendations to admit", async () => {
  const { ConsultationModel } =
    await import("../../src/modules/consultation/consultation.model.js");
  // Straight to the collection: a signed consultation is immutable through the model, by design.
  await ConsultationModel.collection.updateMany(
    {
      _id: {
        $in: [
          new h.mongoose.Types.ObjectId(A.consultSigned),
          new h.mongoose.Types.ObjectId(B.consultSigned),
        ],
      },
    },
    {
      $set: {
        admissionRecommended: true,
        admissionReason: "Recommended for the tenant sweep",
      },
    },
  );
  const rows = ok(
    await api("GET", "/admissions/requests", A.doctor.accessToken),
  ).data;
  assert.equal(
    rows.some((r) => r.consultationId === B.consultSigned),
    false,
  );
  assertNothingOfB({ body: rows }, "/admissions/requests");
  const closed = await api(
    "POST",
    `/admissions/requests/${B.consultSigned}/close`,
    A.doctor.accessToken,
    { outcome: "duplicate", note: "Tenant sweep" },
  );
  assert.equal(closed.status, 404);
});

test("the audit trail, filtered by another hospital's user or patient, shows none of their entries", async () => {
  const { AuditLogModel } =
    await import("../../src/modules/audit/audit.model.js");
  const theirs = (
    await AuditLogModel.find({ hospitalId: B.hospitalId }).select("_id")
  ).map((e) => String(e._id));
  assert.ok(
    theirs.length > 20,
    "the other hospital has an audit trail to leak",
  );

  // `/audit/patient/:patientId` with B's patient is a 404 in the id sweep.
  for (const p of [
    `/audit?userId=${B.doctorId}&limit=100`,
    `/audit?patientId=${B.patient}&limit=100`,
  ]) {
    const res = ok(await api("GET", p, A.admin.accessToken));
    const text = JSON.stringify(res);
    assert.deepEqual(
      theirs.filter((id) => text.includes(id)),
      [],
      p,
    );
    // What remains is A's own record of A's own attempts on those ids, if any.
    for (const entry of res.data)
      assert.ok(
        !SENTINELS.some((w) => (entry.user?.name || "").includes(w)),
        p,
      );
    assertNothingOfB({ body: res }, p, { allow: [B.doctorId, B.patient] });
  }
});

test("break-the-glass: the review queue holds none of the other hospital's grants", async () => {
  const res = ok(
    await api("GET", "/access/grants?limit=100", A.admin.accessToken),
  );
  assert.ok(res.data.length >= 1, "A has its own grant to list");
  assert.equal(
    res.data.some((g) => g.id === B.grant),
    false,
  );
  assertNothingOfB({ body: res }, "/access/grants");
});

test("scanning another hospital's wristband or tube is a miss indistinguishable from a code that exists nowhere", async () => {
  const { LabOrderModel } =
    await import("../../src/modules/laboratory/laboratory.model.js");
  // Otherwise a miss would only prove A has no such tube, not that B's is hidden.
  assert.equal(
    await LabOrderModel.exists({
      hospitalId: A.hospitalId,
      sampleId: B.extraSampleId,
    }),
    null,
  );

  const scan = (code, user) =>
    api("GET", `/patients/scan/${encodeURIComponent(code)}`, user.accessToken);
  const nowherePatient = await scan(`${SPEC.A.code}-P999999`, A.nurse);
  const nowhereSample = await scan("SMP-999999", A.lab);
  assert.equal(nowherePatient.body.error.code, "SCAN_NOT_FOUND");

  for (const [code, user, control] of [
    [B.patientNumber, A.nurse, nowherePatient],
    [`HMS1|P|${B.patientNumber}`, A.lab, nowherePatient],
    [`HMS1|S|${B.extraSampleId}`, A.lab, nowhereSample],
    [B.extraSampleId, A.lab, nowhereSample],
    [`HMS1|S|${B.extraSampleId}`, A.nurse, nowhereSample],
  ]) {
    const res = await scan(code, user);
    assert.equal(res.status, 404, `${code}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error.code, "SCAN_NOT_FOUND", code);
    assert.equal(res.body.error.message, control.body.error.message, code);
    assertNothingOfB(res, code);
  }

  const byNumber = await api(
    "GET",
    `/patients/by-patient-id/${B.patientNumber}`,
    A.reception.accessToken,
  );
  const byMissing = await api(
    "GET",
    `/patients/by-patient-id/${SPEC.B.code}-P999999`,
    A.reception.accessToken,
  );
  assert.equal(byNumber.status, 404);
  assert.deepEqual(byNumber.body, byMissing.body);
});

// ---- Offline replay, hospital settings, sessions ----

// Idempotency is keyed per (hospitalId, clientOpId); a tenant-blind lookup would replay B's record.
test("offline replay: an operation id already used in another hospital is a new record here, not theirs", async () => {
  const { ObservationModel, NursingNoteModel } =
    await import("../../src/modules/nursing/nursing.model.js");

  const obsOp = "shared-op-observation-0001";
  const theirs = ok(
    await api("POST", "/nursing/observations", B.nurse.accessToken, {
      admissionId: B.admission,
      ...CALM,
      clientOpId: obsOp,
    }),
    201,
  ).data;
  const mine = await api("POST", "/nursing/observations", A.nurse.accessToken, {
    admissionId: A.admission,
    ...CALM,
    clientOpId: obsOp,
  });
  assert.equal(mine.status, 201, JSON.stringify(mine.body));
  assert.notEqual(mine.body.data.id, theirs.id);
  assert.ok(!mine.body.data.replayed);
  assertNothingOfB(mine, "observation replay");
  assert.equal(
    (await ObservationModel.findById(mine.body.data.id)).hospitalId.toString(),
    A.hospitalId,
  );

  const noteOp = "shared-op-note-00000001";
  const theirNote = ok(
    await api("POST", "/nursing/notes", B.nurse.accessToken, {
      admissionId: B.admission,
      note: "Comfortable, family visited",
      clientOpId: noteOp,
    }),
    201,
  ).data;
  const myNote = await api("POST", "/nursing/notes", A.nurse.accessToken, {
    admissionId: A.admission,
    note: "Comfortable, family visited",
    clientOpId: noteOp,
  });
  assert.equal(myNote.status, 201, JSON.stringify(myNote.body));
  assert.notEqual(myNote.body.data.id, theirNote.id);
  assert.ok(!myNote.body.data.replayed);
  assertNothingOfB(myNote, "note replay");
  assert.equal(
    (
      await NursingNoteModel.findById(myNote.body.data.id)
    ).hospitalId.toString(),
    A.hospitalId,
  );
});

test("hospital settings: reading and editing touch only the caller's own hospital", async () => {
  const mine = ok(await api("GET", "/hospital", A.admin.accessToken)).data;
  assert.equal(mine.name, SPEC.A.name);
  assertNothingOfB({ body: mine }, "/hospital");

  const beforeB = await tenantState(B.hospitalId);
  // hospitalId in the body is not a field the route accepts; sent anyway, so a
  // controller that spread the body into the filter would be caught here.
  const res = await api("PATCH", "/hospital", A.admin.accessToken, {
    website: "https://alpha.example",
    hospitalId: B.hospitalId,
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(
    changedCollections(beforeB, await tenantState(B.hospitalId)),
    [],
  );

  const { HospitalModel } =
    await import("../../src/modules/hospital/hospital.model.js");
  assert.equal(
    (await HospitalModel.findById(A.hospitalId)).website,
    "https://alpha.example",
  );
  assert.notEqual(
    (await HospitalModel.findById(B.hospitalId)).website,
    "https://alpha.example",
  );
});

test("sessions: another user's session cannot be signed out, and stays signed in", async () => {
  const res = await api(
    "DELETE",
    `/auth/sessions/${B.adminSession}`,
    A.admin.accessToken,
  );
  assert.equal(res.status, 404);
  const theirs = ok(
    await api("GET", "/auth/sessions", B.admin.accessToken),
  ).data;
  assert.ok(
    theirs.some((s) => s.id === B.adminSession),
    "B's session was revoked",
  );
});
