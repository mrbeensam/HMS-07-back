import mongoose from "mongoose";
import { softDeleteFields } from "../common/shared-crud/resourceRepositoryHelpers.js";

/** One allergy. Severity is an enum because it drives the prescribing alert tier. */
const AllergySchema = new mongoose.Schema(
  {
    substance: { type: String, required: true, trim: true },
    severity: {
      type: String,
      enum: ["mild", "moderate", "severe", "anaphylaxis"],
      required: true,
    },
    reaction: { type: String, default: "" },
    /** Decides which safety checks the allergy participates in. */
    category: {
      type: String,
      enum: ["drug", "food", "environmental", "other"],
      default: "drug",
    },
    notedAt: { type: Date, default: Date.now },
    notedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    notedByName: { type: String, default: "" },
  },
  { _id: true },
);

const PatientSchema = new mongoose.Schema(
  {
    hospitalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hospital",
      required: true,
      index: true,
    },

    /** RG-03: system-issued, never editable (the service strips it from updates). */
    patientId: { type: String, required: true, index: true },

    firstName: { type: String, required: true, trim: true },
    lastName: { type: String, default: "", trim: true },

    /** RG-02: date of birth or a stated approximate age; many patients do not know their DOB. */
    dateOfBirth: { type: Date, default: null },
    approximateAgeYears: { type: Number, default: null, min: 0, max: 130 },
    approximateAgeMonths: { type: Number, default: null, min: 0, max: 11 },
    ageIsApproximate: { type: Boolean, default: false },

    gender: { type: String, enum: ["male", "female", "other"], required: true },
    bloodGroup: {
      type: String,
      enum: ["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-", "unknown"],
      default: "unknown",
    },

    mobile: { type: String, required: true, trim: true, index: true },
    alternatePhone: { type: String, default: "" },
    email: { type: String, default: "", lowercase: true, trim: true },

    address: {
      line1: { type: String, default: "" },
      line2: { type: String, default: "" },
      city: { type: String, default: "" },
      state: { type: String, default: "" },
      pincode: { type: String, default: "" },
      country: { type: String, default: "India" },
    },

    emergencyContact: {
      name: { type: String, default: "" },
      relationship: { type: String, default: "" },
      phone: { type: String, default: "" },
    },

    /** Ayushman Bharat Health Account, when the patient has one. */
    abhaNumber: { type: String, default: "", index: true },
    governmentIdType: {
      type: String,
      enum: [
        "aadhaar",
        "pan",
        "voter",
        "passport",
        "driving_licence",
        "other",
        "",
      ],
      default: "",
    },
    /** Last four digits only; never store a full government ID. */
    governmentIdLast4: { type: String, default: "" },

    // ---- Clinical summary carried on the identity banner -------------------
    allergies: { type: [AllergySchema], default: [] },

    /** With an empty `allergies` list, distinguishes "never asked" from "asked, none known". */
    allergiesRecorded: { type: Boolean, default: false },
    allergiesRecordedAt: { type: Date, default: null },

    chronicConditions: { type: [String], default: [] },

    /** Medico-legal case: statutory reporting duties and release restrictions apply. */
    isMlc: { type: Boolean, default: false },
    mlcNumber: { type: String, default: "" },

    /**
     * Clinical record opens only to the treating team; others must break the glass.
     * Identity band and allergies stay visible for safety.
     */
    accessRestricted: { type: Boolean, default: false, index: true },
    restrictionReason: { type: String, default: "" },
    restrictedAt: { type: Date, default: null },
    restrictedByName: { type: String, default: "" },

    // ---- State (spec section 7.1) ------------------------------------------
    status: {
      type: String,
      enum: [
        "registered",
        "scheduled",
        "arrived",
        "in_consultation",
        "admitted",
        "discharged",
      ],
      default: "registered",
      index: true,
    },

    registeredBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    registeredByName: { type: String, default: "" },
    lastVisitAt: { type: Date, default: null },
    visitCount: { type: Number, default: 0 },

    isActive: { type: Boolean, default: true, index: true },
    ...softDeleteFields,
  },
  { timestamps: true },
);

PatientSchema.index(
  { hospitalId: 1, patientId: 1 },
  { unique: true, partialFilterExpression: { isDeleted: false } },
);
// The duplicate check's query, and reception's everyday search.
PatientSchema.index({ hospitalId: 1, mobile: 1, isDeleted: 1 });
PatientSchema.index({ hospitalId: 1, alternatePhone: 1, isDeleted: 1 });

/**
 * Case-insensitive, accent-sensitive. Name queries must use this collation to match the name
 * indexes; a case-insensitive regex would scan every key.
 */
export const NAME_COLLATION = Object.freeze({ locale: "en", strength: 2 });
PatientSchema.index(
  { hospitalId: 1, firstName: 1, lastName: 1, isDeleted: 1 },
  { name: "patient_first_name_ci", collation: NAME_COLLATION },
);
// Surname first, for a search on a surname.
PatientSchema.index(
  { hospitalId: 1, lastName: 1, firstName: 1, isDeleted: 1 },
  { name: "patient_last_name_ci", collation: NAME_COLLATION },
);
PatientSchema.index({ hospitalId: 1, status: 1, isDeleted: 1 });
PatientSchema.index({ hospitalId: 1, createdAt: -1 });

PatientSchema.virtual("fullName").get(function fullName() {
  return `${this.firstName} ${this.lastName || ""}`.trim();
});

PatientSchema.set("toJSON", { virtuals: true });
PatientSchema.set("toObject", { virtuals: true });

/** Display age; in months (or days) under two years, where it matters clinically. "~" marks stated ages. */
export function describeAge(patient, asOf = new Date()) {
  if (patient.dateOfBirth) {
    const dob = new Date(patient.dateOfBirth);
    let years = asOf.getFullYear() - dob.getFullYear();
    let months = asOf.getMonth() - dob.getMonth();
    if (asOf.getDate() < dob.getDate()) months -= 1;
    if (months < 0) {
      years -= 1;
      months += 12;
    }
    if (years < 2) {
      const totalMonths = years * 12 + months;
      if (totalMonths < 1) {
        const days = Math.max(0, Math.floor((asOf - dob) / 86400000));
        return `${days} day${days === 1 ? "" : "s"}`;
      }
      return `${totalMonths} month${totalMonths === 1 ? "" : "s"}`;
    }
    return `${years} yr`;
  }

  if (
    patient.approximateAgeYears !== null &&
    patient.approximateAgeYears !== undefined
  ) {
    const y = patient.approximateAgeYears;
    const m = patient.approximateAgeMonths || 0;
    if (y < 2 && m) return `~${y * 12 + m} months`;
    return `~${y} yr`;
  }

  return "Age unknown";
}

/** Numeric age, for range checks. Null when genuinely unknown. */
export function ageInYears(patient, asOf = new Date()) {
  if (patient.dateOfBirth) {
    const dob = new Date(patient.dateOfBirth);
    let years = asOf.getFullYear() - dob.getFullYear();
    const m = asOf.getMonth() - dob.getMonth();
    if (m < 0 || (m === 0 && asOf.getDate() < dob.getDate())) years -= 1;
    return years;
  }
  if (
    patient.approximateAgeYears !== null &&
    patient.approximateAgeYears !== undefined
  ) {
    return patient.approximateAgeYears;
  }
  return null;
}

const PatientModel = mongoose.model("Patient", PatientSchema);

export { PatientModel };
