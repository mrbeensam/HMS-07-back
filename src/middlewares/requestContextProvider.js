import { randomUUID } from "node:crypto";

/**
 * Gives every request an id and a client IP before anything logs.
 *
 * The audit trail stamps both. When a consultant asks "who opened my patient's
 * record at 02:40", the answer has to be a specific request from a specific
 * machine, not "someone on the hospital network".
 */
function requestContextProvider(req, res, next) {
  req.id = req.headers["x-request-id"] || randomUUID();
  req.clientIp =
    (req.headers["x-forwarded-for"] || "").split(",")[0].trim() ||
    req.socket?.remoteAddress ||
    "";
  res.setHeader("x-request-id", req.id);
  next();
}

export { requestContextProvider };
