import mongoose from "mongoose";

import { RolePermissionModel } from "./role.model.js";
import { UserModel } from "../user/user.model.js";
import { AppError } from "../../utils/AppError.js";
import { requireHospital } from "../common/shared-crud/resourceRepositoryHelpers.js";
import {
  ROLES,
  ROLE_LABELS,
  PERMISSIONS,
  PERMISSION_VALUES,
  ADMIN_ONLY_PERMISSIONS,
  defaultPermissionsFor,
  isValidRole,
  isValidPermission,
} from "../../config/roles.js";

/**
 * Role-level permissions (US-04). A role may hold what the admin holds plus its own standard
 * set (section 6.8); the admin role is fixed. Applying to staff applies only the diff.
 */

/** Sort permissions into catalogue order. */
const ordered = (list) => PERMISSION_VALUES.filter((p) => list.includes(p));

const sameSet = (a, b) =>
  a.length === b.length && a.every((p) => b.includes(p));

/** The set a person given `role` at this hospital starts with. */
export async function permissionsForRole(hospitalId, role) {
  if (role === ROLES.ADMIN) return defaultPermissionsFor(role);
  const template = await RolePermissionModel.findOne({ hospitalId, role })
    .select("permissions")
    .lean();
  return template ? ordered(template.permissions) : defaultPermissionsFor(role);
}

/** What this administrator may include in `role`'s set. */
export function grantableForRole(actor, role) {
  if (role === ROLES.ADMIN) return [];
  const held = new Set(actor.permissions || []);
  const standard = new Set(defaultPermissionsFor(role));
  return PERMISSION_VALUES.filter(
    (p) =>
      !ADMIN_ONLY_PERMISSIONS.includes(p) && (held.has(p) || standard.has(p)),
  );
}

class RoleService {
  async list(actor) {
    const hospitalId = actor.hospitalId;
    requireHospital(hospitalId, "roleService.list");

    const [templates, counts] = await Promise.all([
      RolePermissionModel.find({ hospitalId }).lean(),
      UserModel.aggregate([
        {
          $match: {
            hospitalId: new mongoose.Types.ObjectId(String(hospitalId)),
            isDeleted: false,
          },
        },
        {
          $group: {
            _id: "$role",
            total: { $sum: 1 },
            active: { $sum: { $cond: ["$isActive", 1, 0] } },
          },
        },
      ]),
    ]);

    return Object.values(ROLES).map((role) => {
      const template =
        role === ROLES.ADMIN ? null : templates.find((t) => t.role === role);
      const defaults = defaultPermissionsFor(role);
      const permissions = template ? ordered(template.permissions) : defaults;
      const staff = counts.find((c) => c._id === role);
      return {
        role,
        label: ROLE_LABELS[role],
        editable: role !== ROLES.ADMIN,
        customised: Boolean(template) && !sameSet(permissions, defaults),
        permissions,
        defaults,
        grantable: grantableForRole(actor, role),
        staff: { total: staff?.total ?? 0, active: staff?.active ?? 0 },
        updatedAt: template?.updatedAt ?? null,
        updatedByName: template?.updatedByName ?? "",
      };
    });
  }

  async update(actor, role, { permissions, applyToStaff = false }) {
    this.#assertEditable(role);
    const next = ordered([...new Set(permissions)]);
    this.#assertValid(actor, role, permissions, next);
    return await this.#save(actor, role, next, { applyToStaff, reset: false });
  }

  /** Reset to the standard set from the permission matrix. */
  async reset(actor, role, { applyToStaff = false }) {
    this.#assertEditable(role);
    return await this.#save(actor, role, defaultPermissionsFor(role), {
      applyToStaff,
      reset: true,
    });
  }

  #assertEditable(role) {
    if (!isValidRole(role))
      throw new AppError("Unknown role", 404, { code: "ROLE_UNKNOWN" });
    if (role === ROLES.ADMIN) {
      throw new AppError(
        "The administrator role is fixed. It manages access to the record and must never be able to read it.",
        409,
        { code: "ROLE_NOT_EDITABLE" },
      );
    }
  }

  #assertValid(actor, role, submitted, next) {
    const unknown = submitted.filter((p) => !isValidPermission(p));
    if (unknown.length) {
      throw new AppError("Unknown permission", 400, {
        code: "PERMISSION_UNKNOWN",
        details: { permissions: unknown },
      });
    }
    const adminOnly = next.filter((p) => ADMIN_ONLY_PERMISSIONS.includes(p));
    if (adminOnly.length) {
      throw new AppError(
        "Those permissions come with the administrator role and cannot be given to another role",
        403,
        {
          code: "PERMISSION_NOT_ASSIGNABLE",
          details: { permissions: adminOnly },
        },
      );
    }
    if (!next.includes(PERMISSIONS.DASHBOARD_VIEW)) {
      throw new AppError(
        "Every role keeps the dashboard — it is where staff land after signing in",
        400,
        {
          code: "DASHBOARD_REQUIRED",
        },
      );
    }
    const allowed = new Set(grantableForRole(actor, role));
    const beyond = next.filter((p) => !allowed.has(p));
    if (beyond.length) {
      throw new AppError(
        "A role can only be given permissions you hold yourself, or ones in that role's standard set",
        403,
        { code: "PERMISSION_ESCALATION", details: { permissions: beyond } },
      );
    }
  }

  async #save(actor, role, next, { applyToStaff, reset }) {
    const hospitalId = actor.hospitalId;
    requireHospital(hospitalId, "roleService.save");

    const before = await permissionsForRole(hospitalId, role);
    const added = next.filter((p) => !before.includes(p));
    const removed = before.filter((p) => !next.includes(p));

    if (reset) {
      await RolePermissionModel.deleteOne({ hospitalId, role });
    } else {
      await RolePermissionModel.findOneAndUpdate(
        { hospitalId, role },
        {
          permissions: next,
          updatedBy: actor.id,
          updatedByName: actor.name || "",
        },
        { upsert: true, new: true, setDefaultsOnInsert: true },
      );
    }

    let staffUpdated = 0;
    if (applyToStaff && (added.length || removed.length)) {
      const filter = { hospitalId, role, isDeleted: false };
      // Two writes: MongoDB refuses $pull and $addToSet on one field in one update.
      if (removed.length)
        await UserModel.updateMany(filter, {
          $pull: { permissions: { $in: removed } },
        });
      if (added.length)
        await UserModel.updateMany(filter, {
          $addToSet: { permissions: { $each: added } },
        });
      staffUpdated = await UserModel.countDocuments(filter);
    }

    return {
      role,
      label: ROLE_LABELS[role],
      permissions: next,
      added,
      removed,
      applyToStaff: Boolean(applyToStaff),
      staffUpdated,
      customised: !reset && !sameSet(next, defaultPermissionsFor(role)),
    };
  }
}

export const roleService = new RoleService();
