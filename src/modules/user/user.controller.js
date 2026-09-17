import { userService } from "./user.service.js";
import { toUserDto, toUserListDto, toDoctorListDto } from "./user.dto.js";
import { auditService, AUDIT } from "../audit/audit.service.js";
import { sendSuccess } from "../../utils/response.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { PERMISSION_VALUES } from "../../config/roles.js";

const userController = {
  list: asyncHandler(async (req, res) => {
    const result = await userService.list({
      hospitalId: req.user.hospitalId,
      ...req.validated.query,
    });
    sendSuccess(res, {
      data: toUserListDto(result.items),
      meta: {
        total: result.total,
        pages: result.totalPages,
        page: result.page,
      },
    });
  }),

  getById: asyncHandler(async (req, res) => {
    const user = await userService.getById(
      req.validated.params.id,
      req.user.hospitalId,
    );
    sendSuccess(res, { data: toUserDto(user) });
  }),

  create: asyncHandler(async (req, res) => {
    const { user, tempPassword } = await userService.create(
      req.user,
      req.validated.body,
    );

    auditService.record(req, {
      action: AUDIT.USER_CREATE,
      entityType: "User",
      entityId: user._id,
      description:
        `Created ${user.role} account for ${user.firstName} ${user.lastName || ""}`.trim(),
      metadata: { role: user.role, employeeId: user.employeeId },
    });

    sendSuccess(res, {
      statusCode: 201,
      // The credential travels once, in this response, so an administrator
      // setting someone up in person can read it out. It is never stored in
      // plain text and never written to the audit trail.
      data: { user: toUserDto(user), temporaryPassword: tempPassword },
    });
  }),

  update: asyncHandler(async (req, res) => {
    const { user, roleChanged } = await userService.update(
      req.user,
      req.validated.params.id,
      req.validated.body,
    );

    if (roleChanged) {
      auditService.record(req, {
        action: AUDIT.USER_ROLE_CHANGE,
        entityType: "User",
        entityId: user._id,
        description: `Changed ${user.firstName}'s role to ${user.role}`,
        metadata: { role: user.role },
      });
    }
    if (req.validated.body.permissions) {
      auditService.record(req, {
        action: AUDIT.USER_PERMISSIONS_CHANGE,
        entityType: "User",
        entityId: user._id,
        description: `Adjusted permissions for ${user.firstName}`,
        metadata: { permissions: user.permissions },
      });
    }
    auditService.record(req, {
      action: AUDIT.USER_UPDATE,
      entityType: "User",
      entityId: user._id,
      description: `Updated ${user.firstName}'s account`,
      metadata: { fields: Object.keys(req.validated.body) },
    });

    sendSuccess(res, { data: toUserDto(user) });
  }),

  deactivate: asyncHandler(async (req, res) => {
    const user = await userService.deactivate(
      req.user,
      req.validated.params.id,
    );
    auditService.record(req, {
      action: AUDIT.USER_DEACTIVATE,
      entityType: "User",
      entityId: user._id,
      description:
        `Deactivated ${user.firstName} ${user.lastName || ""}`.trim(),
    });
    sendSuccess(res, { data: toUserDto(user) });
  }),

  activate: asyncHandler(async (req, res) => {
    const user = await userService.activate(req.user, req.validated.params.id);
    auditService.record(req, {
      action: AUDIT.USER_ACTIVATE,
      entityType: "User",
      entityId: user._id,
      description:
        `Reactivated ${user.firstName} ${user.lastName || ""}`.trim(),
    });
    sendSuccess(res, { data: toUserDto(user) });
  }),

  resetCredential: asyncHandler(async (req, res) => {
    const { user, tempPassword } = await userService.resetCredential(
      req.user,
      req.validated.params.id,
    );
    auditService.record(req, {
      action: AUDIT.USER_CREDENTIAL_RESET,
      entityType: "User",
      entityId: user._id,
      description:
        `Reset the credential for ${user.firstName} ${user.lastName || ""}`.trim(),
    });
    sendSuccess(res, {
      data: { user: toUserDto(user), temporaryPassword: tempPassword },
    });
  }),

  /** Catalogue for the permission editor, flagging what this admin may grant. */
  permissionCatalogue: asyncHandler(async (req, res) => {
    sendSuccess(res, {
      data: {
        all: PERMISSION_VALUES,
        assignable: userService.assignablePermissions(req.user),
      },
    });
  }),

  listDoctors: asyncHandler(async (req, res) => {
    const doctors = await userService.listDoctors(
      req.user.hospitalId,
      req.validated.query.departmentId,
    );
    sendSuccess(res, { data: toDoctorListDto(doctors) });
  }),

  listNurses: asyncHandler(async (req, res) => {
    const nurses = await userService.listNurses(
      req.user.hospitalId,
      req.validated.query.departmentId,
    );
    sendSuccess(res, { data: toDoctorListDto(nurses) });
  }),
};

export { userController };
