import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { startHarness, ok, eventually } from "./harness.js";

/**
 * Billing integration tests (BL-01 to BL-05, spec 6.6 and 7): charge compilation, drafts,
 * discounts needing approval, payments/receipts, outstanding list, locked finalised bills.
 */
let h;
let admin;
let doctor;
let lab;
let pharmacist;
let store;
let billing;
let reception;
let deptId;
let anita;
let bhavna;
let opdBill;
const tests = {};

const api = (method, path, token, body) =>
  h.api(method, `/api/v1${path}`, { token, body });
const ist = (s) => new Date(`${s}+05:30`);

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

async function runLab(orderId, values) {
  for (const to of ["sample_collected", "in_progress"])
    ok(
      await api(
        "POST",
        `/laboratory/orders/${orderId}/stage`,
        lab.accessToken,
        { to },
      ),
    );
  ok(
    await api("PUT", `/laboratory/orders/${orderId}/results`, lab.accessToken, {
      values,
    }),
  );
  for (const to of ["completed", "reported"])
    ok(
      await api(
        "POST",
        `/laboratory/orders/${orderId}/stage`,
        lab.accessToken,
        { to },
      ),
    );
}

before(async () => {
  h = await startHarness();
  const { HospitalModel } =
    await import("../../src/modules/hospital/hospital.model.js");
  const { UserModel, hashPassword } =
    await import("../../src/modules/user/user.model.js");
  const { DepartmentModel } =
    await import("../../src/modules/department/department.model.js");
  const { defaultPermissionsFor, ROLES } =
    await import("../../src/config/roles.js");

  const hospital = await HospitalModel.create({
    name: "City General Hospital",
    code: "CGH",
    approvalStatus: "approved",
    approvedAt: new Date(),
    isActive: true,
    timezone: "Asia/Kolkata",
    gstin: "29ABCDE1234F1Z5",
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

  deptId = ok(
    await api("POST", "/departments", admin.accessToken, {
      name: "General Medicine",
      code: "MED",
    }),
    201,
  ).data.id;
  await DepartmentModel.updateOne({ _id: deptId }, { consultationFee: 500 });

  doctor = await provision({
    employeeId: "DOC001",
    firstName: "Rajesh",
    email: "rajesh@cgh.test",
    role: "doctor",
    departmentId: deptId,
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
  store = await provision({
    employeeId: "INV001",
    firstName: "Kavya",
    email: "kavya@cgh.test",
    role: "inventory",
  });
  billing = await provision({
    employeeId: "BIL001",
    firstName: "Priya",
    email: "priya@cgh.test",
    role: "billing",
  });
  reception = await provision({
    employeeId: "REC001",
    firstName: "Deepak",
    email: "deepak@cgh.test",
    role: "receptionist",
  });

  const patient = async (firstName, mobile) =>
    ok(
      await api("POST", "/patients", reception.accessToken, {
        firstName,
        lastName: "Case",
        gender: "female",
        dateOfBirth: "1970-01-01",
        mobile,
      }),
      201,
    ).data.id;
  anita = await patient("Anita", "9876500001");
  bhavna = await patient("Bhavna", "9876500002");
  for (const id of [anita, bhavna]) {
    ok(
      await api("PUT", `/patients/${id}/allergies`, doctor.accessToken, {
        allergies: [
          {
            substance: "Sulfa",
            severity: "moderate",
            reaction: "Rash",
            category: "drug",
          },
        ],
      }),
    );
  }

  // ---- Anita: an OPD visit with a consultation, a test and medicines --------
  const consult = ok(
    await api("POST", "/consultations", doctor.accessToken, {
      patientId: anita,
      type: "opd",
    }),
    201,
  ).data;
  ok(
    await api("PATCH", `/consultations/${consult.id}`, doctor.accessToken, {
      chiefComplaint: "Tiredness and thirst",
      diagnoses: [
        {
          description: "Type 2 diabetes mellitus",
          type: "provisional",
          isPrimary: true,
        },
      ],
    }),
  );
  ok(
    await api("POST", `/consultations/${consult.id}/sign`, doctor.accessToken),
  );
  // A second visit, still being written. Not billable yet.
  ok(
    await api("POST", "/consultations", doctor.accessToken, {
      patientId: anita,
      type: "follow_up",
    }),
    201,
  );

  ok(await api("POST", "/laboratory/tests/load-standard", admin.accessToken));
  for (const t of ok(await api("GET", "/laboratory/tests", doctor.accessToken))
    .data)
    tests[t.code] = t;
  const cbc = ok(
    await api("POST", "/laboratory/orders", doctor.accessToken, {
      patientId: anita,
      testIds: [tests.CBC.id],
      clinicalIndication: "Suspected anaemia with polyuria",
      urgency: "routine",
    }),
    201,
  ).data.orders[0];
  await runLab(cbc.id, { HB: "8.1", WBC: "7.0", PLT: "250", HCT: "30" });

  const med = async (name, ingredient) =>
    ok(
      await api("POST", "/prescriptions/medicines", admin.accessToken, {
        name,
        genericName: ingredient,
        ingredients: [ingredient],
        form: "tablet",
        strength: "500mg",
      }),
      201,
    ).data.id;
  const metformin = await med("Glycomet", "metformin");
  const vitaminD = await med("Calcirol", "cholecalciferol");

  const item = async (code, medicineId) =>
    ok(
      await api("POST", "/inventory/items", store.accessToken, {
        code,
        name: code,
        medicineId,
        unit: "tablet",
        reorderLevel: 0,
      }),
      201,
    ).data.id;
  const metforminItem = await item("METF500", metformin);
  const vitaminDItem = await item("VITD", vitaminD);
  ok(
    await api("PATCH", `/inventory/items/${metforminItem}`, admin.accessToken, {
      unitPrice: 3,
    }),
  );
  tests.vitaminDItem = vitaminDItem; // priced later, in a test

  const supplierId = ok(
    await api("POST", "/inventory/suppliers", store.accessToken, {
      name: "MedLine",
    }),
    201,
  ).data.id;
  ok(
    await api("POST", "/inventory/receipts", pharmacist.accessToken, {
      location: "pharmacy",
      supplierId,
      invoiceNumber: "INV-1",
      lines: [
        {
          itemId: metforminItem,
          batchNumber: "M1",
          expiry: "12/2030",
          quantity: 100,
        },
        {
          itemId: vitaminDItem,
          batchNumber: "V1",
          expiry: "12/2030",
          quantity: 100,
        },
      ],
    }),
    201,
  );

  const rx = ok(
    await api("POST", "/prescriptions", doctor.accessToken, {
      patientId: anita,
      lines: [
        {
          medicineId: metformin,
          dose: "1 tab",
          frequency: "bd",
          durationDays: 5,
        },
        {
          medicineId: vitaminD,
          dose: "1 tab",
          frequency: "od",
          durationDays: 4,
        },
      ],
    }),
    201,
  ).data.prescription;
  const ctx = ok(
    await api(
      "GET",
      `/pharmacy/prescriptions/${rx.id}/dispense-context`,
      pharmacist.accessToken,
    ),
  ).data;
  ok(
    await api(
      "POST",
      `/pharmacy/prescriptions/${rx.id}/dispense`,
      pharmacist.accessToken,
      {
        allergiesAcknowledged: true,
        allergyFingerprint: ctx.allergyFingerprint,
        lines: ctx.lines.map((l) => ({
          lineId: l.id,
          allocations: [{ batchId: l.batches[0].id, quantity: l.remaining }],
        })),
      },
    ),
    201,
  );

  // ---- The tariff -----------------------------------------------------------
  tests.dressing = ok(
    await api("POST", "/billing/tariff", admin.accessToken, {
      code: "DRESS",
      name: "Wound dressing",
      category: "procedure",
      price: 150,
    }),
    201,
  ).data.id;
});

after(async () => {
  await h?.stop();
});

// ---- Section 6.6: billing sees charges only ----
test("section 6.6: billing staff cannot open any clinical record", async () => {
  const cbc = await (
    await import("../../src/modules/laboratory/laboratory.model.js")
  ).LabOrderModel.findOne({ testCode: "CBC" });
  const blocked = [
    `/records/${anita}`,
    `/consultations/context/${anita}`,
    `/laboratory/orders/${cbc._id}`,
    "/laboratory/inbox",
    "/pharmacy/queue",
    "/nursing/escalations",
  ];
  for (const path of blocked) {
    assert.equal(
      (await api("GET", path, billing.accessToken)).status,
      403,
      path,
    );
  }
});

test("section 6.6: the patient as billing sees them carries no allergies", async () => {
  const res = await api("GET", `/patients/${anita}`, billing.accessToken);
  const raw = JSON.stringify(ok(res));
  assert.equal(raw.includes("Sulfa"), false);
  assert.equal(raw.includes("allergies"), false);
});

test("section 6.6: billing cannot set a tariff price or the tax rates", async () => {
  assert.equal(
    (
      await api("POST", "/billing/tariff", billing.accessToken, {
        code: "X1",
        name: "Anything",
        price: 1,
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await api("PUT", "/billing/settings", billing.accessToken, {
        taxRates: { pharmacy: 0 },
      })
    ).status,
    403,
  );
});

test("section 6.3: a doctor never sees the bills", async () => {
  assert.equal(
    (await api("GET", "/billing/bills", doctor.accessToken)).status,
    403,
  );
  assert.equal(
    (await api("GET", "/billing/outstanding", doctor.accessToken)).status,
    403,
  );
});

// ---- BL-01: compilation ----
test("BL-01: charges compile from the consultation, the test and the dispensed medicines", async () => {
  const res = await api(
    "GET",
    `/billing/preview/${anita}`,
    billing.accessToken,
  );
  const preview = ok(res).data;
  const byCategory = (c) => preview.opd.lines.filter((l) => l.category === c);

  const consult = byCategory("consultation");
  assert.equal(consult.length, 1, "the unsigned follow-up is not billed");
  assert.equal(consult[0].amount, 500);
  assert.match(consult[0].description, /General Medicine/);

  assert.equal(byCategory("laboratory")[0].description, "Complete blood count");
  assert.equal(byCategory("laboratory")[0].amount, 350);

  const pharmacy = byCategory("pharmacy");
  const glycomet = pharmacy.find((l) => l.description.startsWith("Glycomet"));
  assert.equal(glycomet.quantity, 10);
  assert.equal(glycomet.amount, 30);
  const calcirol = pharmacy.find((l) => l.description.startsWith("Calcirol"));
  assert.equal(
    calcirol.unpriced,
    true,
    "a medicine with no price is not charged as free",
  );

  assert.ok(preview.opd.warnings.some((w) => /not signed yet/.test(w)));

  // Section 6.6: no diagnosis, no indication, no result values anywhere in it.
  const raw = JSON.stringify(res.body);
  assert.equal(raw.includes("diabetes"), false);
  assert.equal(raw.includes("anaemia"), false);
  assert.equal(raw.includes("8.1"), false);
});

/** Section 7: "Billing staff enter payment, not clinical or pharmacy amounts." */
test("section 7: a bill request that carries its own amounts is refused", async () => {
  const res = await api("POST", "/billing/bills", billing.accessToken, {
    patientId: anita,
    billType: "opd",
    lines: [{ description: "Consultation", amount: 50 }],
  });
  assert.equal(res.status, 400);
});

// ---- BL-02: the draft ----
test("BL-02: an OPD bill is generated as a draft, itemised, with its total", async () => {
  const body = ok(
    await api("POST", "/billing/bills", billing.accessToken, {
      patientId: anita,
      billType: "opd",
    }),
    201,
  ).data;
  opdBill = body;
  assert.match(body.billNumber, /^BIL-\d{6}$/);
  assert.equal(body.status, "draft");
  assert.equal(body.lines.length, 4);
  assert.equal(
    body.total,
    880,
    "500 + 350 + 30, and the unpriced medicine at nothing",
  );
  assert.equal(body.hasUnpriced, true);
  assert.equal(body.patient.fullName, "Anita Case");
  assert.equal("allergies" in body.patient, false);
});

test("BL-02: a second draft for the same charges is refused, naming the first", async () => {
  const res = await api("POST", "/billing/bills", billing.accessToken, {
    patientId: anita,
    billType: "opd",
  });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, "DRAFT_EXISTS");
  assert.equal(res.body.error.details.billNumber, opdBill.billNumber);
});

test("an unpriced charge stops finalisation, and says it is never charged as free", async () => {
  const res = await api(
    "POST",
    `/billing/bills/${opdBill.id}/finalise`,
    billing.accessToken,
  );
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, "UNPRICED_CHARGES");
  assert.match(res.body.error.message, /Calcirol/);
});

test("once administration prices it, refreshing the draft prices the line", async () => {
  ok(
    await api(
      "PATCH",
      `/inventory/items/${tests.vitaminDItem}`,
      admin.accessToken,
      { unitPrice: 5 },
    ),
  );
  const body = ok(
    await api(
      "POST",
      `/billing/bills/${opdBill.id}/refresh`,
      billing.accessToken,
    ),
  ).data;
  assert.equal(body.repriced, 1);
  assert.equal(body.hasUnpriced, false);
  assert.equal(body.total, 900);
});

test("a procedure is added from the tariff, never by typing a price", async () => {
  const body = ok(
    await api(
      "POST",
      `/billing/bills/${opdBill.id}/services`,
      billing.accessToken,
      { tariffId: tests.dressing, quantity: 2 },
    ),
  ).data;
  const dressing = body.lines.find((l) => l.description === "Wound dressing");
  assert.equal(dressing.amount, 300);
  assert.match(dressing.addedByName, /Priya/);
  assert.equal(body.total, 1200);

  const withPrice = await api(
    "POST",
    `/billing/bills/${opdBill.id}/services`,
    billing.accessToken,
    {
      tariffId: tests.dressing,
      quantity: 1,
      price: 1,
    },
  );
  assert.equal(withPrice.status, 400);
});

test("a charge removed from a draft is recorded and released for another bill", async () => {
  const glycomet = opdBill.lines.find((l) =>
    l.description.startsWith("Glycomet"),
  );
  const short = await api(
    "POST",
    `/billing/bills/${opdBill.id}/lines/${glycomet.id}/remove`,
    billing.accessToken,
    { reason: "no" },
  );
  assert.equal(short.status, 400);

  const body = ok(
    await api(
      "POST",
      `/billing/bills/${opdBill.id}/lines/${glycomet.id}/remove`,
      billing.accessToken,
      {
        reason: "Patient paying for medicines separately at the pharmacy",
      },
    ),
  ).data;
  assert.equal(body.total, 1170);
  assert.equal(body.removedLines[0].description, glycomet.description);

  const preview = ok(
    await api("GET", `/billing/preview/${anita}`, billing.accessToken),
  ).data;
  assert.ok(
    preview.opd.lines.some((l) => l.description.startsWith("Glycomet")),
    "the released charge is billable again",
  );
});

// ---- Section 6.6: discounts need someone else's approval ----
test("a discount request needs a reason", async () => {
  const res = await api(
    "POST",
    `/billing/bills/${opdBill.id}/discount`,
    billing.accessToken,
    { amount: 200, reason: "ok" },
  );
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, "REASON_REQUIRED");
});

test("section 6.6: a requested discount is not applied until approved, and blocks finalisation", async () => {
  const body = ok(
    await api(
      "POST",
      `/billing/bills/${opdBill.id}/discount`,
      billing.accessToken,
      {
        amount: 200,
        reason: "Senior citizen concession under hospital policy FIN-4",
      },
    ),
  ).data;
  assert.equal(body.discount.status, "pending");
  assert.equal(body.total, 1170, "not applied yet");

  const res = await api(
    "POST",
    `/billing/bills/${opdBill.id}/finalise`,
    billing.accessToken,
  );
  assert.equal(res.body.error.code, "DISCOUNT_PENDING");

  assert.equal(
    (
      await api(
        "POST",
        `/billing/bills/${opdBill.id}/discount/decision`,
        billing.accessToken,
        { approve: true },
      )
    ).status,
    403,
    "billing cannot approve its own request",
  );
});

test("administration approves it, and it comes off before tax", async () => {
  const body = ok(
    await api(
      "POST",
      `/billing/bills/${opdBill.id}/discount/decision`,
      admin.accessToken,
      { approve: true, note: "Policy FIN-4 applies" },
    ),
  ).data;
  assert.equal(body.discount.status, "approved");
  assert.match(body.discount.decidedByName, /Asha/);
  assert.equal(body.discountAmount, 200);
  assert.equal(body.total, 970);
});

/** An approval was for a bill; change the bill and it needs deciding again. */
test("changing the charges after approval sends the discount back for a decision", async () => {
  const dressing = ok(
    await api("GET", `/billing/bills/${opdBill.id}`, billing.accessToken),
  ).data.lines.find((l) => l.description === "Wound dressing");
  const body = ok(
    await api(
      "POST",
      `/billing/bills/${opdBill.id}/lines/${dressing.id}/remove`,
      billing.accessToken,
      { reason: "Dressing was not done today" },
    ),
  ).data;
  assert.equal(body.discount.status, "pending");
  assert.equal(body.total, 870);

  const approved = ok(
    await api(
      "POST",
      `/billing/bills/${opdBill.id}/discount/decision`,
      admin.accessToken,
      { approve: true },
    ),
  ).data;
  assert.equal(approved.total, 670);
});

// ---- Section 7: finalised ----
test("BL-02: finalising fixes the bill and marks its sources billed", async () => {
  const body = ok(
    await api(
      "POST",
      `/billing/bills/${opdBill.id}/finalise`,
      billing.accessToken,
    ),
  ).data;
  assert.equal(body.status, "finalised");
  assert.equal(body.balanceDue, 670);
  assert.match(body.finalisedByName, /Priya/);

  const { LabOrderModel } =
    await import("../../src/modules/laboratory/laboratory.model.js");
  assert.equal((await LabOrderModel.findOne({ testCode: "CBC" })).billed, true);
});

test("section 7: a finalised bill refuses changes to its charges", async () => {
  const line = opdBill.lines[0];
  for (const [path, payload] of [
    [
      `/billing/bills/${opdBill.id}/services`,
      { tariffId: tests.dressing, quantity: 1 },
    ],
    [
      `/billing/bills/${opdBill.id}/lines/${line.id}/remove`,
      { reason: "Trying to change it after" },
    ],
    [
      `/billing/bills/${opdBill.id}/discount`,
      { amount: 10, reason: "One more concession please" },
    ],
    [`/billing/bills/${opdBill.id}/refresh`, undefined],
  ]) {
    const res = await api("POST", path, billing.accessToken, payload);
    assert.equal(res.status, 409, path);
    assert.equal(res.body.error.code, "BILL_NOT_DRAFT", path);
  }
});

test("section 7, defence in depth: the model refuses to change a finalised bill's charges", async () => {
  const { BillModel } =
    await import("../../src/modules/billing/billing.model.js");
  const doc = await BillModel.findById(opdBill.id);
  doc.lines[0].amountPaise = 1;
  doc.markModified("lines");
  await assert.rejects(
    () => doc.save(),
    /accepts payment but not changes to its charges/,
  );
});

// ---- BL-03 / BL-04: payments and receipts ----
let cashPayment;

test("BL-03: card, cheque and overpayment are checked before anything is recorded", async () => {
  const pay = (body) =>
    api(
      "POST",
      `/billing/bills/${opdBill.id}/payments`,
      billing.accessToken,
      body,
    );

  assert.equal(
    (await pay({ amount: 100, method: "card" })).body.error.code,
    "REFERENCE_REQUIRED",
  );
  assert.equal(
    (await pay({ amount: 100, method: "cheque", reference: "004512" })).body
      .error.code,
    "CHEQUE_DETAILS_REQUIRED",
  );

  const over = await pay({ amount: 700, method: "cash" });
  assert.equal(over.status, 409);
  assert.equal(over.body.error.code, "OVERPAYMENT");
  assert.match(over.body.error.message, /₹670\.00/);
});

test("BL-03: a partial payment updates the balance and the status", async () => {
  const body = ok(
    await api(
      "POST",
      `/billing/bills/${opdBill.id}/payments`,
      billing.accessToken,
      { amount: 200, method: "cash" },
    ),
    201,
  ).data;
  cashPayment = body.payment;
  assert.match(cashPayment.receiptNumber, /^RCP-\d{6}$/);
  assert.equal(body.status, "partially_paid");
  assert.equal(body.amountPaid, 200);
  assert.equal(body.balanceDue, 470);
});

/** Two counters, the same ₹470, the same moment. One receipt. */
test("BL-03: two simultaneous payments of the balance record exactly one", async () => {
  const pay = () =>
    api("POST", `/billing/bills/${opdBill.id}/payments`, billing.accessToken, {
      amount: 470,
      method: "upi",
      reference: "UPI-8812",
    });
  const results = await Promise.all([pay(), pay()]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);

  const bill = ok(
    await api("GET", `/billing/bills/${opdBill.id}`, billing.accessToken),
  ).data;
  assert.equal(bill.status, "paid");
  assert.equal(bill.balanceDue, 0);
  assert.equal(bill.payments.filter((p) => !p.isVoid).length, 2);
});

test("a paid bill takes no more payment", async () => {
  const res = await api(
    "POST",
    `/billing/bills/${opdBill.id}/payments`,
    billing.accessToken,
    { amount: 1, method: "cash" },
  );
  assert.equal(res.body.error.code, "BILL_NOT_PAYABLE");
});

test("BL-04: every payment has a printable receipt, in figures and words", async () => {
  const res = await api(
    "GET",
    `/billing/payments/${cashPayment.id}/receipt`,
    billing.accessToken,
  );
  const r = ok(res).data;
  assert.equal(r.payment.receiptNumber, cashPayment.receiptNumber);
  assert.equal(r.amountInWords, "Rupees Two Hundred Only");
  assert.equal(r.hospital.name, "City General Hospital");
  assert.equal(r.hospital.gstin, "29ABCDE1234F1Z5");
  assert.equal(r.bill.billNumber, opdBill.billNumber);
  assert.equal(JSON.stringify(res.body).includes("Sulfa"), false);
});

test("a payment is voided with a reason, never deleted, and the balance returns", async () => {
  const bill = ok(
    await api("GET", `/billing/bills/${opdBill.id}`, billing.accessToken),
  ).data;
  const upi = bill.payments.find((p) => p.method === "upi");

  const body = ok(
    await api("POST", `/billing/payments/${upi.id}/void`, billing.accessToken, {
      reason: "UPI reversal reported by the bank",
    }),
  ).data;
  assert.equal(body.status, "partially_paid");
  assert.equal(body.balanceDue, 470);
  assert.equal(body.payment.isVoid, true);

  const again = await api(
    "POST",
    `/billing/payments/${upi.id}/void`,
    billing.accessToken,
    { reason: "Once more for luck" },
  );
  assert.equal(again.body.error.code, "ALREADY_VOID");

  const { PaymentModel } =
    await import("../../src/modules/billing/billing.model.js");
  await assert.rejects(
    () => PaymentModel.deleteOne({ _id: upi.id }),
    /cannot be deleted/,
  );
});

// ---- BL-05 ----
test("BL-05: outstanding bills show patient, amount and age, for billing and administration", async () => {
  const body = ok(
    await api("GET", "/billing/outstanding", billing.accessToken),
  ).data;
  const row = body.rows.find((r) => r.billNumber === opdBill.billNumber);
  assert.equal(row.patient.fullName, "Anita Case");
  assert.equal(row.balanceDue, 470);
  assert.equal(row.ageDays, 0);
  assert.equal(row.bucket, "0_30");
  assert.equal(body.buckets["0_30"].amount >= 470, true);

  assert.equal(
    (await api("GET", "/billing/outstanding", admin.accessToken)).status,
    200,
  );
  assert.equal(
    (await api("GET", "/billing/outstanding", reception.accessToken)).status,
    403,
  );
});

// ---- BL-02: the inpatient bill ----
let admissionId;

test("(setup) Bhavna is admitted to the ward, moved to ICU, and a test is reported", async () => {
  const ward = ok(
    await api("POST", "/beds/wards", admin.accessToken, {
      name: "Medical Ward A",
      code: "MWA",
      type: "general",
      departmentId: deptId,
      dailyCharge: 1500,
    }),
    201,
  ).data.id;
  const icu = ok(
    await api("POST", "/beds/wards", admin.accessToken, {
      name: "Intensive Care",
      code: "ICU",
      type: "icu",
      departmentId: deptId,
      dailyCharge: 5000,
    }),
    201,
  ).data.id;
  const room = ok(
    await api("POST", "/beds/rooms", admin.accessToken, {
      wardId: ward,
      number: "101",
    }),
    201,
  ).data.id;
  const icuRoom = ok(
    await api("POST", "/beds/rooms", admin.accessToken, {
      wardId: icu,
      number: "ICU-1",
    }),
    201,
  ).data.id;
  ok(
    await api("POST", "/beds/bulk", admin.accessToken, {
      roomId: room,
      prefix: "A",
      from: 1,
      to: 2,
    }),
    201,
  );
  ok(
    await api("POST", "/beds/bulk", admin.accessToken, {
      roomId: icuRoom,
      prefix: "I",
      from: 1,
      to: 1,
    }),
    201,
  );
  const wardBed = ok(
    await api("GET", `/beds?wardId=${ward}&limit=10`, admin.accessToken),
  ).data[0].id;
  const icuBed = ok(
    await api("GET", `/beds?wardId=${icu}&limit=10`, admin.accessToken),
  ).data[0].id;

  admissionId = ok(
    await api("POST", "/admissions", doctor.accessToken, {
      patientId: bhavna,
      bedId: wardBed,
      reason: "Pneumonia needing IV antibiotics",
    }),
    201,
  ).data.id;
  ok(
    await api(
      "POST",
      `/admissions/${admissionId}/transfer`,
      doctor.accessToken,
      { bedId: icuBed, reason: "Needs level 2 care" },
    ),
  );

  const rft = ok(
    await api("POST", "/laboratory/orders", doctor.accessToken, {
      patientId: bhavna,
      admissionId,
      testIds: [tests.RFT.id],
      clinicalIndication: "Sepsis, check renal function",
      urgency: "urgent",
    }),
    201,
  ).data.orders[0];
  await runLab(rft.id, { UREA: "30", CREAT: "1.0", NA: "140", K: "4.2" });
});

test("BL-02: an inpatient bill waits for the admission to complete", async () => {
  const res = await api("POST", "/billing/bills", billing.accessToken, {
    patientId: bhavna,
    billType: "ipd",
    admissionId,
  });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, "ADMISSION_NOT_COMPLETE");

  const preview = ok(
    await api("GET", `/billing/preview/${bhavna}`, billing.accessToken),
  ).data;
  assert.ok(
    preview.admissions[0].lines.some((l) => l.category === "room"),
    "the running charges are visible while they accrue",
  );
});

test("(setup) discharge, with the stay placed on known dates", async () => {
  ok(
    await api(
      "POST",
      `/admissions/${admissionId}/discharge`,
      doctor.accessToken,
      {
        dischargeSummary:
          "Community acquired pneumonia treated with IV antibiotics, now afebrile and well.",
        dischargeMedication: "Oral amoxicillin for three days",
        followUpInstructions: "GP review in one week",
      },
    ),
  );
  const { AdmissionModel } =
    await import("../../src/modules/admission/admission.model.js");
  const a = await AdmissionModel.findById(admissionId);
  a.bedMovements[0].from = ist("2026-09-12T10:00:00");
  a.bedMovements[0].to = ist("2026-09-14T15:00:00");
  a.bedMovements[1].from = ist("2026-09-14T15:00:00");
  a.bedMovements[1].to = ist("2026-09-17T09:00:00");
  a.admittedAt = ist("2026-09-12T10:00:00");
  a.dischargedAt = ist("2026-09-17T09:00:00");
  await a.save();

  ok(
    await api("PUT", "/billing/settings", admin.accessToken, {
      taxRates: { laboratory: 5 },
    }),
  );
});

let ipdBill;

test("BL-02: the inpatient bill compiles bed days per bed, and the admission's tests with tax", async () => {
  const body = ok(
    await api("POST", "/billing/bills", billing.accessToken, {
      patientId: bhavna,
      billType: "ipd",
      admissionId,
    }),
    201,
  ).data;
  ipdBill = body;
  const beds = body.lines.filter((l) => l.category === "room");
  assert.deepEqual(
    beds.map((l) => [l.description.split(" — ")[0], l.quantity, l.amount]),
    [
      ["Bed A1", 2, 3000],
      ["Bed I1", 3, 15000],
    ],
    "12th and 13th on the ward; the transfer day and two more in ICU; discharge day not charged",
  );
  const rft = body.lines.find((l) => l.category === "laboratory");
  assert.equal(rft.amount, 600);
  assert.equal(rft.tax, 30);
  assert.equal(
    body.lines.some((l) => l.category === "consultation"),
    false,
  );
  assert.equal(body.total, 18630);
  assert.equal(JSON.stringify(body).includes("Sepsis"), false);
});

/** A cancelled draft releases its charges; two clerks then race to bill them. */
test("a cancelled draft releases its charges, and two clerks cannot both bill them", async () => {
  ok(
    await api(
      "POST",
      `/billing/bills/${ipdBill.id}/cancel`,
      billing.accessToken,
      { reason: "Generated before the lab report was checked" },
    ),
  );
  const generate = () =>
    api("POST", "/billing/bills", billing.accessToken, {
      patientId: bhavna,
      billType: "ipd",
      admissionId,
    });
  const results = await Promise.all([generate(), generate()]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);

  const { BillModel } =
    await import("../../src/modules/billing/billing.model.js");
  const live = await BillModel.find({ admissionId, isVoid: false });
  assert.equal(live.length, 1);
});

// ---- Dashboard and audit ----
test("the billing dashboard shows drafts, outstanding and today's collection", async () => {
  const tiles = ok(await api("GET", "/dashboard/summary", billing.accessToken))
    .data.tiles;
  assert.ok(tiles.billing.draftBills >= 1);
  assert.ok(tiles.billing.outstandingBills >= 1);
  assert.equal(
    tiles.billing.collectedTodayPaise,
    20000,
    "₹200 cash; the voided UPI does not count",
  );

  const rec = ok(await api("GET", "/dashboard/summary", reception.accessToken))
    .data.tiles;
  assert.equal(rec.billing, undefined);
});

test("every billing event is in the audit trail", async () => {
  const wanted = [
    "billing.tariff.change",
    "billing.settings.update",
    "billing.bill.generate",
    "billing.bill.charges",
    "billing.discount.request",
    "billing.discount.decision",
    "billing.bill.finalise",
    "billing.bill.cancel",
    "billing.payment.record",
    "billing.payment.void",
  ];
  await eventually(async () => {
    const body = ok(await api("GET", "/audit?limit=200", admin.accessToken));
    const actions = new Set(body.data.map((e) => e.action));
    return wanted.every((a) => actions.has(a));
  });
});
