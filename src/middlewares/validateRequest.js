import { AppError } from "../utils/AppError.js";

/**
 * Validates `{body, params, query}` into `req.validated`. Controllers read only from there,
 * never `req.body`, so unvalidated fields cannot reach a service.
 */
function validateRequest(schema) {
  return (req, _res, next) => {
    const result = schema.safeParse({
      body: req.body ?? {},
      params: req.params ?? {},
      query: req.query ?? {},
    });

    if (!result.success) {
      return next(
        new AppError("Validation error", 400, {
          code: "VALIDATION_ERROR",
          details: {
            issues: result.error.issues.map((i) => ({
              path: i.path,
              message: i.message,
            })),
          },
        }),
      );
    }

    req.validated = result.data;
    next();
  };
}

export { validateRequest };
