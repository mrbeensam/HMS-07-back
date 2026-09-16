import express from "express";

import {
  authenticate,
  requirePasswordChanged,
  requireActiveHospital,
} from "../middlewares/auth.js";
import { scanLimiter, exportLimiter } from "../middlewares/rateLimiters.js";

import authRoutes from "../modules/auth/auth.routes.js";
import dashboardRoutes from "../modules/dashboard/dashboard.routes.js";
import hospitalRoutes from "../modules/hospital/hospital.routes.js";
import departmentRoutes from "../modules/department/department.routes.js";
import wardRoutes from "../modules/ward/ward.routes.js";
import userRoutes from "../modules/user/user.routes.js";
import patientRoutes from "../modules/patient/patient.routes.js";
import appointmentRoutes from "../modules/appointment/appointment.routes.js";
import consultationRoutes from "../modules/consultation/consultation.routes.js";
import admissionRoutes from "../modules/admission/admission.routes.js";
import nursingRoutes from "../modules/nursing/nursing.routes.js";
import laboratoryRoutes from "../modules/laboratory/laboratory.routes.js";
import pharmacyRoutes from "../modules/pharmacy/pharmacy.routes.js";
import inventoryRoutes from "../modules/inventory/inventory.routes.js";
import billingRoutes from "../modules/billing/billing.routes.js";
import emergencyRoutes from "../modules/emergency/emergency.routes.js";
import reportsRoutes from "../modules/reports/reports.routes.js";
import breakGlassRoutes from "../modules/breakglass/breakglass.routes.js";
import prescriptionRoutes from "../modules/prescription/prescription.routes.js";
import recordRoutes from "../modules/record/record.routes.js";
import auditRoutes from "../modules/audit/audit.routes.js";
import roleRoutes from "../modules/role/role.routes.js";

/**
 * API router, mounted at /api/v1. `/auth` must precede the gate (sign-in, temporary-password change);
 * the gate is applied once here so no module can forget it.
 */
const router = express.Router();

router.get("/", (_req, res) => {
  res.json({ success: true, data: { name: "HMS API", version: "v1" } });
});

// ---- Open / partially open --------------------------------------------------
router.use("/auth", authRoutes);

// ---- The tenant gate --------------------------------------------------------
const gated = express.Router();
gated.use(authenticate, requireActiveHospital, requirePasswordChanged);

// Per-user rate limits on scan and export (bulk data extraction). After the gate so they key on the user.
gated.use("/patients/scan", scanLimiter);
gated.use("/reports", exportLimiter);

gated.use("/dashboard", dashboardRoutes);
gated.use("/hospital", hospitalRoutes);
gated.use("/departments", departmentRoutes);
gated.use("/beds", wardRoutes);
gated.use("/users", userRoutes);
gated.use("/roles", roleRoutes);
gated.use("/patients", patientRoutes);
gated.use("/appointments", appointmentRoutes);
gated.use("/consultations", consultationRoutes);
gated.use("/admissions", admissionRoutes);
gated.use("/nursing", nursingRoutes);
gated.use("/laboratory", laboratoryRoutes);
gated.use("/pharmacy", pharmacyRoutes);
gated.use("/inventory", inventoryRoutes);
gated.use("/billing", billingRoutes);
gated.use("/emergency", emergencyRoutes);
gated.use("/reports", reportsRoutes);
gated.use("/access", breakGlassRoutes);
gated.use("/prescriptions", prescriptionRoutes);
gated.use("/records", recordRoutes);
gated.use("/audit", auditRoutes);

router.use(gated);

export default router;
