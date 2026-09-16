import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import jwt from "jsonwebtoken";

/**
 * Every targeted rate limit in one place, so the keys can be read side by side.
 *
 * The keying is the design. A whole hospital sits behind one public address,
 * so a per-IP limit strict enough to stop an attacker would lock out the day
 * shift at handover. Each limiter is therefore keyed on what the attacker has
 * to vary to make progress — the account being tried, the token being
 * replayed, the signed-in user — with a coarse per-IP ceiling only where the
 * attacker is the one choosing the account.
 *
 * `req.ip` is correct only because `trust proxy` is set to the real number of
 * proxy hops in front of the API (see TRUST_PROXY_HOPS). Set too high, a caller
 * can forge X-Forwarded-For and walk through every limiter here.
 */

function refused(message) {
  return (_req, res) =>
    res.status(429).json({
      success: false,
      error: { code: "TOO_MANY_REQUESTS", message },
    });
}

const ip = (req) => ipKeyGenerator(req.ip || "");

/**
 * The account being tried: an email or an employee ID, whichever was typed.
 * Only a string counts. `{ "$gt": "" }` is refused by validation downstream.
 */
const emailOf = (req) => {
  const value = typeof req.body?.identifier === "string" ? req.body.identifier : req.body?.email;
  return typeof value === "string" ? value.trim().toLowerCase().slice(0, 254) : "";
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

/**
 * Failed credential checks from one address, across every account.
 *
 * The per-account limiter above does nothing against spraying one common
 * password across the staff directory — each address is a fresh key. Only
 * failures count, so a hospital's worth of successful sign-ins at shift change
 * never approaches it.
 */
export const credentialFailureLimiter = rateLimit({
  ...common,
  windowMs: 15 * 60_000,
  limit: 100,
  skipSuccessfulRequests: true,
  keyGenerator: ip,
  handler: refused("Too many failed sign-in attempts from this network. Wait and try again."),
});

/**
 * Reset emails for one address. Each request mails a real inbox, so without
 * this the endpoint is a free way to flood a colleague's email — and to issue
 * fresh codes to guess against.
 */
export const resetRequestLimiter = rateLimit({
  ...common,
  windowMs: 60 * 60_000,
  limit: 5,
  keyGenerator: (req) => `${ip(req)}|${emailOf(req)}`,
  handler: refused("Too many reset requests. Check your email, or try again in an hour."),
});

/**
 * Refresh, keyed on the account the token claims.
 *
 * The claim is read WITHOUT verification — it only chooses a bucket. Forging
 * it moves an attacker into another bucket and the signature check still
 * refuses them. A ward tablet refreshes every fifteen minutes, so this ceiling
 * is far above honest use.
 */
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

/**
 * Guessing a current password with a stolen access token. Keyed on the user,
 * because that is the account at risk wherever the requests come from.
 */
export const passwordChangeLimiter = rateLimit({
  ...common,
  windowMs: 15 * 60_000,
  limit: 10,
  keyGenerator: (req) => `user:${req.user?.id || ip(req)}`,
  handler: refused("Too many password change attempts. Wait a few minutes."),
});

/**
 * Wristband and tube scans, per user.
 *
 * A scan resolves a hospital number to a name and allergy strip. Enumerating
 * hospital numbers through it is the one way to walk the patient list without
 * the list permission. Two a second sustained is well beyond a nurse with a
 * scanner on a drug round.
 */
export const scanLimiter = rateLimit({
  ...common,
  windowMs: 60_000,
  limit: 120,
  keyGenerator: (req) => `user:${req.user?.id || ip(req)}`,
  handler: refused("Too many scans in a minute. Wait a moment and scan again."),
});

const EXPORT_FORMATS = new Set(["csv", "xlsx", "pdf"]);

/**
 * Exports — CSV, Excel and PDF — per user. A report runs aggregate queries
 * over the whole range and an export builds a file on top; a script pulling
 * exports in a loop is a denial of service against the hospital's own
 * database, and on-screen reports are not affected.
 *
 * A refused export (a department of another hospital, a range too long) ran
 * no query and builds no file, so it does not use up the allowance.
 */
export const exportLimiter = rateLimit({
  ...common,
  windowMs: 15 * 60_000,
  limit: 30,
  skip: (req) => !EXPORT_FORMATS.has(req.query?.format),
  skipFailedRequests: true,
  keyGenerator: (req) => `user:${req.user?.id || ip(req)}`,
  handler: refused("Too many exports. Wait a few minutes before exporting again."),
});
