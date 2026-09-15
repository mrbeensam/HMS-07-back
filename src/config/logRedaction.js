/**
 * Everything the process log must never contain.
 *
 * Applied to the ROOT logger, not to pino-http alone. pino-http ignores its own
 * `redact` option when handed an existing logger, so a list configured there
 * looked like protection and redacted nothing. Here it covers the request
 * logger, every service's `logger.error({ err, ... })`, and anything a future
 * caller passes in.
 *
 * pino's `*` matches exactly one level, so each secret is listed at the top
 * level, one level down (`{ body: { password } }`) and at the request-log
 * shapes explicitly.
 */
const SECRET_KEYS = [
  "password",
  "newPassword",
  "currentPassword",
  "passwordHash",
  "tempPassword",
  "temporaryPassword",
  "token",
  "accessToken",
  "refreshToken",
  "resetCode",
  "resetCodeHash",
  "code",
  "authorization",
  "cookie",
  "MONGODB_URI",
  "JWT_ACCESS_SECRET",
  "JWT_REFRESH_SECRET",
  "JWT_ADMIN_SECRET",
  "SMTP_PASS",
];

// `code` only inside a body: at the top level of a log line and on `err` it is
// an error code ("ECONNREFUSED", "RESET_CODE_INVALID"), which is the useful
// part of the line.
const TOP_LEVEL_EXEMPT = new Set(["code"]);

export const REDACT_PATHS = Object.freeze([
  ...SECRET_KEYS.filter((k) => !TOP_LEVEL_EXEMPT.has(k)),
  ...SECRET_KEYS.filter((k) => !TOP_LEVEL_EXEMPT.has(k)).map((k) => `*.${k}`),
  "req.headers.authorization",
  "req.headers.cookie",
  "req.body.password",
  "req.body.newPassword",
  "req.body.currentPassword",
  "req.body.refreshToken",
  "req.body.code",
  "body.code",
  "res.headers['set-cookie']",
]);

export const REDACT_CENSOR = "[redacted]";
