import express from "express";
import { authenticate } from "../../middlewares/auth.js";
import { requirePermission } from "../../middlewares/role.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.js";
import { PERMISSIONS } from "../../config/roles.js";
import { prescriptionController } from "./prescription.controller.js";
import {
  checkPrescriptionSchema,
  createPrescriptionSchema,
  listPrescriptionsSchema,
  cancelPrescriptionSchema,
  prescriptionIdParamSchema,
  listMedicinesSchema,
  createMedicineSchema,
} from "./prescription.validation.js";

const router = express.Router();

router.use(authenticate);

const PRESCRIBE = requirePermission(PERMISSIONS.PRESCRIPTION_CREATE);
// Pharmacy reads prescriptions to fill them; the doctor reads their own.
const READ = requirePermission(
  PERMISSIONS.PRESCRIPTION_CREATE,
  PERMISSIONS.PHARMACY_QUEUE_VIEW,
  PERMISSIONS.RECORD_VIEW,
);
// The formulary is read by prescribers, pharmacy AND the store — store staff
// link each stock item to the medicine it is, and the formulary holds no patient
// data. Only pharmacy and administration add to it.
const FORMULARY_READ = requirePermission(
  PERMISSIONS.PRESCRIPTION_CREATE,
  PERMISSIONS.PHARMACY_QUEUE_VIEW,
  PERMISSIONS.PHARMACY_STOCK_VIEW,
  PERMISSIONS.INVENTORY_VIEW,
);
const FORMULARY_WRITE = requirePermission(
  PERMISSIONS.PHARMACY_STOCK_VIEW,
  PERMISSIONS.HOSPITAL_CONFIG,
);

// ---- Formulary (literal prefix, before /:id) --------------------------------
router.get(
  "/medicines",
  FORMULARY_READ,
  validateRequest(listMedicinesSchema),
  prescriptionController.listMedicines,
);
router.post(
  "/medicines",
  FORMULARY_WRITE,
  validateRequest(createMedicineSchema),
  prescriptionController.createMedicine,
);

/**
 * The safety check. Writes nothing.
 *
 * Called as each line is added so the alert appears while the doctor is still
 * choosing — which is the whole reason this check lives here rather than only
 * on the pharmacy's dispensing screen.
 */
router.post(
  "/check",
  PRESCRIBE,
  validateRequest(checkPrescriptionSchema),
  prescriptionController.check,
);

router.get("/", READ, validateRequest(listPrescriptionsSchema), prescriptionController.list);
router.post(
  "/",
  PRESCRIBE,
  validateRequest(createPrescriptionSchema),
  prescriptionController.create,
);

router.get(
  "/:id",
  READ,
  validateRequest(prescriptionIdParamSchema),
  prescriptionController.getById,
);
router.post(
  "/:id/cancel",
  PRESCRIBE,
  validateRequest(cancelPrescriptionSchema),
  prescriptionController.cancel,
);

export default router;
