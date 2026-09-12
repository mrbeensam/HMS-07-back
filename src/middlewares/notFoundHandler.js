import { AppError } from "../utils/AppError.js";

function notFoundHandler(req, _res, next) {
  next(new AppError(`Route not found: ${req.method} ${req.originalUrl}`, 404));
}

export { notFoundHandler };
