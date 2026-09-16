import express from "express";
import { authenticate } from "../../middlewares/auth.js";
import { requirePermission } from "../../middlewares/role.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.js";
import { PERMISSIONS as P } from "../../config/roles.js";
import { pharmacyController as c } from "./pharmacy.controller.js";
import {
  queueSchema,
  prescriptionIdParamSchema,
  dispenseSchema,
} from "./pharmacy.validation.js";

const router = express.Router();
router.use(authenticate);

/** Section 6.3: a doctor prescribes and never dispenses. Section 6.5: the reverse. */
const DISPENSE = requirePermission(P.PHARMACY_DISPENSE);

router.get(
  "/queue",
  requirePermission(P.PHARMACY_QUEUE_VIEW),
  validateRequest(queueSchema),
  c.queue,
);

router.get(
  "/prescriptions/:id/dispense-context",
  DISPENSE,
  validateRequest(prescriptionIdParamSchema),
  c.context,
);
router.post(
  "/prescriptions/:id/dispense",
  DISPENSE,
  validateRequest(dispenseSchema),
  c.dispense,
);

// What was handed over is part of the record the prescriber and nurse read too.
router.get(
  "/prescriptions/:id/dispensings",
  requirePermission(
    P.PHARMACY_QUEUE_VIEW,
    P.PRESCRIPTION_CREATE,
    P.RECORD_VIEW,
  ),
  validateRequest(prescriptionIdParamSchema),
  c.dispensings,
);

export default router;
