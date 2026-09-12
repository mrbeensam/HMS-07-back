import jwt from "jsonwebtoken";
import { env } from "../config/env.js";
import { AppError } from "../utils/AppError.js";
import { logger } from "../config/logger.js";
import { userRepository } from "../modules/user/user.repository.js";
import { HospitalModel } from "../modules/hospital/hospital.model.js";

/**
 * Authenticates the bearer token and attaches `req.user`.
 *
 * The user record is re-read from Mongo on every request rather than trusted
 * from the token claims. That costs a lookup, and buys the one property this
 * system cannot do without: a permission revoked at 14:00 is gone at 14:00, not
 * whenever the 15-minute access token happens to expire. When an administrator
 * pulls someone's access to the clinical record, they expect it to be pulled.
 *
 * `hospitalId` likewise comes from the record, not the claim — it is the root of
 * every tenant-scoped query downstream.
 */
async function authenticate(req, _res, next) {
  try {
    const authHeader = req.headers.authorization || "";
    const [, token] = authHeader.split(" ");
    if (!token) return next(new AppError("Unauthorized", 401));

    const payload = jwt.verify(token, env.JWT_ACCESS_SECRET);
    if (payload.use && payload.use !== "access") {
      return next(new AppError("Unauthorized", 401));
    }

    const user = await userRepository.findById(payload.sub);
    if (!user || user.isDeleted) return next(new AppError("Unauthorized", 401));
    if (!user.isActive) {
      return next(
        new AppError("This account has been deactivated", 403, {
          code: "ACCOUNT_DISABLED",
        }),
      );
    }

    // A password reset issued after this token was minted invalidates it.
    // Otherwise resetting a compromised account leaves the attacker's existing
    // token working for up to fifteen more minutes.
    //
    // Compared at SECOND granularity, which is the resolution `iat` actually
    // has. Comparing the stored millisecond timestamp against `iat * 1000`
    // instead looks right and locks people out: a token minted at 10:00:00.900
    // carries iat 10:00:00, so a password changed at 10:00:00.100 — a moment
    // BEFORE the token existed — reads as newer than it. The user changes their
    // password, signs in, is told their password changed, and loops.
    if (
      user.passwordChangedAt &&
      payload.iat &&
      Math.floor(user.passwordChangedAt.getTime() / 1000) > payload.iat
    ) {
      return next(
        new AppError("Your password changed. Sign in again.", 401, {
          code: "PASSWORD_CHANGED",
        }),
      );
    }

    req.user = {
      id: String(user._id),
      hospitalId: String(user.hospitalId),
      employeeId: user.employeeId,
      role: user.role,
      designation: user.designation || "",
      email: user.email,
      name: `${user.firstName} ${user.lastName}`.trim(),
      departmentId: user.departmentId ? String(user.departmentId) : null,
      permissions: user.permissions || [],
      icuAuthorized: Boolean(user.icuAuthorized),
      mustChangePassword: Boolean(user.mustChangePassword),
    };
    next();
  } catch (err) {
    if (!env.isProd) logger.debug({ err: err.message }, "Authentication error");
    next(new AppError("Unauthorized", 401));
  }
}

/**
 * Blocks every route except the password change itself while a credential is
 * still the temporary one an administrator issued.
 *
 * Mounted after `authenticate` on the main router, with the profile password
 * route exempt. Without it, "must change password" is a suggestion the client
 * can skip by navigating away.
 */
function requirePasswordChanged(req, _res, next) {
  if (req.user?.mustChangePassword) {
    return next(
      new AppError("Set a new password before continuing", 403, {
        code: "PASSWORD_CHANGE_REQUIRED",
      }),
    );
  }
  next();
}

/**
 * Refuses work for a hospital that is not approved or has been switched off.
 *
 * Checked per request rather than at login only: a hospital suspended mid-shift
 * should stop accepting new clinical records immediately.
 */
async function requireActiveHospital(req, _res, next) {
  try {
    if (!req.user?.hospitalId) return next(new AppError("Unauthorized", 401));

    const hospital = await HospitalModel.findById(req.user.hospitalId).select(
      "approvalStatus isActive isDeleted name",
    );
    if (!hospital || hospital.isDeleted) {
      return next(new AppError("Unauthorized", 401));
    }
    if (hospital.approvalStatus === "pending") {
      return next(
        new AppError("This hospital is awaiting approval", 403, {
          code: "HOSPITAL_PENDING_APPROVAL",
        }),
      );
    }
    if (hospital.approvalStatus === "rejected" || !hospital.isActive) {
      return next(
        new AppError("This hospital account is not active", 403, {
          code: "HOSPITAL_INACTIVE",
        }),
      );
    }
    req.hospital = { id: String(hospital._id), name: hospital.name };
    next();
  } catch (err) {
    next(err);
  }
}

export { authenticate, requirePasswordChanged, requireActiveHospital };
