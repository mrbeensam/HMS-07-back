import express from "express";
import { authenticate } from "../../middlewares/auth.js";
import { requirePermission } from "../../middlewares/role.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.js";
import { PERMISSIONS } from "../../config/roles.js";
import { laboratoryController as c } from "./laboratory.controller.js";
import {
  listTestsSchema,
  createTestSchema,
  updateTestSchema,
  orderSchema,
  cancelSchema,
  queueSchema,
  orderIdParamSchema,
  advanceSchema,
  rejectSampleSchema,
  saveResultsSchema,
  acknowledgeCriticalSchema,
  communicationSchema,
  inboxSchema,
} from "./laboratory.validation.js";

const router = express.Router();
router.use(authenticate);

const P = PERMISSIONS;

/** Section 6.3: doctors order. Section 6.4: the lab cannot. */
const ORDER = requirePermission(P.LAB_REQUEST_CREATE);
const QUEUE = requirePermission(P.LAB_QUEUE_VIEW);
/** Section 6.4: the lab enters results. Section 6.3: the doctor cannot. */
const WORK = requirePermission(P.LAB_RESULTS_MANAGE);
const READ = requirePermission(
  P.LAB_QUEUE_VIEW,
  P.LAB_REPORTS_VIEW,
  P.LAB_REQUEST_CREATE,
);

/** Critical results are acknowledged only by someone who can act clinically (not lab or nurses). */
const ACKNOWLEDGE = requirePermission(P.CONSULTATION_MANAGE);

const CATALOGUE_READ = requirePermission(
  P.LAB_REQUEST_CREATE,
  P.LAB_QUEUE_VIEW,
  P.HOSPITAL_CONFIG,
);
// Admin only: catalogue entries carry prices, which lab staff must not set (spec 6.4).
const CATALOGUE_WRITE = requirePermission(P.HOSPITAL_CONFIG);

// ---- Catalogue (literal paths first) ---------------------------------------
router.get(
  "/tests",
  CATALOGUE_READ,
  validateRequest(listTestsSchema),
  c.listTests,
);
router.post(
  "/tests",
  CATALOGUE_WRITE,
  validateRequest(createTestSchema),
  c.createTest,
);
router.post("/tests/load-standard", CATALOGUE_WRITE, c.loadStandardCatalogue);
router.patch(
  "/tests/:id",
  CATALOGUE_WRITE,
  validateRequest(updateTestSchema),
  c.updateTest,
);

// ---- Queues ----------------------------------------------------------------
router.get("/queue", QUEUE, validateRequest(queueSchema), c.queue);
router.get(
  "/inbox",
  requirePermission(P.LAB_REPORTS_VIEW, P.LAB_REQUEST_CREATE),
  validateRequest(inboxSchema),
  c.inbox,
);

// ---- Orders ----------------------------------------------------------------
router.post("/orders", ORDER, validateRequest(orderSchema), c.order);
router.get("/orders/:id", READ, validateRequest(orderIdParamSchema), c.getById);

router.post(
  "/orders/:id/stage",
  WORK,
  validateRequest(advanceSchema),
  c.advance,
);
router.put(
  "/orders/:id/results",
  WORK,
  validateRequest(saveResultsSchema),
  c.saveResults,
);
router.post(
  "/orders/:id/reject-sample",
  WORK,
  validateRequest(rejectSampleSchema),
  c.rejectSample,
);
router.post(
  "/orders/:id/communications",
  WORK,
  validateRequest(communicationSchema),
  c.recordCommunication,
);

router.post(
  "/orders/:id/cancel",
  ORDER,
  validateRequest(cancelSchema),
  c.cancel,
);
router.post(
  "/orders/:id/review",
  ORDER,
  validateRequest(orderIdParamSchema),
  c.markReviewed,
);
router.post(
  "/orders/:id/acknowledge",
  ACKNOWLEDGE,
  validateRequest(acknowledgeCriticalSchema),
  c.acknowledgeCritical,
);

export default router;
