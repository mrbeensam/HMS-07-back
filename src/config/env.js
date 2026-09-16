import dotenv from "dotenv";

dotenv.config();

function required(name) {
  const v = process.env[name];
  if (!v) throw new Error(`Missing env var: ${name}`);
  return v;
}

function optional(name, fallback) {
  return process.env[name] || fallback;
}

function num(name, fallback) {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

function bool(name, fallback = false) {
  const v = process.env[name];
  if (v === undefined || v === "") return fallback;
  return v === "true" || v === "1";
}

/** A whole number, zero allowed — unlike `num`, for which zero means "unset". */
function count(name, fallback) {
  const v = Number(process.env[name]);
  return process.env[name] !== undefined && process.env[name] !== "" && Number.isInteger(v) && v >= 0
    ? v
    : fallback;
}

const NODE_ENV = optional("NODE_ENV", "development");
const isProd = NODE_ENV === "production";

/**
 * The only place `process.env` is read. Everything else imports `env`.
 *
 * Required vars fail the boot rather than the first request — a hospital finding
 * out at 9am that the JWT secret was never set is a worse outcome than a
 * container that refuses to start.
 */
const env = Object.freeze({
  NODE_ENV,
  isProd,
  PORT: num("PORT", 5003),

  MONGODB_URI: required("MONGODB_URI"),
  CORS_ORIGIN: isProd ? required("CORS_ORIGIN") : optional("CORS_ORIGIN", ""),

  // ---- JWT ----
  JWT_ACCESS_SECRET: required("JWT_ACCESS_SECRET"),
  JWT_REFRESH_SECRET: required("JWT_REFRESH_SECRET"),
  JWT_ACCESS_EXPIRES_IN: optional("JWT_ACCESS_EXPIRES_IN", "15m"),
  JWT_REFRESH_EXPIRES_IN: optional("JWT_REFRESH_EXPIRES_IN", "7d"),
  JWT_ADMIN_SECRET: isProd
    ? required("JWT_ADMIN_SECRET")
    : optional("JWT_ADMIN_SECRET", "dev-platform-admin-secret"),

  // ---- Security ----
  LOGIN_MAX_ATTEMPTS: num("LOGIN_MAX_ATTEMPTS", 5),
  LOGIN_LOCK_MINUTES: num("LOGIN_LOCK_MINUTES", 15),
  MAX_DEVICES_PER_USER: num("MAX_DEVICES_PER_USER", 4),
  ENCRYPTION_KEY: optional("ENCRYPTION_KEY", ""),
  BCRYPT_ROUNDS: num("BCRYPT_ROUNDS", 12),

  // ---- Clinical safety ----
  // A critical lab value that nobody has acknowledged escalates. This is the
  // window before it does.
  CRITICAL_RESULT_ESCALATE_MINUTES: num("CRITICAL_RESULT_ESCALATE_MINUTES", 30),

  // ---- Email ----
  SMTP_HOST: optional("SMTP_HOST", ""),
  SMTP_PORT: num("SMTP_PORT", 587),
  SMTP_USER: optional("SMTP_USER", ""),
  SMTP_PASS: optional("SMTP_PASS", ""),
  EMAIL_FROM: optional("EMAIL_FROM", "noreply@hms.local"),
  PLATFORM_ADMIN_EMAIL: optional("PLATFORM_ADMIN_EMAIL", ""),

  // ---- App ----
  FRONTEND_URL: optional("FRONTEND_URL", "http://localhost:8082"),
  MAX_FILE_SIZE: num("MAX_FILE_SIZE", 10 * 1024 * 1024),
  UPLOAD_DIR: optional("UPLOAD_DIR", "uploads"),

  // ---- Subscription (multi-tenant) ----
  ENFORCE_SUBSCRIPTION: bool("ENFORCE_SUBSCRIPTION", false),
  SUBSCRIPTION_GRACE_DAYS: num("SUBSCRIPTION_GRACE_DAYS", 7),

  // ---- Backups (docs/BACKUPS.md) ----
  // Nightly backups run only when a passphrase is set: a backup holds every
  // patient record, and is never written unencrypted.
  BACKUP_ENCRYPTION_KEY: optional("BACKUP_ENCRYPTION_KEY", ""),
  BACKUP_CRON: optional("BACKUP_CRON", "0 21 * * *"),
  BACKUP_RETENTION_DAYS: num("BACKUP_RETENTION_DAYS", 30),
  // Failure alerts only. The backup itself is never emailed.
  BACKUP_EMAIL: optional("BACKUP_EMAIL", ""),
  // Destinations, in order of preference: Google Drive, then a local directory.
  GOOGLE_DRIVE_CLIENT_ID: optional("GOOGLE_DRIVE_CLIENT_ID", ""),
  GOOGLE_DRIVE_CLIENT_SECRET: optional("GOOGLE_DRIVE_CLIENT_SECRET", ""),
  GOOGLE_DRIVE_REFRESH_TOKEN: optional("GOOGLE_DRIVE_REFRESH_TOKEN", ""),
  BACKUP_DRIVE_FOLDER: optional("BACKUP_DRIVE_FOLDER", "HMS Backups"),
  BACKUP_DIR: optional("BACKUP_DIR", ""),

  // ---- Network ----
  // Proxies between the internet and this process. Render puts one load
  // balancer in front of a web service. Wrong in either direction breaks the
  // rate limiters and the audit trail's client IP — see app.js.
  TRUST_PROXY_HOPS: count("TRUST_PROXY_HOPS", 1),
});

// Three token kinds, three secrets. A shared value would let one kind verify as
// another wherever the `use` claim is not checked, now or in some future route,
// so production refuses to boot on it rather than relying on every verify
// remembering.
if (
  isProd &&
  new Set([env.JWT_ACCESS_SECRET, env.JWT_REFRESH_SECRET, env.JWT_ADMIN_SECRET]).size !== 3
) {
  throw new Error("JWT_ACCESS_SECRET, JWT_REFRESH_SECRET and JWT_ADMIN_SECRET must all differ");
}

export { env };
