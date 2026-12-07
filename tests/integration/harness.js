import { MongoMemoryReplSet } from "mongodb-memory-server";

/**
 * Boots the real Express app against an in-memory replica set (services use transactions).
 * Env is set before src/config/env.js is imported, since it reads process.env once.
 */
export async function startHarness() {
  const replSet = await MongoMemoryReplSet.create({
    replSet: {
      count: 1,
      storageEngine: "wiredTiger",
      // Newer mongod refuses the library's 500ms election timeout unless the
      // heartbeat is shorter still.
      configSettings: { heartbeatIntervalMillis: 100 },
    },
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
  // Never send real email from tests: dotenv would otherwise pick up the
  // developer's SMTP login from .env and mail every fake test address.
  // `??=` keeps what a suite set on purpose (security.int mocks the transport);
  // dotenv never overrides a variable that is already present, even empty.
  for (const key of [
    "SMTP_HOST",
    "SMTP_USER",
    "SMTP_PASS",
    "PLATFORM_ADMIN_EMAIL",
    "BACKUP_EMAIL",
  ]) {
    process.env[key] ??= "";
  }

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

/** Polls until `check` is truthy; needed because audit writes are fire-and-forget. */
export async function eventually(
  check,
  { timeoutMs = 3000, everyMs = 50 } = {},
) {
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
