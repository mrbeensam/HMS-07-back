import { AuditLogModel } from "./audit.model.js";
import { PatientModel } from "../patient/patient.model.js";
import { AppError } from "../../utils/AppError.js";
import { logger } from "../../config/logger.js";
import {
  runPagedQuery,
  requireHospital,
  escapeRegex,
} from "../common/shared-crud/resourceRepositoryHelpers.js";

const AUDIT_COUNT_LIMIT = 10_000;

class AuditService {
  /**
   * Write an entry. Fire and forget: never throws, so an audit failure cannot block
   * clinical work. Failures are logged as errors.
   */
  record(req, entry) {
    const doc = {
      hospitalId: entry.hospitalId || req?.user?.hospitalId,
      userId: req?.user?.id || null,
      userName: req?.user?.name || "",
      userRole: req?.user?.role || "",
      employeeId: req?.user?.employeeId || "",
      action: entry.action,
      entityType: entry.entityType || "",
      entityId: entry.entityId || null,
      patientId: entry.patientId || null,
      description: entry.description || "",
      outcome: entry.outcome || "success",
      breakGlass: Boolean(entry.breakGlass),
      reason: entry.reason || "",
      requestId: req?.id || "",
      ip: req?.clientIp || "",
      userAgent: req?.headers?.["user-agent"] || "",
      metadata: entry.metadata || null,
    };

    if (!doc.hospitalId || !doc.action) {
      logger.warn(
        { entry },
        "Audit entry dropped — missing hospitalId or action",
      );
      return;
    }

    AuditLogModel.create(doc).catch((err) => {
      logger.error({ err, action: doc.action }, "AUDIT WRITE FAILED");
    });
  }

  /** Record a refused attempt (outcome "denied"). */
  recordDenied(req, entry) {
    this.record(req, { ...entry, outcome: "denied" });
  }

  /** Entry with no `req.user` (e.g. failed login); `actor` stands in for it. */
  recordAnonymous(req, { hospitalId, actor, ...entry }) {
    this.record(
      {
        id: req?.id,
        clientIp: req?.clientIp,
        headers: req?.headers,
        user: actor || null,
      },
      { ...entry, hospitalId },
    );
  }

  async list({
    hospitalId,
    page,
    limit,
    userId,
    patientId,
    action,
    entityType,
    outcome,
    breakGlass,
    from,
    to,
  }) {
    requireHospital(hospitalId, "auditService.list");
    const query = { hospitalId };
    if (userId) query.userId = userId;
    if (patientId) query.patientId = patientId;
    // Escaped prefix match; raw user input would allow ReDoS.
    if (action) query.action = new RegExp(`^${escapeRegex(action)}`);
    if (entityType) query.entityType = entityType;
    if (outcome) query.outcome = outcome;
    if (typeof breakGlass === "boolean") query.breakGlass = breakGlass;
    if (from || to) {
      query.createdAt = {};
      if (from) query.createdAt.$gte = from;
      if (to) query.createdAt.$lte = to;
    }

    return await runPagedQuery({
      model: AuditLogModel,
      query,
      page,
      limit,
      sortBy: "createdAt",
      sortDir: "desc",
      lean: true,
      // Count capped for speed; past 10,000 the total is a lower bound.
      countLimit: AUDIT_COUNT_LIMIT,
    });
  }

  /** Everyone who has touched one patient's record. */
  async forPatient({ hospitalId, patientId, page, limit }) {
    requireHospital(hospitalId, "auditService.forPatient");
    // 404 for another hospital's patient, like other per-patient routes.
    if (!(await PatientModel.exists({ _id: patientId, hospitalId }))) {
      throw new AppError("Patient not found", 404);
    }
    return await runPagedQuery({
      model: AuditLogModel,
      query: { hospitalId, patientId },
      page,
      limit,
      sortBy: "createdAt",
      sortDir: "desc",
      lean: true,
    });
  }
}

export const auditService = new AuditService();

/** Canonical audit action names; use these rather than free strings so filters work. */
export const AUDIT = Object.freeze({
  // Access
  LOGIN: "auth.login",
  LOGIN_FAILED: "auth.login.failed",
  LOGOUT: "auth.logout",
  REFRESH: "auth.refresh",
  PASSWORD_CHANGED: "auth.password.changed",
  PASSWORD_RESET_REQUESTED: "auth.password.reset.requested",
  PASSWORD_RESET_COMPLETED: "auth.password.reset.completed",
  ACCOUNT_LOCKED: "auth.account.locked",
  PERMISSION_DENIED: "auth.permission.denied",
  SESSION_IDLE_TIMEOUT: "auth.session.idle",

  // Roles
  ROLE_PERMISSIONS_UPDATE: "role.permissions.update",
  ROLE_PERMISSIONS_RESET: "role.permissions.reset",

  // Users
  USER_CREATE: "user.create",
  USER_UPDATE: "user.update",
  USER_ACTIVATE: "user.activate",
  USER_DEACTIVATE: "user.deactivate",
  USER_ROLE_CHANGE: "user.role.change",
  USER_PERMISSIONS_CHANGE: "user.permissions.change",
  USER_CREDENTIAL_RESET: "user.credential.reset",

  // Configuration
  HOSPITAL_REGISTER: "hospital.register",
  HOSPITAL_UPDATE: "hospital.update",
  DEPARTMENT_CREATE: "department.create",
  DEPARTMENT_UPDATE: "department.update",
  DEPARTMENT_REMOVE: "department.remove",
  WARD_CREATE: "ward.create",
  WARD_UPDATE: "ward.update",
  ROOM_CREATE: "room.create",
  ROOM_UPDATE: "room.update",
  BED_CREATE: "bed.create",
  BED_UPDATE: "bed.update",
  BED_STATUS_CHANGE: "bed.status.change",

  // Inpatient
  ADMISSION_ADMIT: "admission.admit",
  ADMISSION_TRANSFER: "admission.transfer",
  ADMISSION_DISCHARGE: "admission.discharge",
  ADMISSION_NURSE_ASSIGN: "admission.nurse.assign",
  ADMISSION_NEWS2_SCALE: "admission.news2.scale",
  ADMISSION_REQUEST_CLOSE: "admission.request.close",

  // Nursing
  VITALS_RECORD: "nursing.vitals.record",
  NURSING_NOTE: "nursing.note",
  MEDICATION_ADMINISTER: "nursing.medication.administer",
  MEDICATION_OMITTED: "nursing.medication.omitted",
  HANDOVER_SUBMIT: "nursing.handover.submit",
  ESCALATION_RAISED: "nursing.escalation.raised",
  ESCALATION_ACKNOWLEDGED: "nursing.escalation.acknowledged",

  // Laboratory
  LAB_TEST_CREATE: "lab.catalogue.create",
  LAB_TEST_UPDATE: "lab.catalogue.update",
  LAB_ORDER: "lab.order",
  LAB_ORDER_CANCEL: "lab.order.cancel",
  LAB_STAGE: "lab.stage",
  LAB_SAMPLE_REJECT: "lab.sample.reject",
  LAB_RESULTS_SAVE: "lab.results.save",
  LAB_REPORT: "lab.report",
  LAB_CRITICAL_ACK: "lab.critical.acknowledged",
  LAB_CRITICAL_CALL: "lab.critical.communicated",

  // Pharmacy
  PHARMACY_DISPENSE: "pharmacy.dispense",
  PHARMACY_ALLERGY_ACKNOWLEDGED: "pharmacy.allergy.acknowledged",

  // Inventory
  INVENTORY_ITEM_CREATE: "inventory.item.create",
  INVENTORY_ITEM_UPDATE: "inventory.item.update",
  INVENTORY_PRICE_CHANGE: "inventory.price.change",
  INVENTORY_SUPPLIER_CREATE: "inventory.supplier.create",
  INVENTORY_RECEIPT: "inventory.receipt",
  INVENTORY_ISSUE: "inventory.issue",
  INVENTORY_TRANSFER: "inventory.transfer",
  INVENTORY_DISPOSAL: "inventory.disposal",

  // Billing
  BILLING_SETTINGS: "billing.settings.update",
  BILLING_TARIFF: "billing.tariff.change",
  BILL_GENERATE: "billing.bill.generate",
  BILL_CHARGES_CHANGED: "billing.bill.charges",
  BILL_DISCOUNT_REQUEST: "billing.discount.request",
  BILL_DISCOUNT_DECISION: "billing.discount.decision",
  BILL_FINALISE: "billing.bill.finalise",
  BILL_CANCEL: "billing.bill.cancel",
  PAYMENT_RECORD: "billing.payment.record",
  PAYMENT_VOID: "billing.payment.void",
  CREDIT_NOTE_REQUEST: "billing.credit_note.request",
  CREDIT_NOTE_DECISION: "billing.credit_note.decision",
  REFUND_RECORD: "billing.refund.record",

  // Emergency department
  ED_REGISTER: "emergency.register",
  ED_TRIAGE: "emergency.triage",
  ED_TREATMENT: "emergency.treatment",
  ED_DISPOSITION: "emergency.disposition",

  // Reports
  REPORT_RUN: "report.run",
  REPORT_EXPORT: "report.export",

  // Backups (platform-level; filed under no hospital)
  BACKUP_RUN: "backup.run",

  // Restricted records
  PATIENT_RESTRICTION: "patient.access.restriction",
  BREAK_GLASS_REVIEW: "record.breakglass.review",

  // Clinical record
  RECORD_VIEW: "record.view",
  RECORD_BREAK_GLASS: "record.breakglass",
});
