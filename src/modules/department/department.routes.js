import express from "express";
import { authenticate } from "../../middlewares/auth.js";
import { requirePermission } from "../../middlewares/role.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.js";
import { PERMISSIONS } from "../../config/roles.js";
import { departmentController } from "./department.controller.js";
import {
  createDepartmentSchema,
  updateDepartmentSchema,
  listDepartmentsSchema,
  departmentIdParamSchema,
} from "./department.validation.js";

const router = express.Router();

router.use(authenticate);

// Reading the department list is not an administrative act — reception needs it
// to book, and every clinical screen needs it to label. Writing is admin-only.
const READ = requirePermission(
  PERMISSIONS.DASHBOARD_VIEW,
  PERMISSIONS.APPOINTMENTS_VIEW,
  PERMISSIONS.HOSPITAL_CONFIG,
);
const WRITE = requirePermission(PERMISSIONS.HOSPITAL_CONFIG);

router.get(
  "/",
  READ,
  validateRequest(listDepartmentsSchema),
  departmentController.list,
);
router.post(
  "/",
  WRITE,
  validateRequest(createDepartmentSchema),
  departmentController.create,
);

router.get(
  "/:id",
  READ,
  validateRequest(departmentIdParamSchema),
  departmentController.getById,
);
router.patch(
  "/:id",
  WRITE,
  validateRequest(updateDepartmentSchema),
  departmentController.update,
);
router.delete(
  "/:id",
  WRITE,
  validateRequest(departmentIdParamSchema),
  departmentController.deactivate,
);
router.post(
  "/:id/activate",
  WRITE,
  validateRequest(departmentIdParamSchema),
  departmentController.activate,
);

export default router;
