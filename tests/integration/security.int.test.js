import test, { before, after, mock } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import nodemailer from "nodemailer";
import { startHarness, ok, eventually } from "./harness.js";

/**
 * Phase 10 security gate against the running API: tokens, sessions, enumeration, rate limits,
 * injection, mass assignment, headers, error leakage, audit immutability, realtime handshake.
 * Rate-limit tests set X-Forwarded-For so each test gets its own buckets (one trusted proxy hop).
 */
let h;
let models;
let hospitalA;
let admin; // login payload
let reception;
let nurse;
const PASSWORD = "StrongPassword123";
const sentMail = [];
let seq = 0;
const uniq = () => `${Date.now().toString(36)}${++seq}`;

const api = (method, path, { token, body, ip, headers = {} } = {}) =>
  h.api(method, `/api/v1${path}`, {
    token,
    body,
    headers: { ...(ip ? { "X-Forwarded-For": ip } : {}), ...headers },
  });

async function seedHospital(code, extra = {}) {
  return await models.HospitalModel.create({
    name: `${code} Hospital`,
    code,
    approvalStatus: "approved",
    approvedAt: new Date(),
    isActive: true,
    timezone: "Asia/Kolkata",
    ...extra,
  });
}

async function seedUser(
  hospital,
  { role, email, password = PASSWORD, ...extra },
) {
  return await models.UserModel.create({
    hospitalId: hospital._id,
    employeeId: `E${uniq()}`.slice(0, 24),
    firstName: "Test",
    lastName: role,
    email,
    passwordHash: await models.hashPassword(password),
    role,
    permissions: models.defaultPermissionsFor(role),
    isActive: true,
    mustChangePassword: false,
    ...extra,
  });
}

async function signIn(
  email,
  { password = PASSWORD, deviceId, hospitalId, ip } = {},
) {
  return await api("POST", "/auth/login", {
    ip,
    body: {
      email,
      password,
      deviceId: deviceId || `device-${uniq()}`,
      deviceName: "Security suite",
      ...(hospitalId ? { hospitalId } : {}),
    },
  });
}

/** A fresh user with a live session, for tests that end sessions or accounts. */
async function freshUser(role = "nurse", hospital = hospitalA) {
  const email = `${role}-${uniq()}@sec.test`;
  const user = await seedUser(hospital, { role, email });
  const session = ok(
    await signIn(email, { deviceId: `device-${uniq()}` }),
  ).data;
  // Use the stored document: the login `user` DTO has `id` but no `_id`.
  return { ...session, user, email };
}

const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");

before(async () => {
  // Capture all email (the reset tests read codes from it).
  process.env.SMTP_HOST = "smtp.invalid";
  process.env.SMTP_USER = "security-suite";
  mock.method(nodemailer, "createTransport", () => ({
    sendMail: async (message) => {
      sentMail.push(message);
      return { messageId: "captured" };
    },
  }));

  h = await startHarness();

  const { HospitalModel } =
    await import("../../src/modules/hospital/hospital.model.js");
  const { UserModel, hashPassword } =
    await import("../../src/modules/user/user.model.js");
  const { SessionModel } =
    await import("../../src/modules/auth/session.model.js");
  const { AuditLogModel } =
    await import("../../src/modules/audit/audit.model.js");
  const { defaultPermissionsFor } = await import("../../src/config/roles.js");
  models = {
    HospitalModel,
    UserModel,
    SessionModel,
    AuditLogModel,
    hashPassword,
    defaultPermissionsFor,
  };

  hospitalA = await seedHospital("SECA");
  await seedUser(hospitalA, { role: "admin", email: "admin@seca.test" });
  await seedUser(hospitalA, {
    role: "receptionist",
    email: "reception@seca.test",
  });
  await seedUser(hospitalA, { role: "nurse", email: "nurse@seca.test" });
  admin = ok(
    await signIn("admin@seca.test", { deviceId: "seca-admin-device" }),
  ).data;
  reception = ok(
    await signIn("reception@seca.test", { deviceId: "seca-rec-device" }),
  ).data;
  nurse = ok(
    await signIn("nurse@seca.test", { deviceId: "seca-nurse-device" }),
  ).data;
});

after(async () => {
  mock.restoreAll();
  await h?.stop();
});

// ---- Tokens: algorithm and kind ----
test("an unsigned token (alg: none) is refused", async () => {
  const now = Math.floor(Date.now() / 1000);
  const forged = `${b64url({ alg: "none", typ: "JWT" })}.${b64url({
    sub: admin.user.id,
    hos: hospitalA.id,
    role: "admin",
    use: "access",
    iat: now,
    exp: now + 600,
  })}.`;
  const res = await api("GET", "/patients", { token: forged });
  assert.equal(res.status, 401);
});

test("a token signed with the right secret but another algorithm is refused — the algorithm is pinned", async () => {
  const token = jwt.sign(
    { sub: admin.user.id, use: "access" },
    process.env.JWT_ACCESS_SECRET,
    { algorithm: "HS512", expiresIn: "5m" },
  );
  assert.equal((await api("GET", "/patients", { token })).status, 401);
});

test("an access-secret token with no `use` claim is refused rather than assumed to be an access token", async () => {
  const token = jwt.sign(
    { sub: admin.user.id },
    process.env.JWT_ACCESS_SECRET,
    { expiresIn: "5m" },
  );
  assert.equal((await api("GET", "/patients", { token })).status, 401);
});

test("a refresh token presented as a bearer is refused", async () => {
  assert.equal(
    (await api("GET", "/patients", { token: reception.refreshToken })).status,
    401,
  );
});

test("an access token presented as a refresh token is refused", async () => {
  const res = await api("POST", "/auth/refresh", {
    body: { refreshToken: reception.accessToken },
  });
  assert.equal(res.status, 401);
  assert.equal(res.body.error.code, "REFRESH_INVALID");
});

test("a platform-admin token opens no tenant route, whichever secret signed it", async () => {
  const adminSecret = jwt.sign(
    { sub: admin.user.id, use: "platform-admin" },
    process.env.JWT_ADMIN_SECRET,
    { expiresIn: "5m" },
  );
  const accessSecret = jwt.sign(
    { sub: admin.user.id, use: "platform-admin" },
    process.env.JWT_ACCESS_SECRET,
    { expiresIn: "5m" },
  );
  assert.equal(
    (await api("GET", "/users", { token: adminSecret })).status,
    401,
  );
  assert.equal(
    (await api("GET", "/users", { token: accessSecret })).status,
    401,
  );
});

test("a tenant token reaches no platform-admin route", async () => {
  const res = await api("GET", "/admin/hospitals", {
    token: admin.accessToken,
  });
  assert.notEqual(res.status, 200);
  assert.equal(res.body.success, false);
});

test("an expired access token, or a non-Bearer scheme, is refused", async () => {
  const expired = jwt.sign(
    {
      sub: admin.user.id,
      use: "access",
      iat: Math.floor(Date.now() / 1000) - 3600,
      exp: Math.floor(Date.now() / 1000) - 60,
    },
    process.env.JWT_ACCESS_SECRET,
  );
  assert.equal((await api("GET", "/patients", { token: expired })).status, 401);
  const basic = await h.api("GET", "/api/v1/patients", {
    headers: { Authorization: `Basic ${admin.accessToken}` },
  });
  assert.equal(basic.status, 401);
});

// ---- Sessions: rotation, reuse, revocation ----
test("refresh rotates, and the token rotated away a moment ago is refused without ending the session", async () => {
  const u = await freshUser();
  const second = ok(
    await api("POST", "/auth/refresh", {
      body: { refreshToken: u.refreshToken },
    }),
  ).data;

  // Two tabs refreshing together look exactly like this.
  const replay = await api("POST", "/auth/refresh", {
    body: { refreshToken: u.refreshToken },
  });
  assert.equal(replay.status, 401);

  const third = ok(
    await api("POST", "/auth/refresh", {
      body: { refreshToken: second.refreshToken },
    }),
  ).data;
  ok(await api("GET", "/auth/me", { token: third.accessToken }));
});

test("a refresh token replayed after the grace window is theft: the whole session is revoked", async () => {
  const u = await freshUser();
  const second = ok(
    await api("POST", "/auth/refresh", {
      body: { refreshToken: u.refreshToken },
    }),
  ).data;
  // The replay arrives five minutes after the rotation.
  await models.SessionModel.updateOne(
    { userId: u.user._id },
    { $set: { rotatedAt: new Date(Date.now() - 5 * 60_000) } },
  );

  const stolen = await api("POST", "/auth/refresh", {
    body: { refreshToken: u.refreshToken },
  });
  assert.equal(stolen.status, 401);

  const session = await models.SessionModel.findOne({ userId: u.user._id });
  assert.ok(session.revokedAt, "session was not revoked on reuse");
  assert.equal(session.revokedReason, "refresh token reuse detected");

  // Both halves of the pair the legitimate client holds are dead too.
  assert.equal(
    (
      await api("POST", "/auth/refresh", {
        body: { refreshToken: second.refreshToken },
      })
    ).status,
    401,
  );
  const me = await api("GET", "/auth/me", { token: second.accessToken });
  assert.equal(me.status, 401);
  assert.equal(me.body.error.code, "SESSION_REVOKED");
});

test("two refreshes racing with one token: one wins, the session survives", async () => {
  const u = await freshUser();
  const results = await Promise.all([
    api("POST", "/auth/refresh", { body: { refreshToken: u.refreshToken } }),
    api("POST", "/auth/refresh", { body: { refreshToken: u.refreshToken } }),
  ]);
  const winners = results.filter((r) => r.status === 200);
  assert.equal(winners.length, 1, `statuses ${results.map((r) => r.status)}`);
  const session = await models.SessionModel.findOne({ userId: u.user._id });
  assert.equal(session.revokedAt, null);
  ok(
    await api("POST", "/auth/refresh", {
      body: { refreshToken: winners[0].body.data.refreshToken },
    }),
  );
});

test("signing out ends the access token at once, not when it expires, and is audited", async () => {
  const u = await freshUser();
  ok(
    await api("POST", "/auth/logout", {
      body: { refreshToken: u.refreshToken },
    }),
  );

  const me = await api("GET", "/auth/me", { token: u.accessToken });
  assert.equal(me.status, 401);
  assert.equal(me.body.error.code, "SESSION_REVOKED");
  assert.equal(
    (
      await api("POST", "/auth/refresh", {
        body: { refreshToken: u.refreshToken },
      })
    ).status,
    401,
  );

  await eventually(() =>
    models.AuditLogModel.exists({ action: "auth.logout", userId: u.user._id }),
  );
});

test("signing a lost device out from another ends that device's access token immediately", async () => {
  const email = `lost-${uniq()}@sec.test`;
  await seedUser(hospitalA, { role: "nurse", email });
  const tablet = ok(await signIn(email, { deviceId: "ward-tablet-lost" })).data;
  const desk = ok(await signIn(email, { deviceId: "desk-pc-0000001" })).data;

  const sessions = ok(
    await api("GET", "/auth/sessions", { token: desk.accessToken }),
  ).data;
  const lost = sessions.find((s) => s.deviceId === "ward-tablet-lost");
  ok(
    await api("DELETE", `/auth/sessions/${lost.id}`, {
      token: desk.accessToken,
    }),
  );

  assert.equal(
    (await api("GET", "/patients", { token: tablet.accessToken })).status,
    401,
  );
  ok(await api("GET", "/auth/me", { token: desk.accessToken }));
});

test("signing in again on a revoked device does not revive a token from before the revocation", async () => {
  const u = await freshUser();
  const deviceId = (await models.SessionModel.findOne({ userId: u.user._id }))
    .deviceId;
  await models.SessionModel.updateOne(
    { userId: u.user._id },
    { revokedAt: new Date(), revokedReason: "test" },
  );
  // iat has one-second resolution; wait so the new sign-in is distinguishable.
  await new Promise((r) => setTimeout(r, 1100));
  ok(await signIn(u.email, { deviceId }));

  assert.equal(
    (await api("GET", "/auth/me", { token: u.accessToken })).status,
    401,
  );
});

test("changing a password signs out every other device, access and refresh alike", async () => {
  const email = `change-${uniq()}@sec.test`;
  await seedUser(hospitalA, { role: "nurse", email });
  const mine = ok(await signIn(email, { deviceId: "my-device-00001" })).data;
  const other = ok(await signIn(email, { deviceId: "other-device-001" })).data;

  const changed = ok(
    await api("POST", "/auth/change-password", {
      token: mine.accessToken,
      body: {
        currentPassword: PASSWORD,
        newPassword: "ANewerPassphrase456",
        deviceId: "my-device-00001",
      },
    }),
  ).data;

  assert.equal(
    (await api("GET", "/auth/me", { token: other.accessToken })).status,
    401,
  );
  assert.equal(
    (
      await api("POST", "/auth/refresh", {
        body: { refreshToken: other.refreshToken },
      })
    ).status,
    401,
  );
  ok(await api("GET", "/auth/me", { token: changed.accessToken }));
});

test("the device cap refuses a fifth device, and a known device still signs in", async () => {
  const email = `cap-${uniq()}@sec.test`;
  await seedUser(hospitalA, { role: "nurse", email });
  for (let i = 1; i <= 4; i += 1)
    ok(await signIn(email, { deviceId: `cap-device-000${i}` }));

  const fifth = await signIn(email, { deviceId: "cap-device-0005" });
  assert.equal(fifth.status, 409);
  assert.equal(fifth.body.error.code, "DEVICE_LIMIT_REACHED");
  ok(await signIn(email, { deviceId: "cap-device-0001" }));
});

test("a deactivated account's live token is refused on its next request", async () => {
  const u = await freshUser();
  await models.UserModel.updateOne({ _id: u.user._id }, { isActive: false });
  const res = await api("GET", "/patients", { token: u.accessToken });
  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, "ACCOUNT_DISABLED");
});

test("a suspended hospital is stopped at the gate, at sign-in and at refresh", async () => {
  const hospital = await seedHospital(`SUS${seq}`);
  const u = await freshUser("nurse", hospital);
  await models.HospitalModel.updateOne(
    { _id: hospital._id },
    { isActive: false },
  );

  const gated = await api("GET", "/patients", { token: u.accessToken });
  assert.equal(gated.status, 403);
  assert.equal(gated.body.error.code, "HOSPITAL_INACTIVE");

  const login = await signIn(u.email);
  assert.equal(login.status, 403);
  assert.equal(login.body.error.code, "HOSPITAL_INACTIVE");

  const refresh = await api("POST", "/auth/refresh", {
    body: { refreshToken: u.refreshToken },
  });
  assert.equal(refresh.status, 403);
  assert.equal(refresh.body.error.code, "HOSPITAL_INACTIVE");

  await models.HospitalModel.updateOne(
    { _id: hospital._id },
    { isActive: true, approvalStatus: "pending" },
  );
  const pending = await api("GET", "/patients", { token: u.accessToken });
  assert.equal(pending.body.error.code, "HOSPITAL_PENDING_APPROVAL");
});

test("a new password that is on the common list, or one repeated character, is refused", async () => {
  const u = await freshUser();
  for (const newPassword of ["Password@123", "aaaaaaaaaaaa"]) {
    const res = await api("POST", "/auth/change-password", {
      token: u.accessToken,
      body: { currentPassword: PASSWORD, newPassword },
    });
    assert.equal(res.status, 400, newPassword);
    assert.equal(res.body.error.code, "VALIDATION_ERROR");
  }
});

// ---- Enumeration and the reset flow ----
test("the hospital picker names nothing without the password, and only what the password opens", async () => {
  const ip = "198.51.100.20";
  const hospitalB = await seedHospital(`PICK${seq}`);
  const email = `locum-${uniq()}@sec.test`;
  await seedUser(hospitalA, {
    role: "doctor",
    email,
    password: "LocumAtHospitalA1",
  });
  await seedUser(hospitalB, {
    role: "doctor",
    email,
    password: "LocumAtHospitalB2",
  });

  // Email alone is no longer a valid question.
  assert.equal(
    (await api("POST", "/auth/hospitals", { ip, body: { email } })).status,
    400,
  );

  const wrong = await api("POST", "/auth/hospitals", {
    ip,
    body: { email, password: "NotTheirPassword1" },
  });
  assert.equal(wrong.status, 401);
  assert.ok(!JSON.stringify(wrong.body).includes(hospitalB.name));

  // A wrong password at sign-in is the ordinary refusal, not a hospital list.
  const loginWrong = await signIn(email, { ip, password: "NotTheirPassword1" });
  assert.equal(loginWrong.status, 401);
  assert.equal(loginWrong.body.error.code, "INVALID_CREDENTIALS");

  const loginRight = await signIn(email, { ip, password: "LocumAtHospitalA1" });
  assert.equal(loginRight.status, 409);
  assert.deepEqual(
    loginRight.body.error.details.hospitals.map((x) => x.hospitalId),
    [hospitalA.id],
  );

  const picker = ok(
    await api("POST", "/auth/hospitals", {
      ip,
      body: { email, password: "LocumAtHospitalA1" },
    }),
  ).data;
  assert.deepEqual(
    picker.hospitals.map((x) => x.hospitalId),
    [hospitalA.id],
  );

  // Failures against a shared address count against every account it names.
  const accounts = await models.UserModel.find({ email });
  assert.ok(accounts.every((a) => a.failedLoginAttempts >= 1));
});

test("forgot-password answers a known and an unknown address identically", async () => {
  const ip = "198.51.100.21";
  const known = await api("POST", "/auth/forgot-password", {
    ip,
    body: { email: "nurse@seca.test" },
  });
  const unknown = await api("POST", "/auth/forgot-password", {
    ip,
    body: { email: "nobody-here@seca.test" },
  });
  assert.equal(known.status, unknown.status);
  assert.deepEqual(known.body, unknown.body);
});

test("a reset code is six random digits, stored keyed, expires in fifteen minutes, is single use and attempt-limited", async () => {
  const ip = "198.51.100.22";
  const u = await freshUser();
  const mailFor = () =>
    sentMail
      .filter((m) => m.to === u.email && /reset code/i.test(m.subject))
      .at(-1);

  ok(
    await api("POST", "/auth/forgot-password", {
      ip,
      body: { email: u.email },
    }),
  );
  const code = (await eventually(mailFor)).text.match(/\b(\d{6})\b/)[1];

  const stored = await models.UserModel.findById(u.user._id).select(
    "+resetCodeHash",
  );
  // Not a bare SHA-256 of the code, which a million guesses reverse offline.
  assert.notEqual(
    stored.resetCodeHash,
    crypto.createHash("sha256").update(code).digest("hex"),
  );
  const ttl = stored.resetCodeExpiresAt.getTime() - Date.now();
  assert.ok(ttl > 14 * 60_000 && ttl <= 15 * 60_000, `ttl ${ttl}`);

  const wrongCode = code === "000000" ? "111111" : "000000";
  const reset = (c) =>
    api("POST", "/auth/reset-password", {
      ip,
      body: { email: u.email, code: c, newPassword: "ResetPassphrase789" },
    });

  for (let i = 0; i < 5; i += 1)
    assert.equal((await reset(wrongCode)).status, 400);
  const locked = await reset(code);
  assert.equal(
    locked.status,
    429,
    "the right code must not work after five wrong ones",
  );
  assert.equal(locked.body.error.code, "RESET_ATTEMPTS_EXCEEDED");
  assert.equal(
    (await reset(code)).status,
    400,
    "an exhausted code must be gone",
  );

  // A fresh code works once, and ends every session.
  ok(
    await api("POST", "/auth/forgot-password", {
      ip,
      body: { email: u.email },
    }),
  );
  await eventually(
    () => mailFor()?.text.match(/\b(\d{6})\b/)?.[1] !== code || null,
  );
  const fresh = mailFor().text.match(/\b(\d{6})\b/)[1];
  ok(await reset(fresh));
  assert.equal(
    (await reset(fresh)).status,
    400,
    "a used code must not work twice",
  );
  assert.equal(
    (await api("GET", "/auth/me", { token: u.accessToken })).status,
    401,
  );
});

test("an expired reset code is refused even when it is the right one", async () => {
  const ip = "198.51.100.23";
  const u = await freshUser();
  const { hashResetCode } =
    await import("../../src/modules/auth/auth.service.js");
  await models.UserModel.updateOne(
    { _id: u.user._id },
    {
      resetCodeHash: hashResetCode(u.user._id, "424242"),
      resetCodeExpiresAt: new Date(Date.now() - 1000),
      resetAttempts: 0,
    },
  );
  const res = await api("POST", "/auth/reset-password", {
    ip,
    body: { email: u.email, code: "424242", newPassword: "ResetPassphrase789" },
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, "RESET_CODE_INVALID");
});

// ---- Rate limits ----
test("sign-in is limited per account per address, without touching other accounts or addresses", async () => {
  const ip = "203.0.113.30";
  const email = `grind-${uniq()}@sec.test`;
  for (let i = 0; i < 20; i += 1)
    await signIn(email, { ip, password: "WrongPassword000" });
  const limited = await signIn(email, { ip, password: "WrongPassword000" });
  assert.equal(limited.status, 429);
  assert.equal(limited.body.error.code, "TOO_MANY_REQUESTS");

  assert.equal(
    (
      await signIn(`other-${uniq()}@sec.test`, {
        ip,
        password: "WrongPassword000",
      })
    ).status,
    401,
  );
  assert.equal(
    (await signIn(email, { ip: "203.0.113.31", password: "WrongPassword000" }))
      .status,
    401,
  );
});

test("spraying one password across many accounts from one address is limited", async () => {
  const ip = "203.0.113.40";
  let status = 0;
  for (let i = 0; i < 101 && status !== 429; i += 1) {
    status = (
      await signIn(`spray-${i}-${uniq()}@sec.test`, {
        ip,
        password: "Summer2026Spray",
      })
    ).status;
  }
  assert.equal(status, 429);
});

test("reset emails to one address are limited", async () => {
  const ip = "203.0.113.50";
  for (let i = 0; i < 5; i += 1)
    ok(
      await api("POST", "/auth/forgot-password", {
        ip,
        body: { email: "flood@seca.test" },
      }),
    );
  assert.equal(
    (
      await api("POST", "/auth/forgot-password", {
        ip,
        body: { email: "flood@seca.test" },
      })
    ).status,
    429,
  );
});

test("refresh is limited", async () => {
  const ip = "203.0.113.60";
  const refreshToken = jwt.sign(
    { sub: "0".repeat(24), jti: "x", use: "refresh" },
    "not-the-secret",
  );
  for (let i = 0; i < 60; i += 1)
    await api("POST", "/auth/refresh", { ip, body: { refreshToken } });
  assert.equal(
    (await api("POST", "/auth/refresh", { ip, body: { refreshToken } })).status,
    429,
  );
});

test("scanning is limited per user, and one user's limit is not another's", async () => {
  const ip = "203.0.113.70";
  const patient = ok(
    await api("POST", "/patients", {
      token: reception.accessToken,
      body: {
        firstName: "Scanlimit",
        lastName: "Case",
        gender: "female",
        dateOfBirth: "1981-02-03",
        mobile: "9876512345",
      },
    }),
    201,
  ).data;
  const scanner = await freshUser("receptionist");
  const scan = (token) =>
    api("GET", `/patients/scan/${encodeURIComponent(patient.patientId)}`, {
      token,
      ip,
    });

  for (let i = 0; i < 120; i += 1) ok(await scan(scanner.accessToken));
  assert.equal((await scan(scanner.accessToken)).status, 429);
  ok(await scan(reception.accessToken));
});

test("CSV export is limited per user; on-screen reports are not counted", async () => {
  const ip = "203.0.113.80";
  const exporter = await freshUser("admin");
  const csv = () =>
    h.api("GET", "/api/v1/reports/registrations?format=csv", {
      token: exporter.accessToken,
      headers: { "X-Forwarded-For": ip },
    });
  for (let i = 0; i < 30; i += 1) assert.equal((await csv()).status, 200);
  assert.equal((await csv()).status, 429);
  ok(
    await api("GET", "/reports/registrations", {
      token: exporter.accessToken,
      ip,
    }),
  );
});

test("the client IP in the audit trail is the one the proxy saw, not one the caller typed", async () => {
  const u = await seedUser(hospitalA, {
    role: "nurse",
    email: `ip-${uniq()}@sec.test`,
  });
  // The caller forges the first entry; the trusted hop appends the real one.
  ok(await signIn(u.email, { ip: "1.2.3.4, 198.51.100.7" }));
  const entry = await eventually(() =>
    models.AuditLogModel.findOne({ action: "auth.login", userId: u._id }),
  );
  assert.equal(entry.ip, "198.51.100.7");
});

// ---- Injection ----
test("operator objects in credential bodies are refused as malformed, never run as queries", async () => {
  const ip = "198.51.100.90";
  const probe = {
    email: { $gt: "" },
    password: { $gt: "" },
    deviceId: "injection-device",
  };
  for (const path of [
    "/auth/login",
    "/auth/hospitals",
    "/auth/forgot-password",
    "/auth/reset-password",
  ]) {
    const res = await api("POST", path, {
      ip,
      body: { ...probe, code: { $ne: "" }, newPassword: "x" },
    });
    assert.equal(res.status, 400, path);
    assert.equal(res.body.error.code, "VALIDATION_ERROR", path);
  }
});

test("a form-encoded operator body stays a flat string key", async () => {
  const res = await fetch(`${h.baseUrl}/api/v1/auth/login`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "X-Forwarded-For": "198.51.100.91",
    },
    body: "email[$gt]=&password[$gt]=&deviceId=injection-device",
  });
  assert.equal(res.status, 400);
});

test("operator syntax in a query string is ignored, not parsed into a filter", async () => {
  const res = await api("GET", "/patients?search[$ne]=zzz&limit[$gt]=0", {
    token: reception.accessToken,
  });
  assert.equal(res.status, 200);
});

test("search text is a literal, never a pattern: no regex errors, no match-everything", async () => {
  // An unescaped "[" would throw a regex SyntaxError (500).
  assert.equal(
    (
      await api("GET", "/appointments?search=%5B", {
        token: reception.accessToken,
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await api("GET", "/appointments?search=(a%2B)%2B%24", {
        token: reception.accessToken,
      })
    ).status,
    200,
  );

  const prefix = ok(
    await api("GET", "/audit?action=auth.", { token: admin.accessToken }),
  );
  assert.ok(prefix.meta.total > 0);
  const pattern = ok(
    await api("GET", "/audit?action=.*", { token: admin.accessToken }),
  );
  assert.equal(
    pattern.meta.total,
    0,
    "the audit action filter was compiled as a pattern",
  );
});

test("__proto__ and constructor keys in a body pollute nothing", async () => {
  const raw = `{"firstName":"Proto","lastName":"Case","gender":"male","dateOfBirth":"1975-05-05","mobile":"9876512399",
    "__proto__":{"polluted":"yes","isAdmin":true},"constructor":{"prototype":{"polluted2":"yes"}}}`;
  const res = await fetch(`${h.baseUrl}/api/v1/patients`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${reception.accessToken}`,
    },
    body: raw,
  });
  assert.ok(res.status < 500, `got ${res.status}`);
  assert.equal({}.polluted, undefined);
  assert.equal({}.isAdmin, undefined);
  assert.equal({}.polluted2, undefined);
});

test("names in emails are escaped: markup typed into a name or hospital name arrives as text", async () => {
  const hostile = await seedHospital(`XSS${seq}`, {
    name: "<b>Evil</b> General",
  });
  await seedUser(hostile, {
    role: "admin",
    email: `xss-admin-${uniq()}@sec.test`,
  });
  const hostileAdmin = ok(
    await signIn(
      (await models.UserModel.findOne({ hospitalId: hostile._id })).email,
    ),
  ).data;

  const email = `xss-${uniq()}@sec.test`;
  ok(
    await api("POST", "/users", {
      token: hostileAdmin.accessToken,
      body: {
        employeeId: `X${seq}`,
        firstName: "<img src=x onerror=alert(1)>",
        email,
        role: "nurse",
      },
    }),
    201,
  );
  const mail = await eventually(() => sentMail.find((m) => m.to === email));
  assert.ok(
    !mail.html.includes("<img"),
    "raw markup from a name reached the HTML body",
  );
  assert.ok(
    !mail.html.includes("<b>Evil"),
    "raw markup from a hospital name reached the HTML body",
  );
  assert.ok(mail.html.includes("&lt;img src=x onerror=alert(1)&gt;"));
  assert.ok(mail.html.includes("&lt;b&gt;Evil&lt;/b&gt; General"));
});

// ---- Mass assignment ----
test("creating a user ignores hospital, account-state and secret fields in the body", async () => {
  const otherHospital = await seedHospital(`MASS${seq}`);
  const email = `mass-${uniq()}@sec.test`;
  ok(
    await api("POST", "/users", {
      token: admin.accessToken,
      body: {
        employeeId: `M${seq}`,
        firstName: "Mass",
        email,
        role: "nurse",
        hospitalId: otherHospital.id,
        isActive: false,
        mustChangePassword: false,
        passwordHash: "$2a$04$notarealhash",
        failedLoginAttempts: -100,
        lockedUntil: null,
        isDeleted: true,
      },
    }),
    201,
  );
  const created = await models.UserModel.findOne({ email }).select(
    "+passwordHash",
  );
  assert.equal(String(created.hospitalId), hospitalA.id);
  assert.equal(created.mustChangePassword, true);
  assert.equal(created.isActive, true);
  assert.equal(created.isDeleted, false);
  assert.notEqual(created.passwordHash, "$2a$04$notarealhash");
});

test("a hospital cannot approve, reactivate or re-plan itself", async () => {
  const before = await models.HospitalModel.findById(hospitalA._id).lean();
  ok(
    await api("PATCH", "/hospital", {
      token: admin.accessToken,
      body: {
        name: "SECA Hospital Renamed",
        approvalStatus: "approved",
        isActive: true,
        code: "HACK",
        subscription: { planCode: "enterprise" },
        isDeleted: false,
      },
    }),
  );
  const afterUpdate = await models.HospitalModel.findById(hospitalA._id).lean();
  assert.equal(afterUpdate.name, "SECA Hospital Renamed");
  assert.equal(afterUpdate.code, before.code);
  assert.equal(
    afterUpdate.subscription?.planCode,
    before.subscription?.planCode,
  );
});

test("registering a patient ignores tenant, restriction and identifier fields in the body", async () => {
  const otherHospital = await seedHospital(`PMAS${seq}`);
  const body = ok(
    await api("POST", "/patients", {
      token: reception.accessToken,
      body: {
        firstName: "Assign",
        lastName: "Case",
        gender: "male",
        dateOfBirth: "1979-09-09",
        mobile: "9876512377",
        hospitalId: otherHospital.id,
        accessRestricted: true,
        patientId: "HACKED-001",
        isDeleted: true,
      },
    }),
    201,
  ).data;
  const { PatientModel } =
    await import("../../src/modules/patient/patient.model.js");
  const stored = await PatientModel.findById(body.id);
  assert.equal(String(stored.hospitalId), hospitalA.id);
  assert.equal(Boolean(stored.accessRestricted), false);
  assert.notEqual(stored.patientId, "HACKED-001");
  assert.equal(stored.isDeleted, false);
});

// ---- Headers, transport, errors ----
test("security headers: a deny-all CSP, nosniff, no framing, no server name, no HSTS off-production", async () => {
  const res = await fetch(`${h.baseUrl}/health`);
  assert.equal(res.headers.get("x-powered-by"), null);
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.match(
    res.headers.get("content-security-policy"),
    /default-src 'none'/,
  );
  assert.match(
    res.headers.get("content-security-policy"),
    /frame-ancestors 'none'/,
  );
  assert.equal(res.headers.get("strict-transport-security"), null);
  const health = await res.json();
  assert.equal(health.data.environment, undefined);
});

test("an oversized body is refused with the error envelope", async () => {
  const res = await api("POST", "/auth/login", {
    ip: "198.51.100.95",
    body: { email: "a@b.c", password: "x".repeat(3 * 1024 * 1024) },
  });
  assert.equal(res.status, 413);
  assert.equal(res.body.error.code, "PAYLOAD_TOO_LARGE");
});

test("the upload directory is not publicly served", async () => {
  assert.equal((await fetch(`${h.baseUrl}/uploads/.gitkeep`)).status, 404);
});

test("a request id is echoed only when it looks like one", async () => {
  const safe = await fetch(`${h.baseUrl}/health`, {
    headers: { "x-request-id": "req-abc12345" },
  });
  assert.equal(safe.headers.get("x-request-id"), "req-abc12345");
  const hostile = await fetch(`${h.baseUrl}/health`, {
    headers: { "x-request-id": "<script>alert(1)</script>" },
  });
  assert.notEqual(
    hostile.headers.get("x-request-id"),
    "<script>alert(1)</script>",
  );
});

test("a server fault in production says nothing about itself", async () => {
  const { DepartmentModel } =
    await import("../../src/modules/department/department.model.js");
  const leak = mock.method(DepartmentModel, "find", () => {
    throw new Error(
      "connect ECONNREFUSED mongodb://internal-host:27017 at DepartmentService.list",
    );
  });
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    const res = await api("GET", "/departments", { token: admin.accessToken });
    assert.equal(res.status, 500);
    assert.equal(res.body.error.message, "Internal server error");
    const text = JSON.stringify(res.body);
    assert.ok(
      !/mongodb|ECONNREFUSED|DepartmentService|stack/i.test(text),
      text,
    );
  } finally {
    process.env.NODE_ENV = previous;
    leak.mock.restore();
  }
});

// ---- Audit trail ----
test("no mutation path reaches an audit entry — query, document, replace or bulk", async () => {
  const { AuditLogModel } = models;
  const entry = await AuditLogModel.create({
    hospitalId: hospitalA._id,
    action: "test.immutable",
    description: "original",
  });
  const attempts = {
    updateOne: () =>
      AuditLogModel.updateOne({ _id: entry._id }, { description: "rewritten" }),
    updateMany: () =>
      AuditLogModel.updateMany(
        { _id: entry._id },
        { description: "rewritten" },
      ),
    findOneAndUpdate: () =>
      AuditLogModel.findOneAndUpdate(
        { _id: entry._id },
        { description: "rewritten" },
      ),
    replaceOne: () =>
      AuditLogModel.replaceOne(
        { _id: entry._id },
        { hospitalId: hospitalA._id, action: "x" },
      ),
    findOneAndReplace: () =>
      AuditLogModel.findOneAndReplace(
        { _id: entry._id },
        { hospitalId: hospitalA._id, action: "x" },
      ),
    deleteOne: () => AuditLogModel.deleteOne({ _id: entry._id }),
    deleteMany: () => AuditLogModel.deleteMany({ _id: entry._id }),
    findOneAndDelete: () => AuditLogModel.findOneAndDelete({ _id: entry._id }),
    documentSave: async () => {
      const doc = await AuditLogModel.findById(entry._id);
      doc.description = "rewritten";
      return doc.save();
    },
    documentDeleteOne: async () =>
      (await AuditLogModel.findById(entry._id)).deleteOne(),
    documentUpdateOne: async () =>
      (await AuditLogModel.findById(entry._id)).updateOne({
        description: "rewritten",
      }),
    bulkWrite: () =>
      AuditLogModel.bulkWrite([
        {
          updateOne: {
            filter: { _id: entry._id },
            update: { description: "rewritten" },
          },
        },
      ]),
  };
  for (const [name, attempt] of Object.entries(attempts)) {
    await assert.rejects(attempt(), /immutable/, `${name} was allowed`);
  }
  const still = await AuditLogModel.findById(entry._id).lean();
  assert.equal(still.description, "original");
});

test("no route updates or deletes the audit trail", async () => {
  const id = String((await models.AuditLogModel.findOne())._id);
  for (const method of ["PATCH", "PUT", "DELETE"]) {
    const res = await api(method, `/audit/${id}`, {
      token: admin.accessToken,
      body: {},
    });
    assert.equal(res.status, 404, method);
  }
});

// Uses sign-in because it is audited for every role.
test("a failed audit write does not fail the action it describes", async () => {
  const email = `auditgap-${uniq()}@sec.test`;
  await seedUser(hospitalA, { role: "nurse", email });
  const broken = mock.method(models.AuditLogModel, "create", async () => {
    throw new Error("audit store unavailable");
  });
  try {
    ok(await signIn(email));
    await eventually(() => broken.mock.callCount() > 0);
  } finally {
    broken.mock.restore();
  }
});

// ---- Realtime ----
async function handshake(token) {
  const { authenticateSocket, roomsFor } =
    await import("../../src/config/socket.js");
  const socket = {
    handshake: { auth: token === undefined ? {} : { token } },
    data: {},
  };
  await new Promise((resolve) => authenticateSocket(socket, resolve));
  return roomsFor(socket.data);
}

test("a socket joins its own user, hospital and role rooms — taken from the record, not the token", async () => {
  const rooms = await handshake(nurse.accessToken);
  assert.deepEqual(
    rooms.sort(),
    [
      `hospital:${hospitalA.id}`,
      `hospital:${hospitalA.id}:role:nurse`,
      `user:${nurse.user.id}`,
    ].sort(),
  );

  // Token claims naming another hospital and a stronger role must be ignored.
  const elsewhere = await seedHospital(`SOCK${seq}`);
  const claims = jwt.sign(
    { sub: nurse.user.id, hos: elsewhere.id, role: "admin", use: "access" },
    process.env.JWT_ACCESS_SECRET,
    { expiresIn: "5m" },
  );
  const claimRooms = await handshake(claims);
  assert.ok(
    !claimRooms.some((r) => r.includes(elsewhere.id)),
    "joined another hospital's rooms",
  );
  assert.ok(
    !claimRooms.includes(`hospital:${hospitalA.id}:role:admin`),
    "joined a role the account does not hold",
  );
});

test("sockets without a live account join no rooms", async () => {
  assert.deepEqual(await handshake(undefined), []);
  assert.deepEqual(await handshake("not-a-token"), []);
  assert.deepEqual(await handshake(nurse.refreshToken), []);

  const deactivated = await freshUser();
  await models.UserModel.updateOne(
    { _id: deactivated.user._id },
    { isActive: false },
  );
  assert.deepEqual(await handshake(deactivated.accessToken), []);

  const signedOut = await freshUser();
  ok(
    await api("POST", "/auth/logout", {
      body: { refreshToken: signedOut.refreshToken },
    }),
  );
  assert.deepEqual(await handshake(signedOut.accessToken), []);

  const suspended = await seedHospital(`SSUS${seq}`);
  const suspendedUser = await freshUser("nurse", suspended);
  await models.HospitalModel.updateOne(
    { _id: suspended._id },
    { isActive: false },
  );
  assert.deepEqual(await handshake(suspendedUser.accessToken), []);

  const temporary = await freshUser();
  await models.UserModel.updateOne(
    { _id: temporary.user._id },
    { mustChangePassword: true },
  );
  assert.deepEqual(await handshake(temporary.accessToken), []);
});

test("a critical-result event carries ids and escalation level, never the test or the value", async () => {
  const { criticalPayload } =
    await import("../../src/modules/laboratory/labEscalation.js");
  const payload = criticalPayload(
    {
      _id: "64b000000000000000000001",
      patientId: "64b000000000000000000002",
      orderNumber: "LAB-000001",
      testName: "Serum potassium",
      reportedAt: new Date(),
      results: [
        {
          name: "Potassium",
          valueText: "7.1",
          unit: "mmol/L",
          flag: "HH",
          isCritical: true,
        },
      ],
    },
    3,
  );
  assert.deepEqual(Object.keys(payload).sort(), [
    "level",
    "orderId",
    "patientId",
    "reportedAt",
  ]);
  assert.ok(!JSON.stringify(payload).includes("7.1"));
});
