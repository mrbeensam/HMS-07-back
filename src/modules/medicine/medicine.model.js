import mongoose from "mongoose";
import { softDeleteFields } from "../common/shared-crud/resourceRepositoryHelpers.js";

/** Formulary entry. Prescriptions reference it (no free text) so safety and stock checks work. */
const MedicineSchema = new mongoose.Schema(
  {
    hospitalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hospital",
      required: true,
      index: true,
    },

    /** Brand name. */
    name: { type: String, required: true, trim: true },
    /** The salt. */
    genericName: { type: String, default: "", trim: true },

    /** Every active ingredient; allergy checks match on these, so combinations must list all. */
    ingredients: { type: [String], default: [] },

    /** Explicit allergy groups for drugs the engine's table does not know. */
    allergyGroups: { type: [String], default: [] },

    form: {
      type: String,
      enum: [
        "tablet",
        "capsule",
        "syrup",
        "suspension",
        "injection",
        "infusion",
        "cream",
        "ointment",
        "drops",
        "inhaler",
        "patch",
        "sachet",
        "other",
      ],
      default: "tablet",
    },
    strength: { type: String, default: "" },
    route: {
      type: String,
      enum: [
        "oral",
        "iv",
        "im",
        "sc",
        "topical",
        "inhaled",
        "rectal",
        "ophthalmic",
        "otic",
        "nasal",
        "other",
      ],
      default: "oral",
    },

    drugClass: { type: String, default: "" },
    /** WHO ATC code, where known. */
    atcCode: { type: String, default: "" },

    /** Drugs and Cosmetics Rules schedule; H1 and X carry pharmacy register obligations. */
    schedule: {
      type: String,
      enum: ["", "H", "H1", "X", "G"],
      default: "",
    },
    isNarcotic: { type: Boolean, default: false },

    /** Defaults offered on the prescribing screen. Never applied silently. */
    defaultDose: { type: String, default: "" },
    defaultFrequency: { type: String, default: "" },
    defaultDurationDays: { type: Number, default: null },

    /** Shown when prescribing, e.g. pregnancy, renal or paediatric cautions. */
    cautionNote: { type: String, default: "" },

    isActive: { type: Boolean, default: true, index: true },
    ...softDeleteFields,
  },
  { timestamps: true },
);

MedicineSchema.index(
  { hospitalId: 1, name: 1, strength: 1, form: 1 },
  { unique: true, partialFilterExpression: { isDeleted: false } },
);
// The prescribing search: brand or salt, as the doctor types.
MedicineSchema.index({ hospitalId: 1, name: 1 });
MedicineSchema.index({ hospitalId: 1, genericName: 1 });

const MedicineModel = mongoose.model("Medicine", MedicineSchema);

export { MedicineModel };
