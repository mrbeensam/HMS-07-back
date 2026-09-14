import { consultationService } from "./consultation.service.js";
import { recordService } from "../record/record.service.js";
import { toAccessDto } from "../record/record.controller.js";
import {
  toConsultationDto,
  toConsultationListDto,
  toDraftDto,
} from "./consultation.dto.js";
import { auditService, AUDIT } from "../audit/audit.service.js";
import { sendSuccess } from "../../utils/response.js";
import { asyncHandler } from "../../utils/asyncHandler.js";

const consultationController = {
  open: asyncHandler(async (req, res) => {
    const consultation = await consultationService.open(req.user, req.validated.body);
    const full = await consultationService.getById(consultation._id, req.user.hospitalId);

    auditService.record(req, {
      action: "consultation.open",
      entityType: "Consultation",
      entityId: consultation._id,
      patientId: consultation.patientId,
      description: `Opened consultation ${consultation.consultationNumber}`,
    });

    sendSuccess(res, { statusCode: 201, data: toConsultationDto(full) });
  }),

  getById: asyncHandler(async (req, res) => {
    const consultation = await consultationService.getById(
      req.validated.params.id,
      req.user.hospitalId,
    );
    auditService.record(req, {
      action: AUDIT.RECORD_VIEW,
      entityType: "Consultation",
      entityId: consultation._id,
      patientId: consultation.patientId,
      description: `Viewed consultation ${consultation.consultationNumber}`,
    });
    sendSuccess(res, { data: toConsultationDto(consultation) });
  }),

  update: asyncHandler(async (req, res) => {
    const consultation = await consultationService.updateDraft(
      req.user,
      req.validated.params.id,
      req.validated.body,
    );
    sendSuccess(res, { data: toConsultationDto(consultation) });
  }),

  /** OP-06: the record locks here. */
  sign: asyncHandler(async (req, res) => {
    const consultation = await consultationService.sign(req.user, req.validated.params.id);

    auditService.record(req, {
      action: "consultation.sign",
      entityType: "Consultation",
      entityId: consultation._id,
      patientId: consultation.patientId,
      description: `Signed consultation ${consultation.consultationNumber} — the record is now permanent`,
      metadata: {
        diagnoses: (consultation.diagnoses || []).map((d) => d.description),
        admissionRecommended: Boolean(consultation.admissionRecommended),
      },
    });

    const full = await consultationService.getById(consultation._id, req.user.hospitalId);
    sendSuccess(res, { data: toConsultationDto(full) });
  }),

  /** OP-06: a correction is a new note against the original, never an edit. */
  addAddendum: asyncHandler(async (req, res) => {
    const consultation = await consultationService.addAddendum(
      req.user,
      req.validated.params.id,
      req.validated.body,
    );

    auditService.record(req, {
      action: "consultation.addendum",
      entityType: "Consultation",
      entityId: consultation._id,
      patientId: consultation.patientId,
      description: `Added a ${req.validated.body.reason || "clarification"} to ${consultation.consultationNumber}`,
    });

    const full = await consultationService.getById(consultation._id, req.user.hospitalId);
    sendSuccess(res, { data: toConsultationDto(full) });
  }),

  list: asyncHandler(async (req, res) => {
    const result = await consultationService.list({
      hospitalId: req.user.hospitalId,
      ...req.validated.query,
    });
    sendSuccess(res, {
      data: toConsultationListDto(result.items),
      meta: { total: result.total, pages: result.totalPages, page: result.page },
    });
  }),

  myDrafts: asyncHandler(async (req, res) => {
    const drafts = await consultationService.myDrafts(req.user);
    sendSuccess(res, { data: drafts.map(toDraftDto) });
  }),

  /**
   * OP-01: the history open in front of the doctor before they start.
   *
   * Its own endpoint, smaller than the full record, because the consultation
   * screen loads it on open and it has to arrive before anyone starts typing.
   */
  clinicalContext: asyncHandler(async (req, res) => {
    const context = await recordService.clinicalContext(
      req.user,
      req.validated.params.patientId,
    );

    const viaBreakGlass = Boolean(context.access?.viaBreakGlass);
    auditService.record(req, {
      action: AUDIT.RECORD_VIEW,
      entityType: "Patient",
      entityId: req.validated.params.patientId,
      patientId: req.validated.params.patientId,
      breakGlass: viaBreakGlass,
      reason: viaBreakGlass ? context.access.grant.reason : "",
      description: viaBreakGlass
        ? "EMERGENCY ACCESS: opened the clinical history before a consultation"
        : "Opened the clinical history before a consultation",
    });

    sendSuccess(res, {
      data: {
        access: toAccessDto(context.access),
        allergies: context.allergies,
        allergiesRecorded: context.allergiesRecorded,
        chronicConditions: context.chronicConditions,
        recentConsultations: context.recentConsultations,
        recentPrescriptions: context.recentPrescriptions,
        diagnosisHistory: context.diagnosisHistory,
        recentLabResults: context.recentLabResults,
        pendingLabOrders: context.pendingLabOrders,
      },
    });
  }),
};

export { consultationController };
