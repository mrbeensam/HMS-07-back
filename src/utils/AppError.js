/**
 * The only error class services throw.
 * `code` is a stable machine-readable string, so clients never match on message text.
 */
class AppError extends Error {
  constructor(message, statusCode, { details, code } = {}) {
    super(message);
    this.name = "AppError";
    this.statusCode = statusCode || 500;
    this.details = details;
    this.code = code;
  }
}

export { AppError };
