import express from "express";
import { z } from "zod";
import { authenticate } from "../../middlewares/auth.js";
import { requirePermission } from "../../middlewares/role.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.js";
import { PERMISSIONS as P } from "../../config/roles.js";
import {
  objectIdSchema,
  pageSchema,
  limitSchema,
  empty,
} from "../../utils/validationPrimitives.js";
import { breakGlassService } from "./breakglass.service.js";
import { BREAK_GLASS_CATEGORIES } from "./breakglass.model.js";
import { auditService, AUDIT } from "../audit/audit.service.js";
import { emitToRole } from "../../config/socket.js";
import { sendSuccess } from "../../utils/response.js";
import { asyncHandler } from "../../utils/asyncHandler.js";

/** Restricted-record and break-the-glass routes, with validation inline; rules live in the service. */
const patientParam = z.object({ patientId: objectIdSchema });

const breakGlassSchema = z.object({
  params: patientParam,
  body: z.object({
    category: z.enum(Object.keys(BREAK_GLASS_CATEGORIES)),
    reason: z.string().trim().max(1000),
  }),
  query: empty,
});

const restrictionSchema = z.object({
  params: patientParam,
  body: z.object({
    restricted: z.boolean(),
    reason: z.string().trim().max(500).optional(),
  }),
  query: empty,
});

const grantsSchema = z.object({
  query: z.object({
    page: pageSchema,
    limit: limitSchema,
    status: z.enum(["pending", "appropriate", "inappropriate"]).optional(),
  }),
  body: empty,
  params: empty,
});

const reviewSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z.object({
    outcome: z.enum(["appropriate", "inappropriate"]),
    note: z.string().trim().max(1000).optional(),
  }),
  query: empty,
});

const toGrantDto = (g) => ({
  id: String(g._id),
  userName: g.userName,
  userRole: g.userRole,
  patient: g.patientId?.patientId
    ? {
        id: String(g.patientId._id),
        patientId: g.patientId.patientId,
        fullName:
          `${g.patientId.firstName} ${g.patientId.lastName || ""}`.trim(),
      }
    : { id: String(g.patientId) },
  category: g.category,
  categoryLabel: BREAK_GLASS_CATEGORIES[g.category],
  reason: g.reason,
  grantedAt: g.grantedAt,
  expiresAt: g.expiresAt,
  active: g.expiresAt > new Date(),
  viewCount: g.viewCount,
  review: g.review,
});

const router = express.Router();
router.use(authenticate);

/** Any authenticated user may ask; the service refuses non-clinical users and refusals are audited. */
router.post(
  "/patients/:patientId/break-glass",
  validateRequest(breakGlassSchema),
  asyncHandler(async (req, res) => {
    try {
      const { grant, patient, reused } = await breakGlassService.breakGlass(
        req.user,
        req.validated.params.patientId,
        req.validated.body,
      );
      if (!reused) {
        auditService.record(req, {
          action: AUDIT.RECORD_BREAK_GLASS,
          entityType: "Patient",
          entityId: patient._id,
          patientId: patient._id,
          breakGlass: true,
          reason: grant.reason,
          description: `EMERGENCY ACCESS to a restricted record (${BREAK_GLASS_CATEGORIES[grant.category]}), until ${grant.expiresAt.toISOString()}`,
          metadata: { grantId: String(grant._id), category: grant.category },
        });
        emitToRole(String(req.user.hospitalId), "admin", "access:break-glass", {
          grantId: String(grant._id),
          userName: req.user.name,
        });
      }
      sendSuccess(res, {
        statusCode: reused ? 200 : 201,
        data: { ...toGrantDto(grant), reused },
      });
    } catch (err) {
      auditService.recordDenied(req, {
        action: AUDIT.RECORD_BREAK_GLASS,
        entityType: "Patient",
        entityId: req.validated.params.patientId,
        patientId: req.validated.params.patientId,
        breakGlass: true,
        reason: req.validated.body.reason,
        description: `Emergency access refused: ${err.message}`,
      });
      throw err;
    }
  }),
);

router.get(
  "/patients/:patientId/grant",
  validateRequest(
    z.object({ params: patientParam, body: empty, query: empty }),
  ),
  asyncHandler(async (req, res) => {
    const grant = await breakGlassService.activeGrant(
      req.user,
      req.validated.params.patientId,
    );
    sendSuccess(res, { data: grant ? toGrantDto(grant) : null });
  }),
);

router.post(
  "/patients/:patientId/restriction",
  requirePermission(P.HOSPITAL_CONFIG, P.CONSULTATION_MANAGE),
  validateRequest(restrictionSchema),
  asyncHandler(async (req, res) => {
    const patient = await breakGlassService.setRestriction(
      req.user,
      req.validated.params.patientId,
      req.validated.body,
    );
    auditService.record(req, {
      action: AUDIT.PATIENT_RESTRICTION,
      entityType: "Patient",
      entityId: patient._id,
      patientId: patient._id,
      reason: patient.restrictionReason,
      description: patient.accessRestricted
        ? "Record restricted to the treating team"
        : "Record restriction lifted",
    });
    sendSuccess(res, {
      data: {
        accessRestricted: patient.accessRestricted,
        restrictionReason: patient.restrictionReason,
        restrictedByName: patient.restrictedByName,
      },
    });
  }),
);

router.get(
  "/grants",
  requirePermission(P.AUDIT_VIEW),
  validateRequest(grantsSchema),
  asyncHandler(async (req, res) => {
    const result = await breakGlassService.listGrants({
      hospitalId: req.user.hospitalId,
      ...req.validated.query,
    });
    sendSuccess(res, {
      data: result.items.map(toGrantDto),
      meta: {
        total: result.total,
        page: result.page,
        totalPages: result.totalPages,
      },
    });
  }),
);

router.post(
  "/grants/:id/review",
  requirePermission(P.AUDIT_VIEW),
  validateRequest(reviewSchema),
  asyncHandler(async (req, res) => {
    const grant = await breakGlassService.review(
      req.user,
      req.validated.params.id,
      req.validated.body,
    );
    auditService.record(req, {
      action: AUDIT.BREAK_GLASS_REVIEW,
      entityType: "BreakGlassGrant",
      entityId: grant._id,
      patientId: grant.patientId,
      reason: grant.review.note,
      description: `Reviewed ${grant.userName}'s emergency access: ${grant.review.status}`,
    });
    sendSuccess(res, { data: toGrantDto(grant) });
  }),
);

export default router;
