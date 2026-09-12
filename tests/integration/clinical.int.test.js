import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { startHarness, ok, eventually } from "./harness.js";

/**
 * Phase 3 gate — Flow 1 steps 5 to 9, and the rules that make the record
 * trustworthy:
 *
 *   OP-06  a saved consultation is immutable; corrections are new notes
 *   MR-05  no role can delete or overwrite a past entry
 *   MR-02/03/04  each role receives a different record, not a filtered one
 *   The interception: allergy checked when the DOCTOR prescribes
 */

let h;
let admin;
let doctor;
let nurse;
let pharmacist;
let reception;
let patientId;
let deptId;
let amoxicillinId;
let paracetamolId;
let pantoprazoleId;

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

  const dept = ok(
    await h.api("POST", "/api/v1/departments", {
      token: admin.accessToken,
      body: { name: "General Medicine", code: "MED" },
    }),
    201,
  );
  deptId = dept.data.id;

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

  // A patient with a recorded penicillin anaphylaxis.
  const patient = ok(
    await h.api("POST", "/api/v1/patients", {
      token: reception.accessToken,
      body: {
        firstName: "Sanjay",
        lastName: "Kumar",
        gender: "male",
        dateOfBirth: "1985-06-15",
        mobile: "9876543210",
      },
    }),
    201,
  );
  patientId = patient.data.id;

  ok(
    await h.api("PUT", `/api/v1/patients/${patientId}/allergies`, {
      token: doctor.accessToken,
      body: {
        allergies: [
          {
            substance: "Penicillin",
            severity: "anaphylaxis",
            reaction: "Throat swelling, ICU admission 2019",
            category: "drug",
          },
        ],
      },
    }),
  );

  // The formulary.
  const mk = async (body) =>
    ok(
      await h.api("POST", "/api/v1/prescriptions/medicines", {
        token: admin.accessToken,
        body,
      }),
      201,
    ).data.id;

  amoxicillinId = await mk({
    name: "Amoxil",
    genericName: "Amoxicillin",
    ingredients: ["amoxicillin"],
    form: "capsule",
    strength: "500mg",
    schedule: "H",
  });
  paracetamolId = await mk({
    name: "Dolo 650",
    genericName: "Paracetamol",
    ingredients: ["paracetamol"],
    form: "tablet",
    strength: "650mg",
  });
  pantoprazoleId = await mk({
    name: "Pan-40",
    genericName: "Pantoprazole",
    ingredients: ["pantoprazole"],
    form: "tablet",
    strength: "40mg",
  });
});

after(async () => {
  await h?.stop();
});

// ---------------------------------------------------------------------------
// OP-01 — the history in front of the doctor before they start
// ---------------------------------------------------------------------------

test("OP-01: the clinical context loads without a separate lookup", async () => {
  const body = ok(
    await h.api("GET", `/api/v1/consultations/context/${patientId}`, {
      token: doctor.accessToken,
    }),
  );
  assert.equal(body.data.allergiesRecorded, true);
  assert.equal(body.data.allergies[0].substance, "Penicillin");
  assert.equal(body.data.allergies[0].severity, "anaphylaxis");
  assert.ok(Array.isArray(body.data.recentConsultations));
  assert.ok(Array.isArray(body.data.diagnosisHistory));
});

// ---------------------------------------------------------------------------
// Flow 1 steps 5-6 — the consultation
// ---------------------------------------------------------------------------

let consultationId;

test("FLOW 1 step 5: opening a consultation starts a draft", async () => {
  const body = ok(
    await h.api("POST", "/api/v1/consultations", {
      token: doctor.accessToken,
      body: { patientId, type: "opd" },
    }),
    201,
  );
  consultationId = body.data.id;
  assert.match(body.data.consultationNumber, /^C\d{6}$/);
  assert.equal(body.data.isSigned, false);
  // The banner travels with it, so the allergy is on screen from the start.
  assert.equal(body.data.patient.allergies[0].substance, "Penicillin");
});

test("OP-02/OP-03: symptoms, examination, vitals and a diagnosis are recorded", async () => {
  const body = ok(
    await h.api("PATCH", `/api/v1/consultations/${consultationId}`, {
      token: doctor.accessToken,
      body: {
        chiefComplaint: "Fever and sore throat for three days",
        historyOfPresentIllness: "Gradual onset, no cough, no travel history",
        examination: "Temp 38.9, pharynx inflamed, no neck stiffness",
        vitals: { temperatureC: 38.9, pulse: 96, systolic: 122, diastolic: 78, spo2: 98 },
        diagnoses: [
          { description: "Acute pharyngitis", code: "J02.9", type: "provisional", isPrimary: true },
        ],
        treatmentPlan: "Symptomatic treatment, antibiotics if no improvement",
      },
    }),
  );
  assert.equal(body.data.chiefComplaint, "Fever and sore throat for three days");
  assert.equal(body.data.diagnoses[0].code, "J02.9");
  assert.equal(body.data.vitals.temperatureC, 38.9);
  assert.equal(body.data.isSigned, false);
});

test("a physiologically impossible vital is refused", async () => {
  // 410 degrees is a typo. 41 is alarming and must remain recordable.
  const res = await h.api("PATCH", `/api/v1/consultations/${consultationId}`, {
    token: doctor.accessToken,
    body: { vitals: { temperatureC: 410 } },
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, "VALIDATION_ERROR");
});

test("section 6.2: a doctor cannot edit another doctor's consultation", async () => {
  const other = await provision({
    employeeId: "DOC002",
    firstName: "Priya",
    email: "priya@cgh.test",
    role: "doctor",
    departmentId: deptId,
  });
  const res = await h.api("PATCH", `/api/v1/consultations/${consultationId}`, {
    token: other.accessToken,
    body: { chiefComplaint: "Rewritten by someone else" },
  });
  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, "NOT_YOUR_CONSULTATION");
});

// ---------------------------------------------------------------------------
// THE INTERCEPTION — the headline of this phase
// ---------------------------------------------------------------------------

test("THE CASE: prescribing amoxicillin to a penicillin-allergic patient is refused", async () => {
  // The check the prescribing screen runs live, before anything is written.
  const check = ok(
    await h.api("POST", "/api/v1/prescriptions/check", {
      token: doctor.accessToken,
      body: { patientId, lines: [{ id: "1", medicineId: amoxicillinId }] },
    }),
  );

  assert.equal(check.data.highestTier, "critical");
  assert.equal(check.data.blocked, true);
  assert.equal(check.data.requiresOverrideReason, true);
  const alert = check.data.lines[0].alerts[0];
  assert.match(alert.title, /Anaphylaxis risk/);
  assert.match(alert.message, /penicillins/);
  assert.ok(alert.details.some((d) => d.includes("Throat swelling")));

  // And the server REFUSES to write it without a reason. Not a warning the
  // client may skip — no prescription exists at the end of this.
  const res = await h.api("POST", "/api/v1/prescriptions", {
    token: doctor.accessToken,
    body: {
      patientId,
      consultationId,
      lines: [{ medicineId: amoxicillinId, dose: "1 cap", frequency: "TDS", durationDays: 5 }],
    },
  });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, "OVERRIDE_REASON_REQUIRED");
  assert.equal(res.body.error.details.lines[0].medicine, "Amoxil");
});

test("a token override reason is not accepted", async () => {
  // "ok" is not a clinical justification. The pause is the point.
  const res = await h.api("POST", "/api/v1/prescriptions", {
    token: doctor.accessToken,
    body: {
      patientId,
      lines: [
        {
          medicineId: amoxicillinId,
          dose: "1 cap",
          frequency: "TDS",
          durationDays: 5,
          overrideReason: "ok",
        },
      ],
    },
  });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, "OVERRIDE_REASON_REQUIRED");
});

test("a real override reason is accepted, and recorded against the line", async () => {
  const body = ok(
    await h.api("POST", "/api/v1/prescriptions", {
      token: doctor.accessToken,
      body: {
        patientId,
        lines: [
          {
            medicineId: amoxicillinId,
            dose: "1 cap",
            frequency: "TDS",
            durationDays: 5,
            overrideReason:
              "Allergy testing 2023 was negative; consultant approved a supervised challenge",
          },
        ],
      },
    }),
    201,
  );

  const line = body.data.prescription.lines[0];
  assert.match(line.overrideReason, /Allergy testing/);
  assert.equal(line.overriddenByName, "Rajesh Test");
  // The alert is frozen on the line as evidence of what was overridden.
  assert.equal(line.safetyAlerts.length, 1);
  assert.equal(line.safetyAlerts[0].tier, "critical");
});

test("an override gets its own audit action, findable without reading every prescription", async () => {
  const entries = await eventually(async () => {
    const audit = ok(
      await h.api("GET", "/api/v1/audit?action=prescription.allergy.override&limit=10", {
        token: admin.accessToken,
      }),
    );
    return audit.data.length ? audit.data : null;
  });
  assert.match(entries[0].description, /despite a serious allergy alert/);
  assert.match(entries[0].reason, /Allergy testing/);
  assert.equal(entries[0].user.name, "Rajesh Test");
});

test("a safe medicine needs no reason and raises nothing", async () => {
  const check = ok(
    await h.api("POST", "/api/v1/prescriptions/check", {
      token: doctor.accessToken,
      body: { patientId, lines: [{ id: "1", medicineId: pantoprazoleId }] },
    }),
  );
  assert.equal(check.data.highestTier, "normal");
  assert.equal(check.data.blocked, false);
  assert.deepEqual(check.data.lines[0].alerts, []);
});

test("duplicate therapy across two prescriptions is caught", async () => {
  ok(
    await h.api("POST", "/api/v1/prescriptions", {
      token: doctor.accessToken,
      body: {
        patientId,
        lines: [
          { medicineId: paracetamolId, dose: "1 tab", frequency: "1-0-1", durationDays: 5 },
        ],
      },
    }),
    201,
  );

  const check = ok(
    await h.api("POST", "/api/v1/prescriptions/check", {
      token: doctor.accessToken,
      body: { patientId, lines: [{ id: "1", medicineId: paracetamolId }] },
    }),
  );
  const dup = check.data.lines[0].alerts.find((a) => a.type === "duplicate-therapy");
  assert.ok(dup, "the patient is already on this and it was not flagged");
  assert.equal(dup.tier, "urgent");
  assert.equal(check.data.blocked, false, "a duplicate warns, it does not block");
});

test("the quantity to dispense is computed from the frequency and duration", async () => {
  const body = ok(
    await h.api("POST", "/api/v1/prescriptions", {
      token: doctor.accessToken,
      body: {
        patientId,
        lines: [
          { medicineId: pantoprazoleId, dose: "1 tab", frequency: "1-0-1", durationDays: 7 },
        ],
      },
    }),
    201,
  );
  // Twice a day for seven days.
  assert.equal(body.data.prescription.lines[0].quantity, 14);
});

test("prescribing for a patient nobody has asked raises the gap alert", async () => {
  const fresh = ok(
    await h.api("POST", "/api/v1/patients", {
      token: reception.accessToken,
      body: {
        firstName: "Never",
        lastName: "Asked",
        gender: "female",
        approximateAgeYears: 40,
        mobile: "9811111111",
      },
    }),
    201,
  );

  const check = ok(
    await h.api("POST", "/api/v1/prescriptions/check", {
      token: doctor.accessToken,
      body: { patientId: fresh.data.id, lines: [{ id: "1", medicineId: amoxicillinId }] },
    }),
  );
  assert.ok(check.data.allergyStatusAlert, "no gap alert for an unrecorded patient");
  assert.equal(check.data.allergyStatusAlert.tier, "urgent");
  assert.match(check.data.allergyStatusAlert.message, /not the same as them having none/);
  // The drug itself is clean — the gap is about the absence of information.
  assert.deepEqual(check.data.lines[0].alerts, []);
});

test("a prescription cannot be attached to a different patient's consultation", async () => {
  const other = ok(
    await h.api("POST", "/api/v1/patients", {
      token: reception.accessToken,
      body: {
        firstName: "Wrong",
        lastName: "Patient",
        gender: "male",
        approximateAgeYears: 50,
        mobile: "9822222222",
      },
    }),
    201,
  );
  const res = await h.api("POST", "/api/v1/prescriptions", {
    token: doctor.accessToken,
    body: {
      patientId: other.data.id,
      consultationId,
      lines: [{ medicineId: pantoprazoleId, dose: "1 tab", frequency: "OD", durationDays: 5 }],
    },
  });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, "PATIENT_MISMATCH");
});

// ---------------------------------------------------------------------------
// OP-06 / MR-05 — immutability
// ---------------------------------------------------------------------------

test("OP-06: signing locks the consultation", async () => {
  const body = ok(
    await h.api("POST", `/api/v1/consultations/${consultationId}/sign`, {
      token: doctor.accessToken,
    }),
  );
  assert.equal(body.data.isSigned, true);
  assert.ok(body.data.signedAt);
  assert.equal(body.data.signedByName, "Rajesh Test");
});

test("OP-06: a signed consultation cannot be edited", async () => {
  const res = await h.api("PATCH", `/api/v1/consultations/${consultationId}`, {
    token: doctor.accessToken,
    body: { chiefComplaint: "Rewritten after the fact" },
  });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, "CONSULTATION_SIGNED");

  // And the original text is genuinely untouched.
  const after = ok(
    await h.api("GET", `/api/v1/consultations/${consultationId}`, {
      token: doctor.accessToken,
    }),
  );
  assert.equal(after.data.chiefComplaint, "Fever and sore throat for three days");
});

test("OP-06: a correction is recorded as a new note beside the original", async () => {
  const body = ok(
    await h.api("POST", `/api/v1/consultations/${consultationId}/addendum`, {
      token: doctor.accessToken,
      body: {
        text: "Throat swab sent after the consultation; result to follow.",
        reason: "additional_finding",
      },
    }),
  );
  assert.equal(body.data.addenda.length, 1);
  assert.equal(body.data.addenda[0].authorName, "Rajesh Test");
  assert.equal(body.data.addenda[0].reason, "additional_finding");
  // The original is still exactly as it was signed.
  assert.equal(body.data.chiefComplaint, "Fever and sore throat for three days");
});

test("an addendum must actually say something", async () => {
  const res = await h.api("POST", `/api/v1/consultations/${consultationId}/addendum`, {
    token: doctor.accessToken,
    body: { text: "typo" },
  });
  assert.equal(res.status, 400);
});

test("a colleague can add an addendum — errors are spotted by other people", async () => {
  const other = ok(
    await login("priya@cgh.test", "PriyaPassword123", "doc002-device-01"),
  );
  const body = ok(
    await h.api("POST", `/api/v1/consultations/${consultationId}/addendum`, {
      token: other.data.accessToken,
      body: {
        text: "Reviewed on the ward round; agree with the plan as recorded.",
        reason: "clarification",
      },
    }),
  );
  assert.equal(body.data.addenda.length, 2);
  assert.equal(body.data.addenda[1].authorName, "Priya Test");
});

test("MR-05: the model itself refuses to delete or rewrite clinical history", async () => {
  const { ConsultationModel } = await import(
    "../../src/modules/consultation/consultation.model.js"
  );
  const { PrescriptionModel } = await import(
    "../../src/modules/prescription/prescription.model.js"
  );

  await assert.rejects(
    () => ConsultationModel.deleteOne({ _id: consultationId }),
    /append-only/,
  );
  await assert.rejects(
    () =>
      ConsultationModel.findOneAndUpdate(
        { _id: consultationId },
        { chiefComplaint: "tampered" },
      ),
    /signed and cannot be changed/,
  );
  await assert.rejects(() => PrescriptionModel.deleteOne({}), /append-only/);
});

test("a consultation with nothing in it cannot be signed", async () => {
  const empty = ok(
    await h.api("POST", "/api/v1/consultations", {
      token: doctor.accessToken,
      body: { patientId, type: "follow_up" },
    }),
    201,
  );
  const res = await h.api("POST", `/api/v1/consultations/${empty.data.id}/sign`, {
    token: doctor.accessToken,
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, "CONSULTATION_EMPTY");
});

test("a doctor can see their own unfinished notes", async () => {
  const body = ok(
    await h.api("GET", "/api/v1/consultations/my-drafts", { token: doctor.accessToken }),
  );
  assert.ok(body.data.length >= 1);
  assert.ok(body.data.every((d) => d.patientId));
});

// ---------------------------------------------------------------------------
// MR-02 / MR-03 / MR-04 — each role receives a DIFFERENT record
// ---------------------------------------------------------------------------

test("MR-01: the doctor's record holds everything", async () => {
  const body = ok(
    await h.api("GET", `/api/v1/records/${patientId}`, { token: doctor.accessToken }),
  );
  assert.equal(body.data.scope, "full");
  assert.ok(body.data.consultations.length >= 1);
  assert.ok(body.data.prescriptions.length >= 1);
  assert.ok(body.data.consultations[0].examination, "the examination narrative is present");
  assert.ok(body.data.diagnosisHistory.length >= 1);
});

test("MR-02: the nurse sees care-relevant content, not the examination narrative", async () => {
  const body = ok(
    await h.api("GET", `/api/v1/records/${patientId}`, { token: nurse.accessToken }),
  );
  assert.equal(body.data.scope, "nursing");

  const c = body.data.consultations[0];
  // NU-04: the doctor's instructions are what a nurse needs.
  assert.ok(c.treatmentPlan !== undefined, "the plan is the instruction they act on");
  assert.ok(c.diagnoses.length >= 1);
  // Not withheld in the UI — absent from the payload.
  assert.equal(c.examination, undefined);
  assert.equal(c.historyOfPresentIllness, undefined);

  // Medication is care-relevant and present.
  assert.ok(body.data.prescriptions.length >= 1);
  assert.ok(body.data.allergies.length >= 1);
});

test("MR-04: the pharmacist sees allergies and prescriptions, NOT diagnoses", async () => {
  const body = ok(
    await h.api("GET", `/api/v1/records/${patientId}`, { token: pharmacist.accessToken }),
  );
  assert.equal(body.data.scope, "pharmacy");

  assert.ok(body.data.prescriptions.length >= 1, "prescriptions are what they dispense");
  assert.equal(body.data.allergies[0].substance, "Penicillin");
  // Section 6.5: pharmacy CANNOT see diagnosis detail.
  assert.deepEqual(body.data.consultations, []);
  assert.deepEqual(body.data.diagnosisHistory, []);
});

test("the pharmacist sees the alert the prescriber overrode, and their reason", async () => {
  const body = ok(
    await h.api("GET", `/api/v1/records/${patientId}`, { token: pharmacist.accessToken }),
  );
  const overridden = body.data.prescriptions
    .flatMap((p) => p.lines)
    .find((l) => l.overrideReason);

  assert.ok(overridden, "the override did not reach the pharmacy");
  assert.equal(overridden.medicineName, "Amoxil");
  assert.match(overridden.overrideReason, /Allergy testing/);
  // The reason is meaningless without the alert beside it.
  assert.equal(overridden.safetyAlerts[0].tier, "critical");
});

test("reception cannot reach the clinical record at all", async () => {
  const res = await h.api("GET", `/api/v1/records/${patientId}`, {
    token: reception.accessToken,
  });
  assert.equal(res.status, 403);
});

test("the administrator cannot reach the clinical record either", async () => {
  // Section 6.8 — governance without clinical access. The whole model in one
  // request.
  const res = await h.api("GET", `/api/v1/records/${patientId}`, {
    token: admin.accessToken,
  });
  assert.equal(res.status, 403);
});

test("a nurse cannot prescribe", async () => {
  const res = await h.api("POST", "/api/v1/prescriptions", {
    token: nurse.accessToken,
    body: {
      patientId,
      lines: [{ medicineId: pantoprazoleId, dose: "1 tab", frequency: "OD", durationDays: 5 }],
    },
  });
  assert.equal(res.status, 403);
});

test("a pharmacist cannot write a consultation", async () => {
  const res = await h.api("POST", "/api/v1/consultations", {
    token: pharmacist.accessToken,
    body: { patientId },
  });
  assert.equal(res.status, 403);
});

test("every record view is in the audit trail with who and which scope", async () => {
  const entries = await eventually(async () => {
    const audit = ok(
      await h.api("GET", "/api/v1/audit?action=record.view&limit=50", {
        token: admin.accessToken,
      }),
    );
    return audit.data.length >= 3 ? audit.data : null;
  });
  const names = entries.map((e) => e.user.name);
  assert.ok(names.includes("Imran Test"), "the pharmacist's view was not logged");
  assert.ok(names.includes("Meera Test"), "the nurse's view was not logged");
});

test("an unsigned draft never appears in another clinician's record view", async () => {
  // A draft is attested by nobody. A colleague reading a half-written note —
  // a differential the author was about to rule out, a dose they had not
  // finished checking — could act on it as though it were a finding.
  const draft = ok(
    await h.api("POST", "/api/v1/consultations", {
      token: doctor.accessToken,
      body: { patientId, type: "follow_up" },
    }),
    201,
  );
  ok(
    await h.api("PATCH", `/api/v1/consultations/${draft.data.id}`, {
      token: doctor.accessToken,
      body: { chiefComplaint: "HALF WRITTEN — do not act on this" },
    }),
  );

  const record = ok(
    await h.api("GET", `/api/v1/records/${patientId}`, { token: nurse.accessToken }),
  );
  assert.ok(
    !record.data.consultations.some((c) => c.id === draft.data.id),
    "an unsigned draft leaked into the record",
  );
  assert.ok(
    record.data.consultations.every((c) => c.isSigned),
    "every consultation in the record must be signed",
  );

  // Its author still sees it, because it is their unfinished work.
  const drafts = ok(
    await h.api("GET", "/api/v1/consultations/my-drafts", { token: doctor.accessToken }),
  );
  assert.ok(drafts.data.some((d) => d.id === draft.data.id));
});
