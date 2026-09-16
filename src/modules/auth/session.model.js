import mongoose from "mongoose";

/**
 * One row per signed-in device: refresh-token revocation, the device cap,
 * and the user's signed-in devices list.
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

    /** The refresh token's `jti`, never the token itself (a DB read must not allow impersonation). */
    tokenId: { type: String, required: true, index: true },

    /**
     * Previous jti and rotation time. Reuse of a rotated token revokes the session, except
     * the previous one within a few seconds (concurrent tab refresh).
     */
    previousTokenId: { type: String, default: null },
    rotatedAt: { type: Date, default: null },

    /** Last sign-in on this device; access tokens minted before it are refused. */
    startedAt: { type: Date, default: null },

    /** Stable per installation, so signing in again reuses the row. */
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

// One session row per user and device; re-sign-in rotates it rather than using a slot.
SessionSchema.index({ userId: 1, deviceId: 1 }, { unique: true });

// TTL cleanup. Revoked rows stay until expiry so revocation can still be checked.
SessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

SessionSchema.methods.isLive = function isLive() {
  return !this.revokedAt && this.expiresAt.getTime() > Date.now();
};

const SessionModel = mongoose.model("Session", SessionSchema);

export { SessionModel };
