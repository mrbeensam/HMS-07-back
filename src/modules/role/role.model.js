import mongoose from "mongoose";
import { ROLES } from "../../config/roles.js";

/**
 * A hospital's own permission set for one role (US-04: "permissions can be
 * configured at role level").
 *
 * No document means the role carries the standard set from `config/roles.js`.
 * A document replaces that set for this hospital: new staff at the role start
 * from it, and a role change re-seeds from it. The administrator role never has
 * one — governance access is fixed, see role.service.js.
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
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    updatedByName: { type: String, default: "" },
  },
  { timestamps: true },
);

RolePermissionSchema.index({ hospitalId: 1, role: 1 }, { unique: true });

const RolePermissionModel = mongoose.model("RolePermission", RolePermissionSchema);

export { RolePermissionModel };
