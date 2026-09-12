import mongoose from "mongoose";
import { softDeleteFields } from "../common/shared-crud/resourceRepositoryHelpers.js";

/**
 * The formulary — what can be prescribed.
 *
 * Prescribing free text would be simpler and is what paper does. It is also
 * what makes every downstream safety check impossible: an allergy cannot be
 * matched against a handwritten brand name, a duplicate cannot be spotted
 * across two spellings, and the pharmacy cannot tell whether it has the thing
 * in stock. So a prescription line points at a catalogue entry.
 *
 * `ingredients` is the load-bearing field. A brand name tells you nothing —
 * Augmentin is amoxicillin plus clavulanate, and only the ingredient list makes
 * a penicillin allergy fire.
 */
const MedicineSchema = new mongoose.Schema(
  {
    hospitalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hospital",
      required: true,
      index: true,
    },

    /** Brand name, as printed on the box the patient will be handed. */
    name: { type: String, required: true, trim: true },
    /** The salt. What a doctor thinks in and what a pharmacist substitutes on. */
    genericName: { type: String, default: "", trim: true },

    /**
     * Every active ingredient, normalised-ish. The safety engine matches on
     * these, so a combination drug must list all of them or its allergy check
     * silently passes.
     */
    ingredients: { type: [String], default: [] },

    /**
     * Explicit allergy groups, when the engine's table does not know this drug.
     * How a pharmacist corrects a gap without a code change.
     */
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
      enum: ["oral", "iv", "im", "sc", "topical", "inhaled", "rectal", "ophthalmic", "otic", "nasal", "other"],
      default: "oral",
    },

    drugClass: { type: String, default: "" },
    /** WHO ATC code, where known. Useful later for reporting and analytics. */
    atcCode: { type: String, default: "" },

    /**
     * Schedule H / H1 / X under the Indian Drugs and Cosmetics Rules. H1 and X
     * carry register obligations at the pharmacy, so the flag has to travel
     * with the prescription rather than be looked up later.
     */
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

    /** Shown beside the drug when prescribing — pregnancy, renal, paediatric. */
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
