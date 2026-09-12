import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import crypto, { randomUUID } from "node:crypto";

import { env } from "../../config/env.js";
import { AppError } from "../../utils/AppError.js";
import { logger } from "../../config/logger.js";
import { UserModel, hashPassword, verifyPassword } from "../user/user.model.js";
import { HospitalModel } from "../hospital/hospital.model.js";
import { SessionModel } from "./session.model.js";
import { defaultPermissionsFor } from "../../config/roles.js";
import { sendPasswordResetEmail } from "../../utils/emailService.js";

/**
 * A bcrypt hash of a value nobody knows.
 *
 * Compared against when the email is unknown, so a wrong email and a wrong
 * password take the same time. Without it, response timing tells an attacker
 * which addresses belong to real staff — and hospital staff directories are
 * usually semi-public, which makes the confirmation worth more than it looks.
 */
const DUMMY_HASH = bcrypt.hashSync("no-such-account-placeholder", 10);

const RESET_CODE_TTL_MINUTES = 15;
const RESET_MAX_ATTEMPTS = 5;

function signAccessToken(user) {
  return jwt.sign(
    {
      sub: String(user._id),
      hos: String(user.hospitalId),
      role: user.role,
      use: "access",
    },
    env.JWT_ACCESS_SECRET,
    { expiresIn: env.JWT_ACCESS_EXPIRES_IN },
  );
}

function signRefreshToken(user, tokenId) {
  return jwt.sign(
    { sub: String(user._id), jti: tokenId, use: "refresh" },
    env.JWT_REFRESH_SECRET,
    { expiresIn: env.JWT_REFRESH_EXPIRES_IN },
  );
}

function expiryFromNow(spec) {
  const m = /^(\d+)([smhd])$/.exec(String(spec));
  const units = { s: 1e3, m: 60e3, h: 3600e3, d: 86400e3 };
  const ms = m ? Number(m[1]) * units[m[2]] : 7 * 86400e3;
  return new Date(Date.now() + ms);
}

class AuthService {
  /**
   * Resolve the account an email belongs to.
   *
   * A person may hold accounts at more than one hospital on the platform. When
   * they do, the caller must say which — silently picking the first would sign a
   * locum into the wrong hospital's patient list, which is both a data breach
   * and a clinical hazard.
   */
  async resolveAccounts(email) {
    const users = await UserModel.find({
      email: String(email).toLowerCase().trim(),
      isDeleted: false,
    })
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

  async login({ email, password, hospitalId, deviceId, deviceName, ip, userAgent }) {
    const normalised = String(email).toLowerCase().trim();

    const candidates = await UserModel.find({
      email: normalised,
      isDeleted: false,
      ...(hospitalId ? { hospitalId } : {}),
    }).select("+passwordHash");

    // More than one match and no hospital named — ask, do not guess.
    if (!hospitalId && candidates.length > 1) {
      throw new AppError("Choose which hospital to sign in to", 409, {
        code: "HOSPITAL_SELECTION_REQUIRED",
        details: { hospitals: await this.resolveAccounts(normalised) },
      });
    }

    const user = candidates[0];

    // Unknown email: still spend the bcrypt time, still answer identically.
    if (!user) {
      await bcrypt.compare(password, DUMMY_HASH);
      throw new AppError("Email or password is incorrect", 401, {
        code: "INVALID_CREDENTIALS",
      });
    }

    // Lockout is checked BEFORE the password compare. Checking after would let
    // an attacker keep testing passwords against a locked account and learn
    // which one was right from the response.
    if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) {
      const minutes = Math.ceil((user.lockedUntil.getTime() - Date.now()) / 60000);
      throw new AppError(
        `Too many failed attempts. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`,
        423,
        { code: "ACCOUNT_LOCKED", details: { lockedUntil: user.lockedUntil } },
      );
    }

    const ok = await verifyPassword(password, user.passwordHash);
    if (!ok) {
      await this.#registerFailedAttempt(user);
      throw new AppError("Email or password is incorrect", 401, {
        code: "INVALID_CREDENTIALS",
      });
    }

    if (!user.isActive) {
      throw new AppError("This account has been deactivated", 403, {
        code: "ACCOUNT_DISABLED",
      });
    }

    const hospital = await HospitalModel.findById(user.hospitalId);
    if (!hospital || hospital.isDeleted) {
      throw new AppError("Email or password is incorrect", 401, {
        code: "INVALID_CREDENTIALS",
      });
    }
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

    // Clean slate on success.
    user.failedLoginAttempts = 0;
    user.lockedUntil = null;
    user.lastLoginAt = new Date();
    await user.save();

    const tokens = await this.#issueSession(user, { deviceId, deviceName, ip, userAgent });

    return { user, hospital, ...tokens };
  }

  async #registerFailedAttempt(user) {
    user.failedLoginAttempts = (user.failedLoginAttempts || 0) + 1;
    if (user.failedLoginAttempts >= env.LOGIN_MAX_ATTEMPTS) {
      user.lockedUntil = new Date(Date.now() + env.LOGIN_LOCK_MINUTES * 60_000);
      user.failedLoginAttempts = 0;
      logger.warn({ userId: String(user._id) }, "Account locked after failed attempts");
    }
    await user.save();
  }

  /**
   * Mint a token pair and record the session.
   *
   * The device cap counts live sessions. It is checked at login only, never at
   * refresh: a ward tablet coming back from a power cut must not be told it has
   * hit a limit, because the person holding it needs the record now and has no
   * idea what a device slot is.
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
    const accessToken = signAccessToken(user);
    const refreshToken = signRefreshToken(user, tokenId);
    const expiresAt = expiryFromNow(env.JWT_REFRESH_EXPIRES_IN);

    await SessionModel.findOneAndUpdate(
      { userId: user._id, deviceId },
      {
        hospitalId: user.hospitalId,
        userId: user._id,
        tokenId,
        deviceId,
        deviceName: deviceName || "",
        ip: ip || "",
        userAgent: userAgent || "",
        lastUsedAt: new Date(),
        expiresAt,
        revokedAt: null,
        revokedReason: "",
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );

    return { accessToken, refreshToken };
  }

  /**
   * Rotate a refresh token.
   *
   * Every refresh issues a new `jti` and overwrites the stored one, so a token
   * that is presented twice is either a replay or a stolen copy. Either way the
   * second presentation fails, because the stored jti no longer matches.
   */
  async refresh({ refreshToken, ip, userAgent }) {
    let payload;
    try {
      payload = jwt.verify(refreshToken, env.JWT_REFRESH_SECRET);
    } catch {
      throw new AppError("Session expired. Sign in again.", 401, {
        code: "REFRESH_INVALID",
      });
    }
    if (payload.use !== "refresh") {
      throw new AppError("Session expired. Sign in again.", 401, {
        code: "REFRESH_INVALID",
      });
    }

    const session = await SessionModel.findOne({
      userId: payload.sub,
      tokenId: payload.jti,
    });
    if (!session || !session.isLive()) {
      throw new AppError("Session expired. Sign in again.", 401, {
        code: "REFRESH_INVALID",
      });
    }

    const user = await UserModel.findById(payload.sub);
    if (!user || user.isDeleted) {
      throw new AppError("Session expired. Sign in again.", 401, {
        code: "REFRESH_INVALID",
      });
    }
    if (!user.isActive) {
      await SessionModel.updateOne(
        { _id: session._id },
        { revokedAt: new Date(), revokedReason: "account deactivated" },
      );
      throw new AppError("This account has been deactivated", 403, {
        code: "ACCOUNT_DISABLED",
      });
    }

    const tokenId = randomUUID();
    session.tokenId = tokenId;
    session.lastUsedAt = new Date();
    session.expiresAt = expiryFromNow(env.JWT_REFRESH_EXPIRES_IN);
    if (ip) session.ip = ip;
    if (userAgent) session.userAgent = userAgent;
    await session.save();

    return {
      accessToken: signAccessToken(user),
      refreshToken: signRefreshToken(user, tokenId),
      user,
    };
  }

  async logout({ refreshToken }) {
    if (!refreshToken) return { message: "Signed out" };
    try {
      const payload = jwt.verify(refreshToken, env.JWT_REFRESH_SECRET);
      await SessionModel.updateOne(
        { userId: payload.sub, tokenId: payload.jti },
        { revokedAt: new Date(), revokedReason: "signed out" },
      );
    } catch {
      // An expired or malformed token is already unusable. Reporting an error
      // would leave a client unable to complete a sign-out it can see no way
      // to fix.
    }
    return { message: "Signed out" };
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
      { revokedAt: new Date(), revokedReason: "signed out from another device" },
    );
    return { message: "Other devices signed out", count: result.modifiedCount };
  }

  /**
   * Change own password.
   *
   * Clears `mustChangePassword`, stamps `passwordChangedAt` — which invalidates
   * every access token minted before now — and revokes every other session, so
   * a password changed because it may have leaked actually ends the exposure.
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
      throw new AppError("Choose a password you have not used here before", 400, {
        code: "PASSWORD_REUSED",
      });
    }

    user.passwordHash = await hashPassword(newPassword);
    user.mustChangePassword = false;
    user.passwordChangedAt = new Date();
    await user.save();

    await SessionModel.updateMany(
      { userId: user._id, deviceId: { $ne: keepDeviceId }, revokedAt: null },
      { revokedAt: new Date(), revokedReason: "password changed" },
    );

    // Hand back a fresh pair for the device that made the change.
    //
    // `passwordChangedAt` has just invalidated every token minted before now,
    // including the one this very request arrived on. Without new tokens the
    // client's next call is guaranteed to 401, recover through the refresh
    // interceptor, and succeed — which works, but means every password change
    // in the hospital emits a failed-authentication event. That is precisely
    // the signal used to spot someone attacking an account, and burying it in
    // predictable noise is how a real attack goes unnoticed.
    //
    // Issued only when the caller identified its device; a client that did not
    // send one gets the message alone and re-authenticates normally.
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

  /**
   * Begin a reset.
   *
   * Always reports success, whether or not the address is known. Anything else
   * turns this endpoint into a directory of who works here.
   */
  async requestPasswordReset({ email, hospitalId }) {
    const user = await UserModel.findOne({
      email: String(email).toLowerCase().trim(),
      isDeleted: false,
      isActive: true,
      ...(hospitalId ? { hospitalId } : {}),
    });

    if (user) {
      const code = String(crypto.randomInt(100000, 1000000));
      user.resetCodeHash = crypto.createHash("sha256").update(code).digest("hex");
      user.resetCodeExpiresAt = new Date(Date.now() + RESET_CODE_TTL_MINUTES * 60_000);
      user.resetAttempts = 0;
      await user.save();

      await sendPasswordResetEmail({
        to: user.email,
        name: user.firstName,
        code,
        expiresInMinutes: RESET_CODE_TTL_MINUTES,
      });
    }

    return {
      message: "If that email is registered, a reset code has been sent to it.",
    };
  }

  /**
   * Complete a reset.
   *
   * Resolved by email, never by code — looking a user up *by* the code would
   * let an attacker guess codes across the whole platform at once rather than
   * against one account with an attempt limit.
   */
  async resetPassword({ email, code, newPassword, hospitalId }) {
    const user = await UserModel.findOne({
      email: String(email).toLowerCase().trim(),
      isDeleted: false,
      ...(hospitalId ? { hospitalId } : {}),
    }).select("+resetCodeHash +passwordHash");

    const invalid = new AppError("That code is not valid or has expired", 400, {
      code: "RESET_CODE_INVALID",
    });

    if (!user || !user.resetCodeHash || !user.resetCodeExpiresAt) throw invalid;
    if (user.resetCodeExpiresAt.getTime() < Date.now()) throw invalid;

    if ((user.resetAttempts || 0) >= RESET_MAX_ATTEMPTS) {
      user.resetCodeHash = null;
      user.resetCodeExpiresAt = null;
      await user.save();
      throw new AppError("Too many incorrect codes. Request a new one.", 429, {
        code: "RESET_ATTEMPTS_EXCEEDED",
      });
    }

    const hash = crypto.createHash("sha256").update(String(code)).digest("hex");
    if (hash !== user.resetCodeHash) {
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

    // A reset is the response to a suspected compromise. Everything signed in
    // as this user stops being signed in.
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
export { signAccessToken, signRefreshToken, expiryFromNow };
