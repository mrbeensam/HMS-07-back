/**
 * Keys the process log must never contain. Applied to the ROOT logger: pino-http
 * ignores its own `redact` option when handed an existing logger.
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

// `code` is redacted only inside a body: at the top level and on `err` it is an
// error code, which is the useful part of the line
const TOP_LEVEL_EXEMPT = new Set(["code"]);

// pino's `*` matches exactly one level, so each key is listed bare, as `*.key`,
// and at the request-log shapes explicitly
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
