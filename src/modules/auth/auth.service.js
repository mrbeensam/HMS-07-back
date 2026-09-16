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
 * A bcrypt hash of a value nobody knows.
 *
 * Compared against when the email is unknown, so a wrong email and a wrong
 * password take the same time. Without it, response timing tells an attacker
 * which addresses belong to real staff — and hospital staff directories are
 * usually semi-public, which makes the confirmation worth more than it looks.
 *
 * Hashed at the SAME cost as real passwords. It was once fixed at 10 rounds
 * against real hashes at 12: an unknown email answered four times faster than
 * a known one, which is the very signal this exists to remove.
 */
const DUMMY_HASH = bcrypt.hashSync("no-such-account-placeholder", env.BCRYPT_ROUNDS);

const RESET_CODE_TTL_MINUTES = 15;
const RESET_MAX_ATTEMPTS = 5;

/**
 * How long the refresh token that was just rotated away is answered with a
 * plain refusal rather than treated as theft. Two tabs, or a retry after a
 * response lost on the wire, present it within a second or two; a stolen copy
 * turns up later.
 */
const REFRESH_REUSE_GRACE_MS = 30_000;

const invalidCredentials = () =>
  new AppError("Email or password is incorrect", 401, { code: "INVALID_CREDENTIALS" });

const refreshInvalid = () =>
  new AppError("Session expired. Sign in again.", 401, { code: "REFRESH_INVALID" });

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

/**
 * The accounts an identifier names: an email when it contains "@", otherwise
 * an employee ID (US-01 "username"), matched without regard to case.
 */
function accountsFor(identifier, extra = {}) {
  const value = String(identifier).trim();
  if (value.includes("@")) {
    return UserModel.find({ email: value.toLowerCase(), isDeleted: false, ...extra });
  }
  return UserModel.find({ employeeId: value, isDeleted: false, ...extra }).collation(
    EMPLOYEE_ID_COLLATION,
  );
}

const IDLE_GRACE_MS = 5 * 60_000;

/**
 * How long a session may go without a token refresh before it is treated as
 * abandoned (US-01 session timeout).
 *
 * Never shorter than an access token's life: a client in constant use only
 * refreshes when its access token runs out, so a window shorter than that
 * would sign out the people who are working. The grace covers the gap between
 * expiry and the next request.
 */
export function idleWindowMs(minutes) {
  const configured = (Number(minutes) || 30) * 60_000;
  const accessTtl = expiryFromNow(env.JWT_ACCESS_EXPIRES_IN).getTime() - Date.now();
  return Math.max(configured, accessTtl) + IDLE_GRACE_MS;
}

/**
 * What is stored for a reset code: an HMAC bound to the account.
 *
 * A plain SHA-256 of a six-digit code is reversed by hashing all million codes,
 * which takes well under a second — so a read of the users collection handed
 * over every outstanding code. Keyed with a server secret and the user id, the
 * stored value is useless without the secret and cannot be precomputed once
 * for every account.
 */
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
  /**
   * Resolve the account an email belongs to.
   *
   * Internal only — used to file a failed sign-in under the right hospital's
   * audit trail. It is NOT an answer to an unauthenticated caller: that is
   * `hospitalsForCredentials`, which needs the password first.
   */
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
   * The accounts among `candidates` this password opens, or a refusal.
   *
   * A person with accounts at two hospitals is asked which one to use. That
   * question used to be asked BEFORE the password was checked, and the picker
   * listed every hospital the address belonged to — so anyone could type a
   * doctor's email and learn where they work. Now the password is checked
   * first, and only the hospitals it actually opens are named.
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
      if (await verifyPassword(password, candidate.passwordHash)) matched.push(candidate);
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

  async login({ identifier, password, hospitalId, deviceId, deviceName, ip, userAgent }) {
    const candidates = await accountsFor(identifier, hospitalId ? { hospitalId } : {}).select(
      "+passwordHash",
    );

    // More than one match and no hospital named — ask, do not guess. Silently
    // picking the first would sign a locum into the wrong hospital's patient
    // list, which is both a data breach and a clinical hazard.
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

    // Lockout is checked BEFORE the password compare. Checking after would let
    // an attacker keep testing passwords against a locked account and learn
    // which one was right from the response.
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
   *
   * Both tokens carry the session id, so signing this device out ends its
   * access token as well as its refresh token.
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
   * Rotate a refresh token, and treat a replay as theft.
   *
   * Every refresh issues a new `jti`. A token presented after its jti was
   * rotated away is either a stolen copy or the legitimate client arriving
   * second to a thief — and there is no telling which. Both mean the session is
   * compromised, so it is revoked: the thief's next refresh fails too, and the
   * real user signs in again, which is the only step that re-establishes who
   * holds the device.
   *
   * The one exception is the immediately previous token within a few seconds
   * — two tabs refreshing at the same moment — which is refused without
   * revoking anything.
   */
  async refresh({ refreshToken, ip, userAgent }) {
    let payload;
    try {
      payload = jwt.verify(refreshToken, env.JWT_REFRESH_SECRET, { algorithms: [JWT_ALGORITHM] });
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

    const session = await (payload.sid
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
          { revokedAt: new Date(), revokedReason: "refresh token reuse detected" },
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

    // US-01 session timeout, held here as well as on the screen. The app signs
    // an idle screen out itself; this catches the session nobody signed out —
    // a laptop closed on the ward, a tab left in the background — whose
    // refresh token would otherwise open the record again days later.
    const lastUsed = session.lastUsedAt ? new Date(session.lastUsedAt).getTime() : 0;
    if (lastUsed && Date.now() - lastUsed > idleWindowMs(hospital.sessionIdleMinutes)) {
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

    // Conditional on the jti still being the one presented. Two refreshes
    // racing with the same token otherwise both rotate, and the loser walks
    // away holding a token that was never stored — which its next refresh
    // would report as theft.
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

  /**
   * Revoke the session a refresh token belongs to. Returns the session, when
   * one was signed out, so the controller can audit it — the request carries
   * no access token to say who was signing out.
   */
  async logout({ refreshToken }) {
    if (!refreshToken) return { message: "Signed out", session: null };
    try {
      const payload = jwt.verify(refreshToken, env.JWT_REFRESH_SECRET, {
        algorithms: [JWT_ALGORITHM],
      });
      if (payload.use !== TOKEN_USE.REFRESH) return { message: "Signed out", session: null };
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
      // An expired or malformed token is already unusable. Reporting an error
      // would leave a client unable to complete a sign-out it can see no way
      // to fix.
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
      user.resetCodeHash = hashResetCode(user._id, code);
      user.resetCodeExpiresAt = new Date(Date.now() + RESET_CODE_TTL_MINUTES * 60_000);
      user.resetAttempts = 0;
      await user.save();

      // Not awaited. Delivery takes as long as the mail server does — often
      // hundreds of milliseconds — and only for addresses that exist, so
      // awaiting it answered "is this a real account" through the response
      // time while the body carefully said nothing.
      sendPasswordResetEmail({
        to: user.email,
        name: user.firstName,
        code,
        expiresInMinutes: RESET_CODE_TTL_MINUTES,
      }).catch((err) => logger.error({ err }, "Reset email could not be queued"));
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
    // The account with a live code, when the address has accounts at more
    // than one hospital and the caller did not say which.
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
export { signAccessToken, signRefreshToken, expiryFromNow, hashResetCode };
