/**
 * Hospital self-registration with AUTO_APPROVE_HOSPITALS on: a verified
 * administrator can sign in at once, on a trial.
 */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { startHarness, ok } from "./harness.js";

let h;
let models;
let hashRegistrationCode;
let ipSeq = 0;

before(async () => {
  process.env.AUTO_APPROVE_HOSPITALS = "true";
  process.env.TRIAL_DAYS = "14";
  h = await startHarness();
  ({ hashRegistrationCode } =
    await import("../../src/modules/registration/registration.service.js"));
  models = {
    Hospital: (await import("../../src/modules/hospital/hospital.model.js"))
      .HospitalModel,
    EmailVerification: (
      await import("../../src/modules/registration/emailVerification.model.js")
    ).EmailVerificationModel,
  };
});

after(async () => {
  await h?.stop();
});

const freshIp = () => `203.0.113.${100 + (ipSeq += 1)}`;
const uniq = () => Math.random().toString(36).slice(2, 8);
const PASSWORD = "Kestrel-Harbour-42";

const api = (method, path, { body, token, ip } = {}) =>
  h.api(method, `/api/v1${path}`, {
    body,
    token,
    headers: ip ? { "X-Forwarded-For": ip } : {},
  });

async function register(email, ip, name) {
  ok(await api("POST", "/auth/register/code", { body: { email }, ip }));
  const code = "731846";
  await models.EmailVerification.updateOne(
    { email, purpose: "hospital-registration" },
    { codeHash: hashRegistrationCode(email, code) },
  );
  return api("POST", "/auth/register", {
    body: {
      code,
      hospital: {
        name,
        phone: "9876543210",
        address: { city: "Mysuru", state: "Karnataka" },
      },
      admin: { firstName: "Arjun", email, password: PASSWORD },
    },
    ip,
  });
}

test("a verified hospital is approved at once, on a trial, and its admin can sign in straight away", async () => {
  const ip = freshIp();
  const email = `auto-${uniq()}@reg.test`;
  const res = ok(await register(email, ip, "Instant Care Hospital"), 201);
  assert.equal(res.data.hospital.approvalStatus, "approved");
  assert.match(res.message, /ready/);

  const hospital = await models.Hospital.findById(res.data.hospital.id);
  assert.ok(hospital.approvedAt, "approvedAt not stamped");
  assert.equal(hospital.subscription.status, "trial");
  const trialDays =
    (hospital.subscription.trialEndsAt.getTime() - Date.now()) / 86_400_000;
  assert.ok(trialDays > 13.9 && trialDays <= 14, `trial is ${trialDays} days`);

  const login = ok(
    await api("POST", "/auth/login", {
      body: {
        identifier: email,
        password: PASSWORD,
        deviceId: "auto-device-1",
      },
      ip,
    }),
  );
  assert.equal(login.data.user.role, "admin");
  assert.equal(login.data.hospital.id, res.data.hospital.id);
});

test("one email cannot register hospitals back to back", async () => {
  const ip = freshIp();
  const email = `auto-${uniq()}@reg.test`;
  ok(await register(email, ip, "First Auto Hospital"), 201);

  const again = await register(email, ip, "Second Auto Hospital");
  assert.equal(again.status, 409);
  assert.equal(again.body.error.code, "REGISTRATION_TOO_SOON");
  assert.equal(
    await models.Hospital.countDocuments({ name: "Second Auto Hospital" }),
    0,
  );
});
