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

/**
 * Recording observations is a wide permission on purpose.
 *
 * Nurses, doctors and OPD staff all take vitals, and a system that makes the
 * wrong person's screen read-only at the bedside gets worked around with a
 * shared login. Reading them is wider still — they are a core part of the
 * clinical record.
 */
const RECORD_VITALS = requirePermission(PERMISSIONS.VITALS_RECORD);
const VIEW_VITALS = requirePermission(
  PERMISSIONS.VITALS_RECORD,
  PERMISSIONS.NURSING_PATIENTS_VIEW,
  PERMISSIONS.RECORD_VIEW,
  PERMISSIONS.CONSULTATION_MANAGE,
);

const NOTES = requirePermission(PERMISSIONS.NURSING_NOTES_MANAGE);

/**
 * Acknowledging an escalation means a clinician has reviewed the patient.
 *
 * Left deliberately to prescribers and senior nursing rather than to anyone who
 * can record a vital — an escalation that the person who raised it can close
 * is not an escalation.
 */
const ACKNOWLEDGE = requirePermission(
  PERMISSIONS.CONSULTATION_MANAGE,
  // Was PRESCRIPTION_MANAGE, which does not exist and so matched nobody.
  PERMISSIONS.PRESCRIPTION_CREATE,
  PERMISSIONS.ADMISSION_MANAGE,
);
/** NU-05 / nav "Shift handover" are gated on handover.manage; the API now agrees. */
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
router.post("/notes", NOTES, validateRequest(addNoteSchema), nursingController.addNote);
router.get("/notes", VIEW_VITALS, validateRequest(noteListSchema), nursingController.notes);

// ---- NU-04: the drug round --------------------------------------------------
router.get(
  "/drug-round",
  VIEW_VITALS,
  validateRequest(drugRoundSchema),
  nursingController.drugRound,
);
/**
 * Administering is narrower than reading the round. The ward clerk who can see
 * what is due must not be able to sign for it.
 *
 * Spec 6.3 CAN "Record medication administered" is the `medication.administer`
 * grant. It was gated on notes/vitals instead, leaving that permission
 * enforcing nothing (Phase 10 permission sweep).
 */
router.post(
  "/administrations",
  requirePermission(PERMISSIONS.MEDICATION_ADMINISTER),
  validateRequest(administerSchema),
  nursingController.administer,
);

// ---- NU-05: SBAR handover ---------------------------------------------------
router.post("/handovers", HANDOVER, validateRequest(handoverSchema), nursingController.submitHandover);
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
