import express from "express";
import { authenticate } from "../../middlewares/auth.js";
import { requirePermission } from "../../middlewares/role.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.js";
import { PERMISSIONS as P } from "../../config/roles.js";
import { emergencyController as c } from "./emergency.controller.js";
import {
  registerSchema,
  idParamSchema,
  previewSchema,
  triageSchema,
  assignSchema,
  disposeSchema,
  leftSchema,
} from "./emergency.validation.js";

const router = express.Router();
router.use(authenticate);

/** Reception, nurses and doctors all work the front of the department. */
const DEPARTMENT = requirePermission(P.TRIAGE_MANAGE);
/** Triage is a clinical judgement. Reception registers the arrival; a nurse or doctor triages it. */
const TRIAGE = requirePermission(P.VITALS_RECORD, P.CONSULTATION_MANAGE);
const TREAT = requirePermission(P.CONSULTATION_MANAGE);

router.get("/meta", DEPARTMENT, c.meta);
router.get("/board", DEPARTMENT, c.board);
router.post("/esi/preview", TRIAGE, validateRequest(previewSchema), c.preview);

router.post("/visits", DEPARTMENT, validateRequest(registerSchema), c.register);
router.get(
  "/visits/:id",
  DEPARTMENT,
  validateRequest(idParamSchema),
  c.getById,
);
router.post(
  "/visits/:id/arrive",
  DEPARTMENT,
  validateRequest(idParamSchema),
  c.arrive,
);
router.post(
  "/visits/:id/triage",
  TRIAGE,
  validateRequest(triageSchema),
  c.triage,
);
router.post(
  "/visits/:id/assign",
  TRIAGE,
  validateRequest(assignSchema),
  c.assign,
);
router.post(
  "/visits/:id/start",
  TREAT,
  validateRequest(idParamSchema),
  c.start,
);
router.post(
  "/visits/:id/dispose",
  TREAT,
  validateRequest(disposeSchema),
  c.dispose,
);
router.post(
  "/visits/:id/left",
  DEPARTMENT,
  validateRequest(leftSchema),
  c.left,
);

export default router;
