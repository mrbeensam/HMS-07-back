import express from "express";

import { authenticate } from "../../middlewares/auth.js";
import { validateRequest } from "../../middlewares/validateRequest.js";
import {
  credentialLimiter,
  credentialFailureLimiter,
  resetRequestLimiter,
  refreshLimiter,
  passwordChangeLimiter,
} from "../../middlewares/rateLimiters.js";
import { authController } from "./auth.controller.js";
import {
  loginSchema,
  hospitalsForEmailSchema,
  refreshSchema,
  logoutSchema,
  changePasswordSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
  sessionIdParamSchema,
  signOutOthersSchema,
} from "./auth.validation.js";

const router = express.Router();

// Limiters run BEFORE validation, so a malformed body still spends an attempt.
// Otherwise the cheapest way to probe would be the one that is never counted.
// How each is keyed, and why, is in rateLimiters.js.

// ---- Public ----------------------------------------------------------------
router.post(
  "/hospitals",
  credentialFailureLimiter,
  credentialLimiter,
  validateRequest(hospitalsForEmailSchema),
  authController.hospitalsForEmail,
);
router.post(
  "/login",
  credentialFailureLimiter,
  credentialLimiter,
  validateRequest(loginSchema),
  authController.login,
);
router.post(
  "/refresh",
  refreshLimiter,
  validateRequest(refreshSchema),
  authController.refresh,
);
router.post("/logout", validateRequest(logoutSchema), authController.logout);
router.post(
  "/forgot-password",
  resetRequestLimiter,
  credentialLimiter,
  validateRequest(forgotPasswordSchema),
  authController.forgotPassword,
);
router.post(
  "/reset-password",
  credentialFailureLimiter,
  credentialLimiter,
  validateRequest(resetPasswordSchema),
  authController.resetPassword,
);

// ---- Authenticated ---------------------------------------------------------
// Deliberately NOT behind `requirePasswordChanged`: this is the route a user
// with a temporary credential has to be able to reach in order to stop having
// one. Gating it would lock every new employee out on their first login.
router.post(
  "/change-password",
  authenticate,
  passwordChangeLimiter,
  validateRequest(changePasswordSchema),
  authController.changePassword,
);

router.get("/me", authenticate, authController.me);
router.get("/sessions", authenticate, authController.listSessions);
router.post(
  "/sessions/sign-out-others",
  authenticate,
  validateRequest(signOutOthersSchema),
  authController.signOutOthers,
);
router.delete(
  "/sessions/:id",
  authenticate,
  validateRequest(sessionIdParamSchema),
  authController.revokeSession,
);

export default router;
