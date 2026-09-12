import { MongoMemoryReplSet } from "mongodb-memory-server";

/**
 * Boots the real Express app against an in-memory MongoDB replica set.
 *
 * A replica set rather than a standalone because admission, discharge,
 * dispensing and billing open transactions, and a standalone mongod rejects
 * those outright — tests would pass on a code path production never takes.
 *
 * Env is pinned BEFORE `src/config/env.js` is imported, because that module
 * reads process.env once at import time and freezes the result.
 */
export async function startHarness() {
  const replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: "wiredTiger" },
  });
  const uri = replSet.getUri();

  process.env.NODE_ENV = "test";
  process.env.MONGODB_URI = uri;
  process.env.JWT_ACCESS_SECRET = "test-access-secret-not-used-anywhere-real";
  process.env.JWT_REFRESH_SECRET = "test-refresh-secret-not-used-anywhere-real";
  process.env.JWT_ADMIN_SECRET = "test-admin-secret-not-used-anywhere-real";
  process.env.BCRYPT_ROUNDS = "4"; // speed; production uses 12
  process.env.CORS_ORIGIN = "";
  process.env.UPLOAD_DIR = "uploads";

  const { connectDb } = await import("../../src/config/db.js");
  const { app } = await import("../../src/app.js");
  const mongoose = (await import("mongoose")).default;

  await connectDb(uri);

  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  /** Thin fetch wrapper that always returns `{ status, body }`. */
  async function api(method, pathname, { body, token, headers = {} } = {}) {
    const res = await fetch(`${baseUrl}${pathname}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = { raw: text };
    }
    return { status: res.status, body: parsed };
  }

  async function stop() {
    await new Promise((resolve) => server.close(resolve));
    await mongoose.disconnect();
    await replSet.stop();
  }

  return { api, baseUrl, server, mongoose, uri, stop };
}

/**
 * Waits for `check` to return a truthy value.
 *
 * Audit writes are deliberately fire-and-forget — a clinical action must not
 * fail because a log insert was slow — so a test asserting immediately after
 * the action is racing the write. Polling asserts what the design actually
 * promises: the entry lands shortly, not synchronously. A fixed sleep would
 * either be flaky or slow; this is neither.
 */
export async function eventually(check, { timeoutMs = 3000, everyMs = 50 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  for (;;) {
    last = await check();
    if (last) return last;
    if (Date.now() > deadline) {
      throw new Error(`Condition did not become true within ${timeoutMs}ms`);
    }
    await new Promise((r) => setTimeout(r, everyMs));
  }
}

/** Asserts a response status, printing the body when it does not match. */
export function ok(res, expected = 200) {
  if (res.status !== expected) {
    throw new Error(
      `Expected ${expected}, got ${res.status}: ${JSON.stringify(res.body)}`,
    );
  }
  return res.body;
}
