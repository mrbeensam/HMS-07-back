/**
 * Hospital self-registration: prove the email, create a pending hospital with
 * its first administrator, and keep everyone out of it until it is approved.
 */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { startHarness, ok, eventually } from "./harness.js";

let h;
let models;
let hashRegistrationCode;
let ipSeq = 0;

before(async () => {
  // This suite covers the reviewed path; registrationAuto covers instant approval.
  process.env.AUTO_APPROVE_HOSPITALS = "false";
  h = await startHarness();
  ({ hashRegistrationCode } =
    await import("../../src/modules/registration/registration.service.js"));
  models = {
    Hospital: (await import("../../src/modules/hospital/hospital.model.js"))
      .HospitalModel,
    User: (await import("../../src/modules/user/user.model.js")).UserModel,
    EmailVerification: (
      await import("../../src/modules/registration/emailVerification.model.js")
    ).EmailVerificationModel,
    AuditLog: (await import("../../src/modules/audit/audit.model.js"))
      .AuditLogModel,
  };
});

after(async () => {
  await h?.stop();
});

// Each test gets its own network address, so rate limits never leak between them.
const freshIp = () => `203.0.113.${(ipSeq += 1)}`;

const api = (method, path, { body, token, ip } = {}) =>
  h.api(method, `/api/v1${path}`, {
    body,
    token,
    headers: ip ? { "X-Forwarded-For": ip } : {},
  });

const uniq = () => Math.random().toString(36).slice(2, 8);
const PASSWORD = "Kestrel-Harbour-42";

/** Request a code, then replace it with one the test knows. */
async function knownCode(email, ip) {
  ok(await api("POST", "/auth/register/code", { body: { email }, ip }));
  const code = "482913";
  await models.EmailVerification.updateOne(
    { email, purpose: "hospital-registration" },
    { codeHash: hashRegistrationCode(email, code) },
  );
  return code;
}

function registration(email, code, overrides = {}) {
  return {
    code,
    hospital: {
      name: overrides.name ?? "Lakeview Care Hospital",
      ...(overrides.hospitalCode !== undefined
        ? { code: overrides.hospitalCode }
        : {}),
      phone: "9876543210",
      address: { city: "Pune", state: "Maharashtra" },
    },
    admin: {
      firstName: "Nandini",
      lastName: "Rao",
      email,
      password: overrides.password ?? PASSWORD,
    },
  };
}

const signIn = (email, ip, password = PASSWORD) =>
  api("POST", "/auth/login", {
    body: { identifier: email, password, deviceId: `device-${uniq()}-x` },
    ip,
  });

test("a code request answers the same way and never stores the code itself", async () => {
  const ip = freshIp();
  const email = `owner-${uniq()}@reg.test`;
  const res = ok(
    await api("POST", "/auth/register/code", { body: { email }, ip }),
  );
  assert.match(res.data.message, /6-digit code/);

  const record = await models.EmailVerification.findOne({ email }).select(
    "+codeHash",
  );
  assert.ok(record, "no verification record");
  assert.match(record.codeHash, /^[a-f\d]{64}$/);
  assert.equal(record.attempts, 0);
});

test("registering creates a pending hospital whose admin cannot sign in until it is approved", async () => {
  const ip = freshIp();
  const email = `owner-${uniq()}@reg.test`;
  const code = await knownCode(email, ip);

  const res = ok(
    await api("POST", "/auth/register", {
      body: registration(email, code, { name: "Lakeview Care Hospital" }),
      ip,
    }),
    201,
  );
  assert.equal(res.data.hospital.approvalStatus, "pending");
  assert.match(res.data.hospital.code, /^LCH\d*$/);
  assert.equal(res.data.admin.employeeId, "ADM001");

  const hospital = await models.Hospital.findById(res.data.hospital.id);
  assert.equal(hospital.approvalStatus, "pending");
  assert.equal(hospital.address.city, "Pune");
  assert.equal(hospital.email, email, "hospital email defaults to the admin's");

  const admin = await models.User.findOne({ email, hospitalId: hospital._id });
  assert.equal(admin.role, "admin");
  assert.equal(admin.mustChangePassword, false);
  assert.ok(admin.permissions.length > 0, "admin has no permissions");

  // The code is spent.
  assert.equal(await models.EmailVerification.countDocuments({ email }), 0);

  const pending = await signIn(email, ip);
  assert.equal(pending.status, 403);
  assert.equal(pending.body.error.code, "HOSPITAL_PENDING_APPROVAL");

  await models.Hospital.updateOne(
    { _id: hospital._id },
    { approvalStatus: "approved", approvedAt: new Date() },
  );

  const login = ok(await signIn(email, ip));
  assert.equal(login.data.user.role, "admin");
  assert.equal(login.data.hospital.id, String(hospital._id));

  // A brand-new hospital sees only itself: one user, its own details.
  const token = login.data.accessToken;
  const users = ok(await api("GET", "/users", { token, ip }));
  assert.deepEqual(
    users.data.map((u) => u.email),
    [email],
  );
  const own = ok(await api("GET", "/hospital", { token, ip }));
  assert.equal(own.data.id, String(hospital._id));

  const entry = await eventually(() =>
    models.AuditLog.findOne({
      hospitalId: hospital._id,
      action: "hospital.register",
    }),
  );
  assert.equal(String(entry.userId), String(admin._id));
});

test("a used code cannot register a second hospital", async () => {
  const ip = freshIp();
  const email = `owner-${uniq()}@reg.test`;
  const code = await knownCode(email, ip);
  ok(
    await api("POST", "/auth/register", {
      body: registration(email, code, { name: "Replay One Hospital" }),
      ip,
    }),
    201,
  );

  const again = await api("POST", "/auth/register", {
    body: registration(email, code, { name: "Replay Two Hospital" }),
    ip,
  });
  assert.equal(again.status, 400);
  assert.equal(again.body.error.code, "VERIFICATION_CODE_INVALID");
  assert.equal(
    await models.Hospital.countDocuments({ name: "Replay Two Hospital" }),
    0,
  );
});

test("wrong codes are counted, and too many burn the code", async () => {
  const ip = freshIp();
  const email = `owner-${uniq()}@reg.test`;
  const code = await knownCode(email, ip);

  for (let i = 0; i < 5; i += 1) {
    const wrong = await api("POST", "/auth/register", {
      body: registration(email, "000000"),
      ip,
    });
    assert.equal(wrong.status, 400);
    assert.equal(wrong.body.error.code, "VERIFICATION_CODE_INVALID");
  }

  const locked = await api("POST", "/auth/register", {
    body: registration(email, code),
    ip,
  });
  assert.equal(locked.status, 429);
  assert.equal(locked.body.error.code, "VERIFICATION_ATTEMPTS_EXCEEDED");

  // Even the right code is useless now; a new one must be requested.
  const after = await api("POST", "/auth/register", {
    body: registration(email, code),
    ip,
  });
  assert.equal(after.status, 400);
});

test("an expired code is refused", async () => {
  const ip = freshIp();
  const email = `owner-${uniq()}@reg.test`;
  const code = await knownCode(email, ip);
  await models.EmailVerification.updateOne(
    { email },
    { expiresAt: new Date(Date.now() - 1000) },
  );
  const res = await api("POST", "/auth/register", {
    body: registration(email, code),
    ip,
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, "VERIFICATION_CODE_INVALID");
});

test("a chosen hospital code already in use is refused, nothing is created, and the email code still works", async () => {
  const ip = freshIp();
  const first = `owner-${uniq()}@reg.test`;
  ok(
    await api("POST", "/auth/register", {
      body: registration(first, await knownCode(first, ip), {
        name: "Taken Code Hospital",
        hospitalCode: "tkn1",
      }),
      ip,
    }),
    201,
  );

  const second = `owner-${uniq()}@reg.test`;
  const code = await knownCode(second, ip);
  const clash = await api("POST", "/auth/register", {
    body: registration(second, code, {
      name: "Clashing Hospital",
      hospitalCode: "TKN1",
    }),
    ip,
  });
  assert.equal(clash.status, 409);
  assert.equal(clash.body.error.code, "HOSPITAL_CODE_TAKEN");
  assert.equal(
    await models.Hospital.countDocuments({ name: "Clashing Hospital" }),
    0,
  );
  assert.equal(
    await models.User.countDocuments({ email: second }),
    0,
    "an orphan admin was left behind",
  );

  const retry = ok(
    await api("POST", "/auth/register", {
      body: registration(second, code, {
        name: "Clashing Hospital",
        hospitalCode: "TKN2",
      }),
      ip,
    }),
    201,
  );
  assert.equal(retry.data.hospital.code, "TKN2");
});

test("generated codes step past ones already taken", async () => {
  const ip = freshIp();
  const codes = [];
  for (let i = 0; i < 2; i += 1) {
    const email = `owner-${uniq()}@reg.test`;
    const res = ok(
      await api("POST", "/auth/register", {
        body: registration(email, await knownCode(email, ip), {
          name: "Quiet Valley Hospital",
        }),
        ip,
      }),
      201,
    );
    codes.push(res.data.hospital.code);
  }
  assert.notEqual(codes[0], codes[1]);
  for (const c of codes) assert.match(c, /^QVH\d*$/);
});

test("one email cannot stack up registrations while one is awaiting approval", async () => {
  const ip = freshIp();
  const email = `owner-${uniq()}@reg.test`;
  ok(
    await api("POST", "/auth/register", {
      body: registration(email, await knownCode(email, ip), {
        name: "First Pending Hospital",
      }),
      ip,
    }),
    201,
  );
  const second = await api("POST", "/auth/register", {
    body: registration(email, await knownCode(email, ip), {
      name: "Second Pending Hospital",
    }),
    ip,
  });
  assert.equal(second.status, 409);
  assert.equal(second.body.error.code, "REGISTRATION_PENDING");
});

test("a hospital outside India registers with its own country code", async () => {
  const ip = freshIp();
  const email = `owner-${uniq()}@reg.test`;
  const body = registration(email, await knownCode(email, ip), {
    name: "Thames Clinic",
  });
  body.hospital.phone = "+44 2071234567";
  body.hospital.address = {
    city: "London",
    state: "England",
    country: "United Kingdom",
  };
  const res = ok(await api("POST", "/auth/register", { body, ip }), 201);
  const hospital = await models.Hospital.findById(res.data.hospital.id);
  assert.equal(hospital.phone, "+44 2071234567");
  assert.equal(hospital.address.country, "United Kingdom");
});

test("an Indian hospital number must still have 10 digits", async () => {
  const ip = freshIp();
  const email = `owner-${uniq()}@reg.test`;
  const body = registration(email, await knownCode(email, ip));
  body.hospital.phone = "+91 98450123";
  const res = await api("POST", "/auth/register", { body, ip });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, "VALIDATION_ERROR");
});

test("a weak administrator password is refused before the code is spent", async () => {
  const ip = freshIp();
  const email = `owner-${uniq()}@reg.test`;
  const code = await knownCode(email, ip);
  const weak = await api("POST", "/auth/register", {
    body: registration(email, code, { password: "password123" }),
    ip,
  });
  assert.equal(weak.status, 400);
  assert.equal(weak.body.error.code, "VALIDATION_ERROR");
  assert.equal(
    await models.EmailVerification.countDocuments({ email, consumedAt: null }),
    1,
  );
});

test("operator objects in a registration body are refused as malformed", async () => {
  const ip = freshIp();
  const res = await api("POST", "/auth/register", {
    body: {
      code: { $ne: "" },
      hospital: { name: { $gt: "" } },
      admin: { email: { $gt: "" }, password: "x" },
    },
    ip,
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, "VALIDATION_ERROR");
});

test("code requests are rate limited per address", async () => {
  const ip = freshIp();
  const email = `flood-${uniq()}@reg.test`;
  for (let i = 0; i < 5; i += 1) {
    ok(await api("POST", "/auth/register/code", { body: { email }, ip }));
  }
  const res = await api("POST", "/auth/register/code", {
    body: { email },
    ip,
  });
  assert.equal(res.status, 429);
});
