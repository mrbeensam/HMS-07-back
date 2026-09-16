import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import { env } from "../../config/env.js";
import { ROLES } from "../../config/roles.js";
import { softDeleteFields } from "../common/shared-crud/resourceRepositoryHelpers.js";

/** A hospital employee (AC-01: one account each). Deactivated, never deleted, to keep history. */
const UserSchema = new mongoose.Schema(
  {
    hospitalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hospital",
      required: true,
      index: true,
    },

    employeeId: { type: String, required: true, trim: true },
    firstName: { type: String, required: true, trim: true },
    lastName: { type: String, default: "", trim: true },
    email: { type: String, required: true, lowercase: true, trim: true },
    phone: { type: String, default: "" },
    avatarUrl: { type: String, default: "" },

    passwordHash: { type: String, required: true, select: false },

    role: {
      type: String,
      enum: Object.values(ROLES),
      required: true,
      index: true,
    },
    /** Display-only job title — "Senior Consultant", "Staff Nurse". Grants nothing. */
    designation: { type: String, default: "" },

    departmentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Department",
      default: null,
      index: true,
    },

    /** Authoritative grant; seeded from the role default on create and role change. */
    permissions: { type: [String], default: [] },

    // ---- Clinical identity (doctors and nurses) ----
    /** State medical council registration. Printed on prescriptions. */
    registrationNumber: { type: String, default: "" },
    specialization: { type: String, default: "" },
    qualifications: { type: String, default: "" },

    /** ICU access is a separate grant from the clinical role (IP-04). */
    icuAuthorized: { type: Boolean, default: false },

    /** Nurses only (US-23): adds every patient admitted to these wards to the nurse's care. */
    wardIds: {
      type: [mongoose.Schema.Types.ObjectId],
      ref: "Ward",
      default: [],
    },

    // ---- Account state ----
    isActive: { type: Boolean, default: true, index: true },
    /** AC-03: set on credential issue/reset; blocks other routes until the password changes. */
    mustChangePassword: { type: Boolean, default: true },
    lastLoginAt: { type: Date, default: null },
    passwordChangedAt: { type: Date, default: null },

    // ---- Lockout ----
    failedLoginAttempts: { type: Number, default: 0 },
    lockedUntil: { type: Date, default: null },

    // ---- Password reset ----
    resetCodeHash: { type: String, default: null, select: false },
    resetCodeExpiresAt: { type: Date, default: null },
    resetAttempts: { type: Number, default: 0 },

    ...softDeleteFields,
  },
  { timestamps: true },
);

// Unique per hospital, not globally: one person may work at two hospitals.
UserSchema.index(
  { hospitalId: 1, email: 1 },
  { unique: true, partialFilterExpression: { isDeleted: false } },
);
UserSchema.index(
  { hospitalId: 1, employeeId: 1 },
  { unique: true, partialFilterExpression: { isDeleted: false } },
);
UserSchema.index({ hospitalId: 1, role: 1, isActive: 1 });
// Sign-in looks up email across hospitals, which the per-hospital index cannot serve.
UserSchema.index({ email: 1 });
// Sign-in by employee ID (US-01) across hospitals; case-insensitive, like the clash check.
export const EMPLOYEE_ID_COLLATION = Object.freeze({
  locale: "en",
  strength: 2,
});
UserSchema.index({ employeeId: 1 }, { collation: EMPLOYEE_ID_COLLATION });

UserSchema.virtual("fullName").get(function fullName() {
  return `${this.firstName} ${this.lastName}`.trim();
});

UserSchema.set("toJSON", { virtuals: true });
UserSchema.set("toObject", { virtuals: true });

UserSchema.methods.isLocked = function isLocked() {
  return Boolean(this.lockedUntil && this.lockedUntil.getTime() > Date.now());
};

export async function hashPassword(plain) {
  return bcrypt.hash(plain, env.BCRYPT_ROUNDS);
}

export async function verifyPassword(plain, hash) {
  return bcrypt.compare(plain, hash);
}

const UserModel = mongoose.model("User", UserSchema);

export { UserModel };
