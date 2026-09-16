import mongoose from "mongoose";
import { ROLES } from "../../config/roles.js";

/**
 * Per-hospital permission override for a role (US-04); absent means config/roles.js defaults.
 * Never stored for the admin role, whose access is fixed (see role.service.js).
 */
const RolePermissionSchema = new mongoose.Schema(
  {
    hospitalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hospital",
      required: true,
    },
    role: { type: String, enum: Object.values(ROLES), required: true },
    permissions: { type: [String], default: [] },
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    updatedByName: { type: String, default: "" },
  },
  { timestamps: true },
);

RolePermissionSchema.index({ hospitalId: 1, role: 1 }, { unique: true });

const RolePermissionModel = mongoose.model(
  "RolePermission",
  RolePermissionSchema,
);

export { RolePermissionModel };
