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

/**
 * Records that this user opened this patient's clinical record.
 *
 * MR-05 and AD-04: every view of the record is logged. Called on the paths that
 * actually expose clinical content — not on a demographic list, which would
 * bury the entries that matter under one per keystroke of a search box.
 */
function auditRecordView(req, patient) {
  if (!userHasPermission(req.user, PERMISSIONS.RECORD_VIEW)) return;
  auditService.record(req, {
    action: AUDIT.RECORD_VIEW,
    entityType: "Patient",
    entityId: patient._id,
    patientId: patient._id,
    description: `Opened the record of ${patient.firstName} ${patient.lastName || ""} (${patient.patientId})`.trim(),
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
      description: `Registered ${patient.firstName} ${patient.lastName || ""} as ${patient.patientId}`.trim(),
      metadata: {
        confirmedNotDuplicate: Boolean(req.validated.body.confirmedNotDuplicate),
      },
    });

    sendSuccess(res, { statusCode: 201, data: toPatientDto(patient, req.user) });
  }),

  list: asyncHandler(async (req, res) => {
    const result = await patientService.list({
      hospitalId: req.user.hospitalId,
      ...req.validated.query,
    });
    sendSuccess(res, {
      data: toPatientListDto(result.items, req.user),
      meta: { total: result.total, pages: result.totalPages, page: result.page },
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

  /** By the quotable identifier — a wristband scan, or a caller reading it out. */
  getByPatientId: asyncHandler(async (req, res) => {
    const patient = await patientService.getByPatientId(
      req.validated.params.patientId,
      req.user.hospitalId,
    );
    auditRecordView(req, patient);
    sendSuccess(res, { data: toPatientDto(patient, req.user) });
  }),

  /**
   * A wristband or tube label, scanned — phase 9's closing of the
   * identification loop: the record follows the physical patient, not the
   * clinician's memory of which tab was open.
   *
   * Returns the identity band, not the record. Opening the record is a second,
   * separately audited request, so a scan that lands on the wrong screen has
   * exposed a name and an allergy strip and nothing more.
   *
   * The order id goes only to someone who can open a laboratory order. Anyone
   * else scanning a tube is taken to the patient, which is what they need.
   */
  scan: asyncHandler(async (req, res) => {
    let result;
    try {
      result = await patientService.resolveScan(req.user.hospitalId, req.validated.params.code);
    } catch (err) {
      // A code that matches nothing is recorded too. A run of misses — or a
      // band from another hospital — is exactly what a reviewer wants to find.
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

  /**
   * The identity band.
   *
   * Its own endpoint because every clinical screen needs it and none of them
   * needs the whole record to draw it. Cheap enough to fetch on every screen,
   * which is what keeps it always-present rather than sometimes-present.
   */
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
      // Spelled out, because "recorded none" and "never asked" are different
      // clinical statements and the trail has to preserve which one happened.
      description: count
        ? `Recorded ${count} allerg${count === 1 ? "y" : "ies"} for ${patient.patientId}`
        : `Recorded that ${patient.patientId} has no known allergies`,
      metadata: { substances: patient.allergies.map((a) => a.substance) },
    });

    sendSuccess(res, { data: toPatientDto(patient, req.user) });
  }),
};

export { patientController };
