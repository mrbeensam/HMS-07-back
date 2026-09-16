import { randomUUID } from "node:crypto";

// A caller's request id is kept only if well-formed; it goes into audit and logs verbatim.
const SAFE_REQUEST_ID = /^[A-Za-z0-9._:-]{8,128}$/;

/**
 * Gives every request an id and client IP before anything logs; the audit trail stamps both.
 * Uses `req.ip` (honours `trust proxy`), never the caller-controlled first X-Forwarded-For entry.
 */
function requestContextProvider(req, res, next) {
  const incoming = req.headers["x-request-id"];
  req.id =
    typeof incoming === "string" && SAFE_REQUEST_ID.test(incoming)
      ? incoming
      : randomUUID();
  req.clientIp = req.ip || req.socket?.remoteAddress || "";
  res.setHeader("x-request-id", req.id);
  next();
}

export { requestContextProvider };
