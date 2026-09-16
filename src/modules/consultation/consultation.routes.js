import express from "express";
import { authenticate } from "../../middlewares/auth.js";
import { requirePermission } from "../../middlewares/role.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.js";
import { PERMISSIONS } from "../../config/roles.js";
import { consultationController } from "./consultation.controller.js";
import {
  openConsultationSchema,
  updateConsultationSchema,
  addendumSchema,
  listConsultationsSchema,
  consultationIdParamSchema,
  patientIdParamSchema,
} from "./consultation.validation.js";

const router = express.Router();

router.use(authenticate);

const WRITE = requirePermission(PERMISSIONS.CONSULTATION_MANAGE);
// Reading a consultation is reading the clinical record, which nursing, lab and
// pharmacy hold in scoped forms — the record service decides how much of it
// each of them actually receives.
const READ = requirePermission(
  PERMISSIONS.RECORD_VIEW,
  PERMISSIONS.CONSULTATION_MANAGE,
);

// Literal segments first.
router.get("/my-drafts", WRITE, consultationController.myDrafts);
router.get(
  "/context/:patientId",
  READ,
  validateRequest(patientIdParamSchema),
  consultationController.clinicalContext,
);

router.get(
  "/",
  READ,
  validateRequest(listConsultationsSchema),
  consultationController.list,
);
router.post(
  "/",
  WRITE,
  validateRequest(openConsultationSchema),
  consultationController.open,
);

router.get(
  "/:id",
  READ,
  validateRequest(consultationIdParamSchema),
  consultationController.getById,
);
router.patch(
  "/:id",
  WRITE,
  validateRequest(updateConsultationSchema),
  consultationController.update,
);
router.post(
  "/:id/sign",
  WRITE,
  validateRequest(consultationIdParamSchema),
  consultationController.sign,
);
// Deliberately available to any clinician who may record consultations, not
// only the original author — a colleague spotting an error on a 2am ward round
// must be able to say so, and the addendum carries their name.
router.post(
  "/:id/addendum",
  WRITE,
  validateRequest(addendumSchema),
  consultationController.addAddendum,
);

export default router;
