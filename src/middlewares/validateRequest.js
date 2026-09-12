import { AppError } from "../utils/AppError.js";

/**
 * Parses `{body, params, query}` as one object and writes the result to
 * `req.validated`. Controllers read only from there — never from `req.body` —
 * so an unvalidated field cannot reach a service by being forgotten.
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
