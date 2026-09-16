import { roleService } from "./role.service.js";
import { auditService, AUDIT } from "../audit/audit.service.js";
import { sendSuccess } from "../../utils/response.js";
import { asyncHandler } from "../../utils/asyncHandler.js";

function describe(result) {
  const parts = [];
  if (result.added.length) parts.push(`added ${result.added.join(", ")}`);
  if (result.removed.length) parts.push(`removed ${result.removed.join(", ")}`);
  const change = parts.length ? parts.join("; ") : "no change";
  const staff = result.applyToStaff
    ? `applied to ${result.staffUpdated} existing staff`
    : "existing staff keep their current access";
  return `${result.label} role: ${change} (${staff})`;
}

const roleController = {
  list: asyncHandler(async (req, res) => {
    sendSuccess(res, { data: await roleService.list(req.user) });
  }),

  update: asyncHandler(async (req, res) => {
    const result = await roleService.update(
      req.user,
      req.validated.params.role,
      req.validated.body,
    );
    auditService.record(req, {
      action: AUDIT.ROLE_PERMISSIONS_UPDATE,
      entityType: "Role",
      description: describe(result),
      metadata: {
        role: result.role,
        added: result.added,
        removed: result.removed,
        applyToStaff: result.applyToStaff,
        staffUpdated: result.staffUpdated,
      },
    });
    sendSuccess(res, { data: result });
  }),

  reset: asyncHandler(async (req, res) => {
    const result = await roleService.reset(
      req.user,
      req.validated.params.role,
      req.validated.body,
    );
    auditService.record(req, {
      action: AUDIT.ROLE_PERMISSIONS_RESET,
      entityType: "Role",
      description: `Reset to the standard set — ${describe(result)}`,
      metadata: {
        role: result.role,
        added: result.added,
        removed: result.removed,
        applyToStaff: result.applyToStaff,
        staffUpdated: result.staffUpdated,
      },
    });
    sendSuccess(res, { data: result });
  }),
};

export { roleController };
