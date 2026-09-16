import express from "express";
import { z } from "zod";
import { authenticate } from "../../middlewares/auth.js";
import { requirePermission } from "../../middlewares/role.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.js";
import { PERMISSIONS } from "../../config/roles.js";
import { recordController } from "./record.controller.js";
import { objectIdSchema, empty } from "../../utils/validationPrimitives.js";

const router = express.Router();

router.use(authenticate);

const patientIdParamSchema = z.object({
  params: z.object({ patientId: objectIdSchema }),
  query: empty,
  body: empty,
});

/** One route, a role-scoped view of the record per caller (MR-02 to MR-04). */
router.get(
  "/:patientId",
  requirePermission(
    PERMISSIONS.RECORD_VIEW,
    PERMISSIONS.CONSULTATION_MANAGE,
    PERMISSIONS.VITALS_RECORD,
    PERMISSIONS.LAB_RESULTS_MANAGE,
    PERMISSIONS.PHARMACY_DISPENSE,
  ),
  validateRequest(patientIdParamSchema),
  recordController.forPatient,
);

export default router;
