import mongoose from "mongoose";
import { softDeleteFields } from "../common/shared-crud/resourceRepositoryHelpers.js";

/**
 * One allergy.
 *
 * Severity drives the alert tier the prescribing screen raises, so it is an
 * enum rather than free text — "severe" and "bad" cannot both mean the same
 * thing to a threshold.
 */
const AllergySchema = new mongoose.Schema(
  {
    substance: { type: String, required: true, trim: true },
    severity: {
      type: String,
      enum: ["mild", "moderate", "severe", "anaphylaxis"],
      required: true,
    },
    reaction: { type: String, default: "" },
    /** Drug, food, environmental — decides which checks it participates in. */
    category: {
      type: String,
      enum: ["drug", "food", "environmental", "other"],
      default: "drug",
    },
    notedAt: { type: Date, default: Date.now },
    notedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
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

    /**
     * RG-03: issued by the system on save, never editable afterwards.
     * Enforced by the service, which strips it from every update payload.
     */
    patientId: { type: String, required: true, index: true },

    firstName: { type: String, required: true, trim: true },
    lastName: { type: String, default: "", trim: true },

    /**
     * RG-02 asks for "age OR date of birth", and that disjunction is real: a
     * great many patients in an Indian hospital do not know their date of
     * birth, and forcing one produces a register full of 01-Jan dates that
     * look precise and are not.
     *
     * So both are stored. `ageIsApproximate` is what stops a recorded age from
     * being read later as a computed one.
     */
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
      enum: ["aadhaar", "pan", "voter", "passport", "driving_licence", "other", ""],
      default: "",
    },
    /** Last four digits only. A full Aadhaar number has no business here. */
    governmentIdLast4: { type: String, default: "" },

    // ---- Clinical summary carried on the identity banner -------------------

    allergies: { type: [AllergySchema], default: [] },

    /**
     * The tri-state that keeps "nobody asked" apart from "asked, and none".
     *
     * An empty `allergies` array means nothing on its own. Read together with
     * this flag it means one of two clinically opposite things, and the banner
     * renders them differently on purpose. A blank space reads as a negative
     * finding, which is how a patient with an unrecorded penicillin allergy
     * gets prescribed penicillin.
     */
    allergiesRecorded: { type: Boolean, default: false },
    allergiesRecordedAt: { type: Date, default: null },

    chronicConditions: { type: [String], default: [] },

    /**
     * Medico-legal case. Carries statutory reporting duties and restricts what
     * may be released, so it is a flag on the patient rather than a note
     * somewhere in the record.
     */
    isMlc: { type: Boolean, default: false },
    mlcNumber: { type: String, default: "" },

    /**
     * A restricted record — a member of staff as a patient, a public figure,
     * a sensitive diagnosis.
     *
     * Restricted, the clinical record opens only to the treating team; anyone
     * else must break the glass, with a reason, for a limited time, and is
     * reviewed. The identity band and allergies are NOT restricted: they are
     * the safety information that must reach everyone who touches the patient.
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

    registeredBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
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
 * Case-insensitive, accent-sensitive: "meera" finds "Meera".
 *
 * Name search is an anchored prefix RANGE under this collation, and the two
 * name indexes carry the same collation, so "Mee" reads only the keys that
 * start with it. A case-insensitive regex cannot do that — even anchored, it
 * walks every name key in the hospital — and a query and an index with
 * different collations cannot be used together at all.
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

/**
 * Age as a hospital writes it.
 *
 * Under two years old, months matter clinically — dosing, developmental
 * milestones and normal vital ranges all change month by month at that age, so
 * "1 year" is not good enough.
 */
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

  if (patient.approximateAgeYears !== null && patient.approximateAgeYears !== undefined) {
    const y = patient.approximateAgeYears;
    const m = patient.approximateAgeMonths || 0;
    // The tilde is the point: it tells the reader this was stated, not derived.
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
  if (patient.approximateAgeYears !== null && patient.approximateAgeYears !== undefined) {
    return patient.approximateAgeYears;
  }
  return null;
}

const PatientModel = mongoose.model("Patient", PatientSchema);

export { PatientModel };
