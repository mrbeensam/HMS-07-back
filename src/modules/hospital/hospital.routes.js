import express from "express";
import { authenticate } from "../../middlewares/auth.js";
import { requirePermission } from "../../middlewares/role.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.js";
import { PERMISSIONS } from "../../config/roles.js";
import { hospitalController } from "./hospital.controller.js";
import { updateHospitalSchema } from "./hospital.validation.js";

const router = express.Router();

router.use(authenticate);

// Every signed-in user reads the hospital — its name and logo are on every
// screen and every printed slip. Only an administrator writes it.
router.get(
  "/",
  requirePermission(PERMISSIONS.DASHBOARD_VIEW),
  hospitalController.get,
);
router.patch(
  "/",
  requirePermission(PERMISSIONS.HOSPITAL_CONFIG),
  validateRequest(updateHospitalSchema),
  hospitalController.update,
);

export default router;
