import { billingService } from "./billing.service.js";
import {
  toBillDto,
  toBillRowDto,
  toPreviewDto,
  toPaymentDto,
  toReceiptDto,
  toOutstandingDto,
  toRefundDto,
  toRefundReceiptDto,
  toTariffDto,
  toSettingsDto,
} from "./billing.dto.js";
import { formatRupees } from "./money.js";
import { PERMISSIONS, userHasPermission } from "../../config/roles.js";
import { auditService, AUDIT } from "../audit/audit.service.js";
import { sendSuccess } from "../../utils/response.js";
import { asyncHandler } from "../../utils/asyncHandler.js";

async function billResponse(
  req,
  res,
  bill,
  { statusCode = 200, extra = {} } = {},
) {
  const { bill: full, payments, refunds } = await billingService.getById(
    req.user.hospitalId,
    bill._id,
  );
  sendSuccess(res, {
    statusCode,
    data: { ...toBillDto(full, { payments, refunds }), ...extra },
  });
}

const billingController = {
  // ---- Configuration --------------------------------------------------------
  settings: asyncHandler(async (req, res) => {
    sendSuccess(res, {
      data: toSettingsDto(await billingService.settings(req.user.hospitalId)),
    });
  }),

  updateSettings: asyncHandler(async (req, res) => {
    const s = await billingService.updateSettings(
      req.user.hospitalId,
      req.validated.body,
    );
    auditService.record(req, {
      action: AUDIT.BILLING_SETTINGS,
      entityType: "BillingSettings",
      entityId: s._id,
      description: `Changed billing settings (${Object.keys(req.validated.body).join(", ")})`,
    });
    sendSuccess(res, { data: toSettingsDto(s) });
  }),

  tariff: asyncHandler(async (req, res) => {
    // Deactivated services stay listable for whoever can reactivate them.
    const includeInactive =
      req.validated.query.includeInactive === "true" &&
      userHasPermission(req.user, PERMISSIONS.HOSPITAL_CONFIG);
    const list = await billingService.listTariff(req.user.hospitalId, {
      includeInactive,
    });
    sendSuccess(res, { data: list.map(toTariffDto) });
  }),

  createTariff: asyncHandler(async (req, res) => {
    const t = await billingService.createTariff(
      req.user.hospitalId,
      req.validated.body,
    );
    auditService.record(req, {
      action: AUDIT.BILLING_TARIFF,
      entityType: "ServiceTariff",
      entityId: t._id,
      description: `Added ${t.code} ${t.name} to the tariff at ${formatRupees(t.pricePaise)}`,
    });
    sendSuccess(res, { statusCode: 201, data: toTariffDto(t) });
  }),

  updateTariff: asyncHandler(async (req, res) => {
    const t = await billingService.updateTariff(
      req.user.hospitalId,
      req.validated.params.id,
      req.validated.body,
    );
    auditService.record(req, {
      action: AUDIT.BILLING_TARIFF,
      entityType: "ServiceTariff",
      entityId: t._id,
      description: `Changed tariff ${t.code} (${Object.keys(req.validated.body).join(", ")})`,
    });
    sendSuccess(res, { data: toTariffDto(t) });
  }),

  // ---- BL-01 / BL-02 --------------------------------------------------------
  preview: asyncHandler(async (req, res) => {
    const preview = await billingService.preview(
      req.user.hospitalId,
      req.validated.params.patientId,
    );
    sendSuccess(res, { data: toPreviewDto(preview) });
  }),

  generate: asyncHandler(async (req, res) => {
    const { bill, warnings } = await billingService.generate(
      req.user,
      req.validated.body,
    );
    auditService.record(req, {
      action: AUDIT.BILL_GENERATE,
      entityType: "Bill",
      entityId: bill._id,
      patientId: bill.patientId,
      description: `Generated draft ${bill.billNumber} (${bill.billType}, ${bill.lines.length} charges, ${formatRupees(bill.totalPaise)})`,
    });
    await billResponse(req, res, bill, {
      statusCode: 201,
      extra: { warnings },
    });
  }),

  list: asyncHandler(async (req, res) => {
    const result = await billingService.list({
      hospitalId: req.user.hospitalId,
      ...req.validated.query,
    });
    sendSuccess(res, {
      data: result.items.map(toBillRowDto),
      meta: {
        total: result.total,
        page: result.page,
        totalPages: result.totalPages,
      },
    });
  }),

  getById: asyncHandler(async (req, res) => {
    const { bill, payments, refunds } = await billingService.getById(
      req.user.hospitalId,
      req.validated.params.id,
    );
    sendSuccess(res, { data: toBillDto(bill, { payments, refunds }) });
  }),

  refresh: asyncHandler(async (req, res) => {
    const { bill, added, repriced, warnings } = await billingService.refresh(
      req.user,
      req.validated.params.id,
    );
    if (added || repriced) {
      auditService.record(req, {
        action: AUDIT.BILL_CHARGES_CHANGED,
        entityType: "Bill",
        entityId: bill._id,
        patientId: bill.patientId,
        description: `Refreshed ${bill.billNumber}: ${added} newly compiled charge(s), ${repriced} unpriced charge(s) now priced`,
      });
    }
    await billResponse(req, res, bill, {
      extra: { added, repriced, warnings },
    });
  }),

  addService: asyncHandler(async (req, res) => {
    const bill = await billingService.addService(
      req.user,
      req.validated.params.id,
      req.validated.body,
    );
    const line = bill.lines[bill.lines.length - 1];
    auditService.record(req, {
      action: AUDIT.BILL_CHARGES_CHANGED,
      entityType: "Bill",
      entityId: bill._id,
      patientId: bill.patientId,
      description: `Added ${line.quantity} × ${line.description} to ${bill.billNumber}`,
    });
    await billResponse(req, res, bill);
  }),

  removeLine: asyncHandler(async (req, res) => {
    const bill = await billingService.removeLine(
      req.user,
      req.validated.params.id,
      req.validated.params.lineId,
      req.validated.body.reason,
    );
    const removed = bill.removedLines[bill.removedLines.length - 1];
    auditService.record(req, {
      action: AUDIT.BILL_CHARGES_CHANGED,
      entityType: "Bill",
      entityId: bill._id,
      patientId: bill.patientId,
      description: `Removed ${removed.description} (${formatRupees(removed.amountPaise)}) from ${bill.billNumber}`,
      reason: removed.reason,
    });
    await billResponse(req, res, bill);
  }),

  requestDiscount: asyncHandler(async (req, res) => {
    const bill = await billingService.requestDiscount(
      req.user,
      req.validated.params.id,
      req.validated.body,
    );
    auditService.record(req, {
      action: AUDIT.BILL_DISCOUNT_REQUEST,
      entityType: "Bill",
      entityId: bill._id,
      patientId: bill.patientId,
      description: `Requested a discount of ${formatRupees(bill.discount.amountPaise)} on ${bill.billNumber}`,
      reason: bill.discount.reason,
    });
    await billResponse(req, res, bill);
  }),

  decideDiscount: asyncHandler(async (req, res) => {
    const bill = await billingService.decideDiscount(
      req.user,
      req.validated.params.id,
      req.validated.body,
    );
    auditService.record(req, {
      action: AUDIT.BILL_DISCOUNT_DECISION,
      entityType: "Bill",
      entityId: bill._id,
      patientId: bill.patientId,
      description: `${bill.discount.status === "approved" ? "Approved" : "Rejected"} a discount of ${formatRupees(bill.discount.amountPaise)} on ${bill.billNumber}, requested by ${bill.discount.requestedByName}`,
      reason: bill.discount.decisionNote,
    });
    await billResponse(req, res, bill);
  }),

  finalise: asyncHandler(async (req, res) => {
    const bill = await billingService.finalise(
      req.user,
      req.validated.params.id,
    );
    auditService.record(req, {
      action: AUDIT.BILL_FINALISE,
      entityType: "Bill",
      entityId: bill._id,
      patientId: bill.patientId,
      description: `Finalised ${bill.billNumber} at ${formatRupees(bill.totalPaise)}`,
    });
    await billResponse(req, res, bill);
  }),

  cancelDraft: asyncHandler(async (req, res) => {
    const bill = await billingService.cancelDraft(
      req.user,
      req.validated.params.id,
      req.validated.body.reason,
    );
    auditService.record(req, {
      action: AUDIT.BILL_CANCEL,
      entityType: "Bill",
      entityId: bill._id,
      patientId: bill.patientId,
      description: `Cancelled draft ${bill.billNumber}; its charges are free to bill again`,
      reason: bill.cancelReason,
    });
    await billResponse(req, res, bill);
  }),

  // ---- BL-03 / BL-04 --------------------------------------------------------
  recordPayment: asyncHandler(async (req, res) => {
    const { payment, bill } = await billingService.recordPayment(
      req.user,
      req.validated.params.id,
      req.validated.body,
    );
    auditService.record(req, {
      action: AUDIT.PAYMENT_RECORD,
      entityType: "Payment",
      entityId: payment._id,
      patientId: payment.patientId,
      description: `${payment.receiptNumber}: ${formatRupees(payment.amountPaise)} by ${payment.method} against ${payment.billNumber}; balance ${formatRupees(bill.balanceDuePaise)}`,
    });
    await billResponse(req, res, bill, {
      statusCode: 201,
      extra: { payment: toPaymentDto(payment) },
    });
  }),

  voidPayment: asyncHandler(async (req, res) => {
    const { payment, bill } = await billingService.voidPayment(
      req.user,
      req.validated.params.paymentId,
      req.validated.body.reason,
    );
    auditService.record(req, {
      action: AUDIT.PAYMENT_VOID,
      entityType: "Payment",
      entityId: payment._id,
      patientId: payment.patientId,
      description: `Voided ${payment.receiptNumber} (${formatRupees(payment.amountPaise)}) on ${payment.billNumber}`,
      reason: payment.voidReason,
    });
    await billResponse(req, res, bill, {
      extra: { payment: toPaymentDto(payment) },
    });
  }),

  // ---- Credit notes and refunds ---------------------------------------------
  requestCreditNote: asyncHandler(async (req, res) => {
    const { bill, creditNoteNumber } = await billingService.requestCreditNote(
      req.user,
      req.validated.params.id,
      req.validated.body,
    );
    const cn = bill.creditNotes.find(
      (c) => c.creditNoteNumber === creditNoteNumber,
    );
    auditService.record(req, {
      action: AUDIT.CREDIT_NOTE_REQUEST,
      entityType: "Bill",
      entityId: bill._id,
      patientId: bill.patientId,
      description: `Requested credit note ${creditNoteNumber} of ${formatRupees(cn.amountPaise)} on ${bill.billNumber}`,
      reason: cn.reason,
    });
    await billResponse(req, res, bill, { statusCode: 201 });
  }),

  decideCreditNote: asyncHandler(async (req, res) => {
    const { bill, creditNote } = await billingService.decideCreditNote(
      req.user,
      req.validated.params.id,
      req.validated.params.creditNoteId,
      req.validated.body,
    );
    auditService.record(req, {
      action: AUDIT.CREDIT_NOTE_DECISION,
      entityType: "Bill",
      entityId: bill._id,
      patientId: bill.patientId,
      description: `${creditNote.status === "approved" ? "Approved" : "Rejected"} credit note ${creditNote.creditNoteNumber} of ${formatRupees(creditNote.amountPaise)} on ${bill.billNumber}, requested by ${creditNote.requestedByName}`,
      reason: creditNote.decisionNote,
    });
    await billResponse(req, res, bill);
  }),

  recordRefund: asyncHandler(async (req, res) => {
    const { refund, bill } = await billingService.recordRefund(
      req.user,
      req.validated.params.id,
      req.validated.body,
    );
    auditService.record(req, {
      action: AUDIT.REFUND_RECORD,
      entityType: "Refund",
      entityId: refund._id,
      patientId: refund.patientId,
      description: `${refund.refundNumber}: refunded ${formatRupees(refund.amountPaise)} by ${refund.method} on ${refund.billNumber}`,
      reason: refund.reason,
    });
    await billResponse(req, res, bill, {
      statusCode: 201,
      extra: { refund: toRefundDto(refund) },
    });
  }),

  refundReceipt: asyncHandler(async (req, res) => {
    const data = await billingService.refundReceipt(
      req.user.hospitalId,
      req.validated.params.refundId,
    );
    sendSuccess(res, { data: toRefundReceiptDto(data) });
  }),

  receipt: asyncHandler(async (req, res) => {
    const data = await billingService.receipt(
      req.user.hospitalId,
      req.validated.params.paymentId,
    );
    sendSuccess(res, { data: toReceiptDto(data) });
  }),

  // ---- BL-05 ----------------------------------------------------------------
  outstanding: asyncHandler(async (req, res) => {
    sendSuccess(res, {
      data: toOutstandingDto(
        await billingService.outstanding(req.user.hospitalId),
      ),
    });
  }),
};

export { billingController };
