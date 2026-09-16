import { AppError } from "../utils/AppError.js";
import { logger } from "../config/logger.js";

const STATUS_CODE_TO_ERROR_CODE = {
  400: "BAD_REQUEST",
  401: "UNAUTHORIZED",
  403: "FORBIDDEN",
  404: "NOT_FOUND",
  409: "CONFLICT",
  410: "GONE",
  413: "PAYLOAD_TOO_LARGE",
  422: "UNPROCESSABLE_ENTITY",
  423: "LOCKED",
  429: "TOO_MANY_REQUESTS",
  500: "INTERNAL_SERVER_ERROR",
};

function getErrorCode(statusCode, err, isAppError) {
  if (isAppError && typeof err.code === "string" && err.code.length > 0) {
    return err.code;
  }
  return STATUS_CODE_TO_ERROR_CODE[statusCode] || "UNKNOWN_ERROR";
}

const isClientStatus = (s) => Number.isInteger(s) && s >= 400 && s < 500;

/** Maps MulterError (which has no HTTP status) to a 4xx instead of a 500. */
function uploadError(err) {
  if (!err || err.name !== "MulterError") return null;
  switch (err.code) {
    case "LIMIT_FILE_SIZE":
      return {
        status: 413,
        message:
          "That file is too large. Take the photo again at a lower resolution.",
      };
    case "LIMIT_UNEXPECTED_FILE":
      return { status: 400, message: "Unexpected file field in the upload." };
    case "LIMIT_FILE_COUNT":
      return { status: 400, message: "Too many files in one upload." };
    default:
      return { status: 400, message: "That upload could not be read." };
  }
}

function clientBodyMessage(err) {
  if (err.type === "entity.too.large")
    return "That request is too large. Split it into smaller batches.";
  if (err.type === "entity.parse.failed" || err instanceof SyntaxError)
    return "The request body is not valid JSON.";
  return "The request could not be read.";
}

function errorHandler(err, _req, res, _next) {
  const isAppError = err instanceof AppError;

  // Duplicate key → 409 with field names only; echoing keyValue would allow enumeration.
  if (!isAppError && err && err.code === 11000) {
    return res.status(409).json({
      success: false,
      error: {
        code: "CONFLICT",
        message: "A record with that value already exists",
        details: { fields: Object.keys(err.keyValue || {}) },
      },
    });
  }

  if (!isAppError && err && err.name === "ValidationError" && err.errors) {
    return res.status(400).json({
      success: false,
      error: {
        code: "VALIDATION_ERROR",
        message: "Some values could not be saved",
        details: {
          issues: Object.entries(err.errors).map(([path, e]) => ({
            path: [path],
            message: e.message,
          })),
        },
      },
    });
  }

  // Invalid ObjectId in an unvalidated query → 400, without leaking model or path.
  if (!isAppError && err && err.name === "CastError") {
    return res.status(400).json({
      success: false,
      error: { code: "VALIDATION_ERROR", message: "Not a valid id" },
    });
  }

  const upload = isAppError ? null : uploadError(err);
  const bodyStatus =
    !isAppError && err && err.expose === true && isClientStatus(err.status)
      ? err.status
      : null;

  const statusCode = isAppError
    ? err.statusCode
    : (upload?.status ?? bodyStatus ?? 500);
  const code = getErrorCode(statusCode, err, isAppError);

  // In production, 5xx messages (even from AppError) go to the log only, never the client.
  const serverFault = statusCode >= 500;
  const hideDetail = serverFault && process.env.NODE_ENV === "production";

  const message = hideDetail
    ? "Internal server error"
    : isAppError
      ? err.message
      : upload
        ? upload.message
        : bodyStatus
          ? clientBodyMessage(err)
          : "Internal server error";
  const details = isAppError && !hideDetail ? err.details : undefined;

  if (serverFault) {
    logger.error(err, "Unhandled server error");
  } else if (process.env.NODE_ENV !== "production") {
    logger.debug({ code, statusCode, message }, "Request error");
  }

  res.status(statusCode).json({
    success: false,
    error: { code, message, details },
  });
}

export { errorHandler };
