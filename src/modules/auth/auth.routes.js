import express from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";

import { authenticate } from "../../middlewares/auth.js";
import { validateRequest } from "../../middlewares/validateRequest.js";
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

/**
 * Tighter than the global limiter, and keyed on IP **plus** the email being
 * tried.
 *
 * IP alone is the wrong key here: an entire hospital sits behind one public
 * address, so a per-IP limit strict enough to stop credential stuffing would
 * lock out the day shift at handover. Including the email means an attacker
 * grinding one account is stopped without affecting anybody else on that
 * network.
 */
const credentialLimiter = rateLimit({
  windowMs: 15 * 60_000,
  limit: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req) =>
    `${ipKeyGenerator(req.ip)}|${String(req.body?.email || "").toLowerCase()}`,
  handler: (_req, res) =>
    res.status(429).json({
      success: false,
      error: {
        code: "TOO_MANY_REQUESTS",
        message: "Too many attempts. Wait a few minutes and try again.",
      },
    }),
});

// ---- Public ----------------------------------------------------------------
router.post(
  "/hospitals",
  credentialLimiter,
  validateRequest(hospitalsForEmailSchema),
  authController.hospitalsForEmail,
);
router.post("/login", credentialLimiter, validateRequest(loginSchema), authController.login);
router.post("/refresh", validateRequest(refreshSchema), authController.refresh);
router.post("/logout", validateRequest(logoutSchema), authController.logout);
router.post(
  "/forgot-password",
  credentialLimiter,
  validateRequest(forgotPasswordSchema),
  authController.forgotPassword,
);
router.post(
  "/reset-password",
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
