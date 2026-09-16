import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { startHarness, ok, eventually } from "./harness.js";

/**
 * Phase 6 gate: pharmacy and inventory (PH-01..06, IN-01..04).
 * Covers the queue, stock status, allergy acknowledgement, batch/expiry, receipts, issues and the ledger.
 */
let h;
let admin;
let doctor;
let pharmacist;
let store;
let reception;
let deptId;
const med = {};
const item = {};
let supplierId;
let patientA;
let patientB;
let patientC;

const iso = (days) =>
  new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);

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

async function patient(firstName, mobile) {
  return ok(
    await api("POST", "/patients", reception.accessToken, {
      firstName,
      lastName: "Case",
      gender: "female",
      dateOfBirth: "1975-05-05",
      mobile,
    }),
    201,
  ).data.id;
}

async function batchesOf(itemId) {
  return ok(await api("GET", `/inventory/items/${itemId}`, store.accessToken))
    .data.batches;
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
  reception = await provision({
    employeeId: "REC001",
    firstName: "Deepak",
    email: "deepak@cgh.test",
    role: "receptionist",
  });

  const mk = async (key, body) => {
    med[key] = ok(
      await api("POST", "/prescriptions/medicines", admin.accessToken, body),
      201,
    ).data.id;
  };
  await mk("amox", {
    name: "Amoxil",
    genericName: "Amoxicillin",
    ingredients: ["amoxicillin"],
    form: "capsule",
    strength: "500mg",
  });
  await mk("dolo", {
    name: "Dolo 650",
    genericName: "Paracetamol",
    ingredients: ["paracetamol"],
    form: "tablet",
    strength: "650mg",
  });
  await mk("pan", {
    name: "Pan-40",
    genericName: "Pantoprazole",
    ingredients: ["pantoprazole"],
    form: "tablet",
    strength: "40mg",
  });

  patientA = await patient("Anita", "9876500001");
  patientB = await patient("Bhavna", "9876500002");
  patientC = await patient("Chitra", "9876500003");
  for (const id of [patientA, patientB]) {
    ok(
      await api("PUT", `/patients/${id}/allergies`, doctor.accessToken, {
        allergies: [],
      }),
    );
  }
  ok(
    await api("PUT", `/patients/${patientC}/allergies`, doctor.accessToken, {
      allergies: [
        {
          substance: "Penicillin",
          severity: "anaphylaxis",
          reaction: "Stridor",
          category: "drug",
        },
      ],
    }),
  );
});

after(async () => {
  await h?.stop();
});

// ---- Items, prices and suppliers ----
test("store staff can search the formulary to link stock to medicines, and can add none", async () => {
  const list = ok(
    await api("GET", "/prescriptions/medicines?search=amox", store.accessToken),
  ).data;
  assert.ok(list.some((m) => m.name === "Amoxil"));
  const add = await api("POST", "/prescriptions/medicines", store.accessToken, {
    name: "Store Special",
    ingredients: ["water"],
  });
  assert.equal(add.status, 403);
});

test("store staff add stock items, one per medicine", async () => {
  const create = async (key, body) => {
    item[key] = ok(
      await api("POST", "/inventory/items", store.accessToken, body),
      201,
    ).data;
  };
  await create("amox", {
    code: "AMOX500",
    name: "Amoxil 500mg capsule",
    medicineId: med.amox,
    unit: "capsule",
    reorderLevel: 20,
  });
  await create("dolo", {
    code: "DOLO650",
    name: "Dolo 650 tablet",
    medicineId: med.dolo,
    unit: "tablet",
    reorderLevel: 30,
  });
  await create("pan", {
    code: "PAN40",
    name: "Pan-40 tablet",
    medicineId: med.pan,
    unit: "tablet",
    reorderLevel: 10,
  });
  await create("syringe", {
    code: "SYR5",
    name: "Syringe 5 ml",
    category: "consumable",
    unit: "piece",
    reorderLevel: 50,
  });

  assert.equal(item.amox.category, "medicine");
  assert.equal(item.amox.unitPrice, null, "unpriced, not free");

  const dup = await api("POST", "/inventory/items", store.accessToken, {
    code: "AMOX-B",
    name: "Another Amoxil",
    medicineId: med.amox,
  });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.error.code, "ITEM_EXISTS");
});

test("sections 6.5 and 6.7: store staff cannot set a price; administration can", async () => {
  const res = await api(
    "PATCH",
    `/inventory/items/${item.amox.id}`,
    store.accessToken,
    { unitPrice: 12 },
  );
  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, "PRICE_NOT_ALLOWED");

  const priced = ok(
    await api("PATCH", `/inventory/items/${item.amox.id}`, admin.accessToken, {
      unitPrice: 12,
    }),
  ).data;
  assert.equal(priced.unitPrice, 12);
  ok(
    await api("PATCH", `/inventory/items/${item.dolo.id}`, admin.accessToken, {
      unitPrice: 2,
    }),
  );
});

test("section 6.5: the pharmacist cannot edit items or prices at all", async () => {
  const res = await api(
    "PATCH",
    `/inventory/items/${item.amox.id}`,
    pharmacist.accessToken,
    { unitPrice: 1 },
  );
  assert.equal(res.status, 403);
});

/** Section 7: "there is no manual adjustment field." */
test("section 7: setting a quantity on an item is refused as malformed", async () => {
  const res = await api(
    "PATCH",
    `/inventory/items/${item.syringe.id}`,
    store.accessToken,
    { quantityOnHand: 5000 },
  );
  assert.equal(res.status, 400);
});

test("IN-01: a supplier is recorded", async () => {
  supplierId = ok(
    await api("POST", "/inventory/suppliers", store.accessToken, {
      name: "MedLine Distributors",
      gstin: "29ABCDE1234F1Z5",
    }),
    201,
  ).data.id;
});

// ---- IN-01: receiving ----
test("IN-01: stock is received against supplier and invoice, with batch, expiry and cost", async () => {
  const body = ok(
    await api("POST", "/inventory/receipts", store.accessToken, {
      location: "main_store",
      supplierId,
      invoiceNumber: "INV-7781",
      invoiceDate: iso(-1),
      lines: [
        {
          itemId: item.amox.id,
          batchNumber: "a1",
          expiry: "03/2030",
          quantity: 200,
          unitCost: 4,
        },
        {
          itemId: item.dolo.id,
          batchNumber: "D1",
          expiry: "2030-12",
          quantity: 500,
          unitCost: 0.8,
        },
        {
          itemId: item.syringe.id,
          batchNumber: "S1",
          expiry: "12/2031",
          quantity: 1000,
          unitCost: 3,
        },
        {
          itemId: item.pan.id,
          batchNumber: "P1",
          expiry: "06/2030",
          quantity: 5,
          unitCost: 1.5,
        },
      ],
    }),
    201,
  ).data;

  assert.match(body.reference, /^GRN-\d{6}$/);
  assert.equal(body.movements.length, 4);
  const amox = body.movements.find((m) => m.itemCode === "AMOX500");
  assert.equal(amox.type, "receipt");
  assert.equal(
    amox.batchNumber,
    "A1",
    "batch numbers are stored as printed, upper-case",
  );
  assert.equal(
    amox.expiryDate,
    "2030-03-31",
    "a month-and-year expiry means the last day of the month",
  );
  assert.equal(amox.balanceAfter, 200);
  assert.equal(amox.supplierName, "MedLine Distributors");
  assert.equal(amox.invoiceNumber, "INV-7781");
});

test("IN-01: an already-expired batch cannot be received", async () => {
  const res = await api("POST", "/inventory/receipts", store.accessToken, {
    location: "main_store",
    supplierId,
    invoiceNumber: "INV-7782",
    lines: [
      {
        itemId: item.amox.id,
        batchNumber: "OLD1",
        expiry: "01/2020",
        quantity: 10,
      },
    ],
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, "RECEIPT_REFUSED");
  assert.match(res.body.error.message, /expired on 2020-01-31/);
});

test("IN-01: a two-digit year is refused rather than guessed", async () => {
  const res = await api("POST", "/inventory/receipts", store.accessToken, {
    location: "main_store",
    supplierId,
    invoiceNumber: "INV-7783",
    lines: [
      {
        itemId: item.amox.id,
        batchNumber: "A2",
        expiry: "03/27",
        quantity: 10,
      },
    ],
  });
  assert.equal(res.status, 400);
  assert.match(res.body.error.message, /four-digit year/);
});

/** Same batch number with another expiry is a typo or two batches; either way a box gets the wrong date. */
test("IN-01: a known batch number with a different expiry is refused", async () => {
  const res = await api("POST", "/inventory/receipts", store.accessToken, {
    location: "main_store",
    supplierId,
    invoiceNumber: "INV-7784",
    lines: [
      {
        itemId: item.amox.id,
        batchNumber: "A1",
        expiry: "04/2030",
        quantity: 10,
      },
    ],
  });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, "BATCH_EXPIRY_MISMATCH");
  assert.match(res.body.error.message, /2030-03-31/);
});

test("IN-01: more of a known batch adds to it, and a short-dated one warns", async () => {
  const body = ok(
    await api("POST", "/inventory/receipts", store.accessToken, {
      location: "main_store",
      supplierId,
      invoiceNumber: "INV-7785",
      lines: [
        {
          itemId: item.amox.id,
          batchNumber: "A1",
          expiry: "2030-03-31",
          quantity: 50,
        },
        {
          itemId: item.syringe.id,
          batchNumber: "S-SHORT",
          expiry: iso(30),
          quantity: 20,
        },
      ],
    }),
    201,
  ).data;
  assert.equal(
    body.movements.find((m) => m.batchNumber === "A1").balanceAfter,
    250,
  );
  assert.ok(body.warnings.some((w) => /S-SHORT expires in \d+ days/.test(w)));
});

test("section 6.5: the pharmacist receives into the pharmacy, never the main store", async () => {
  const refused = await api(
    "POST",
    "/inventory/receipts",
    pharmacist.accessToken,
    {
      location: "main_store",
      supplierId,
      invoiceNumber: "INV-9001",
      lines: [
        {
          itemId: item.amox.id,
          batchNumber: "PX",
          expiry: "01/2031",
          quantity: 10,
        },
      ],
    },
  );
  assert.equal(refused.status, 403);
  assert.equal(refused.body.error.code, "LOCATION_NOT_ALLOWED");

  const body = ok(
    await api("POST", "/inventory/receipts", pharmacist.accessToken, {
      location: "pharmacy",
      supplierId,
      invoiceNumber: "INV-9002",
      lines: [
        {
          itemId: item.amox.id,
          batchNumber: "P-SOON",
          expiry: iso(40),
          quantity: 10,
        },
      ],
    }),
    201,
  ).data;
  assert.equal(body.movements[0].location, "pharmacy");
});

test("(setup) a pharmacy batch that has since expired on the shelf", async () => {
  const { StockBatchModel } =
    await import("../../src/modules/inventory/inventory.model.js");
  const { HospitalModel } =
    await import("../../src/modules/hospital/hospital.model.js");
  const hospital = await HospitalModel.findOne({ code: "CGH" });
  await StockBatchModel.create({
    hospitalId: hospital._id,
    itemId: item.amox.id,
    location: "pharmacy",
    batchNumber: "P-OLD",
    expiryDate: iso(-3),
    quantityOnHand: 50,
  });
});

// ---- IN-02: issuing and transfers ----
let syringeBatchId;

test("IN-02: stock is issued to a department with both staff names", async () => {
  syringeBatchId = (await batchesOf(item.syringe.id)).find(
    (b) => b.batchNumber === "S1",
  ).id;
  const body = ok(
    await api("POST", "/inventory/issues", store.accessToken, {
      fromLocation: "main_store",
      destination: { type: "department", departmentId: deptId },
      receivedByName: "Sister Mary",
      lines: [
        { itemId: item.syringe.id, batchId: syringeBatchId, quantity: 100 },
      ],
    }),
    201,
  ).data;
  assert.match(body.reference, /^ISS-\d{6}$/);
  const m = body.movements[0];
  assert.equal(m.type, "issue");
  assert.equal(m.quantityChange, -100);
  assert.equal(m.balanceAfter, 900);
  assert.equal(m.departmentName, "General Medicine");
  assert.equal(m.receivedByName, "Sister Mary");
  assert.match(m.performedByName, /Kavya/);
});

test("IN-02: an issue without the receiver's name is refused", async () => {
  const res = await api("POST", "/inventory/issues", store.accessToken, {
    fromLocation: "main_store",
    destination: { type: "department", departmentId: deptId },
    receivedByName: "",
    lines: [{ batchId: syringeBatchId, quantity: 1 }],
  });
  assert.equal(res.status, 400);
});

test("IN-02 / section 7: issuing more than is on hand is blocked, and nothing moves", async () => {
  const res = await api("POST", "/inventory/issues", store.accessToken, {
    fromLocation: "main_store",
    destination: { type: "department", departmentId: deptId },
    receivedByName: "Sister Mary",
    lines: [{ batchId: syringeBatchId, quantity: 901 }],
  });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, "INSUFFICIENT_STOCK");
  assert.equal(
    (await batchesOf(item.syringe.id)).find((b) => b.id === syringeBatchId)
      .quantityOnHand,
    900,
  );
});

/** Race: two concurrent issues of 500 against 900; the conditional update lets exactly one through. */
test("IN-02: two simultaneous issues cannot take more than the batch holds", async () => {
  const issue = () =>
    api("POST", "/inventory/issues", store.accessToken, {
      fromLocation: "main_store",
      destination: { type: "department", departmentId: deptId },
      receivedByName: "Ward clerk",
      lines: [{ batchId: syringeBatchId, quantity: 500 }],
    });
  const results = await Promise.all([issue(), issue()]);
  const statuses = results.map((r) => r.status).sort();
  assert.deepEqual(statuses, [201, 409]);
  assert.equal(
    (await batchesOf(item.syringe.id)).find((b) => b.id === syringeBatchId)
      .quantityOnHand,
    400,
  );
});

test("IN-02: a transfer to the pharmacy moves stock between locations, never duplicates it", async () => {
  const a1 = (await batchesOf(item.amox.id)).find(
    (b) => b.batchNumber === "A1" && b.location === "main_store",
  );
  const body = ok(
    await api("POST", "/inventory/issues", store.accessToken, {
      fromLocation: "main_store",
      destination: { type: "pharmacy" },
      receivedByName: "Imran",
      lines: [{ itemId: item.amox.id, batchId: a1.id, quantity: 150 }],
    }),
    201,
  ).data;
  const out = body.movements.find((m) => m.type === "transfer_out");
  const into = body.movements.find((m) => m.type === "transfer_in");
  assert.equal(out.balanceAfter, 100);
  assert.equal(into.location, "pharmacy");
  assert.equal(into.balanceAfter, 150);
  assert.equal(
    into.expiryDate,
    "2030-03-31",
    "the batch keeps its expiry across the move",
  );

  // And the other medicines this prescription will need.
  for (const [key, number, qty] of [
    ["dolo", "D1", 50],
    ["pan", "P1", 5],
  ]) {
    const b = (await batchesOf(item[key].id)).find(
      (x) => x.batchNumber === number,
    );
    ok(
      await api("POST", "/inventory/issues", store.accessToken, {
        fromLocation: "main_store",
        destination: { type: "pharmacy" },
        receivedByName: "Imran",
        lines: [{ batchId: b.id, quantity: qty }],
      }),
      201,
    );
  }
});

test("section 7: an expired batch cannot be issued, regardless of role", async () => {
  const old = (await batchesOf(item.amox.id)).find(
    (b) => b.batchNumber === "P-OLD",
  );
  assert.equal(old.selectable, false);
  assert.equal(old.expiryStatus, "expired");
  const res = await api("POST", "/inventory/issues", store.accessToken, {
    fromLocation: "pharmacy",
    destination: { type: "department", departmentId: deptId },
    receivedByName: "Sister Mary",
    lines: [{ batchId: old.id, quantity: 1 }],
  });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, "BATCH_EXPIRED");
});

test("a transfer to the pharmacy from the pharmacy is refused", async () => {
  const soon = (await batchesOf(item.amox.id)).find(
    (b) => b.batchNumber === "P-SOON",
  );
  const res = await api("POST", "/inventory/issues", store.accessToken, {
    fromLocation: "pharmacy",
    destination: { type: "pharmacy" },
    receivedByName: "Imran",
    lines: [{ batchId: soon.id, quantity: 1 }],
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, "INVALID_TRANSFER");
});

// ---- Stock views and IN-03 ----
test("stock views count usable and expired separately", async () => {
  const rows = ok(
    await api("GET", "/inventory/items", pharmacist.accessToken),
  ).data;
  const amox = rows.find((r) => r.code === "AMOX500");
  assert.equal(amox.stock.byLocation.pharmacy.usable, 160);
  assert.equal(amox.stock.byLocation.pharmacy.expired, 50);
  assert.equal(amox.stock.totalUsable, 260);
});

test("IN-03: items at or below the reorder level, and expired stock on the shelf, are alerted", async () => {
  const body = ok(
    await api("GET", "/inventory/low-stock", store.accessToken),
  ).data;
  assert.ok(
    body.low.some((i) => i.code === "PAN40"),
    "Pan-40: 5 on hand, reorder level 10",
  );
  assert.equal(
    body.low.some((i) => i.code === "AMOX500"),
    false,
  );
  assert.ok(body.expired.some((b) => b.batchNumber === "P-OLD"));
  assert.ok(body.expiring.some((b) => b.batchNumber === "P-SOON"));
});

// ---- PH-01 / PH-02: the queue and the dispensing screen ----
let rxA;

test("PH-01: a prescription reaches the pharmacy queue with patient, doctor, date and urgency", async () => {
  rxA = ok(
    await api("POST", "/prescriptions", doctor.accessToken, {
      patientId: patientA,
      urgency: "urgent",
      lines: [
        {
          medicineId: med.amox,
          dose: "1 cap",
          frequency: "tds",
          durationDays: 5,
        },
        { medicineId: med.dolo, dose: "1 tab", frequency: "sos" },
        {
          medicineId: med.pan,
          dose: "1 tab",
          frequency: "od",
          durationDays: 5,
        },
      ],
    }),
    201,
  ).data.prescription;

  const rows = ok(
    await api("GET", "/pharmacy/queue", pharmacist.accessToken),
  ).data;
  const row = rows.find((r) => r.prescriptionNumber === rxA.prescriptionNumber);
  assert.ok(row);
  assert.equal(row.patient.fullName, "Anita Case");
  assert.match(row.doctor.fullName, /Rajesh/);
  assert.equal(row.urgency, "urgent");
  assert.ok(row.createdAt);
  assert.equal(row.allergiesChangedSinceWritten, false);
});

test("section 6.3: the doctor does not see the dispensing queue or dispense", async () => {
  assert.equal(
    (await api("GET", "/pharmacy/queue", doctor.accessToken)).status,
    403,
  );
  assert.equal(
    (
      await api(
        "GET",
        `/pharmacy/prescriptions/${rxA.id}/dispense-context`,
        doctor.accessToken,
      )
    ).status,
    403,
  );
});

let ctxA;

test("PH-02/PH-04: the dispensing screen shows stock, expiry and a first-expiry-first plan", async () => {
  ctxA = ok(
    await api(
      "GET",
      `/pharmacy/prescriptions/${rxA.id}/dispense-context`,
      pharmacist.accessToken,
    ),
  ).data;
  const amox = ctxA.lines.find((l) => l.medicineName === "Amoxil");

  assert.equal(amox.remaining, 15);
  assert.equal(amox.stock.status, "in_stock");
  assert.deepEqual(
    amox.suggested.allocations.map((a) => [a.batchNumber, a.quantity]),
    [
      ["P-SOON", 10],
      ["A1", 5],
    ],
    "the soonest-expiring usable batch first, never the expired one",
  );

  const old = amox.batches.find((b) => b.batchNumber === "P-OLD");
  assert.equal(old.selectable, false);
  assert.equal(old.expiryStatus, "expired");

  const pan = ctxA.lines.find((l) => l.medicineName === "Pan-40");
  assert.equal(
    pan.stock.status,
    "low_stock",
    "5 in the pharmacy is exactly the course, and at the reorder level",
  );

  assert.equal(typeof ctxA.allergyFingerprint, "string");
  assert.equal(ctxA.patient.allergiesRecorded, true);
});

// ---- PH-03 / PH-04 / PH-05: dispensing ----
const amoxLine = () => ctxA.lines.find((l) => l.medicineName === "Amoxil");
const batch = (line, number) =>
  line.batches.find((b) => b.batchNumber === number);

test("PH-03: dispensing without acknowledging the allergies is refused", async () => {
  const res = await api(
    "POST",
    `/pharmacy/prescriptions/${rxA.id}/dispense`,
    pharmacist.accessToken,
    {
      allergiesAcknowledged: false,
      allergyFingerprint: ctxA.allergyFingerprint,
      lines: [
        {
          lineId: amoxLine().id,
          allocations: [
            { batchId: batch(amoxLine(), "P-SOON").id, quantity: 10 },
          ],
        },
      ],
    },
  );
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, "ALLERGY_NOT_ACKNOWLEDGED");
});

test("PH-03: an acknowledgement of an allergy list that is not the current one is refused", async () => {
  const res = await api(
    "POST",
    `/pharmacy/prescriptions/${rxA.id}/dispense`,
    pharmacist.accessToken,
    {
      allergiesAcknowledged: true,
      allergyFingerprint: "0000000000000000",
      lines: [
        {
          lineId: amoxLine().id,
          allocations: [
            { batchId: batch(amoxLine(), "P-SOON").id, quantity: 10 },
          ],
        },
      ],
    },
  );
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, "ALLERGIES_CHANGED");
});

test("PH-04 / section 7: an expired batch cannot be dispensed", async () => {
  const res = await api(
    "POST",
    `/pharmacy/prescriptions/${rxA.id}/dispense`,
    pharmacist.accessToken,
    {
      allergiesAcknowledged: true,
      allergyFingerprint: ctxA.allergyFingerprint,
      lines: [
        {
          lineId: amoxLine().id,
          allocations: [
            { batchId: batch(amoxLine(), "P-OLD").id, quantity: 10 },
          ],
        },
      ],
    },
  );
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, "BATCH_EXPIRED");
  assert.equal(
    (await batchesOf(item.amox.id)).find((b) => b.batchNumber === "P-OLD")
      .quantityOnHand,
    50,
  );
});

test("section 6.5: the pharmacist cannot hand over more than the prescribed course", async () => {
  const res = await api(
    "POST",
    `/pharmacy/prescriptions/${rxA.id}/dispense`,
    pharmacist.accessToken,
    {
      allergiesAcknowledged: true,
      allergyFingerprint: ctxA.allergyFingerprint,
      lines: [
        {
          lineId: amoxLine().id,
          allocations: [{ batchId: batch(amoxLine(), "A1").id, quantity: 16 }],
        },
      ],
    },
  );
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, "OVER_DISPENSE");
});

let firstDispense;

test("PH-04/05/06: a partial dispense records batch and expiry, deducts stock and carries its charge", async () => {
  const body = ok(
    await api(
      "POST",
      `/pharmacy/prescriptions/${rxA.id}/dispense`,
      pharmacist.accessToken,
      {
        allergiesAcknowledged: true,
        allergyFingerprint: ctxA.allergyFingerprint,
        note: "Patient confirmed no known allergies",
        lines: [
          {
            lineId: amoxLine().id,
            allocations: [
              { batchId: batch(amoxLine(), "P-SOON").id, quantity: 10 },
            ],
          },
        ],
      },
    ),
    201,
  ).data;
  firstDispense = body.dispensing;

  assert.match(firstDispense.dispenseNumber, /^DSP-\d{6}$/);
  assert.equal(firstDispense.lines[0].quantity, 10);
  assert.equal(firstDispense.lines[0].batches[0].batchNumber, "P-SOON");
  assert.equal(firstDispense.lines[0].batches[0].expiryDate, iso(40));
  assert.equal(firstDispense.lines[0].amount, 120, "PH-06: 10 × 12");
  assert.equal(firstDispense.billed, false);
  assert.equal(firstDispense.allergyAcknowledgement.allergiesRecorded, true);

  // Section 7 prescription states.
  assert.equal(body.prescription.status, "partially_dispensed");
  const line = body.prescription.lines.find((l) => l.medicineName === "Amoxil");
  assert.equal(line.status, "partially_dispensed");
  assert.equal(line.dispensedQuantity, 10);

  // PH-05: stock deducted by the dispense itself.
  assert.equal(
    (await batchesOf(item.amox.id)).find((b) => b.batchNumber === "P-SOON")
      .quantityOnHand,
    0,
  );
});

test("the rest of the course, and the other lines, complete the prescription", async () => {
  const ctx = ok(
    await api(
      "GET",
      `/pharmacy/prescriptions/${rxA.id}/dispense-context`,
      pharmacist.accessToken,
    ),
  ).data;
  const find = (name) => ctx.lines.find((l) => l.medicineName === name);
  const amox = find("Amoxil");
  const dolo = find("Dolo 650");
  const pan = find("Pan-40");
  assert.equal(amox.remaining, 5);
  assert.equal(dolo.remaining, null, "an as-needed line has no set course");

  const body = ok(
    await api(
      "POST",
      `/pharmacy/prescriptions/${rxA.id}/dispense`,
      pharmacist.accessToken,
      {
        allergiesAcknowledged: true,
        allergyFingerprint: ctx.allergyFingerprint,
        lines: [
          {
            lineId: amox.id,
            allocations: [{ batchId: batch(amox, "A1").id, quantity: 5 }],
          },
          {
            lineId: dolo.id,
            allocations: [{ batchId: batch(dolo, "D1").id, quantity: 10 }],
          },
          {
            lineId: pan.id,
            allocations: [{ batchId: batch(pan, "P1").id, quantity: 5 }],
          },
        ],
      },
    ),
    201,
  ).data;

  assert.equal(body.prescription.status, "dispensed");
  assert.ok(body.prescription.dispensedAt);
  const panLine = body.dispensing.lines.find(
    (l) => l.medicineName === "Pan-40",
  );
  assert.equal(
    panLine.unpriced,
    true,
    "an item with no price is flagged for billing, not charged as free",
  );

  const queue = ok(
    await api("GET", "/pharmacy/queue", pharmacist.accessToken),
  ).data;
  assert.equal(
    queue.some((r) => r.prescriptionNumber === rxA.prescriptionNumber),
    false,
  );
});

test("a dispensed prescription cannot be dispensed again", async () => {
  const ctx = ok(
    await api(
      "GET",
      `/pharmacy/prescriptions/${rxA.id}/dispense-context`,
      pharmacist.accessToken,
    ),
  ).data;
  assert.equal(ctx.dispensable, false);
  const amox = ctx.lines.find((l) => l.medicineName === "Amoxil");
  const res = await api(
    "POST",
    `/pharmacy/prescriptions/${rxA.id}/dispense`,
    pharmacist.accessToken,
    {
      allergiesAcknowledged: true,
      allergyFingerprint: ctx.allergyFingerprint,
      lines: [
        {
          lineId: amox.id,
          allocations: [{ batchId: batch(amox, "A1").id, quantity: 1 }],
        },
      ],
    },
  );
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, "NOT_DISPENSABLE");
});

// ---- PH-03: the allergy recorded after prescribing ----

/**
 * Allergy added while the dispense screen is open: stale acknowledgement refused, then the
 * unreviewed conflict refused too (only the prescriber can resolve it).
 */
test("PH-03: an allergy recorded while the screen is open, and after prescribing, stops the dispense", async () => {
  const rx = ok(
    await api("POST", "/prescriptions", doctor.accessToken, {
      patientId: patientB,
      lines: [
        {
          medicineId: med.amox,
          dose: "1 cap",
          frequency: "tds",
          durationDays: 5,
        },
      ],
    }),
    201,
  ).data.prescription;

  const stale = ok(
    await api(
      "GET",
      `/pharmacy/prescriptions/${rx.id}/dispense-context`,
      pharmacist.accessToken,
    ),
  ).data;
  assert.equal(stale.conflicts.blocked.length, 0);

  ok(
    await api("PUT", `/patients/${patientB}/allergies`, doctor.accessToken, {
      allergies: [
        {
          substance: "Penicillin",
          severity: "anaphylaxis",
          reaction: "Throat swelling",
          category: "drug",
        },
      ],
    }),
  );

  const line = stale.lines[0];
  const payload = (fingerprint) => ({
    allergiesAcknowledged: true,
    allergyFingerprint: fingerprint,
    lines: [
      {
        lineId: line.id,
        allocations: [{ batchId: batch(line, "A1").id, quantity: 15 }],
      },
    ],
  });

  const first = await api(
    "POST",
    `/pharmacy/prescriptions/${rx.id}/dispense`,
    pharmacist.accessToken,
    payload(stale.allergyFingerprint),
  );
  assert.equal(first.status, 409);
  assert.equal(first.body.error.code, "ALLERGIES_CHANGED");

  const fresh = ok(
    await api(
      "GET",
      `/pharmacy/prescriptions/${rx.id}/dispense-context`,
      pharmacist.accessToken,
    ),
  ).data;
  assert.equal(fresh.allergiesChangedSinceWritten, true);
  assert.equal(fresh.conflicts.blocked.length, 1);
  assert.equal(
    fresh.conflicts.blocked[0].substance.toLowerCase(),
    "penicillin",
  );

  const row = ok(
    await api("GET", "/pharmacy/queue", pharmacist.accessToken),
  ).data.find((r) => r.id === rx.id);
  assert.equal(
    row.allergiesChangedSinceWritten,
    true,
    "flagged in the queue before the prescription is even opened",
  );

  const second = await api(
    "POST",
    `/pharmacy/prescriptions/${rx.id}/dispense`,
    pharmacist.accessToken,
    payload(fresh.allergyFingerprint),
  );
  assert.equal(second.status, 409);
  assert.equal(second.body.error.code, "ALLERGY_CONFLICT");
  assert.match(
    second.body.error.message,
    /must review it before it is dispensed/,
  );
});

test("PH-03: a prescriber's recorded override is shown, acknowledged and kept with the dispense", async () => {
  const consultation = ok(
    await api("POST", "/consultations", doctor.accessToken, {
      patientId: patientC,
      type: "opd",
    }),
    201,
  ).data;
  ok(
    await api(
      "PATCH",
      `/consultations/${consultation.id}`,
      doctor.accessToken,
      {
        chiefComplaint: "Recurrent sore throat",
        diagnoses: [
          {
            description: "Recurrent streptococcal tonsillitis",
            type: "provisional",
            isPrimary: true,
          },
        ],
      },
    ),
  );
  const rx = ok(
    await api("POST", "/prescriptions", doctor.accessToken, {
      patientId: patientC,
      consultationId: consultation.id,
      lines: [
        {
          medicineId: med.amox,
          dose: "1 cap",
          frequency: "tds",
          durationDays: 5,
          overrideReason:
            "Negative oral challenge to amoxicillin under observation in 2025",
        },
      ],
    }),
    201,
  ).data.prescription;

  const res = await api(
    "GET",
    `/pharmacy/prescriptions/${rx.id}/dispense-context`,
    pharmacist.accessToken,
  );
  const ctx = ok(res).data;
  assert.equal(ctx.conflicts.blocked.length, 0);
  assert.equal(ctx.conflicts.acknowledged.length, 1);
  assert.match(ctx.conflicts.acknowledged[0].overrideReason, /oral challenge/);

  // MR-04: the pharmacist's screen carries no diagnosis.
  assert.equal(JSON.stringify(res.body).includes("tonsillitis"), false);

  const line = ctx.lines[0];
  const body = ok(
    await api(
      "POST",
      `/pharmacy/prescriptions/${rx.id}/dispense`,
      pharmacist.accessToken,
      {
        allergiesAcknowledged: true,
        allergyFingerprint: ctx.allergyFingerprint,
        lines: [
          {
            lineId: line.id,
            allocations: [{ batchId: batch(line, "A1").id, quantity: 15 }],
          },
        ],
      },
    ),
    201,
  ).data;
  const ack = body.dispensing.allergyAcknowledgement;
  assert.equal(ack.allergies[0].substance, "Penicillin");
  assert.match(ack.overridesShown[0].overrideReason, /oral challenge/);
});

// ---- IN-04: the ledger ----
test("IN-04: every batch's quantity equals the sum of its movements", async () => {
  const { StockBatchModel, StockMovementModel } =
    await import("../../src/modules/inventory/inventory.model.js");
  const batches = await StockBatchModel.find({ batchNumber: { $ne: "P-OLD" } });
  for (const b of batches) {
    const moves = await StockMovementModel.find({ batchId: b._id });
    const sum = moves.reduce((n, m) => n + m.quantityChange, 0);
    assert.equal(sum, b.quantityOnHand, `${b.batchNumber} @ ${b.location}`);
  }
});

test("IN-04: the ledger cannot be edited or deleted", async () => {
  const { StockMovementModel } =
    await import("../../src/modules/inventory/inventory.model.js");
  const one = await StockMovementModel.findOne({});
  await assert.rejects(
    () => StockMovementModel.updateOne({ _id: one._id }, { quantityChange: 1 }),
    /append-only/,
  );
  await assert.rejects(
    () => StockMovementModel.deleteOne({ _id: one._id }),
    /append-only/,
  );
  one.quantityChange = 999;
  await assert.rejects(() => one.save(), /append-only/);
});

test("a dispensing record is final — except for billing collecting it", async () => {
  const { DispensingModel } =
    await import("../../src/modules/pharmacy/pharmacy.model.js");
  const doc = await DispensingModel.findById(firstDispense.id);
  doc.lines[0].quantity = 1;
  doc.markModified("lines");
  await assert.rejects(() => doc.save(), /final/);

  const fresh = await DispensingModel.findById(firstDispense.id);
  fresh.billed = true;
  await fresh.save();
});

test("IN-04: store staff trace dispensed stock to a prescription number, never to a patient", async () => {
  const res = await api(
    "GET",
    "/inventory/movements?type=dispense&limit=100",
    store.accessToken,
  );
  const rows = ok(res).data;
  assert.ok(rows.length >= 4);
  assert.ok(rows.every((r) => r.prescriptionNumber));
  const raw = JSON.stringify(res.body);
  assert.equal(raw.includes("patientId"), false);
  assert.equal(raw.includes("Anita"), false);

  assert.equal(
    (await api("GET", "/pharmacy/queue", store.accessToken)).status,
    403,
  );
});

// ---- Disposal, dashboard, audit ----
test("expired stock leaves the count only through a recorded disposal with a reason", async () => {
  const old = (await batchesOf(item.amox.id)).find(
    (b) => b.batchNumber === "P-OLD",
  );
  const noReason = await api(
    "POST",
    "/inventory/disposals",
    pharmacist.accessToken,
    { batchId: old.id, quantity: 50, reason: "" },
  );
  assert.equal(noReason.status, 400);

  const body = ok(
    await api("POST", "/inventory/disposals", pharmacist.accessToken, {
      batchId: old.id,
      quantity: 50,
      reason: "Expired on the shelf, sent for destruction",
    }),
    201,
  ).data;
  assert.equal(body.movement.type, "disposal");
  assert.equal(body.movement.balanceAfter, 0);
});

test("the dashboard shows the pharmacy queue and stock alerts to those who hold them", async () => {
  const ph = ok(await api("GET", "/dashboard/summary", pharmacist.accessToken))
    .data.tiles;
  assert.equal(typeof ph.pharmacy.pendingPrescriptions, "number");
  assert.equal(typeof ph.inventory.lowStock, "number");

  const inv = ok(await api("GET", "/dashboard/summary", store.accessToken)).data
    .tiles;
  assert.ok(inv.inventory.lowStock >= 1);
  assert.equal(inv.pharmacy, undefined);

  const rec = ok(await api("GET", "/dashboard/summary", reception.accessToken))
    .data.tiles;
  assert.equal(rec.inventory, undefined);
});

test("every pharmacy and inventory event is in the audit trail", async () => {
  const wanted = [
    "inventory.item.create",
    "inventory.price.change",
    "inventory.supplier.create",
    "inventory.receipt",
    "inventory.issue",
    "inventory.transfer",
    "inventory.disposal",
    "pharmacy.dispense",
    "pharmacy.allergy.acknowledged",
  ];
  await eventually(async () => {
    const body = ok(await api("GET", "/audit?limit=200", admin.accessToken));
    const actions = new Set(body.data.map((e) => e.action));
    return wanted.every((a) => actions.has(a));
  });
});
