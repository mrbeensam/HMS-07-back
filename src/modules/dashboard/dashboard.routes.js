import express from "express";
import { authenticate } from "../../middlewares/auth.js";
import { requirePermission } from "../../middlewares/role.middleware.js";
import { PERMISSIONS } from "../../config/roles.js";
import { dashboardController } from "./dashboard.controller.js";

const router = express.Router();

router.use(authenticate);

router.get(
  "/summary",
  requirePermission(PERMISSIONS.DASHBOARD_VIEW),
  dashboardController.summary,
);

export default router;
