import express from "express";
import { authenticate } from "../../middlewares/auth.js";
import { requirePermission } from "../../middlewares/role.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.js";
import { PERMISSIONS } from "../../config/roles.js";
import { auditController } from "./audit.controller.js";
import { listAuditSchema, patientAuditSchema } from "./audit.validation.js";

const router = express.Router();

router.use(authenticate);

router.get(
  "/",
  requirePermission(PERMISSIONS.AUDIT_VIEW),
  validateRequest(listAuditSchema),
  auditController.list,
);

// Literal segment before any /:id form.
router.get(
  "/patient/:patientId",
  requirePermission(PERMISSIONS.AUDIT_VIEW),
  validateRequest(patientAuditSchema),
  auditController.forPatient,
);

export default router;
