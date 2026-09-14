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

// Finding a patient is not the same grant as registering one, and neither is
// the same as recording an allergy — which is a clinical assertion.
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
// Everyone who handles a patient or their sample at the point of care: the
// desk, the ward, the consulting room, the bench and the dispensary. What a
// scan returns is the identity band, which each of these already receives on
// their own screens. Not billing, deliberately — it holds patients.view to find
// a patient for a bill, and the band's allergy strip is kept off every billing
// screen (CLINICAL_SAFETY §20).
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

router.get("/", VIEW, validateRequest(listPatientsSchema), patientController.list);
router.post("/", MANAGE, validateRequest(registerPatientSchema), patientController.register);

router.get("/:id", VIEW, validateRequest(patientIdParamSchema), patientController.getById);
router.get(
  "/:id/banner",
  VIEW,
  validateRequest(patientIdParamSchema),
  patientController.banner,
);
router.patch("/:id", MANAGE, validateRequest(updatePatientSchema), patientController.update);
router.put(
  "/:id/allergies",
  CLINICAL,
  validateRequest(setAllergiesSchema),
  patientController.setAllergies,
);

export default router;
