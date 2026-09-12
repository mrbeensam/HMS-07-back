import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { startHarness, ok, eventually } from "./harness.js";

/**
 * Phase 2 gate — Flow 1 steps 1–4, plus the rules underneath them.
 *
 *   1. Receptionist searches before registering (RG-01)
 *   2. Registers a new patient, the system issues the ID (RG-02, RG-03)
 *   3. Books against a department, doctor and a genuinely free slot (AP-01)
 *   4. Marks the patient Arrived (AP-03)
 */

let h;
let admin;
let reception;
let doctor;
let deptId;
let doctorId;

/**
 * The next occurrence of a weekday, AS A CALENDAR DATE.
 *
 * Returns "YYYY-MM-DD" directly rather than a Date. Building a local Date and
 * calling toISOString() shifts it to UTC — in IST that turned "next Tuesday"
 * into the Monday string, and every roster lookup missed. The API takes
 * calendar dates for exactly this reason.
 */
function nextWeekday(dow) {
  const now = new Date();
  let y = now.getFullYear();
  let m = now.getMonth();
  let day = now.getDate();
  for (let i = 0; i < 14; i += 1) {
    day += 1;
    const probe = new Date(y, m, day);
    y = probe.getFullYear();
    m = probe.getMonth();
    day = probe.getDate();
    if (probe.getDay() === dow) {
      return `${y}-${String(m + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    }
  }
  throw new Error("could not find the next weekday");
}

/** The API already speaks calendar dates, so this is now the identity. */
const iso = (d) => d;

async function login(email, password, deviceId) {
  return await h.api("POST", "/api/v1/auth/login", {
    body: { email, password, deviceId, deviceName: "Test" },
  });
}

/** Creates a user, sets their password, returns a live session. */
async function provision({ employeeId, firstName, email, role, departmentId }) {
  const created = ok(
    await h.api("POST", "/api/v1/users", {
      token: admin.accessToken,
      body: { employeeId, firstName, lastName: "Test", email, role, departmentId },
    }),
    201,
  );
  const device = `${employeeId.toLowerCase()}-device-001`;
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

  admin = ok(await login("admin@cgh.test", "AdminPassword123", "admin-device-0001")).data;

  const dept = ok(
    await h.api("POST", "/api/v1/departments", {
      token: admin.accessToken,
      body: { name: "General Medicine", code: "MED", consultationFee: 500 },
    }),
    201,
  );
  deptId = dept.data.id;

  reception = await provision({
    employeeId: "REC001",
    firstName: "Deepak",
    email: "deepak@cgh.test",
    role: "receptionist",
  });

  doctor = await provision({
    employeeId: "DOC001",
    firstName: "Rajesh",
    email: "rajesh@cgh.test",
    role: "doctor",
    departmentId: deptId,
  });
  doctorId = doctor.id;
});

after(async () => {
  await h?.stop();
});

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

test("RG-02/RG-03: registering issues a patient ID the desk cannot choose", async () => {
  const body = ok(
    await h.api("POST", "/api/v1/patients", {
      token: reception.accessToken,
      body: {
        firstName: "Sanjay",
        lastName: "Kumar",
        gender: "male",
        dateOfBirth: "1985-06-15",
        mobile: "9876543210",
        address: { line1: "14 MG Road", city: "Bengaluru", pincode: "560001" },
        emergencyContact: { name: "Lakshmi Kumar", relationship: "Wife", phone: "9876543211" },
      },
    }),
    201,
  );

  assert.match(body.data.patientId, /^CGH-P\d{6}$/);
  assert.equal(body.data.fullName, "Sanjay Kumar");
  assert.equal(body.data.status, "registered");
  assert.equal(body.data.age, "41 yr");
});

test("RG-02: a patient with no date of birth can still be registered by age", async () => {
  // Very common. Forcing a date of birth produces a register full of 01-Jan
  // entries that look precise and are not.
  const body = ok(
    await h.api("POST", "/api/v1/patients", {
      token: reception.accessToken,
      body: {
        firstName: "Kamala",
        lastName: "Devi",
        gender: "female",
        approximateAgeYears: 68,
        mobile: "9800000001",
      },
    }),
    201,
  );
  assert.equal(body.data.age, "~68 yr");
  assert.equal(body.data.ageIsApproximate, true);
});

test("RG-02: neither an age nor a date of birth is refused", async () => {
  const res = await h.api("POST", "/api/v1/patients", {
    token: reception.accessToken,
    body: { firstName: "No", lastName: "Age", gender: "male", mobile: "9800000002" },
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, "VALIDATION_ERROR");
});

test("an infant's age is given in months, not rounded to a year", async () => {
  const fourMonthsAgo = new Date();
  fourMonthsAgo.setMonth(fourMonthsAgo.getMonth() - 4);
  const body = ok(
    await h.api("POST", "/api/v1/patients", {
      token: reception.accessToken,
      body: {
        firstName: "Baby",
        lastName: "Sharma",
        gender: "female",
        dateOfBirth: fourMonthsAgo.toISOString(),
        mobile: "9800000003",
      },
    }),
    201,
  );
  assert.match(body.data.age, /month/);
});

// ---------------------------------------------------------------------------
// RG-01 — duplicate detection
// ---------------------------------------------------------------------------

test("RG-01: the same person registering twice is refused until confirmed", async () => {
  const check = ok(
    await h.api("POST", "/api/v1/patients/check-duplicates", {
      token: reception.accessToken,
      body: {
        firstName: "Sanjay",
        lastName: "Kumar",
        mobile: "9876543210",
        gender: "male",
        dateOfBirth: "1985-06-15",
      },
    }),
  );
  assert.equal(check.data.mustConfirm, true);
  assert.ok(check.data.matches[0].reasons.includes("Same mobile number"));
  assert.ok(check.data.matches[0].patientId.startsWith("CGH-P"));

  // The server enforces it independently of whether the client ran the check —
  // two desks registering the same walk-in both saw a clean screen.
  const blocked = await h.api("POST", "/api/v1/patients", {
    token: reception.accessToken,
    body: {
      firstName: "Sanjay",
      lastName: "Kumar",
      gender: "male",
      dateOfBirth: "1985-06-15",
      mobile: "9876543210",
    },
  });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.error.code, "POSSIBLE_DUPLICATE");
  assert.ok(blocked.body.error.details.matches.length > 0);
});

test("RG-01: a human who has looked can override the duplicate warning", async () => {
  const body = ok(
    await h.api("POST", "/api/v1/patients", {
      token: reception.accessToken,
      body: {
        firstName: "Sanjay",
        lastName: "Kumar",
        gender: "male",
        dateOfBirth: "1985-06-15",
        mobile: "9876543210",
        confirmedNotDuplicate: true,
      },
    }),
    201,
  );
  assert.ok(body.data.patientId);
});

test("RG-01: a family member on the same phone is NOT blocked", async () => {
  // Blocking here would stop a hospital registering a wife on her husband's
  // number, which is extremely common — and the workaround is a fake number.
  const body = ok(
    await h.api("POST", "/api/v1/patients", {
      token: reception.accessToken,
      body: {
        firstName: "Lakshmi",
        lastName: "Kumar",
        gender: "female",
        approximateAgeYears: 38,
        mobile: "9876543210",
      },
    }),
    201,
  );
  assert.ok(body.data.patientId);
});

// ---------------------------------------------------------------------------
// RG-04 — search
// ---------------------------------------------------------------------------

test("RG-04: one search box finds by name, by number and by patient ID", async () => {
  const token = reception.accessToken;

  const byName = ok(await h.api("GET", "/api/v1/patients?search=Sanjay", { token }));
  assert.ok(byName.data.length >= 1);

  const byPhone = ok(await h.api("GET", "/api/v1/patients?search=9876543210", { token }));
  assert.ok(byPhone.data.length >= 2, "should find both people on that number");

  const id = byName.data[0].patientId;
  const byId = ok(await h.api("GET", `/api/v1/patients?search=${id}`, { token }));
  assert.equal(byId.data[0].patientId, id);
});

test("a patient can be opened by their quotable ID, for a wristband or a phone call", async () => {
  const list = ok(
    await h.api("GET", "/api/v1/patients?search=Kamala", { token: reception.accessToken }),
  );
  const pid = list.data[0].patientId;

  const body = ok(
    await h.api(`GET`, `/api/v1/patients/by-patient-id/${pid}`, {
      token: reception.accessToken,
    }),
  );
  assert.equal(body.data.patientId, pid);
});

// ---------------------------------------------------------------------------
// The demographic / clinical boundary
// ---------------------------------------------------------------------------

test("reception sees demographics and does NOT receive clinical fields at all", async () => {
  const list = ok(
    await h.api("GET", "/api/v1/patients?search=Sanjay", { token: reception.accessToken }),
  );
  const p = list.data[0];

  assert.ok(p.mobile, "demographics should be present");
  assert.ok(p.address);
  // Not hidden in the UI — absent from the payload. A field that reached the
  // device has already left the server.
  assert.equal(p.allergies, undefined);
  assert.equal(p.bloodGroup, undefined);
  assert.equal(p.chronicConditions, undefined);
});

test("a doctor receives the clinical shape of the same record", async () => {
  const list = ok(
    await h.api("GET", "/api/v1/patients?search=Sanjay", { token: doctor.accessToken }),
  );
  const p = list.data[0];
  assert.ok(Array.isArray(p.allergies));
  assert.equal(typeof p.allergiesRecorded, "boolean");
  assert.ok("bloodGroup" in p);
});

test("the identity banner reaches reception too — an allergy must not be role-gated", async () => {
  const list = ok(
    await h.api("GET", "/api/v1/patients?search=Sanjay", { token: reception.accessToken }),
  );
  const banner = ok(
    await h.api("GET", `/api/v1/patients/${list.data[0].id}/banner`, {
      token: reception.accessToken,
    }),
  );
  assert.ok("allergies" in banner.data);
  assert.ok("allergiesRecorded" in banner.data);
});

test('"not recorded" and "none known" are distinguishable, not both empty', async () => {
  const list = ok(
    await h.api("GET", "/api/v1/patients?search=Kamala", { token: doctor.accessToken }),
  );
  const patient = list.data[0];

  // Registered without the question being asked.
  assert.equal(patient.allergiesRecorded, false);
  assert.deepEqual(patient.allergies, []);

  // Now asked, and the answer was none. Same empty array, opposite meaning.
  const after = ok(
    await h.api("PUT", `/api/v1/patients/${patient.id}/allergies`, {
      token: doctor.accessToken,
      body: { allergies: [], recorded: true },
    }),
  );
  assert.equal(after.data.allergiesRecorded, true);
  assert.deepEqual(after.data.allergies, []);
});

test("an allergy is recorded with its severity and who noted it", async () => {
  const list = ok(
    await h.api("GET", "/api/v1/patients?search=Sanjay", { token: doctor.accessToken }),
  );
  const body = ok(
    await h.api("PUT", `/api/v1/patients/${list.data[0].id}/allergies`, {
      token: doctor.accessToken,
      body: {
        allergies: [
          {
            substance: "Penicillin",
            severity: "anaphylaxis",
            reaction: "Throat swelling, 2019",
            category: "drug",
          },
        ],
      },
    }),
  );
  assert.equal(body.data.allergies[0].substance, "Penicillin");
  assert.equal(body.data.allergies[0].severity, "anaphylaxis");
  assert.equal(body.data.allergies[0].notedByName, "Rajesh Test");
  assert.equal(body.data.allergiesRecorded, true);
});

test("RG-03: the patient ID cannot be edited, even by sending it", async () => {
  const list = ok(
    await h.api("GET", "/api/v1/patients?search=Sanjay", { token: reception.accessToken }),
  );
  const original = list.data[0].patientId;

  const body = ok(
    await h.api("PATCH", `/api/v1/patients/${list.data[0].id}`, {
      token: reception.accessToken,
      body: { patientId: "CGH-P999999", mobile: "9876500000" },
    }),
  );
  assert.equal(body.data.patientId, original, "the system-issued ID was overwritten");
  assert.equal(body.data.mobile, "9876500000", "the legitimate change should apply");
});

test("MR-05: opening a clinical record is written to the audit trail", async () => {
  const list = ok(
    await h.api("GET", "/api/v1/patients?search=Sanjay", { token: doctor.accessToken }),
  );
  const patientId = list.data[0].id;
  ok(await h.api("GET", `/api/v1/patients/${patientId}`, { token: doctor.accessToken }));

  const entries = await eventually(async () => {
    const audit = ok(
      await h.api("GET", "/api/v1/audit?action=record.view&limit=20", {
        token: admin.accessToken,
      }),
    );
    return audit.data.length ? audit.data : null;
  });
  assert.equal(entries[0].user.name, "Rajesh Test");
  assert.equal(entries[0].patientId, patientId);
});

// ---------------------------------------------------------------------------
// The roster — where slots come from
// ---------------------------------------------------------------------------

test("a doctor with no roster has no slots, and says so plainly", async () => {
  const date = iso(nextWeekday(2));
  const body = ok(
    await h.api(
      "GET",
      `/api/v1/appointments/availability?doctorId=${doctorId}&date=${date}`,
      { token: reception.accessToken },
    ),
  );
  assert.equal(body.data.available, false);
  assert.equal(body.data.reason, "No clinic on this day");
  assert.deepEqual(body.data.slots, []);
});

test("AP-01: a roster produces the slots that can be booked", async () => {
  ok(
    await h.api("POST", "/api/v1/appointments/roster", {
      token: admin.accessToken,
      body: {
        doctorId,
        departmentId: deptId,
        dayOfWeek: 2, // Tuesday
        startTime: "10:00",
        endTime: "13:00",
        slotMinutes: 15,
        slotCapacity: 1,
      },
    }),
    201,
  );

  const date = iso(nextWeekday(2));
  const body = ok(
    await h.api(
      "GET",
      `/api/v1/appointments/availability?doctorId=${doctorId}&date=${date}`,
      { token: reception.accessToken },
    ),
  );
  assert.equal(body.data.available, true);
  assert.equal(body.data.slots.length, 12);
  assert.equal(body.data.freeCount, 12);
  assert.equal(body.data.slots[0].time, "10:00");
});

test("a day the doctor does not sit offers nothing", async () => {
  const wednesday = iso(nextWeekday(3));
  const body = ok(
    await h.api(
      "GET",
      `/api/v1/appointments/availability?doctorId=${doctorId}&date=${wednesday}`,
      { token: reception.accessToken },
    ),
  );
  assert.equal(body.data.available, false);
});

// ---------------------------------------------------------------------------
// AP-01 — booking
// ---------------------------------------------------------------------------

let bookedId;
let patientOneId;

test("AP-01: an appointment books into a free slot", async () => {
  const list = ok(
    await h.api("GET", "/api/v1/patients?search=Sanjay", { token: reception.accessToken }),
  );
  patientOneId = list.data[0].id;
  const date = iso(nextWeekday(2));

  const body = ok(
    await h.api("POST", "/api/v1/appointments", {
      token: reception.accessToken,
      body: {
        patientId: patientOneId,
        doctorId,
        departmentId: deptId,
        date,
        time: "10:30",
        reason: "Fever for three days",
      },
    }),
    201,
  );

  bookedId = body.data.id;
  assert.match(body.data.appointmentNumber, /^A\d{6}$/);
  assert.equal(body.data.status, "scheduled");
  // The banner shape travels with the appointment, so the allergy is on screen
  // wherever the appointment is.
  assert.equal(body.data.patient.allergiesRecorded, true);
  assert.equal(body.data.patient.allergies[0].substance, "Penicillin");
});

test("booking moves the patient to Scheduled", async () => {
  const body = ok(
    await h.api("GET", `/api/v1/patients/${patientOneId}`, { token: reception.accessToken }),
  );
  assert.equal(body.data.status, "scheduled");
});

test("AP-01: the booked slot is now shown taken, not hidden", async () => {
  const date = iso(nextWeekday(2));
  const body = ok(
    await h.api(
      "GET",
      `/api/v1/appointments/availability?doctorId=${doctorId}&date=${date}`,
      { token: reception.accessToken },
    ),
  );
  const slot = body.data.slots.find((s) => s.time === "10:30");
  assert.ok(slot, "the taken slot vanished from the list");
  assert.equal(slot.available, false);
  assert.equal(slot.unavailableReason, "Fully booked");
  assert.equal(body.data.freeCount, 11);
});

test("AP-01: a second patient cannot take the same slot", async () => {
  const list = ok(
    await h.api("GET", "/api/v1/patients?search=Kamala", { token: reception.accessToken }),
  );
  const res = await h.api("POST", "/api/v1/appointments", {
    token: reception.accessToken,
    body: {
      patientId: list.data[0].id,
      doctorId,
      date: iso(nextWeekday(2)),
      time: "10:30",
    },
  });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, "SLOT_UNAVAILABLE");
  // The alternatives come back with the refusal, so the desk can offer one
  // without starting again.
  assert.ok(res.body.error.details.available.length > 0);
});

test("a time that is not on the roster at all is refused with the ones that are", async () => {
  const list = ok(
    await h.api("GET", "/api/v1/patients?search=Kamala", { token: reception.accessToken }),
  );
  const res = await h.api("POST", "/api/v1/appointments", {
    token: reception.accessToken,
    body: {
      patientId: list.data[0].id,
      doctorId,
      date: iso(nextWeekday(2)),
      time: "03:00",
    },
  });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, "SLOT_NOT_ON_ROSTER");
  assert.ok(res.body.error.details.available.includes("10:00"));
});

test("AP-01: booking against an unregistered patient is impossible", async () => {
  const res = await h.api("POST", "/api/v1/appointments", {
    token: reception.accessToken,
    body: {
      patientId: "0123456789abcdef01234567",
      doctorId,
      date: iso(nextWeekday(2)),
      time: "11:00",
    },
  });
  assert.equal(res.status, 404);
  assert.equal(res.body.error.code, "PATIENT_NOT_FOUND");
});

test("the same patient cannot be booked with the same doctor twice in a day", async () => {
  const res = await h.api("POST", "/api/v1/appointments", {
    token: reception.accessToken,
    body: {
      patientId: patientOneId,
      doctorId,
      date: iso(nextWeekday(2)),
      time: "11:00",
    },
  });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, "DUPLICATE_APPOINTMENT");
});

// ---------------------------------------------------------------------------
// AP-02 — reschedule and cancel
// ---------------------------------------------------------------------------

test("AP-02: rescheduling frees the old slot and keeps the trail", async () => {
  const date = iso(nextWeekday(2));
  const body = ok(
    await h.api("POST", `/api/v1/appointments/${bookedId}/reschedule`, {
      token: reception.accessToken,
      body: { date, time: "11:45", reason: "Patient asked for later" },
    }),
  );

  assert.equal(body.data.status, "scheduled");
  assert.equal(body.data.rescheduledFromId, bookedId);

  // The original is cancelled, not edited — "this was moved twice" stays
  // answerable.
  const original = ok(
    await h.api("GET", `/api/v1/appointments/${bookedId}`, { token: reception.accessToken }),
  );
  assert.equal(original.data.status, "cancelled");
  assert.equal(original.data.rescheduledToId, body.data.id);

  const avail = ok(
    await h.api(
      "GET",
      `/api/v1/appointments/availability?doctorId=${doctorId}&date=${date}`,
      { token: reception.accessToken },
    ),
  );
  assert.equal(avail.data.slots.find((s) => s.time === "10:30").available, true);
  assert.equal(avail.data.slots.find((s) => s.time === "11:45").available, false);

  bookedId = body.data.id;
});

test("AP-02: cancelling frees the slot", async () => {
  const date = iso(nextWeekday(2));
  const temp = ok(
    await h.api("POST", "/api/v1/appointments", {
      token: reception.accessToken,
      body: {
        patientId: (
          await h.api("GET", "/api/v1/patients?search=Kamala", {
            token: reception.accessToken,
          })
        ).body.data[0].id,
        doctorId,
        date,
        time: "12:00",
      },
    }),
    201,
  );

  ok(
    await h.api("POST", `/api/v1/appointments/${temp.data.id}/cancel`, {
      token: reception.accessToken,
      body: { reason: "Patient could not come" },
    }),
  );

  const avail = ok(
    await h.api(
      "GET",
      `/api/v1/appointments/availability?doctorId=${doctorId}&date=${date}`,
      { token: reception.accessToken },
    ),
  );
  assert.equal(avail.data.slots.find((s) => s.time === "12:00").available, true);
});

test("a cancelled appointment cannot be rescheduled", async () => {
  const original = ok(
    await h.api("GET", `/api/v1/appointments`, {
      token: reception.accessToken,
    }),
  );
  const cancelled = original.data.find((a) => a.status === "cancelled");
  const res = await h.api("POST", `/api/v1/appointments/${cancelled.id}/reschedule`, {
    token: reception.accessToken,
    body: { date: iso(nextWeekday(2)), time: "12:15" },
  });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, "APPOINTMENT_NOT_ACTIVE");
});

// ---------------------------------------------------------------------------
// Leave
// ---------------------------------------------------------------------------

test("whole-day leave closes the day and reports what it affects", async () => {
  const date = iso(nextWeekday(2));

  const body = ok(
    await h.api("POST", "/api/v1/appointments/exceptions", {
      token: admin.accessToken,
      body: { doctorId, date, type: "leave", reason: "Annual leave" },
    }),
    201,
  );

  // Existing bookings are NOT silently purged — a doctor going on leave with
  // patients booked needs a human decision, and the count is how the desk
  // learns there is one to make.
  assert.ok(body.data.affectedAppointments >= 1);

  const avail = ok(
    await h.api(
      "GET",
      `/api/v1/appointments/availability?doctorId=${doctorId}&date=${date}`,
      { token: reception.accessToken },
    ),
  );
  assert.equal(avail.data.available, false);
  assert.equal(avail.data.reason, "Annual leave");

  // And nothing new can be booked into it.
  const res = await h.api("POST", "/api/v1/appointments", {
    token: reception.accessToken,
    body: {
      patientId: patientOneId,
      doctorId,
      date,
      time: "10:00",
    },
  });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, "NO_CLINIC");

  // Put it back for the tests that follow. Targets the leave specifically
  // rather than whatever happens to be first in the list.
  const exceptions = ok(
    await h.api(`GET`, `/api/v1/appointments/exceptions?doctorId=${doctorId}`, {
      token: admin.accessToken,
    }),
  );
  const leave = exceptions.data.find((e) => e.type === "leave" && e.date === date);
  assert.ok(leave, "could not find the leave entry to clean up");
  ok(
    await h.api("DELETE", `/api/v1/appointments/exceptions/${leave.id}`, {
      token: admin.accessToken,
    }),
  );

  const restored = ok(
    await h.api(
      "GET",
      `/api/v1/appointments/availability?doctorId=${doctorId}&date=${date}`,
      { token: reception.accessToken },
    ),
  );
  assert.equal(restored.data.available, true, "removing the leave should reopen the day");
});

test("a partial block removes only the hours it covers", async () => {
  const date = iso(nextWeekday(2));
  ok(
    await h.api("POST", "/api/v1/appointments/exceptions", {
      token: admin.accessToken,
      body: {
        doctorId,
        date,
        type: "blocked",
        startTime: "12:00",
        endTime: "13:00",
        reason: "In theatre",
      },
    }),
    201,
  );

  const avail = ok(
    await h.api(
      "GET",
      `/api/v1/appointments/availability?doctorId=${doctorId}&date=${date}`,
      { token: reception.accessToken },
    ),
  );
  assert.equal(avail.data.available, true, "the morning should still be bookable");
  assert.equal(avail.data.slots.find((s) => s.time === "12:00").unavailableReason, "In theatre");
  assert.equal(avail.data.slots.find((s) => s.time === "10:00").available, true);
});

// ---------------------------------------------------------------------------
// Flow 1 step 4 — the OPD queue
// ---------------------------------------------------------------------------

test("FLOW 1 step 4: marking a patient Arrived issues a token", async () => {
  const body = ok(
    await h.api("POST", `/api/v1/appointments/${bookedId}/arrived`, {
      token: reception.accessToken,
    }),
  );
  assert.equal(body.data.status, "arrived");
  assert.equal(body.data.tokenNumber, 1, "the first arrival of the day is token 1");
  assert.ok(body.data.arrivedAt);

  const patient = ok(
    await h.api("GET", `/api/v1/patients/${patientOneId}`, { token: reception.accessToken }),
  );
  assert.equal(patient.data.status, "arrived");
});

test("a token is not burned by a booking that never arrives", async () => {
  // Allocating at booking time would leave the waiting-room board skipping
  // numbers whenever someone does not turn up.
  const date = iso(nextWeekday(2));
  const booked = ok(
    await h.api("POST", "/api/v1/appointments", {
      token: reception.accessToken,
      body: {
        patientId: (
          await h.api("GET", "/api/v1/patients?search=Lakshmi", {
            token: reception.accessToken,
          })
        ).body.data[0].id,
        doctorId,
        date,
        time: "10:15",
      },
    }),
    201,
  );
  assert.equal(booked.data.tokenNumber, null);

  const arrived = ok(
    await h.api("POST", `/api/v1/appointments/${booked.data.id}/arrived`, {
      token: reception.accessToken,
    }),
  );
  assert.equal(arrived.data.tokenNumber, 2);
});

test("AP-03: the queue shows every status with a count", async () => {
  const body = ok(
    await h.api(`GET`, `/api/v1/appointments/queue?date=${iso(nextWeekday(2))}`, {
      token: reception.accessToken,
    }),
  );
  assert.ok(body.data.length >= 2);
  assert.equal(body.meta.counts.arrived, 2);
  assert.ok(body.data[0].waitingMinutes !== null, "an arrived patient shows a waiting time");
});

test("a walk-in is registered, tokened and queued in one step", async () => {
  const body = ok(
    await h.api("POST", "/api/v1/appointments/walk-in", {
      token: reception.accessToken,
      body: {
        patientId: (
          await h.api("GET", "/api/v1/patients?search=Baby", {
            token: reception.accessToken,
          })
        ).body.data[0].id,
        doctorId,
        reason: "Rash since morning",
      },
    }),
    201,
  );
  assert.equal(body.data.status, "arrived");
  assert.equal(body.data.visitType, "walk_in");
  assert.ok(body.data.tokenNumber > 0);
});

test("AP-04: a doctor sees their own schedule, scoped by their token", async () => {
  const body = ok(
    await h.api(`GET`, `/api/v1/appointments/my-schedule?date=${iso(nextWeekday(2))}`, {
      token: doctor.accessToken,
    }),
  );
  assert.ok(body.data.length >= 2);
  assert.ok(body.data.every((a) => a.doctor.fullName === "Rajesh Test"));
});

test("the appointment state machine refuses to run backwards", async () => {
  // A completed visit cannot be re-opened, for the same reason a saved
  // consultation cannot be edited.
  const res = await h.api("POST", `/api/v1/appointments/${bookedId}/arrived`, {
    token: reception.accessToken,
  });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, "INVALID_TRANSITION");
});

// ---------------------------------------------------------------------------
// Access
// ---------------------------------------------------------------------------

test("a doctor cannot register a patient or book an appointment", async () => {
  // Section 6.2: the doctor CANNOT register a new patient or edit demographics.
  const register = await h.api("POST", "/api/v1/patients", {
    token: doctor.accessToken,
    body: { firstName: "Nope", gender: "male", mobile: "9000000099", approximateAgeYears: 30 },
  });
  assert.equal(register.status, 403);

  const book = await h.api("POST", "/api/v1/appointments", {
    token: doctor.accessToken,
    body: { patientId: patientOneId, doctorId, date: iso(nextWeekday(2)), time: "10:00" },
  });
  assert.equal(book.status, 403);
});

test("a receptionist cannot build the roster", async () => {
  const res = await h.api("POST", "/api/v1/appointments/roster", {
    token: reception.accessToken,
    body: { doctorId, dayOfWeek: 4, startTime: "10:00", endTime: "12:00" },
  });
  assert.equal(res.status, 403);
});

test("reception can see who is free today without opening each doctor in turn", async () => {
  const body = ok(
    await h.api(
      "GET",
      `/api/v1/appointments/doctors-available?date=${iso(nextWeekday(2))}&departmentId=${deptId}`,
      { token: reception.accessToken },
    ),
  );
  assert.ok(body.data.length >= 1);
  const entry = body.data.find((d) => d.doctor.fullName === "Rajesh Test");
  assert.ok(entry);
  assert.ok(entry.freeSlots > 0);
  assert.ok(entry.nextFreeTime);
});
