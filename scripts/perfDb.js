/**
 * The database the volume seed and the performance run share.
 *
 * An in-memory replica set — mongodb-memory-server, as the integration harness
 * uses — but with a fixed data directory and port, so a year of generated
 * hospital survives between `npm run perf:seed` and `npm run perf`. Seeding
 * several million documents takes minutes; re-generating them for every
 * measurement would make before/after comparisons slow enough that nobody runs
 * them.
 *
 * A replica set rather than a standalone for the same reason as the harness:
 * the services open transactions, and a standalone takes a different code path.
 *
 * Nothing here ever connects to anything but the mongod it started itself.
 * `pinEnv` sets every variable `src/config/env.js` reads BEFORE that module is
 * imported; dotenv never overrides a variable that is already set, so a local
 * `.env` pointing at a real cluster cannot leak into these processes.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const PERF_DB_DIR = process.env.PERF_DB_DIR || path.join(os.tmpdir(), "hms-perf-db");
export const MANIFEST_PATH = `${PERF_DB_DIR}.manifest.json`;
const PORT = Number(process.env.PERF_DB_PORT) || 28417;

/** Refuses any URI that is not this machine. The last line of defence. */
export function assertLocalUri(uri) {
  if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)[:/]/.test(String(uri))) {
    throw new Error(`Refusing to use a non-local database for performance work: ${uri}`);
  }
  return uri;
}

export function pinEnv(uri, { nodeEnv = "test" } = {}) {
  assertLocalUri(uri);
  Object.assign(process.env, {
    NODE_ENV: nodeEnv,
    MONGODB_URI: uri,
    JWT_ACCESS_SECRET: "perf-access-secret-not-used-anywhere-real",
    JWT_REFRESH_SECRET: "perf-refresh-secret-not-used-anywhere-real",
    JWT_ADMIN_SECRET: "perf-admin-secret-not-used-anywhere-real",
    JWT_ACCESS_EXPIRES_IN: "4h",
    CORS_ORIGIN: "http://localhost",
    BCRYPT_ROUNDS: "12",
    UPLOAD_DIR: `${PERF_DB_DIR}-uploads`,
    SMTP_HOST: "",
    SMTP_USER: "",
    SMTP_PASS: "",
    EMAIL_FROM: "perf@hms.invalid",
    PLATFORM_ADMIN_EMAIL: "",
    BACKUP_EMAIL: "",
    ENCRYPTION_KEY: "",
    FRONTEND_URL: "http://localhost",
    ENFORCE_SUBSCRIPTION: "false",
  });
}

/**
 * Start (or restart) the replica set on the shared data directory.
 *
 * `fresh` wipes it first. The WiredTiger cache is capped because the default —
 * half of RAM — assumes a dedicated server, and this runs beside an editor,
 * browsers and other test processes; the cap is also closer to what a
 * mid-tier managed cluster actually gives a database.
 */
export async function startPerfReplSet({ fresh = false, cacheSizeGB = Number(process.env.PERF_WT_CACHE_GB) || 1.5 } = {}) {
  const { MongoMemoryReplSet } = await import("mongodb-memory-server");
  if (fresh) {
    fs.rmSync(PERF_DB_DIR, { recursive: true, force: true });
    fs.rmSync(MANIFEST_PATH, { force: true });
  }
  fs.mkdirSync(PERF_DB_DIR, { recursive: true });

  const replSet = await MongoMemoryReplSet.create({
    replSet: { name: "hmsperf", count: 1, storageEngine: "wiredTiger" },
    instanceOpts: [
      {
        dbPath: PERF_DB_DIR,
        port: PORT,
        storageEngine: "wiredTiger",
        args: ["--wiredTigerCacheSizeGB", String(cacheSizeGB)],
      },
    ],
  });
  const uri = assertLocalUri(replSet.getUri("hms_perf"));

  return {
    uri,
    cacheSizeGB,
    // Never clean up: the data directory is the point.
    stop: () => replSet.stop({ doCleanup: false, force: false }),
  };
}

export function readManifest() {
  try {
    return JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
  } catch {
    return null;
  }
}

export function writeManifest(manifest) {
  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2));
}
