import express from "express";
import { authenticate } from "../../middlewares/auth.js";
import { requirePermission } from "../../middlewares/role.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.js";
import { PERMISSIONS } from "../../config/roles.js";
import { roleController } from "./role.controller.js";
import { updateRoleSchema, resetRoleSchema } from "./role.validation.js";

/**
 * US-04 role-level permissions. `roles.manage` is administrator-only and was,
 * until this module, a permission that gated nothing.
 */
const router = express.Router();

router.use(authenticate);

const MANAGE = requirePermission(PERMISSIONS.MANAGE_ROLES);

router.get("/", MANAGE, roleController.list);
router.put(
  "/:role",
  MANAGE,
  validateRequest(updateRoleSchema),
  roleController.update,
);
router.post(
  "/:role/reset",
  MANAGE,
  validateRequest(resetRoleSchema),
  roleController.reset,
);

export default router;
