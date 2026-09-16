import jwt from "jsonwebtoken";
import { env } from "../config/env.js";
import { JWT_ALGORITHM, TOKEN_USE } from "../config/jwt.js";
import { AppError } from "../utils/AppError.js";
import { logger } from "../config/logger.js";
import { userRepository } from "../modules/user/user.repository.js";
import { HospitalModel } from "../modules/hospital/hospital.model.js";
import { SessionModel } from "../modules/auth/session.model.js";

/** Verify signature, algorithm and purpose. `use` is required so other token types cannot pass. */
function verifyAccessToken(token) {
  const payload = jwt.verify(token, env.JWT_ACCESS_SECRET, {
    algorithms: [JWT_ALGORITHM],
  });
  if (payload?.use !== TOKEN_USE.ACCESS || typeof payload.sub !== "string") {
    throw new AppError("Unauthorized", 401);
  }
  return payload;
}

/** Live account behind a verified access token. Shared by HTTP and Socket.IO. */
async function resolveTokenUser(payload) {
  const user = await userRepository.findById(payload.sub);
  if (!user || user.isDeleted) throw new AppError("Unauthorized", 401);
  if (!user.isActive) {
    throw new AppError("This account has been deactivated", 403, {
      code: "ACCOUNT_DISABLED",
    });
  }

  // A password change after the token was minted invalidates it. Compare in whole seconds,
  // as `iat` has no milliseconds; comparing ms would lock out tokens minted just after.
  if (
    user.passwordChangedAt &&
    payload.iat &&
    Math.floor(user.passwordChangedAt.getTime() / 1000) > payload.iat
  ) {
    throw new AppError("Your password changed. Sign in again.", 401, {
      code: "PASSWORD_CHANGED",
    });
  }

  // The token's session must still be live, so signing out ends the access token too.
  // `startedAt` rejects older tokens when a revoked device row is reused by a new sign-in.
  if (payload.sid) {
    const session = await SessionModel.findOne({
      _id: payload.sid,
      userId: user._id,
    })
      .select("revokedAt expiresAt startedAt")
      .lean()
      .catch(() => null);
    const startedAfterToken =
      session?.startedAt &&
      Math.floor(new Date(session.startedAt).getTime() / 1000) > payload.iat;
    if (
      !session ||
      session.revokedAt ||
      new Date(session.expiresAt).getTime() <= Date.now() ||
      startedAfterToken
    ) {
      throw new AppError("This session was signed out. Sign in again.", 401, {
        code: "SESSION_REVOKED",
      });
    }
  }

  return user;
}

/** The request's hospital, if approved and active. Checked per request so suspension is immediate. */
async function assertActiveHospital(hospitalId) {
  const hospital = await HospitalModel.findById(hospitalId).select(
    "approvalStatus isActive isDeleted name sessionIdleMinutes",
  );
  if (!hospital || hospital.isDeleted) throw new AppError("Unauthorized", 401);
  if (hospital.approvalStatus === "pending") {
    throw new AppError("This hospital is awaiting approval", 403, {
      code: "HOSPITAL_PENDING_APPROVAL",
    });
  }
  if (hospital.approvalStatus === "rejected" || !hospital.isActive) {
    throw new AppError("This hospital account is not active", 403, {
      code: "HOSPITAL_INACTIVE",
    });
  }
  return hospital;
}

/**
 * Authenticate the bearer token and attach `req.user`. The user is re-read on every request so
 * revoked permissions take effect at once; `hospitalId` comes from the record, not the claim.
 */
async function authenticate(req, _res, next) {
  try {
    const authHeader = req.headers.authorization || "";
    const [scheme, token] = authHeader.split(" ");
    if (!token || !/^Bearer$/i.test(scheme))
      return next(new AppError("Unauthorized", 401));

    const payload = verifyAccessToken(token);
    const user = await resolveTokenUser(payload);

    req.user = {
      id: String(user._id),
      hospitalId: String(user.hospitalId),
      sessionId: payload.sid ? String(payload.sid) : null,
      employeeId: user.employeeId,
      role: user.role,
      designation: user.designation || "",
      email: user.email,
      name: `${user.firstName} ${user.lastName}`.trim(),
      departmentId: user.departmentId ? String(user.departmentId) : null,
      permissions: user.permissions || [],
      icuAuthorized: Boolean(user.icuAuthorized),
      wardIds: (user.wardIds || []).map(String),
      mustChangePassword: Boolean(user.mustChangePassword),
    };
    next();
  } catch (err) {
    // Coded refusals pass through; any other failure is a plain 401 that reveals nothing.
    if (err instanceof AppError) return next(err);
    if (!env.isProd) logger.debug({ err: err.message }, "Authentication error");
    next(new AppError("Unauthorized", 401));
  }
}

/** Blocks all routes but the password change while a temporary password is in use. */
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

/** Refuses work for a hospital that is not approved or has been switched off. */
async function requireActiveHospital(req, _res, next) {
  try {
    if (!req.user?.hospitalId) return next(new AppError("Unauthorized", 401));
    const hospital = await assertActiveHospital(req.user.hospitalId);
    req.hospital = { id: String(hospital._id), name: hospital.name };
    next();
  } catch (err) {
    next(err);
  }
}

export {
  authenticate,
  requirePasswordChanged,
  requireActiveHospital,
  verifyAccessToken,
  resolveTokenUser,
  assertActiveHospital,
};
