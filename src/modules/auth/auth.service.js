import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import crypto, { randomUUID } from "node:crypto";

import { env } from "../../config/env.js";
import { JWT_ALGORITHM, TOKEN_USE } from "../../config/jwt.js";
import { AppError } from "../../utils/AppError.js";
import { logger } from "../../config/logger.js";
import {
  UserModel,
  hashPassword,
  verifyPassword,
  EMPLOYEE_ID_COLLATION,
} from "../user/user.model.js";
import { HospitalModel } from "../hospital/hospital.model.js";
import { SessionModel } from "./session.model.js";
import { defaultPermissionsFor } from "../../config/roles.js";
import { sendPasswordResetEmail } from "../../utils/emailService.js";
import { assertActiveHospital } from "../../middlewares/auth.js";

/**
 * Compared on unknown emails so response timing does not reveal real accounts.
 * Must use the same cost as real password hashes.
 */
const DUMMY_HASH = bcrypt.hashSync(
  "no-such-account-placeholder",
  env.BCRYPT_ROUNDS,
);

const RESET_CODE_TTL_MINUTES = 15;
const RESET_MAX_ATTEMPTS = 5;

/** Window in which the just-rotated refresh token is refused rather than treated as theft. */
const REFRESH_REUSE_GRACE_MS = 30_000;

const invalidCredentials = () =>
  new AppError("Email or password is incorrect", 401, {
    code: "INVALID_CREDENTIALS",
  });

const refreshInvalid = () =>
  new AppError("Session expired. Sign in again.", 401, {
    code: "REFRESH_INVALID",
  });

function signAccessToken(user, sessionId) {
  return jwt.sign(
    {
      sub: String(user._id),
      hos: String(user.hospitalId),
      role: user.role,
      use: TOKEN_USE.ACCESS,
      ...(sessionId ? { sid: String(sessionId) } : {}),
    },
    env.JWT_ACCESS_SECRET,
    { expiresIn: env.JWT_ACCESS_EXPIRES_IN, algorithm: JWT_ALGORITHM },
  );
}

function signRefreshToken(user, tokenId, sessionId) {
  return jwt.sign(
    {
      sub: String(user._id),
      jti: tokenId,
      use: TOKEN_USE.REFRESH,
      ...(sessionId ? { sid: String(sessionId) } : {}),
    },
    env.JWT_REFRESH_SECRET,
    { expiresIn: env.JWT_REFRESH_EXPIRES_IN, algorithm: JWT_ALGORITHM },
  );
}

function expiryFromNow(spec) {
  const m = /^(\d+)([smhd])$/.exec(String(spec));
  const units = { s: 1e3, m: 60e3, h: 3600e3, d: 86400e3 };
  const ms = m ? Number(m[1]) * units[m[2]] : 7 * 86400e3;
  return new Date(Date.now() + ms);
}

/** Email when it contains "@", otherwise employee ID (US-01 username), case-insensitive. */
function accountsFor(identifier, extra = {}) {
  const value = String(identifier).trim();
  if (value.includes("@")) {
    return UserModel.find({
      email: value.toLowerCase(),
      isDeleted: false,
      ...extra,
    });
  }
  return UserModel.find({
    employeeId: value,
    isDeleted: false,
    ...extra,
  }).collation(EMPLOYEE_ID_COLLATION);
}

const IDLE_GRACE_MS = 5 * 60_000;

/**
 * Idle session limit (US-01). Never shorter than the access token life, since active
 * clients only refresh when it expires.
 */
export function idleWindowMs(minutes) {
  const configured = (Number(minutes) || 30) * 60_000;
  const accessTtl =
    expiryFromNow(env.JWT_ACCESS_EXPIRES_IN).getTime() - Date.now();
  return Math.max(configured, accessTtl) + IDLE_GRACE_MS;
}

/** HMAC keyed by server secret and user id; a plain hash of a 6-digit code is trivially reversed. */
function hashResetCode(userId, code) {
  return crypto
    .createHmac("sha256", env.JWT_REFRESH_SECRET)
    .update(`password-reset:${String(userId)}:${String(code)}`)
    .digest("hex");
}

function sameHash(a, b) {
  const left = Buffer.from(String(a || ""), "utf8");
  const right = Buffer.from(String(b || ""), "utf8");
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function lockedError(lockedUntil) {
  const minutes = Math.ceil((lockedUntil.getTime() - Date.now()) / 60000);
  return new AppError(
    `Too many failed attempts. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`,
    423,
    { code: "ACCOUNT_LOCKED", details: { lockedUntil } },
  );
}

class AuthService {
  /** Internal only: audits failed sign-ins. Never expose to unauthenticated callers. */
  async resolveAccounts(identifier) {
    const users = await accountsFor(identifier)
      .select("hospitalId role isActive")
      .populate("hospitalId", "name code approvalStatus isActive isDeleted");

    return users
      .filter((u) => u.hospitalId && !u.hospitalId.isDeleted)
      .map((u) => ({
        hospitalId: String(u.hospitalId._id),
        hospitalName: u.hospitalId.name,
        hospitalCode: u.hospitalId.code,
      }));
  }

  /** The picker entries for accounts whose password has already been verified. */
  async #hospitalChoices(users) {
    const hospitals = await HospitalModel.find({
      _id: { $in: users.map((u) => u.hospitalId) },
      isDeleted: false,
    }).select("name code");
    return hospitals.map((h) => ({
      hospitalId: String(h._id),
      hospitalName: h.name,
      hospitalCode: h.code,
    }));
  }

  /**
   * Accounts the password opens, or a refusal. Checked before the hospital picker
   * so an email alone cannot reveal where someone works.
   */
  async #accountsMatching(candidates, password) {
    const unlocked = candidates.filter((c) => !c.isLocked());
    if (!unlocked.length) {
      const soonest = candidates
        .map((c) => c.lockedUntil)
        .sort((a, b) => a.getTime() - b.getTime())[0];
      throw lockedError(soonest);
    }

    const matched = [];
    for (const candidate of unlocked) {
      if (await verifyPassword(password, candidate.passwordHash))
        matched.push(candidate);
    }
    if (!matched.length) {
      await Promise.all(unlocked.map((c) => this.#registerFailedAttempt(c)));
      throw invalidCredentials();
    }
    return matched;
  }

  /** Which hospitals this email or employee ID AND password open — the login picker. */
  async hospitalsForCredentials({ identifier, password }) {
    const candidates = await accountsFor(identifier).select("+passwordHash");

    if (!candidates.length) {
      await bcrypt.compare(password, DUMMY_HASH);
      throw invalidCredentials();
    }
    const matched = await this.#accountsMatching(candidates, password);
    return await this.#hospitalChoices(matched);
  }

  async login({
    identifier,
    password,
    hospitalId,
    deviceId,
    deviceName,
    ip,
    userAgent,
  }) {
    const candidates = await accountsFor(
      identifier,
      hospitalId ? { hospitalId } : {},
    ).select("+passwordHash");

    // Several matches and no hospital named: ask rather than guess the wrong hospital.
    if (!hospitalId && candidates.length > 1) {
      const matched = await this.#accountsMatching(candidates, password);
      throw new AppError("Choose which hospital to sign in to", 409, {
        code: "HOSPITAL_SELECTION_REQUIRED",
        details: { hospitals: await this.#hospitalChoices(matched) },
      });
    }

    const user = candidates[0];

    // Unknown email: still spend the bcrypt time, still answer identically.
    if (!user) {
      await bcrypt.compare(password, DUMMY_HASH);
      throw invalidCredentials();
    }

    // Lockout before the password compare, so a locked account cannot be probed.
    if (user.isLocked()) throw lockedError(user.lockedUntil);

    const ok = await verifyPassword(password, user.passwordHash);
    if (!ok) {
      await this.#registerFailedAttempt(user);
      throw invalidCredentials();
    }

    if (!user.isActive) {
      throw new AppError("This account has been deactivated", 403, {
        code: "ACCOUNT_DISABLED",
      });
    }

    const hospital = await HospitalModel.findById(user.hospitalId);
    if (!hospital || hospital.isDeleted) throw invalidCredentials();
    await assertActiveHospital(user.hospitalId);

    user.failedLoginAttempts = 0;
    user.lockedUntil = null;
    user.lastLoginAt = new Date();
    await user.save();

    const tokens = await this.#issueSession(user, {
      deviceId,
      deviceName,
      ip,
      userAgent,
    });

    return { user, hospital, ...tokens };
  }

  async #registerFailedAttempt(user) {
    user.failedLoginAttempts = (user.failedLoginAttempts || 0) + 1;
    if (user.failedLoginAttempts >= env.LOGIN_MAX_ATTEMPTS) {
      user.lockedUntil = new Date(Date.now() + env.LOGIN_LOCK_MINUTES * 60_000);
      user.failedLoginAttempts = 0;
      logger.warn(
        { userId: String(user._id) },
        "Account locked after failed attempts",
      );
    }
    await user.save();
  }

  /**
   * Mint a token pair and record the session. Device cap is checked at login only, never
   * at refresh. Both tokens carry the session id so revoking it ends both.
   */
  async #issueSession(user, { deviceId, deviceName, ip, userAgent }) {
    const limit = env.MAX_DEVICES_PER_USER;

    const existing = await SessionModel.findOne({ userId: user._id, deviceId });
    if (!existing) {
      const live = await SessionModel.countDocuments({
        userId: user._id,
        revokedAt: null,
        expiresAt: { $gt: new Date() },
      });
      if (live >= limit) {
        throw new AppError(
          `You are signed in on ${live} devices, which is the limit. Sign out of another device to continue.`,
          409,
          { code: "DEVICE_LIMIT_REACHED", details: { limit } },
        );
      }
    }

    const tokenId = randomUUID();
    // Stamped before the tokens are signed, so their `iat` is never earlier
    // than the session they belong to.
    const startedAt = new Date();
    const expiresAt = expiryFromNow(env.JWT_REFRESH_EXPIRES_IN);

    const session = await SessionModel.findOneAndUpdate(
      { userId: user._id, deviceId },
      {
        hospitalId: user.hospitalId,
        userId: user._id,
        tokenId,
        previousTokenId: null,
        rotatedAt: null,
        startedAt,
        deviceId,
        deviceName: deviceName || "",
        ip: ip || "",
        userAgent: userAgent || "",
        lastUsedAt: startedAt,
        expiresAt,
        revokedAt: null,
        revokedReason: "",
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );

    return {
      accessToken: signAccessToken(user, session._id),
      refreshToken: signRefreshToken(user, tokenId, session._id),
    };
  }

  /**
   * Rotate a refresh token. A replayed old jti revokes the session as theft, except the
   * immediately previous one within the grace window (e.g. two tabs), which is just refused.
   */
  async refresh({ refreshToken, ip, userAgent }) {
    let payload;
    try {
      payload = jwt.verify(refreshToken, env.JWT_REFRESH_SECRET, {
        algorithms: [JWT_ALGORITHM],
      });
    } catch {
      throw refreshInvalid();
    }
    if (
      payload.use !== TOKEN_USE.REFRESH ||
      typeof payload.sub !== "string" ||
      typeof payload.jti !== "string"
    ) {
      throw refreshInvalid();
    }

    const session = await (
      payload.sid
        ? SessionModel.findOne({ _id: payload.sid, userId: payload.sub })
        : SessionModel.findOne({ userId: payload.sub, tokenId: payload.jti })
    ).catch(() => null);
    if (!session || !session.isLive()) throw refreshInvalid();

    if (session.tokenId !== payload.jti) {
      const justRotated =
        session.previousTokenId === payload.jti &&
        session.rotatedAt &&
        Date.now() - session.rotatedAt.getTime() < REFRESH_REUSE_GRACE_MS;
      if (!justRotated) {
        await SessionModel.updateOne(
          { _id: session._id, revokedAt: null },
          {
            revokedAt: new Date(),
            revokedReason: "refresh token reuse detected",
          },
        );
        logger.warn(
          { userId: String(session.userId), sessionId: String(session._id) },
          "Refresh token reuse detected — session revoked",
        );
      }
      throw refreshInvalid();
    }

    const user = await UserModel.findById(payload.sub);
    if (!user || user.isDeleted) throw refreshInvalid();
    if (!user.isActive) {
      await SessionModel.updateOne(
        { _id: session._id },
        { revokedAt: new Date(), revokedReason: "account deactivated" },
      );
      throw new AppError("This account has been deactivated", 403, {
        code: "ACCOUNT_DISABLED",
      });
    }
    // A suspended hospital's staff stop getting fresh tokens, not merely
    // refused on each use of one.
    const hospital = await assertActiveHospital(user.hospitalId);

    // US-01 idle timeout, enforced server-side for sessions nobody signed out.
    const lastUsed = session.lastUsedAt
      ? new Date(session.lastUsedAt).getTime()
      : 0;
    if (
      lastUsed &&
      Date.now() - lastUsed > idleWindowMs(hospital.sessionIdleMinutes)
    ) {
      await SessionModel.updateOne(
        { _id: session._id, revokedAt: null },
        { revokedAt: new Date(), revokedReason: "idle timeout" },
      );
      const minutes = hospital.sessionIdleMinutes || 30;
      const idle = new AppError(
        `You were signed out after ${minutes} minutes without activity. Sign in again.`,
        401,
        { code: "SESSION_IDLE", details: { minutes } },
      );
      // For the controller's audit entry; never serialised to the client.
      idle.audit = {
        hospitalId: String(user.hospitalId),
        userId: String(user._id),
        deviceName: session.deviceName || "",
      };
      throw idle;
    }

    // Conditional on the presented jti so two racing refreshes cannot both rotate
    // (the loser's next refresh would look like theft).
    const tokenId = randomUUID();
    const rotated = await SessionModel.findOneAndUpdate(
      { _id: session._id, tokenId: payload.jti, revokedAt: null },
      {
        $set: {
          tokenId,
          previousTokenId: payload.jti,
          rotatedAt: new Date(),
          lastUsedAt: new Date(),
          expiresAt: expiryFromNow(env.JWT_REFRESH_EXPIRES_IN),
          ...(ip ? { ip } : {}),
          ...(userAgent ? { userAgent } : {}),
        },
      },
      { new: true },
    );
    if (!rotated) throw refreshInvalid();

    return {
      accessToken: signAccessToken(user, rotated._id),
      refreshToken: signRefreshToken(user, tokenId, rotated._id),
      user,
    };
  }

  /** Revoke the token's session and return it for auditing (the request has no access token). */
  async logout({ refreshToken }) {
    if (!refreshToken) return { message: "Signed out", session: null };
    try {
      const payload = jwt.verify(refreshToken, env.JWT_REFRESH_SECRET, {
        algorithms: [JWT_ALGORITHM],
      });
      if (payload.use !== TOKEN_USE.REFRESH)
        return { message: "Signed out", session: null };
      const filter = payload.sid
        ? {
            _id: payload.sid,
            userId: payload.sub,
            $or: [{ tokenId: payload.jti }, { previousTokenId: payload.jti }],
          }
        : { userId: payload.sub, tokenId: payload.jti };
      const session = await SessionModel.findOneAndUpdate(
        { ...filter, revokedAt: null },
        { revokedAt: new Date(), revokedReason: "signed out" },
        { new: true },
      );
      return { message: "Signed out", session };
    } catch {
      // An expired or malformed token is already unusable, so sign-out still succeeds.
      return { message: "Signed out", session: null };
    }
  }

  async listSessions(userId) {
    return await SessionModel.find({
      userId,
      revokedAt: null,
      expiresAt: { $gt: new Date() },
    }).sort({ lastUsedAt: -1 });
  }

  async revokeSession({ userId, sessionId }) {
    const session = await SessionModel.findOne({ _id: sessionId, userId });
    if (!session) throw new AppError("Session not found", 404);
    session.revokedAt = new Date();
    session.revokedReason = "revoked by user";
    await session.save();
    return { message: "Device signed out" };
  }

  async signOutOthers({ userId, keepDeviceId }) {
    const result = await SessionModel.updateMany(
      { userId, deviceId: { $ne: keepDeviceId }, revokedAt: null },
      {
        revokedAt: new Date(),
        revokedReason: "signed out from another device",
      },
    );
    return { message: "Other devices signed out", count: result.modifiedCount };
  }

  /**
   * Change own password. Stamping `passwordChangedAt` invalidates older access tokens;
   * other sessions are revoked.
   */
  async changePassword({
    userId,
    currentPassword,
    newPassword,
    keepDeviceId,
    ip,
    userAgent,
  }) {
    const user = await UserModel.findById(userId).select("+passwordHash");
    if (!user) throw new AppError("Unauthorized", 401);

    const ok = await verifyPassword(currentPassword, user.passwordHash);
    if (!ok) {
      throw new AppError("Your current password is incorrect", 400, {
        code: "CURRENT_PASSWORD_INVALID",
      });
    }
    if (await verifyPassword(newPassword, user.passwordHash)) {
      throw new AppError(
        "Choose a password you have not used here before",
        400,
        {
          code: "PASSWORD_REUSED",
        },
      );
    }

    user.passwordHash = await hashPassword(newPassword);
    user.mustChangePassword = false;
    user.passwordChangedAt = new Date();
    await user.save();

    await SessionModel.updateMany(
      { userId: user._id, deviceId: { $ne: keepDeviceId }, revokedAt: null },
      { revokedAt: new Date(), revokedReason: "password changed" },
    );

    // Fresh tokens for the calling device: its current token was just invalidated, and the
    // resulting 401 would add noise to failed-auth monitoring. Only when a device id is sent.
    let tokens = null;
    if (keepDeviceId) {
      tokens = await this.#issueSession(user, {
        deviceId: keepDeviceId,
        deviceName: "",
        ip,
        userAgent,
      });
    }

    return { message: "Password changed", ...(tokens || {}) };
  }

  /** Begin a reset. Always reports success so registered emails are not revealed. */
  async requestPasswordReset({ email, hospitalId }) {
    const user = await UserModel.findOne({
      email: String(email).toLowerCase().trim(),
      isDeleted: false,
      isActive: true,
      ...(hospitalId ? { hospitalId } : {}),
    });

    if (user) {
      const code = String(crypto.randomInt(100000, 1000000));
      user.resetCodeHash = hashResetCode(user._id, code);
      user.resetCodeExpiresAt = new Date(
        Date.now() + RESET_CODE_TTL_MINUTES * 60_000,
      );
      user.resetAttempts = 0;
      await user.save();

      // Not awaited: send time would reveal whether the account exists.
      sendPasswordResetEmail({
        to: user.email,
        name: user.firstName,
        code,
        expiresInMinutes: RESET_CODE_TTL_MINUTES,
      }).catch((err) =>
        logger.error({ err }, "Reset email could not be queued"),
      );
    }

    return {
      message: "If that email is registered, a reset code has been sent to it.",
    };
  }

  /** Complete a reset. Looked up by email, never by code, so codes cannot be guessed platform-wide. */
  async resetPassword({ email, code, newPassword, hospitalId }) {
    // Picks the account with a live code when the email exists at several hospitals.
    const user = await UserModel.findOne({
      email: String(email).toLowerCase().trim(),
      isDeleted: false,
      resetCodeExpiresAt: { $gt: new Date() },
      ...(hospitalId ? { hospitalId } : {}),
    }).select("+resetCodeHash +passwordHash");

    const invalid = new AppError("That code is not valid or has expired", 400, {
      code: "RESET_CODE_INVALID",
    });

    if (!user || !user.resetCodeHash) throw invalid;

    if ((user.resetAttempts || 0) >= RESET_MAX_ATTEMPTS) {
      user.resetCodeHash = null;
      user.resetCodeExpiresAt = null;
      await user.save();
      throw new AppError("Too many incorrect codes. Request a new one.", 429, {
        code: "RESET_ATTEMPTS_EXCEEDED",
      });
    }

    if (!sameHash(hashResetCode(user._id, code), user.resetCodeHash)) {
      user.resetAttempts = (user.resetAttempts || 0) + 1;
      await user.save();
      throw invalid;
    }

    user.passwordHash = await hashPassword(newPassword);
    user.resetCodeHash = null;
    user.resetCodeExpiresAt = null;
    user.resetAttempts = 0;
    user.mustChangePassword = false;
    user.passwordChangedAt = new Date();
    user.failedLoginAttempts = 0;
    user.lockedUntil = null;
    await user.save();

    // A reset implies suspected compromise: revoke every session.
    await SessionModel.updateMany(
      { userId: user._id, revokedAt: null },
      { revokedAt: new Date(), revokedReason: "password reset" },
    );

    return { message: "Password reset. Sign in with your new password." };
  }

  /** Defaults for a role, used when creating a user and when a role changes. */
  permissionsForRole(role) {
    return defaultPermissionsFor(role);
  }
}

export const authService = new AuthService();
export { signAccessToken, signRefreshToken, expiryFromNow, hashResetCode };
