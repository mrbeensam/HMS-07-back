import express from "express";
import { authenticate } from "../../middlewares/auth.js";
import { requirePermission } from "../../middlewares/role.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.js";
import { PERMISSIONS as P } from "../../config/roles.js";
import { billingController as c } from "./billing.controller.js";
import {
  updateSettingsSchema,
  listTariffSchema,
  createTariffSchema,
  updateTariffSchema,
  patientParamSchema,
  generateSchema,
  listBillsSchema,
  billIdParamSchema,
  addServiceSchema,
  removeLineSchema,
  discountRequestSchema,
  discountDecisionSchema,
  cancelDraftSchema,
  paymentSchema,
  paymentIdParamSchema,
  voidPaymentSchema,
  creditNoteRequestSchema,
  creditNoteDecisionSchema,
  refundSchema,
  refundIdParamSchema,
} from "./billing.validation.js";

const router = express.Router();
router.use(authenticate);

const VIEW = requirePermission(P.BILLING_VIEW);
const MANAGE = requirePermission(P.BILLING_MANAGE);
const PAY = requirePermission(P.PAYMENT_RECORD);
/** Prices, tax rates and discount approval are administration's (section 6.6), not billing staff's. */
const CONFIG = requirePermission(P.HOSPITAL_CONFIG);

router.get(
  "/settings",
  requirePermission(P.BILLING_VIEW, P.HOSPITAL_CONFIG),
  c.settings,
);
router.put(
  "/settings",
  CONFIG,
  validateRequest(updateSettingsSchema),
  c.updateSettings,
);

router.get(
  "/tariff",
  requirePermission(P.BILLING_VIEW, P.HOSPITAL_CONFIG),
  validateRequest(listTariffSchema),
  c.tariff,
);
router.post(
  "/tariff",
  CONFIG,
  validateRequest(createTariffSchema),
  c.createTariff,
);
router.patch(
  "/tariff/:id",
  CONFIG,
  validateRequest(updateTariffSchema),
  c.updateTariff,
);

router.get(
  "/preview/:patientId",
  MANAGE,
  validateRequest(patientParamSchema),
  c.preview,
);
router.get("/outstanding", VIEW, c.outstanding);

router.get("/bills", VIEW, validateRequest(listBillsSchema), c.list);
router.post("/bills", MANAGE, validateRequest(generateSchema), c.generate);
router.get("/bills/:id", VIEW, validateRequest(billIdParamSchema), c.getById);

router.post(
  "/bills/:id/refresh",
  MANAGE,
  validateRequest(billIdParamSchema),
  c.refresh,
);
router.post(
  "/bills/:id/services",
  MANAGE,
  validateRequest(addServiceSchema),
  c.addService,
);
router.post(
  "/bills/:id/lines/:lineId/remove",
  MANAGE,
  validateRequest(removeLineSchema),
  c.removeLine,
);
router.post(
  "/bills/:id/discount",
  MANAGE,
  validateRequest(discountRequestSchema),
  c.requestDiscount,
);
router.post(
  "/bills/:id/discount/decision",
  CONFIG,
  validateRequest(discountDecisionSchema),
  c.decideDiscount,
);
router.post(
  "/bills/:id/finalise",
  MANAGE,
  validateRequest(billIdParamSchema),
  c.finalise,
);
router.post(
  "/bills/:id/cancel",
  MANAGE,
  validateRequest(cancelDraftSchema),
  c.cancelDraft,
);

router.post(
  "/bills/:id/payments",
  PAY,
  validateRequest(paymentSchema),
  c.recordPayment,
);
// Correcting a finalised bill: billing asks, administration decides, billing pays back.
router.post(
  "/bills/:id/credit-notes",
  MANAGE,
  validateRequest(creditNoteRequestSchema),
  c.requestCreditNote,
);
router.post(
  "/bills/:id/credit-notes/:creditNoteId/decision",
  CONFIG,
  validateRequest(creditNoteDecisionSchema),
  c.decideCreditNote,
);
router.post(
  "/bills/:id/refunds",
  PAY,
  validateRequest(refundSchema),
  c.recordRefund,
);
router.get(
  "/refunds/:refundId/receipt",
  VIEW,
  validateRequest(refundIdParamSchema),
  c.refundReceipt,
);
router.post(
  "/payments/:paymentId/void",
  MANAGE,
  validateRequest(voidPaymentSchema),
  c.voidPayment,
);
router.get(
  "/payments/:paymentId/receipt",
  VIEW,
  validateRequest(paymentIdParamSchema),
  c.receipt,
);

export default router;
