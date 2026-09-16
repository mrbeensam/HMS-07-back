import { AppError } from "../utils/AppError.js";
import { userHasPermission, ROLES, PERMISSIONS } from "../config/roles.js";

/** Role gate. Prefer `requirePermission`: roles hard-code organisational structure. */
function authorizeRoles(...roles) {
  return (req, _res, next) => {
    if (!req.user) return next(new AppError("Unauthorized", 401));
    if (!roles.includes(req.user.role))
      return next(new AppError("Forbidden", 403));
    next();
  };
}

function requireAdmin(req, _res, next) {
  if (!req.user) return next(new AppError("Unauthorized", 401));
  if (req.user.role !== ROLES.ADMIN)
    return next(new AppError("Forbidden", 403));
  next();
}

/**
 * Passes if the user holds ANY listed permission. No admin bypass on purpose:
 * admins must not read clinical records (spec 6.8).
 */
function requirePermission(...permissions) {
  return (req, _res, next) => {
    if (!req.user) return next(new AppError("Unauthorized", 401));
    const ok = permissions.some((p) => userHasPermission(req.user, p));
    if (!ok) {
      return next(
        new AppError("You do not have access to this", 403, {
          code: "PERMISSION_DENIED",
          details: { required: permissions },
        }),
      );
    }
    next();
  };
}

/** Passes only if the user holds EVERY listed permission. */
function requireAllPermissions(...permissions) {
  return (req, _res, next) => {
    if (!req.user) return next(new AppError("Unauthorized", 401));
    const missing = permissions.filter((p) => !userHasPermission(req.user, p));
    if (missing.length) {
      return next(
        new AppError("You do not have access to this", 403, {
          code: "PERMISSION_DENIED",
          details: { required: permissions },
        }),
      );
    }
    next();
  };
}

/** ICU gate (IP-04): needs the ICU permission AND the account's `icuAuthorized` flag. */
function requireIcuAccess(req, _res, next) {
  if (!req.user) return next(new AppError("Unauthorized", 401));
  if (
    !userHasPermission(req.user, PERMISSIONS.ICU_ACCESS) ||
    !req.user.icuAuthorized
  ) {
    return next(
      new AppError("ICU access is restricted to authorised staff", 403, {
        code: "ICU_ACCESS_DENIED",
      }),
    );
  }
  next();
}

export {
  authorizeRoles,
  requireAdmin,
  requirePermission,
  requireAllPermissions,
  requireIcuAccess,
};
