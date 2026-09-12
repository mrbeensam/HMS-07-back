/**
 * The success envelope. Every 2xx body in this API is
 *   { success: true, data?, meta?, message? }
 * and every error body is
 *   { success: false, error: { code, message, details? } }
 * so the client has exactly one shape to parse.
 */
function sendSuccess(res, { statusCode = 200, data, meta, message } = {}) {
  const payload = { success: true };
  if (typeof message === "string" && message.length > 0) payload.message = message;
  if (typeof data !== "undefined") payload.data = data;
  if (typeof meta !== "undefined") payload.meta = meta;
  return res.status(statusCode).json(payload);
}

function sendNoContent(res) {
  return res.status(204).send();
}

export { sendSuccess, sendNoContent };
