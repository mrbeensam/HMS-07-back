import mongoose from "mongoose";
import { softDeleteFields } from "../common/shared-crud/resourceRepositoryHelpers.js";

/** Clinical or operational department (AD-01); filters doctors when booking and scopes reports. */
const DepartmentSchema = new mongoose.Schema(
  {
    hospitalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hospital",
      required: true,
      index: true,
    },

    name: { type: String, required: true, trim: true },
    /** Short code used in generated identifiers and on printed slips. */
    code: { type: String, required: true, trim: true, uppercase: true },
    description: { type: String, default: "" },

    /** Non-clinical departments never appear in appointment or admission pickers. */
    isClinical: { type: Boolean, default: true, index: true },

    headOfDepartmentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },

    /** Default consultation fee. Billing reads it; clinicians never see it. */
    consultationFee: { type: Number, default: 0, min: 0 },

    /** Free text; structured hours live in the roster. */
    opdTimings: { type: String, default: "" },

    isActive: { type: Boolean, default: true, index: true },
    ...softDeleteFields,
  },
  { timestamps: true },
);

DepartmentSchema.index(
  { hospitalId: 1, code: 1 },
  { unique: true, partialFilterExpression: { isDeleted: false } },
);
DepartmentSchema.index(
  { hospitalId: 1, name: 1 },
  { unique: true, partialFilterExpression: { isDeleted: false } },
);

const DepartmentModel = mongoose.model("Department", DepartmentSchema);

export { DepartmentModel };
