import { admissionService } from "./admission.service.js";
import {
  toAdmissionDto,
  toAdmissionListDto,
  toAdmissionRequestDto,
  closureLabel,
} from "./admission.dto.js";
import { auditService, AUDIT } from "../audit/audit.service.js";
import { breakGlassService } from "../breakglass/breakglass.service.js";
import { sendSuccess } from "../../utils/response.js";
import { asyncHandler } from "../../utils/asyncHandler.js";

const admissionController = {
  /** IP-01 */
  admit: asyncHandler(async (req, res) => {
    const admission = await admissionService.admit(
      req.user,
      req.validated.body,
    );
    const full = await admissionService.getById(
      admission._id,
      req.user.hospitalId,
    );

    auditService.record(req, {
      action: AUDIT.ADMISSION_ADMIT,
      entityType: "Admission",
      entityId: admission._id,
      patientId: admission.patientId,
      description: `Admitted as ${admission.admissionNumber}`,
    });

    sendSuccess(res, { statusCode: 201, data: toAdmissionDto(full) });
  }),

  /** IP-03 */
  transfer: asyncHandler(async (req, res) => {
    const admission = await admissionService.transfer(
      req.user,
      req.validated.params.id,
      req.validated.body,
    );
    const full = await admissionService.getById(
      admission._id,
      req.user.hospitalId,
    );

    auditService.record(req, {
      action: AUDIT.ADMISSION_TRANSFER,
      entityType: "Admission",
      entityId: admission._id,
      patientId: admission.patientId,
      description: `Transferred to bed ${full.bedId?.number || ""}: ${req.validated.body.reason}`,
    });

    sendSuccess(res, { data: toAdmissionDto(full) });
  }),

  /** IP-05 */
  discharge: asyncHandler(async (req, res) => {
    const admission = await admissionService.discharge(
      req.user,
      req.validated.params.id,
      req.validated.body,
    );
    const full = await admissionService.getById(
      admission._id,
      req.user.hospitalId,
    );

    auditService.record(req, {
      action: AUDIT.ADMISSION_DISCHARGE,
      entityType: "Admission",
      entityId: admission._id,
      patientId: admission.patientId,
      description: `Discharged (${admission.dischargeType}) after ${admission.lengthOfStayDays()} day(s)`,
    });

    sendSuccess(res, { data: toAdmissionDto(full) });
  }),

  getById: asyncHandler(async (req, res) => {
    // A restricted patient's admission is part of their record.
    const access = await breakGlassService.assertCanReadClinical(req.user, {
      admissionId: req.validated.params.id,
    });
    const admission = await admissionService.getById(
      req.validated.params.id,
      req.user.hospitalId,
    );
    auditService.record(req, {
      action: AUDIT.RECORD_VIEW,
      entityType: "Admission",
      entityId: admission._id,
      patientId: admission.patientId?._id || admission.patientId,
      breakGlass: Boolean(access.viaBreakGlass),
      reason: access.viaBreakGlass ? access.grant.reason : "",
      description: `${access.viaBreakGlass ? "EMERGENCY ACCESS: viewed" : "Viewed"} admission ${admission.admissionNumber}`,
    });
    sendSuccess(res, { data: toAdmissionDto(admission) });
  }),

  list: asyncHandler(async (req, res) => {
    const result = await admissionService.list({
      hospitalId: req.user.hospitalId,
      ...req.validated.query,
    });
    sendSuccess(res, {
      data: result.items.map(toAdmissionListDto),
      meta: {
        total: result.total,
        page: result.page,
        limit: result.limit,
        totalPages: result.totalPages,
      },
    });
  }),

  /** NU-01: the nurse's own list for this shift. */
  myPatients: asyncHandler(async (req, res) => {
    const result = await admissionService.myPatients(req.user);
    sendSuccess(res, {
      data: result.items.map(toAdmissionListDto),
      meta: { total: result.total },
    });
  }),

  /** US-17: doctors' recommendations to admit, waiting for a bed. */
  requests: asyncHandler(async (req, res) => {
    const rows = await admissionService.admissionRequests(req.user);
    sendSuccess(res, {
      data: rows.map(toAdmissionRequestDto),
      meta: { total: rows.length },
    });
  }),

  closeRequest: asyncHandler(async (req, res) => {
    const { consultationId } = req.validated.params;
    const { outcome, note } = req.validated.body;
    const consultation = await admissionService.closeRequest(
      req.user,
      consultationId,
      { outcome, note },
    );
    auditService.record(req, {
      action: AUDIT.ADMISSION_REQUEST_CLOSE,
      entityType: "Consultation",
      entityId: consultationId,
      patientId: consultation.patientId,
      description: `Recommendation to admit from ${consultation.consultationNumber} closed — ${closureLabel(outcome)}: ${note}`,
      metadata: { outcome },
    });
    sendSuccess(res, { data: { consultationId, outcome } });
  }),

  assignNurse: asyncHandler(async (req, res) => {
    const admission = await admissionService.assignNurse(
      req.user,
      req.validated.params.id,
      req.validated.body.nurseId,
    );
    auditService.record(req, {
      action: AUDIT.ADMISSION_NURSE_ASSIGN,
      entityType: "Admission",
      entityId: admission._id,
      patientId: admission.patientId,
      description: `Nursing assignment changed on ${admission.admissionNumber}`,
    });
    sendSuccess(res, { data: toAdmissionListDto(admission) });
  }),

  setNews2Scale: asyncHandler(async (req, res) => {
    const { useScale2, indication } = req.validated.body;
    const admission = await admissionService.setNews2Scale(
      req.user,
      req.validated.params.id,
      useScale2,
    );
    auditService.record(req, {
      action: AUDIT.ADMISSION_NEWS2_SCALE,
      entityType: "Admission",
      entityId: admission._id,
      patientId: admission.patientId,
      description: useScale2
        ? `NEWS2 Scale 2 prescribed${indication ? `: ${indication}` : ""}`
        : "NEWS2 returned to Scale 1",
    });
    sendSuccess(res, { data: toAdmissionListDto(admission) });
  }),
};

export { admissionController };
