import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { startHarness, ok } from "./harness.js";

let h;

before(async () => {
  h = await startHarness();
});

after(async () => {
  await h?.stop();
});

test("the app boots and reports itself healthy with a live database", async () => {
  const body = ok(await h.api("GET", "/health"));
  assert.equal(body.data.status, "ok");
  assert.equal(body.data.db, "connected");
  assert.equal(typeof body.data.uptimeSeconds, "number");
});

test("the v1 namespace answers", async () => {
  const body = ok(await h.api("GET", "/api/v1"));
  assert.equal(body.success, true);
  assert.equal(body.data.version, "v1");
});

test("an unknown route returns the error envelope, not an HTML page", async () => {
  const res = await h.api("GET", "/api/v1/does-not-exist");
  assert.equal(res.body.success, false);
  assert.ok(typeof res.body.error.code === "string");
  assert.ok(typeof res.body.error.message === "string");
});

// The tenant gate sits on the whole /api/v1 namespace, so an anonymous caller
// is stopped before the router can tell them whether a path exists. That is
// deliberate: a 404 here would let anyone map the API surface, including the
// routes that are only present in some deployments. An authenticated caller
// passes the gate and gets a real 404 — covered in access.int.test.js.
test("an unknown route does not reveal itself to an anonymous caller", async () => {
  const res = await h.api("GET", "/api/v1/does-not-exist");
  assert.equal(res.status, 401);
});

test("an unknown route outside the gated namespace still 404s plainly", async () => {
  const res = await h.api("GET", "/nope");
  assert.equal(res.status, 404);
  assert.equal(res.body.error.code, "NOT_FOUND");
});

test("malformed JSON is the caller's fault, not a 500", async () => {
  const res = await fetch(`${h.baseUrl}/api/v1`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{ not json",
  });
  assert.ok(res.status >= 400 && res.status < 500, `got ${res.status}`);
  const body = await res.json();
  assert.equal(body.success, false);
});

test("every response carries a request id for the audit trail to reference", async () => {
  const res = await fetch(`${h.baseUrl}/health`);
  assert.ok(res.headers.get("x-request-id"), "no x-request-id header");
});

test("security headers are set and the server does not name itself", async () => {
  const res = await fetch(`${h.baseUrl}/health`);
  assert.equal(res.headers.get("x-powered-by"), null);
  assert.ok(res.headers.get("x-content-type-options"), "helmet not applied");
});

test("the hospital scoping tripwire refuses an unscoped query rather than returning everything", async () => {
  const { requireHospital } = await import(
    "../../src/modules/common/shared-crud/resourceRepositoryHelpers.js"
  );
  assert.throws(
    () => requireHospital(undefined, "test.query"),
    /refusing to run an unscoped tenant query/,
  );
  assert.throws(() => requireHospital("", "test.query"), /hospitalId is required/);
  assert.equal(requireHospital("abc", "test.query"), "abc");
});

test("the per-hospital sequence generator is atomic and gapless", async () => {
  const mongoose = h.mongoose;
  const { nextSequence, nextFormattedId } = await import(
    "../../src/modules/common/counter.model.js"
  );
  const hospitalId = new mongoose.Types.ObjectId();

  // Fired together, not in sequence — this is what two reception desks
  // registering at the same moment actually looks like.
  const results = await Promise.all(
    Array.from({ length: 25 }, () => nextSequence(hospitalId, "patient")),
  );
  const unique = new Set(results);
  assert.equal(unique.size, 25, "the counter handed out a duplicate");
  assert.equal(Math.min(...results), 1);
  assert.equal(Math.max(...results), 25);

  const id = await nextFormattedId(hospitalId, "opd", "OPD");
  assert.match(id, /^OPD-\d{6}$/);
});

test("two hospitals do not share a counter", async () => {
  const mongoose = h.mongoose;
  const { nextSequence } = await import("../../src/modules/common/counter.model.js");
  const a = new mongoose.Types.ObjectId();
  const b = new mongoose.Types.ObjectId();

  assert.equal(await nextSequence(a, "patient"), 1);
  assert.equal(await nextSequence(a, "patient"), 2);
  // A fresh hospital starts at 1 regardless of what the other has issued.
  assert.equal(await nextSequence(b, "patient"), 1);
});

test("transactions are available — admission and billing depend on them", async () => {
  const { txSupported } = await import("../../src/config/db.js");
  assert.equal(txSupported(), true, "harness did not come up as a replica set");
});
