import express from "express";
import { authenticate } from "../../middlewares/auth.js";
import { requirePermission } from "../../middlewares/role.middleware.js";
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

/**
 * Reading the ward board is not the same as running it.
 *
 * A nurse must see every patient on their ward to do a drug round; only the
 * doctor and the admissions desk move people between beds. So the read is wider
 * than the write, and the write stays narrow.
 */
const VIEW = requirePermission(
  PERMISSIONS.ADMISSION_MANAGE,
  PERMISSIONS.NURSING_PATIENTS_VIEW,
  PERMISSIONS.RECORD_VIEW,
);

// Literal segments before `/:id`, or "my-patients" is captured as an id.
router.get("/my-patients", requirePermission(PERMISSIONS.NURSING_PATIENTS_VIEW), admissionController.myPatients);

// US-17: whoever admits sees what doctors have recommended.
router.get("/requests", MANAGE, admissionController.requests);
router.post(
  "/requests/:consultationId/close",
  MANAGE,
  validateRequest(closeRequestSchema),
  admissionController.closeRequest,
);

router.get("/", VIEW, validateRequest(listAdmissionsSchema), admissionController.list);
router.post("/", MANAGE, validateRequest(admitSchema), admissionController.admit);

router.get("/:id", VIEW, validateRequest(admissionIdParamSchema), admissionController.getById);

router.post("/:id/transfer", MANAGE, validateRequest(transferSchema), admissionController.transfer);
// Discharge carries its own grant. Spec 6.2 CAN "Admit, transfer and discharge";
// 6.3 nurse CANNOT "Discharge a patient". Gating it on ADMISSION_MANAGE left
// `discharge.manage` enforcing nothing, so revoking it from a doctor changed
// nothing (Phase 10 permission sweep).
router.post(
  "/:id/discharge",
  requirePermission(PERMISSIONS.DISCHARGE_MANAGE),
  validateRequest(dischargeSchema),
  admissionController.discharge,
);

/**
 * Nursing assignment is a charge nurse's job, so it sits on the nursing
 * permission rather than on ADMISSION_MANAGE — the doctor who admits the
 * patient is not the person who decides who is looking after them tonight.
 */
router.post(
  "/:id/nurse",
  requirePermission(PERMISSIONS.NURSING_PATIENTS_VIEW, PERMISSIONS.ADMISSION_MANAGE),
  validateRequest(assignNurseSchema),
  admissionController.assignNurse,
);

/**
 * Scale 2 is a prescribing decision. See news2.js — using it on the wrong
 * patient makes a deteriorating one score as well, so it is restricted to
 * people who may prescribe rather than to anyone who may record observations.
 */
router.post(
  "/:id/news2-scale",
  // PRESCRIPTION_CREATE, not the non-existent PRESCRIPTION_MANAGE this once named
  // (an undefined permission silently grants nothing). Spec 6.2 "Prescribe".
  requirePermission(PERMISSIONS.PRESCRIPTION_CREATE, PERMISSIONS.ADMISSION_MANAGE),
  validateRequest(news2ScaleSchema),
  admissionController.setNews2Scale,
);

export default router;
