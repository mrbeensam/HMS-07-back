import mongoose from "mongoose";
import { softDeleteFields } from "../common/shared-crud/resourceRepositoryHelpers.js";

/**
 * A clinical or operational department.
 *
 * AD-01: departments, wards, rooms and beds can be created and maintained.
 * Departments filter the doctor list when booking (AP-01) and scope reports.
 */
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

    /**
     * Clinical departments take patients; non-clinical ones (Housekeeping,
     * Records) exist for staffing and stock issue but never appear in an
     * appointment or admission picker.
     */
    isClinical: { type: Boolean, default: true, index: true },

    headOfDepartmentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },

    /** Default consultation fee. Billing reads it; clinicians never see it. */
    consultationFee: { type: Number, default: 0, min: 0 },

    /** Free-text for the moment — the roster in phase 2 makes this structured. */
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
