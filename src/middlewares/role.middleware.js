import { AppError } from "../utils/AppError.js";
import { userHasPermission, ROLES, PERMISSIONS } from "../config/roles.js";

/**
 * Role gate. Prefer `requirePermission` — a role check hard-codes an
 * organisational fact into a route, and hospitals reorganise.
 */
function authorizeRoles(...roles) {
  return (req, _res, next) => {
    if (!req.user) return next(new AppError("Unauthorized", 401));
    if (!roles.includes(req.user.role)) return next(new AppError("Forbidden", 403));
    next();
  };
}

function requireAdmin(req, _res, next) {
  if (!req.user) return next(new AppError("Unauthorized", 401));
  if (req.user.role !== ROLES.ADMIN) return next(new AppError("Forbidden", 403));
  next();
}

/**
 * Permission gate. Passes if the user holds ANY of the listed permissions.
 *
 * Note what is deliberately missing: there is no `role === admin` short-circuit.
 * An administrator holds exactly the permissions on their record, and the
 * clinical ones are not among them. Section 6.8 of the spec says the
 * administrator cannot read patient clinical records, and an admin bypass here
 * would quietly make that line false on every route in the system.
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

/**
 * ICU is a second lock on top of the clinical one.
 *
 * Being a doctor is not enough; the account must be flagged `icuAuthorized`.
 * IP-04 restricts the ICU workspace to authorised ICU personnel specifically,
 * which is a narrower set than "clinical staff".
 */
function requireIcuAccess(req, _res, next) {
  if (!req.user) return next(new AppError("Unauthorized", 401));
  if (!userHasPermission(req.user, PERMISSIONS.ICU_ACCESS) || !req.user.icuAuthorized) {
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
