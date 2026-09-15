import { randomUUID } from "node:crypto";

/**
 * A caller's own request id is kept only when it looks like one. It is written
 * into the audit trail and every log line, so an unbounded header was a way to
 * put arbitrary text — or a megabyte of it — into both.
 */
const SAFE_REQUEST_ID = /^[A-Za-z0-9._:-]{8,128}$/;

/**
 * Gives every request an id and a client IP before anything logs.
 *
 * The audit trail stamps both. When a consultant asks "who opened my patient's
 * record at 02:40", the answer has to be a specific request from a specific
 * machine, not "someone on the hospital network".
 *
 * The IP is `req.ip`, which honours `trust proxy`. It used to be the FIRST
 * X-Forwarded-For entry, which is whatever the caller chose to send — so the
 * machine named in the audit trail was the one the person being audited typed.
 */
function requestContextProvider(req, res, next) {
  const incoming = req.headers["x-request-id"];
  req.id = typeof incoming === "string" && SAFE_REQUEST_ID.test(incoming) ? incoming : randomUUID();
  req.clientIp = req.ip || req.socket?.remoteAddress || "";
  res.setHeader("x-request-id", req.id);
  next();
}

export { requestContextProvider };
