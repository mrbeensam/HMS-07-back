import express from "express";
import { authenticate } from "../../middlewares/auth.js";
import { requirePermission } from "../../middlewares/role.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.js";
import { PERMISSIONS } from "../../config/roles.js";
import { nursingController } from "./nursing.controller.js";
import {
  recordObservationSchema,
  observationListSchema,
  escalationListSchema,
  acknowledgeEscalationSchema,
  addNoteSchema,
  noteListSchema,
  drugRoundSchema,
  administerSchema,
  handoverSchema,
  handoverListSchema,
  idParamSchema,
  bedsideSchema,
} from "./nursing.validation.js";

const router = express.Router();

router.use(authenticate);

/** Vitals recording is deliberately broad (nurses, doctors, OPD staff); reading is broader. */
const RECORD_VITALS = requirePermission(PERMISSIONS.VITALS_RECORD);
const VIEW_VITALS = requirePermission(
  PERMISSIONS.VITALS_RECORD,
  PERMISSIONS.NURSING_PATIENTS_VIEW,
  PERMISSIONS.RECORD_VIEW,
  PERMISSIONS.CONSULTATION_MANAGE,
);

const NOTES = requirePermission(PERMISSIONS.NURSING_NOTES_MANAGE);

/** Acknowledging an escalation is limited to prescribers and senior staff, not all vitals recorders. */
const ACKNOWLEDGE = requirePermission(
  PERMISSIONS.CONSULTATION_MANAGE,
  PERMISSIONS.PRESCRIPTION_CREATE,
  PERMISSIONS.ADMISSION_MANAGE,
);
/** NU-05: matches the "Shift handover" nav gate. */
const HANDOVER = requirePermission(PERMISSIONS.HANDOVER_MANAGE);

// ---- Observations -----------------------------------------------------------
router.post(
  "/observations",
  RECORD_VITALS,
  validateRequest(recordObservationSchema),
  nursingController.recordObservation,
);
router.get(
  "/observations",
  VIEW_VITALS,
  validateRequest(observationListSchema),
  nursingController.observations,
);

// ---- NU-03: escalations -----------------------------------------------------
router.get(
  "/escalations",
  VIEW_VITALS,
  validateRequest(escalationListSchema),
  nursingController.escalations,
);
router.post(
  "/escalations/:id/acknowledge",
  ACKNOWLEDGE,
  validateRequest(acknowledgeEscalationSchema),
  nursingController.acknowledgeEscalation,
);

// ---- Notes ------------------------------------------------------------------
router.post(
  "/notes",
  NOTES,
  validateRequest(addNoteSchema),
  nursingController.addNote,
);
router.get(
  "/notes",
  VIEW_VITALS,
  validateRequest(noteListSchema),
  nursingController.notes,
);

// ---- NU-04: the drug round --------------------------------------------------
router.get(
  "/drug-round",
  VIEW_VITALS,
  validateRequest(drugRoundSchema),
  nursingController.drugRound,
);
/** Administering needs `medication.administer` (spec 6.3), narrower than viewing the round. */
router.post(
  "/administrations",
  requirePermission(PERMISSIONS.MEDICATION_ADMINISTER),
  validateRequest(administerSchema),
  nursingController.administer,
);

// ---- NU-05: SBAR handover ---------------------------------------------------
router.post(
  "/handovers",
  HANDOVER,
  validateRequest(handoverSchema),
  nursingController.submitHandover,
);
router.get(
  "/handovers",
  VIEW_VITALS,
  validateRequest(handoverListSchema),
  nursingController.handovers,
);
router.post(
  "/handovers/:id/receive",
  HANDOVER,
  validateRequest(idParamSchema),
  nursingController.acknowledgeHandover,
);

// ---- IP-04: the bedside chart ----------------------------------------------
router.get(
  "/bedside/:id",
  VIEW_VITALS,
  validateRequest(bedsideSchema),
  nursingController.bedside,
);

export default router;
