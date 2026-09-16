import { patientService } from "./patient.service.js";
import {
  toPatientDto,
  toPatientListDto,
  toPatientBannerDto,
  toDuplicateMatchDto,
} from "./patient.dto.js";
import { auditService, AUDIT } from "../audit/audit.service.js";
import { sendSuccess } from "../../utils/response.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { PERMISSIONS, userHasPermission } from "../../config/roles.js";

/** MR-05 / AD-04: audit a clinical record view. Only on paths exposing clinical content. */
function auditRecordView(req, patient) {
  if (!userHasPermission(req.user, PERMISSIONS.RECORD_VIEW)) return;
  auditService.record(req, {
    action: AUDIT.RECORD_VIEW,
    entityType: "Patient",
    entityId: patient._id,
    patientId: patient._id,
    description:
      `Opened the record of ${patient.firstName} ${patient.lastName || ""} (${patient.patientId})`.trim(),
  });
}

const patientController = {
  /** RG-01: run before the register form will submit. */
  checkDuplicates: asyncHandler(async (req, res) => {
    const result = await patientService.checkDuplicates(
      req.user.hospitalId,
      req.validated.body,
    );
    sendSuccess(res, {
      data: {
        matches: result.matches.map(toDuplicateMatchDto),
        mustConfirm: result.mustConfirm,
      },
    });
  }),

  register: asyncHandler(async (req, res) => {
    const patient = await patientService.register(req.user, req.validated.body);

    auditService.record(req, {
      action: "patient.register",
      entityType: "Patient",
      entityId: patient._id,
      patientId: patient._id,
      description:
        `Registered ${patient.firstName} ${patient.lastName || ""} as ${patient.patientId}`.trim(),
      metadata: {
        confirmedNotDuplicate: Boolean(
          req.validated.body.confirmedNotDuplicate,
        ),
      },
    });

    sendSuccess(res, {
      statusCode: 201,
      data: toPatientDto(patient, req.user),
    });
  }),

  list: asyncHandler(async (req, res) => {
    const result = await patientService.list({
      hospitalId: req.user.hospitalId,
      ...req.validated.query,
    });
    sendSuccess(res, {
      data: toPatientListDto(result.items, req.user),
      meta: {
        total: result.total,
        pages: result.totalPages,
        page: result.page,
      },
    });
  }),

  getById: asyncHandler(async (req, res) => {
    const patient = await patientService.getById(
      req.validated.params.id,
      req.user.hospitalId,
    );
    auditRecordView(req, patient);
    sendSuccess(res, { data: toPatientDto(patient, req.user) });
  }),

  /** Look up by the human-readable patient id. */
  getByPatientId: asyncHandler(async (req, res) => {
    const patient = await patientService.getByPatientId(
      req.validated.params.patientId,
      req.user.hospitalId,
    );
    auditRecordView(req, patient);
    sendSuccess(res, { data: toPatientDto(patient, req.user) });
  }),

  /**
   * Resolve a scanned wristband or specimen label to the identity banner (not the record).
   * The order id is returned only to users who can open lab orders.
   */
  scan: asyncHandler(async (req, res) => {
    let result;
    try {
      result = await patientService.resolveScan(
        req.user.hospitalId,
        req.validated.params.code,
      );
    } catch (err) {
      // Audit misses too; repeated misses are worth reviewing.
      if (err?.code === "SCAN_NOT_FOUND") {
        auditService.record(req, {
          action: "patient.scan",
          entityType: "Patient",
          outcome: "failure",
          description: "Scanned a code that matched no patient or specimen",
          metadata: { code: String(req.validated.params.code).slice(0, 80) },
        });
      }
      throw err;
    }

    const { patient, order, kind } = result;
    const seesOrder =
      kind === "specimen" &&
      [
        PERMISSIONS.LAB_QUEUE_VIEW,
        PERMISSIONS.LAB_RESULTS_MANAGE,
        PERMISSIONS.LAB_REQUEST_CREATE,
        PERMISSIONS.RECORD_VIEW,
      ].some((p) => userHasPermission(req.user, p));

    auditService.record(req, {
      action: "patient.scan",
      entityType: kind === "specimen" ? "LabOrder" : "Patient",
      entityId: kind === "specimen" ? order._id : patient._id,
      patientId: patient._id,
      description:
        kind === "specimen"
          ? `Scanned specimen ${result.id} (${order.orderNumber}) for ${patient.patientId}`
          : `Scanned the wristband of ${patient.patientId}`,
      metadata: { kind, code: result.id },
    });

    sendSuccess(res, {
      data: {
        kind,
        patient: toPatientBannerDto(patient),
        ...(seesOrder ? { orderId: String(order._id) } : {}),
      },
    });
  }),

  /** Identity banner; a separate, cheap endpoint for every clinical screen. */
  banner: asyncHandler(async (req, res) => {
    const patient = await patientService.getById(
      req.validated.params.id,
      req.user.hospitalId,
    );
    sendSuccess(res, { data: toPatientBannerDto(patient) });
  }),

  update: asyncHandler(async (req, res) => {
    const patient = await patientService.update(
      req.user,
      req.validated.params.id,
      req.validated.body,
    );
    auditService.record(req, {
      action: "patient.update",
      entityType: "Patient",
      entityId: patient._id,
      patientId: patient._id,
      description: `Updated details for ${patient.patientId}`,
      metadata: { fields: Object.keys(req.validated.body) },
    });
    sendSuccess(res, { data: toPatientDto(patient, req.user) });
  }),

  setAllergies: asyncHandler(async (req, res) => {
    const patient = await patientService.setAllergies(
      req.user,
      req.validated.params.id,
      req.validated.body,
    );

    const count = patient.allergies.length;
    auditService.record(req, {
      action: "patient.allergies.update",
      entityType: "Patient",
      entityId: patient._id,
      patientId: patient._id,
      // "No known allergies" is recorded explicitly, distinct from never asked.
      description: count
        ? `Recorded ${count} allerg${count === 1 ? "y" : "ies"} for ${patient.patientId}`
        : `Recorded that ${patient.patientId} has no known allergies`,
      metadata: { substances: patient.allergies.map((a) => a.substance) },
    });

    sendSuccess(res, { data: toPatientDto(patient, req.user) });
  }),
};

export { patientController };
