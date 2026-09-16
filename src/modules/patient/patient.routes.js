import express from "express";
import { authenticate } from "../../middlewares/auth.js";
import { requirePermission } from "../../middlewares/role.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.js";
import { PERMISSIONS } from "../../config/roles.js";
import { patientController } from "./patient.controller.js";
import {
  registerPatientSchema,
  checkDuplicatesSchema,
  updatePatientSchema,
  setAllergiesSchema,
  listPatientsSchema,
  patientIdParamSchema,
  byPatientIdSchema,
  scanCodeSchema,
} from "./patient.validation.js";

const router = express.Router();

router.use(authenticate);

// Separate grants: view, register, and recording allergies (a clinical assertion).
const VIEW = requirePermission(PERMISSIONS.PATIENTS_VIEW);
const MANAGE = requirePermission(PERMISSIONS.PATIENTS_MANAGE);
const CLINICAL = requirePermission(
  PERMISSIONS.CONSULTATION_MANAGE,
  PERMISSIONS.NURSING_NOTES_MANAGE,
  PERMISSIONS.PATIENTS_MANAGE,
);

// Literal segments before any /:id form.
router.post(
  "/check-duplicates",
  MANAGE,
  validateRequest(checkDuplicatesSchema),
  patientController.checkDuplicates,
);
router.get(
  "/by-patient-id/:patientId",
  VIEW,
  validateRequest(byPatientIdSchema),
  patientController.getByPatientId,
);
// Point-of-care roles only. Deliberately not billing: the band carries allergies,
// which are kept off billing screens (CLINICAL_SAFETY §20).
router.get(
  "/scan/:code",
  requirePermission(
    PERMISSIONS.PATIENTS_MANAGE,
    PERMISSIONS.VITALS_RECORD,
    PERMISSIONS.CONSULTATION_MANAGE,
    PERMISSIONS.RECORD_VIEW,
    PERMISSIONS.LAB_QUEUE_VIEW,
    PERMISSIONS.PHARMACY_DISPENSE,
  ),
  validateRequest(scanCodeSchema),
  patientController.scan,
);

router.get(
  "/",
  VIEW,
  validateRequest(listPatientsSchema),
  patientController.list,
);
router.post(
  "/",
  MANAGE,
  validateRequest(registerPatientSchema),
  patientController.register,
);

router.get(
  "/:id",
  VIEW,
  validateRequest(patientIdParamSchema),
  patientController.getById,
);
// Banner includes allergies, so it uses the scan grant, not patients.view (excludes billing
// and admin; spec 6.6/6.8, CLINICAL_SAFETY §20).
router.get(
  "/:id/banner",
  requirePermission(
    PERMISSIONS.PATIENTS_MANAGE,
    PERMISSIONS.VITALS_RECORD,
    PERMISSIONS.CONSULTATION_MANAGE,
    PERMISSIONS.RECORD_VIEW,
    PERMISSIONS.LAB_QUEUE_VIEW,
    PERMISSIONS.PHARMACY_DISPENSE,
  ),
  validateRequest(patientIdParamSchema),
  patientController.banner,
);
router.patch(
  "/:id",
  MANAGE,
  validateRequest(updatePatientSchema),
  patientController.update,
);
router.put(
  "/:id/allergies",
  CLINICAL,
  validateRequest(setAllergiesSchema),
  patientController.setAllergies,
);

export default router;
