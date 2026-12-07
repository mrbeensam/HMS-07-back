import mongoose from "mongoose";

/**
 * A one-time code proving someone controls an email address before it becomes
 * a hospital's first administrator. There is no user yet, so it cannot live on
 * the user record the way a password-reset code does.
 */
const EmailVerificationSchema = new mongoose.Schema(
  {
    email: { type: String, required: true, lowercase: true, trim: true },
    purpose: {
      type: String,
      enum: ["hospital-registration"],
      required: true,
    },
    codeHash: { type: String, required: true, select: false },
    attempts: { type: Number, default: 0 },
    /** Set while a registration is using the code, so two submissions cannot both spend it. */
    consumedAt: { type: Date, default: null },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
);

// One live code per address and purpose: requesting another replaces it.
EmailVerificationSchema.index({ email: 1, purpose: 1 }, { unique: true });
// MongoDB removes expired codes on its own.
EmailVerificationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const EmailVerificationModel = mongoose.model(
  "EmailVerification",
  EmailVerificationSchema,
);

export { EmailVerificationModel };
