import mongoose from "mongoose";

/**
 * One row per signed-in device.
 *
 * Refresh tokens are stateless JWTs, so revoking one needs somewhere to say it
 * was revoked. This is that place, and it doubles as the device cap and as the
 * "where am I signed in" list a user can review.
 */
const SessionSchema = new mongoose.Schema(
  {
    hospitalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hospital",
      required: true,
      index: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },

    /**
     * The refresh token's `jti`, not the token itself.
     *
     * Storing the token would mean a database read is enough to impersonate
     * anyone. The jti identifies the session without being usable as one.
     */
    tokenId: { type: String, required: true, index: true },

    /**
     * The jti this session held before its last rotation, and when it rotated.
     *
     * A refresh token presented after it was rotated away is a replay or a
     * stolen copy, and the session is revoked — unless it is the immediately
     * previous one within a few seconds, which is two tabs refreshing at once,
     * not an attacker.
     */
    previousTokenId: { type: String, default: null },
    rotatedAt: { type: Date, default: null },

    /**
     * When this device last signed in. An access token minted before it belongs
     * to an earlier sign-in on the same device row — possibly one that was
     * revoked — and is refused.
     */
    startedAt: { type: Date, default: null },

    /** Stable per installation, so re-signing in on a ward tablet reuses a slot. */
    deviceId: { type: String, required: true },
    deviceName: { type: String, default: "" },
    ip: { type: String, default: "" },
    userAgent: { type: String, default: "" },

    lastUsedAt: { type: Date, default: Date.now },
    expiresAt: { type: Date, required: true },

    revokedAt: { type: Date, default: null },
    revokedReason: { type: String, default: "" },
  },
  { timestamps: true },
);

// One live session per device per user — signing in again on the same tablet
// rotates the existing row rather than consuming another slot against the cap.
SessionSchema.index({ userId: 1, deviceId: 1 }, { unique: true });

// Mongo reclaims expired rows on its own. Revoked-but-unexpired rows stay until
// their natural expiry, because the whole point is to answer "was this token
// revoked?" for as long as the token could still be presented.
SessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

SessionSchema.methods.isLive = function isLive() {
  return !this.revokedAt && this.expiresAt.getTime() > Date.now();
};

const SessionModel = mongoose.model("Session", SessionSchema);

export { SessionModel };
