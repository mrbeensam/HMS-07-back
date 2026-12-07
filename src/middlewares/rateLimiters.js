import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import jwt from "jsonwebtoken";

/**
 * Targeted rate limits, keyed by account/token/user since a whole hospital shares one IP.
 * `req.ip` relies on TRUST_PROXY_HOPS being exact; too high lets X-Forwarded-For be forged.
 */
function refused(message) {
  return (_req, res) =>
    res.status(429).json({
      success: false,
      error: { code: "TOO_MANY_REQUESTS", message },
    });
}

const ip = (req) => ipKeyGenerator(req.ip || "");

/** The identifier being tried (email or employee ID); non-strings key as empty. */
const emailOf = (req) => {
  const value =
    typeof req.body?.identifier === "string"
      ? req.body.identifier
      : req.body?.email;
  return typeof value === "string"
    ? value.trim().toLowerCase().slice(0, 254)
    : "";
};

const common = { standardHeaders: "draft-7", legacyHeaders: false };

/** Login, reset and the hospital picker: one account from one address. */
export const credentialLimiter = rateLimit({
  ...common,
  windowMs: 15 * 60_000,
  limit: 20,
  keyGenerator: (req) => `${ip(req)}|${emailOf(req)}`,
  handler: refused("Too many attempts. Wait a few minutes and try again."),
});

/** Failed sign-ins per IP across all accounts, against password spraying. Successes do not count. */
export const credentialFailureLimiter = rateLimit({
  ...common,
  windowMs: 15 * 60_000,
  limit: 100,
  skipSuccessfulRequests: true,
  keyGenerator: ip,
  handler: refused(
    "Too many failed sign-in attempts from this network. Wait and try again.",
  ),
});

/** Reset requests per email, against inbox flooding and fresh codes to guess. */
export const resetRequestLimiter = rateLimit({
  ...common,
  windowMs: 60 * 60_000,
  limit: 5,
  keyGenerator: (req) => `${ip(req)}|${emailOf(req)}`,
  handler: refused(
    "Too many reset requests. Check your email, or try again in an hour.",
  ),
});

/** Registration codes per address, against inbox flooding. */
export const registrationCodeLimiter = rateLimit({
  ...common,
  windowMs: 60 * 60_000,
  limit: 5,
  keyGenerator: (req) => `${ip(req)}|${emailOf(req)}`,
  handler: refused(
    "Too many codes requested. Check your email, or try again in an hour.",
  ),
});

/** Registrations per network; each one creates a hospital, so few are ever legitimate. */
export const registrationLimiter = rateLimit({
  ...common,
  windowMs: 60 * 60_000,
  limit: 20,
  keyGenerator: ip,
  handler: refused("Too many registration attempts. Try again later."),
});

/** Refresh keyed on the token's claimed `sub`, decoded unverified only to pick a bucket. */
export const refreshLimiter = rateLimit({
  ...common,
  windowMs: 15 * 60_000,
  limit: 60,
  keyGenerator: (req) => {
    const token = req.body?.refreshToken;
    const sub = typeof token === "string" ? jwt.decode(token)?.sub : "";
    return `${ip(req)}|${typeof sub === "string" ? sub.slice(0, 24) : ""}`;
  },
  handler: refused("Too many session refreshes. Sign in again."),
});

/** Password changes per user, against guessing the current password with a stolen token. */
export const passwordChangeLimiter = rateLimit({
  ...common,
  windowMs: 15 * 60_000,
  limit: 10,
  keyGenerator: (req) => `user:${req.user?.id || ip(req)}`,
  handler: refused("Too many password change attempts. Wait a few minutes."),
});

/** Scans per user, against enumerating patients by hospital number. */
export const scanLimiter = rateLimit({
  ...common,
  windowMs: 60_000,
  limit: 120,
  keyGenerator: (req) => `user:${req.user?.id || ip(req)}`,
  handler: refused("Too many scans in a minute. Wait a moment and scan again."),
});

const EXPORT_FORMATS = new Set(["csv", "xlsx", "pdf"]);

/** File exports per user (expensive queries). On-screen reports and failed exports are not counted. */
export const exportLimiter = rateLimit({
  ...common,
  windowMs: 15 * 60_000,
  limit: 30,
  skip: (req) => !EXPORT_FORMATS.has(req.query?.format),
  skipFailedRequests: true,
  keyGenerator: (req) => `user:${req.user?.id || ip(req)}`,
  handler: refused(
    "Too many exports. Wait a few minutes before exporting again.",
  ),
});
