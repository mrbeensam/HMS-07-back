import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import { env } from "../../config/env.js";
import { ROLES } from "../../config/roles.js";
import { softDeleteFields } from "../common/shared-crud/resourceRepositoryHelpers.js";

/**
 * A hospital employee.
 *
 * AC-01: one account per employee, shared logins are not possible, every action
 * is stamped with the user. That last clause is why users are never deleted —
 * only deactivated (AD-*: "Deactivation blocks login but preserves history").
 */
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

    /**
     * The authoritative grant. Seeded from the role default at creation and
     * re-seeded whenever the role changes, then tunable per person.
     */
    permissions: { type: [String], default: [] },

    // ---- Clinical identity (doctors and nurses) ----
    /** State medical council registration. Printed on prescriptions. */
    registrationNumber: { type: String, default: "" },
    specialization: { type: String, default: "" },
    qualifications: { type: String, default: "" },

    /**
     * ICU is a separate grant from being a doctor or nurse. IP-04: "Access is
     * restricted to authorised ICU personnel" — not to everyone clinical.
     */
    icuAuthorized: { type: Boolean, default: false },

    /**
     * Wards a nurse works on (US-23: "patients assigned to them or their
     * ward"). A patient allocated to the nurse by name is theirs wherever they
     * lie; a ward allocation adds everyone admitted to those wards. Nurses only.
     */
    wardIds: { type: [mongoose.Schema.Types.ObjectId], ref: "Ward", default: [] },

    // ---- Account state ----
    isActive: { type: Boolean, default: true, index: true },
    /**
     * Set when an administrator issues or resets a credential. The next login
     * is allowed but every other route is refused until the password changes
     * (AC-03: "First login after credential issue forces a change").
     */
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

// Email and employee id are unique per hospital, not globally — the same person
// may legitimately work at two hospitals on the platform.
UserSchema.index(
  { hospitalId: 1, email: 1 },
  { unique: true, partialFilterExpression: { isDeleted: false } },
);
UserSchema.index(
  { hospitalId: 1, employeeId: 1 },
  { unique: true, partialFilterExpression: { isDeleted: false } },
);
UserSchema.index({ hospitalId: 1, role: 1, isActive: 1 });
// Sign-in looks an email up across every hospital, before the hospital is
// known, so the per-hospital unique index cannot serve it. Without this each
// login read every account on the platform.
UserSchema.index({ email: 1 });
// Sign-in by employee ID (US-01 "username"), across hospitals for the same
// reason as email. Case-insensitive, matching how the ID is checked for clashes
// when an account is created: "n-104" and "N-104" are one person.
export const EMPLOYEE_ID_COLLATION = Object.freeze({ locale: "en", strength: 2 });
UserSchema.index({ employeeId: 1 }, { collation: EMPLOYEE_ID_COLLATION });

UserSchema.virtual("fullName").get(function fullName() {
  return `${this.firstName} ${this.lastName}`.trim();
});

UserSchema.set("toJSON", { virtuals: true });
UserSchema.set("toObject", { virtuals: true });

/** Is the account currently locked out by failed logins? */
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
