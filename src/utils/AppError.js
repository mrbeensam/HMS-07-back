/**
 * The only error class services throw.
 *
 * `code` is a machine-readable string the client can branch on — the front end
 * needs to tell "wrong password" from "account deactivated" from "your shift
 * ended" without string-matching a message that may be reworded.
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
