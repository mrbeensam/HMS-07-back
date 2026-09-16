import express from "express";
import { authenticate } from "../../middlewares/auth.js";
import { requirePermission } from "../../middlewares/role.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.js";
import { PERMISSIONS } from "../../config/roles.js";
import { appointmentController } from "./appointment.controller.js";
import {
  bookAppointmentSchema,
  walkInSchema,
  rescheduleSchema,
  cancelSchema,
  listAppointmentsSchema,
  queueSchema,
  appointmentIdParamSchema,
  createRosterRowSchema,
  updateRosterRowSchema,
  listRosterSchema,
  createExceptionSchema,
  listExceptionsSchema,
  availabilitySchema,
  doctorsAvailableSchema,
  idParamSchema,
} from "./appointment.validation.js";

const router = express.Router();

router.use(authenticate);

const VIEW = requirePermission(
  PERMISSIONS.APPOINTMENTS_VIEW,
  PERMISSIONS.APPOINTMENTS_MANAGE,
);
const MANAGE = requirePermission(PERMISSIONS.APPOINTMENTS_MANAGE);
const QUEUE = requirePermission(PERMISSIONS.OPD_QUEUE_MANAGE);
// Building the roster is configuration. Reading it is everyday booking work.
const ROSTER_WRITE = requirePermission(PERMISSIONS.HOSPITAL_CONFIG);

// ---- Roster (literal prefix, declared before /:id) --------------------------
// Administration builds the roster, so it may read it — without holding
// appointments.view, whose list and queue carry each patient's allergy band
// (spec 6.8, section 5.2 "Appointment List: REC").
router.get(
  "/roster",
  requirePermission(
    PERMISSIONS.APPOINTMENTS_VIEW,
    PERMISSIONS.APPOINTMENTS_MANAGE,
    PERMISSIONS.HOSPITAL_CONFIG,
  ),
  validateRequest(listRosterSchema),
  appointmentController.listRoster,
);
router.post(
  "/roster",
  ROSTER_WRITE,
  validateRequest(createRosterRowSchema),
  appointmentController.createRosterRow,
);
router.patch(
  "/roster/:id",
  ROSTER_WRITE,
  validateRequest(updateRosterRowSchema),
  appointmentController.updateRosterRow,
);
router.delete(
  "/roster/:id",
  ROSTER_WRITE,
  validateRequest(idParamSchema),
  appointmentController.removeRosterRow,
);

// Leave and blocks. A doctor's own absence is theirs to declare, so this is not
// gated behind hospital configuration.
// Read by whoever may write it (admin, the doctor declaring their own leave) as
// well as by the desk that books around it.
router.get(
  "/exceptions",
  requirePermission(
    PERMISSIONS.APPOINTMENTS_VIEW,
    PERMISSIONS.APPOINTMENTS_MANAGE,
    PERMISSIONS.HOSPITAL_CONFIG,
    PERMISSIONS.CONSULTATION_MANAGE,
  ),
  validateRequest(listExceptionsSchema),
  appointmentController.listExceptions,
);
router.post(
  "/exceptions",
  requirePermission(
    PERMISSIONS.HOSPITAL_CONFIG,
    PERMISSIONS.CONSULTATION_MANAGE,
  ),
  validateRequest(createExceptionSchema),
  appointmentController.createException,
);
router.delete(
  "/exceptions/:id",
  requirePermission(
    PERMISSIONS.HOSPITAL_CONFIG,
    PERMISSIONS.CONSULTATION_MANAGE,
  ),
  validateRequest(idParamSchema),
  appointmentController.removeException,
);

// ---- Availability -----------------------------------------------------------
router.get(
  "/availability",
  VIEW,
  validateRequest(availabilitySchema),
  appointmentController.availability,
);
router.get(
  "/doctors-available",
  VIEW,
  validateRequest(doctorsAvailableSchema),
  appointmentController.doctorsAvailable,
);

// ---- Queue ------------------------------------------------------------------
router.get(
  "/queue",
  requirePermission(
    PERMISSIONS.OPD_QUEUE_MANAGE,
    PERMISSIONS.APPOINTMENTS_VIEW,
  ),
  validateRequest(queueSchema),
  appointmentController.queue,
);
router.get(
  "/my-schedule",
  requirePermission(PERMISSIONS.CONSULTATION_MANAGE),
  validateRequest(queueSchema),
  appointmentController.mySchedule,
);
router.get("/stale", VIEW, appointmentController.stale);

// ---- Appointments -----------------------------------------------------------
router.get(
  "/",
  VIEW,
  validateRequest(listAppointmentsSchema),
  appointmentController.list,
);
router.post(
  "/",
  MANAGE,
  validateRequest(bookAppointmentSchema),
  appointmentController.book,
);
router.post(
  "/walk-in",
  MANAGE,
  validateRequest(walkInSchema),
  appointmentController.walkIn,
);

router.get(
  "/:id",
  VIEW,
  validateRequest(appointmentIdParamSchema),
  appointmentController.getById,
);
router.post(
  "/:id/reschedule",
  MANAGE,
  validateRequest(rescheduleSchema),
  appointmentController.reschedule,
);
router.post(
  "/:id/cancel",
  MANAGE,
  validateRequest(cancelSchema),
  appointmentController.cancel,
);
router.post(
  "/:id/arrived",
  QUEUE,
  validateRequest(appointmentIdParamSchema),
  appointmentController.markArrived,
);
router.post(
  "/:id/no-show",
  QUEUE,
  validateRequest(appointmentIdParamSchema),
  appointmentController.markNoShow,
);

export default router;
