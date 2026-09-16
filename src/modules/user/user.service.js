import crypto from "node:crypto";

import { UserModel, hashPassword } from "./user.model.js";
import { userRepository } from "./user.repository.js";
import { SessionModel } from "../auth/session.model.js";
import { DepartmentModel } from "../department/department.model.js";
import { WardModel } from "../ward/ward.model.js";
import { permissionsForRole } from "../role/role.service.js";
import { AppError } from "../../utils/AppError.js";
import {
  ROLES,
  ADMIN_ONLY_PERMISSIONS,
  ASSIGNABLE_PERMISSIONS,
  isValidRole,
  isValidPermission,
} from "../../config/roles.js";
import {
  sendWelcomeEmail,
  sendCredentialResetEmail,
} from "../../utils/emailService.js";

/** Readable temporary password; omits easily misread characters (0/O, 1/l/I). */
function generateTempPassword() {
  const upper = "ABCDEFGHJKMNPQRSTUVWXYZ";
  const lower = "abcdefghijkmnpqrstuvwxyz";
  const digits = "23456789";
  const pick = (set, n) =>
    Array.from({ length: n }, () => set[crypto.randomInt(0, set.length)]).join(
      "",
    );
  return `${pick(upper, 2)}${pick(lower, 6)}${pick(digits, 3)}-${pick(lower, 2)}`;
}

class UserService {
  /** An admin cannot grant a permission they do not hold themselves (spec 6.8). */
  #assertMayGrant(actor, permissions) {
    const held = new Set(actor.permissions || []);

    const forbidden = permissions.filter((p) =>
      ADMIN_ONLY_PERMISSIONS.includes(p),
    );
    if (forbidden.length) {
      throw new AppError(
        "Those permissions come with the administrator role and cannot be granted individually",
        403,
        {
          code: "PERMISSION_NOT_ASSIGNABLE",
          details: { permissions: forbidden },
        },
      );
    }

    const beyond = permissions.filter((p) => !held.has(p));
    if (beyond.length) {
      throw new AppError(
        "You cannot grant access you do not hold yourself",
        403,
        {
          code: "PERMISSION_ESCALATION",
          details: { permissions: beyond },
        },
      );
    }
  }

  /** US-23 ward allocation, nurses only; it widens care relationships (breakglass.service). */
  async #resolveWards(hospitalId, role, wardIds) {
    if (!Array.isArray(wardIds) || wardIds.length === 0) return [];
    if (role !== ROLES.NURSE) {
      throw new AppError("Only nurses are allocated to wards", 400, {
        code: "WARD_ALLOCATION_NURSES_ONLY",
      });
    }
    const unique = [...new Set(wardIds.map(String))];
    const found = await WardModel.countDocuments({
      _id: { $in: unique },
      hospitalId,
      isDeleted: false,
    });
    if (found !== unique.length) throw new AppError("Ward not found", 404);
    return unique;
  }

  #assertValidPermissions(permissions) {
    const unknown = permissions.filter((p) => !isValidPermission(p));
    if (unknown.length) {
      throw new AppError("Unknown permission", 400, {
        code: "PERMISSION_UNKNOWN",
        details: { permissions: unknown },
      });
    }
  }

  async create(actor, data) {
    const hospitalId = actor.hospitalId;

    if (!isValidRole(data.role)) {
      throw new AppError("Unknown role", 400, { code: "ROLE_UNKNOWN" });
    }

    const [emailClash, idClash] = await Promise.all([
      UserModel.findOne({
        hospitalId,
        email: data.email.toLowerCase(),
        isDeleted: false,
      }),
      userRepository.findByEmployeeId(data.employeeId, hospitalId),
    ]);
    if (emailClash) {
      throw new AppError("Someone here already uses that email address", 409, {
        code: "EMAIL_EXISTS",
      });
    }
    if (idClash) {
      throw new AppError("That employee ID is already in use", 409, {
        code: "EMPLOYEE_ID_EXISTS",
      });
    }

    if (data.departmentId) {
      const dept = await DepartmentModel.findOne({
        _id: data.departmentId,
        hospitalId,
        isDeleted: false,
      });
      if (!dept) throw new AppError("Department not found", 404);
    }

    // Role defaults (hospital's own per US-04, else standard) bypass the escalation guard;
    // explicit per-user permissions (Flow 4 step 4) go through it.
    let permissions = await permissionsForRole(hospitalId, data.role);
    if (Array.isArray(data.permissions)) {
      this.#assertValidPermissions(data.permissions);
      this.#assertMayGrant(actor, data.permissions);
      permissions = data.permissions;
    }
    const wardIds = await this.#resolveWards(
      hospitalId,
      data.role,
      data.wardIds,
    );

    const tempPassword = data.password || generateTempPassword();

    const user = await userRepository.create({
      hospitalId,
      employeeId: data.employeeId,
      firstName: data.firstName,
      lastName: data.lastName || "",
      email: data.email.toLowerCase(),
      phone: data.phone || "",
      passwordHash: await hashPassword(tempPassword),
      role: data.role,
      designation: data.designation || "",
      departmentId: data.departmentId || null,
      permissions,
      registrationNumber: data.registrationNumber || "",
      specialization: data.specialization || "",
      qualifications: data.qualifications || "",
      icuAuthorized: Boolean(data.icuAuthorized),
      wardIds,
      // Flow 4 steps 5-6: active, with a forced password change on first sign-in.
      isActive: true,
      mustChangePassword: true,
    });

    const { HospitalModel } = await import("../hospital/hospital.model.js");
    const hospital = await HospitalModel.findById(hospitalId).select("name");

    await sendWelcomeEmail({
      to: user.email,
      name: user.firstName,
      hospitalName: hospital?.name || "the hospital",
      employeeId: user.employeeId,
      tempPassword,
    });

    // Returned for in-person handover; never stored or logged.
    return { user, tempPassword };
  }

  async list(params) {
    return await userRepository.list(params);
  }

  async getById(id, hospitalId) {
    const user = await UserModel.findOne({
      _id: id,
      hospitalId,
      isDeleted: false,
    }).populate("departmentId", "name code");
    if (!user) throw new AppError("User not found", 404);
    return user;
  }

  async update(actor, id, patch) {
    const hospitalId = actor.hospitalId;
    const user = await UserModel.findOne({
      _id: id,
      hospitalId,
      isDeleted: false,
    });
    if (!user) throw new AppError("User not found", 404);

    if (patch.email && patch.email.toLowerCase() !== user.email) {
      const clash = await UserModel.findOne({
        hospitalId,
        email: patch.email.toLowerCase(),
        isDeleted: false,
        _id: { $ne: id },
      });
      if (clash) {
        throw new AppError(
          "Someone here already uses that email address",
          409,
          {
            code: "EMAIL_EXISTS",
          },
        );
      }
    }

    // AD-02: a role change re-seeds permissions unless they are set in the same request.
    let roleChanged = false;
    if (patch.role && patch.role !== user.role) {
      if (!isValidRole(patch.role)) {
        throw new AppError("Unknown role", 400, { code: "ROLE_UNKNOWN" });
      }
      roleChanged = true;
      user.role = patch.role;
      if (!Array.isArray(patch.permissions)) {
        user.permissions = await permissionsForRole(hospitalId, patch.role);
      }
      // Ward allocations are cleared when leaving the nurse role.
      if (patch.role !== ROLES.NURSE && patch.wardIds === undefined)
        user.wardIds = [];
    }

    if (patch.wardIds !== undefined) {
      user.wardIds = await this.#resolveWards(
        hospitalId,
        user.role,
        patch.wardIds,
      );
    }

    if (Array.isArray(patch.permissions)) {
      this.#assertValidPermissions(patch.permissions);
      this.#assertMayGrant(actor, patch.permissions);
      user.permissions = patch.permissions;
    }

    if (patch.departmentId !== undefined) {
      if (patch.departmentId) {
        const dept = await DepartmentModel.findOne({
          _id: patch.departmentId,
          hospitalId,
          isDeleted: false,
        });
        if (!dept) throw new AppError("Department not found", 404);
      }
      user.departmentId = patch.departmentId || null;
    }

    for (const field of [
      "firstName",
      "lastName",
      "email",
      "phone",
      "designation",
      "registrationNumber",
      "specialization",
      "qualifications",
      "icuAuthorized",
    ]) {
      if (patch[field] !== undefined) {
        user[field] =
          field === "email" ? String(patch[field]).toLowerCase() : patch[field];
      }
    }

    await user.save();
    return { user, roleChanged };
  }

  /** Deactivate (never delete) and revoke every live session immediately. */
  async deactivate(actor, id) {
    if (String(id) === String(actor.id)) {
      throw new AppError("You cannot deactivate your own account", 400, {
        code: "CANNOT_DEACTIVATE_SELF",
      });
    }

    const user = await UserModel.findOne({
      _id: id,
      hospitalId: actor.hospitalId,
      isDeleted: false,
    });
    if (!user) throw new AppError("User not found", 404);

    // Keep at least one active admin, or the hospital locks itself out.
    if (user.role === ROLES.ADMIN && user.isActive) {
      const admins = await userRepository.countByRole(
        actor.hospitalId,
        ROLES.ADMIN,
      );
      if (admins <= 1) {
        throw new AppError(
          "This is the only active administrator. Appoint another one first.",
          409,
          { code: "LAST_ADMINISTRATOR" },
        );
      }
    }

    user.isActive = false;
    await user.save();

    await SessionModel.updateMany(
      { userId: user._id, revokedAt: null },
      { revokedAt: new Date(), revokedReason: "account deactivated" },
    );

    return user;
  }

  async activate(actor, id) {
    const user = await userRepository.activate(id, actor.hospitalId);
    if (!user) throw new AppError("User not found", 404);
    return user;
  }

  /** Issue a fresh temporary credential and force a change on next sign-in. */
  async resetCredential(actor, id) {
    const user = await UserModel.findOne({
      _id: id,
      hospitalId: actor.hospitalId,
      isDeleted: false,
    });
    if (!user) throw new AppError("User not found", 404);

    const tempPassword = generateTempPassword();
    user.passwordHash = await hashPassword(tempPassword);
    user.mustChangePassword = true;
    user.passwordChangedAt = new Date();
    user.failedLoginAttempts = 0;
    user.lockedUntil = null;
    await user.save();

    await SessionModel.updateMany(
      { userId: user._id, revokedAt: null },
      {
        revokedAt: new Date(),
        revokedReason: "credential reset by administrator",
      },
    );

    await sendCredentialResetEmail({
      to: user.email,
      name: user.firstName,
      tempPassword,
    });

    return { user, tempPassword };
  }

  /** Permissions an administrator may offer in the per-user editor. */
  assignablePermissions(actor) {
    const held = new Set(actor.permissions || []);
    return ASSIGNABLE_PERMISSIONS.map((p) => ({
      permission: p,
      grantable: held.has(p),
    }));
  }

  async listDoctors(hospitalId, departmentId) {
    return await userRepository.listDoctors(hospitalId, departmentId);
  }
}

export const userService = new UserService();
export { generateTempPassword };
