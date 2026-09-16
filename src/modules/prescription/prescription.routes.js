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
  updateMedicineSchema,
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
// Store staff also read the formulary (no patient data) to link stock items; only pharmacy/admin write.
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
router.patch(
  "/medicines/:id",
  FORMULARY_WRITE,
  validateRequest(updateMedicineSchema),
  prescriptionController.updateMedicine,
);

// Safety check while prescribing, called per added line. Writes nothing.
router.post(
  "/check",
  PRESCRIBE,
  validateRequest(checkPrescriptionSchema),
  prescriptionController.check,
);

router.get(
  "/",
  READ,
  validateRequest(listPrescriptionsSchema),
  prescriptionController.list,
);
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
