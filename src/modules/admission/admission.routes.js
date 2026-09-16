import express from "express";
import { authenticate } from "../../middlewares/auth.js";
import {
  requirePermission,
  requireIcuAccess,
} from "../../middlewares/role.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.js";
import { PERMISSIONS } from "../../config/roles.js";
import { admissionController } from "./admission.controller.js";
import {
  admitSchema,
  transferSchema,
  dischargeSchema,
  listAdmissionsSchema,
  admissionIdParamSchema,
  assignNurseSchema,
  news2ScaleSchema,
  closeRequestSchema,
} from "./admission.validation.js";

const router = express.Router();

router.use(authenticate);

const MANAGE = requirePermission(PERMISSIONS.ADMISSION_MANAGE);

/** Read access is wider than write: nurses see the ward board but cannot move patients. */
const VIEW = requirePermission(
  PERMISSIONS.ADMISSION_MANAGE,
  PERMISSIONS.NURSING_PATIENTS_VIEW,
  PERMISSIONS.RECORD_VIEW,
);

// Literal segments before `/:id`, or "my-patients" is captured as an id.
router.get(
  "/my-patients",
  requirePermission(PERMISSIONS.NURSING_PATIENTS_VIEW),
  admissionController.myPatients,
);

// US-17: whoever admits sees what doctors have recommended.
router.get("/requests", MANAGE, admissionController.requests);
router.post(
  "/requests/:consultationId/close",
  MANAGE,
  validateRequest(closeRequestSchema),
  admissionController.closeRequest,
);

/** IP-04: the ICU workspace (every ICU and HDU bed) is for ICU staff only. */
const ICU_WORKSPACE = (req, res, next) =>
  req.validated.query.acuity === "critical"
    ? requireIcuAccess(req, res, next)
    : next();

router.get(
  "/",
  VIEW,
  validateRequest(listAdmissionsSchema),
  ICU_WORKSPACE,
  admissionController.list,
);
router.post(
  "/",
  MANAGE,
  validateRequest(admitSchema),
  admissionController.admit,
);

router.get(
  "/:id",
  VIEW,
  validateRequest(admissionIdParamSchema),
  admissionController.getById,
);

router.post(
  "/:id/transfer",
  MANAGE,
  validateRequest(transferSchema),
  admissionController.transfer,
);
// Discharge has its own permission (spec 6.2/6.3), so revoking `discharge.manage` takes effect.
router.post(
  "/:id/discharge",
  requirePermission(PERMISSIONS.DISCHARGE_MANAGE),
  validateRequest(dischargeSchema),
  admissionController.discharge,
);

// Nurse assignment is a charge nurse's job, so the nursing permission also allows it.
router.post(
  "/:id/nurse",
  requirePermission(
    PERMISSIONS.NURSING_PATIENTS_VIEW,
    PERMISSIONS.ADMISSION_MANAGE,
  ),
  validateRequest(assignNurseSchema),
  admissionController.assignNurse,
);

// NEWS2 Scale 2 is a prescribing decision: misuse hides deterioration (see news2.js).
router.post(
  "/:id/news2-scale",
  requirePermission(
    PERMISSIONS.PRESCRIPTION_CREATE,
    PERMISSIONS.ADMISSION_MANAGE,
  ),
  validateRequest(news2ScaleSchema),
  admissionController.setNews2Scale,
);

export default router;
