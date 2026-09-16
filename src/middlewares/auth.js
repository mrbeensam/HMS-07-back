import jwt from "jsonwebtoken";
import { env } from "../config/env.js";
import { JWT_ALGORITHM, TOKEN_USE } from "../config/jwt.js";
import { AppError } from "../utils/AppError.js";
import { logger } from "../config/logger.js";
import { userRepository } from "../modules/user/user.repository.js";
import { HospitalModel } from "../modules/hospital/hospital.model.js";
import { SessionModel } from "../modules/auth/session.model.js";

/**
 * Verifies an access token's signature, algorithm and purpose.
 *
 * `use` is REQUIRED, not merely checked when present. A token without it is
 * not one this API minted as an access token, and "absent means fine" is how a
 * refresh or platform-admin token signed under a reused secret would pass.
 */
function verifyAccessToken(token) {
  const payload = jwt.verify(token, env.JWT_ACCESS_SECRET, { algorithms: [JWT_ALGORITHM] });
  if (payload?.use !== TOKEN_USE.ACCESS || typeof payload.sub !== "string") {
    throw new AppError("Unauthorized", 401);
  }
  return payload;
}

/**
 * The live account behind a verified access token, or a refusal.
 *
 * Shared by HTTP and Socket.IO, so a token that no longer opens the API cannot
 * still open a realtime channel.
 */
async function resolveTokenUser(payload) {
  const user = await userRepository.findById(payload.sub);
  if (!user || user.isDeleted) throw new AppError("Unauthorized", 401);
  if (!user.isActive) {
    throw new AppError("This account has been deactivated", 403, { code: "ACCOUNT_DISABLED" });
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
    throw new AppError("Your password changed. Sign in again.", 401, { code: "PASSWORD_CHANGED" });
  }

  // The session the token was issued under must still be live. Without this,
  // signing out — or pulling a lost tablet from "where am I signed in" — ended
  // the refresh token and left the access token working until it expired, so
  // the device that was "signed out" kept reading records for fifteen minutes.
  //
  // `startedAt` catches the one case `revokedAt` cannot: a revoked device row
  // is reused when that device signs in again, and a token from BEFORE the
  // revocation must not come back to life with it.
  //
  // Tokens minted before sessions were stamped carry no `sid` and expire on
  // their own within one access-token lifetime of this shipping.
  if (payload.sid) {
    const session = await SessionModel.findOne({ _id: payload.sid, userId: user._id })
      .select("revokedAt expiresAt startedAt")
      .lean()
      .catch(() => null);
    const startedAfterToken =
      session?.startedAt && Math.floor(new Date(session.startedAt).getTime() / 1000) > payload.iat;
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

/**
 * The hospital a request acts for, if it may act at all.
 *
 * Checked per request rather than at login only: a hospital suspended mid-shift
 * should stop accepting new clinical records immediately.
 */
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
    throw new AppError("This hospital account is not active", 403, { code: "HOSPITAL_INACTIVE" });
  }
  return hospital;
}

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
    const [scheme, token] = authHeader.split(" ");
    if (!token || !/^Bearer$/i.test(scheme)) return next(new AppError("Unauthorized", 401));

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
    // A refusal with its own code (deactivated, password changed, session
    // signed out) travels as-is so the client can say why. Anything else — a
    // bad signature, an expired token, a wrong algorithm — is a plain 401 that
    // says nothing about which check failed.
    if (err instanceof AppError) return next(err);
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
