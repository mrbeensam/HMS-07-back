import { laboratoryService } from "./laboratory.service.js";
import { sweepInBackground } from "./labEscalation.js";
import {
  toLabTestDto,
  toLabOrderDto,
  toQueueRowDto,
} from "./laboratory.dto.js";
import { auditService, AUDIT } from "../audit/audit.service.js";
import { emitToRole, emitToUser } from "../../config/socket.js";
import { PERMISSIONS, userHasPermission } from "../../config/roles.js";
import { sendSuccess } from "../../utils/response.js";
import { asyncHandler } from "../../utils/asyncHandler.js";

const seesPrice = (user) =>
  userHasPermission(user, PERMISSIONS.BILLING_VIEW) ||
  userHasPermission(user, PERMISSIONS.HOSPITAL_CONFIG);

const orderDto = (req, order, extra = {}) =>
  toLabOrderDto(order, { showPrice: seesPrice(req.user), ...extra });

const laboratoryController = {
  // ---- Catalogue ------------------------------------------------------------
  listTests: asyncHandler(async (req, res) => {
    const { search, category, includeInactive } = req.validated.query;
    const tests = await laboratoryService.listTests({
      hospitalId: req.user.hospitalId,
      search,
      category,
      includeInactive: includeInactive === "true",
    });
    sendSuccess(res, {
      data: tests.map((t) =>
        toLabTestDto(t, { showPrice: seesPrice(req.user) }),
      ),
    });
  }),

  createTest: asyncHandler(async (req, res) => {
    const test = await laboratoryService.createTest(
      req.user.hospitalId,
      req.validated.body,
    );
    auditService.record(req, {
      action: AUDIT.LAB_TEST_CREATE,
      entityType: "LabTest",
      entityId: test._id,
      description: `Added ${test.code} ${test.name} to the laboratory catalogue`,
    });
    sendSuccess(res, {
      statusCode: 201,
      data: toLabTestDto(test, { showPrice: seesPrice(req.user) }),
    });
  }),

  updateTest: asyncHandler(async (req, res) => {
    const test = await laboratoryService.updateTest(
      req.user.hospitalId,
      req.validated.params.id,
      req.validated.body,
    );
    auditService.record(req, {
      action: AUDIT.LAB_TEST_UPDATE,
      entityType: "LabTest",
      entityId: test._id,
      description: `Changed ${test.code} in the laboratory catalogue (${Object.keys(req.validated.body).join(", ")})`,
    });
    sendSuccess(res, {
      data: toLabTestDto(test, { showPrice: seesPrice(req.user) }),
    });
  }),

  loadStandardCatalogue: asyncHandler(async (req, res) => {
    const result = await laboratoryService.loadStandardCatalogue(
      req.user.hospitalId,
    );
    auditService.record(req, {
      action: AUDIT.LAB_TEST_CREATE,
      entityType: "LabTest",
      description: `Loaded the standard laboratory catalogue (${result.added.length} tests added)`,
    });
    sendSuccess(res, { data: result });
  }),

  // ---- LB-01 ----------------------------------------------------------------
  order: asyncHandler(async (req, res) => {
    const { groupNumber, orders } = await laboratoryService.order(
      req.user,
      req.validated.body,
    );

    auditService.record(req, {
      action: AUDIT.LAB_ORDER,
      entityType: "LabOrder",
      entityId: orders[0]._id,
      patientId: orders[0].patientId,
      description: `Ordered ${orders.map((o) => o.testName).join(", ")} (${groupNumber}, ${orders[0].urgency})`,
    });

    // The lab's queue updates on its own screen, without anyone refreshing.
    emitToRole(String(req.user.hospitalId), "lab", "lab:queue-changed", {
      groupNumber,
    });

    sendSuccess(res, {
      statusCode: 201,
      data: { groupNumber, orders: orders.map((o) => orderDto(req, o)) },
    });
  }),

  cancel: asyncHandler(async (req, res) => {
    const order = await laboratoryService.cancel(
      req.user,
      req.validated.params.id,
      req.validated.body.reason,
    );
    auditService.record(req, {
      action: AUDIT.LAB_ORDER_CANCEL,
      entityType: "LabOrder",
      entityId: order._id,
      patientId: order.patientId,
      description: `Cancelled ${order.orderNumber} ${order.testName}: ${order.cancelReason}`,
    });
    emitToRole(String(req.user.hospitalId), "lab", "lab:queue-changed", {});
    sendSuccess(res, { data: orderDto(req, order) });
  }),

  // ---- LB-02 ----------------------------------------------------------------
  queue: asyncHandler(async (req, res) => {
    sweepInBackground(req.user.hospitalId);
    const rows = await laboratoryService.queue({
      hospitalId: req.user.hospitalId,
      ...req.validated.query,
    });
    sendSuccess(res, {
      data: rows.map(toQueueRowDto),
      meta: { total: rows.length },
    });
  }),

  getById: asyncHandler(async (req, res) => {
    const { order, prior } = await laboratoryService.getById(
      req.user.hospitalId,
      req.validated.params.id,
    );
    auditService.record(req, {
      action: AUDIT.RECORD_VIEW,
      entityType: "LabOrder",
      entityId: order._id,
      patientId: order.patientId?._id ?? order.patientId,
      description: `Viewed laboratory order ${order.orderNumber}`,
    });
    sendSuccess(res, { data: orderDto(req, order, { prior }) });
  }),

  // ---- LB-03 ----------------------------------------------------------------
  advance: asyncHandler(async (req, res) => {
    const { to, note } = req.validated.body;
    const order = await laboratoryService.advance(
      req.user,
      req.validated.params.id,
      to,
      note,
    );

    auditService.record(req, {
      action: to === "reported" ? AUDIT.LAB_REPORT : AUDIT.LAB_STAGE,
      entityType: "LabOrder",
      entityId: order._id,
      patientId: order.patientId,
      description:
        to === "reported"
          ? `Reported ${order.orderNumber} ${order.testName}${order.hasCritical ? " — CRITICAL VALUE" : ""}`
          : `${order.orderNumber} ${order.testName} → ${order.status}${order.sampleId && to === "sample_collected" ? ` (${order.sampleId})` : ""}`,
    });

    if (to === "reported") {
      // LB-05: the result reaches the ordering doctor's screen when it exists.
      // Ids only, like every realtime event — the client refetches the report.
      emitToUser(String(order.doctorId), "lab:reported", {
        orderId: String(order._id),
        hasCritical: order.hasCritical,
      });
    }
    emitToRole(String(req.user.hospitalId), "lab", "lab:queue-changed", {});

    const { order: full, prior } = await laboratoryService.getById(
      req.user.hospitalId,
      order._id,
    );
    sendSuccess(res, { data: orderDto(req, full, { prior }) });
  }),

  rejectSample: asyncHandler(async (req, res) => {
    const order = await laboratoryService.rejectSample(
      req.user,
      req.validated.params.id,
      req.validated.body.reason,
    );
    auditService.record(req, {
      action: AUDIT.LAB_SAMPLE_REJECT,
      entityType: "LabOrder",
      entityId: order._id,
      patientId: order.patientId,
      description: `Rejected the sample for ${order.orderNumber} ${order.testName}: ${req.validated.body.reason}`,
    });
    const { order: full, prior } = await laboratoryService.getById(
      req.user.hospitalId,
      order._id,
    );
    sendSuccess(res, { data: orderDto(req, full, { prior }) });
  }),

  // ---- LB-04 ----------------------------------------------------------------
  saveResults: asyncHandler(async (req, res) => {
    const { order, interpretation } = await laboratoryService.saveResults(
      req.user,
      req.validated.params.id,
      req.validated.body,
    );
    auditService.record(req, {
      action: AUDIT.LAB_RESULTS_SAVE,
      entityType: "LabOrder",
      entityId: order._id,
      patientId: order.patientId,
      description: `Entered results for ${order.orderNumber} ${order.testName}${
        interpretation.hasCritical
          ? ` (critical: ${interpretation.criticalParameters.join(", ")})`
          : ""
      }`,
    });
    const { order: full, prior } = await laboratoryService.getById(
      req.user.hospitalId,
      order._id,
    );
    sendSuccess(res, {
      data: {
        order: orderDto(req, full, { prior }),
        interpretation: {
          missingRequired: interpretation.missingRequired,
          hasCritical: interpretation.hasCritical,
          criticalParameters: interpretation.criticalParameters,
          abnormalCount: interpretation.abnormalCount,
          significantDeltas: interpretation.significantDeltas,
        },
      },
    });
  }),

  // ---- LB-05 ----------------------------------------------------------------
  acknowledgeCritical: asyncHandler(async (req, res) => {
    const order = await laboratoryService.acknowledgeCritical(
      req.user,
      req.validated.params.id,
      req.validated.body.note,
    );
    auditService.record(req, {
      action: AUDIT.LAB_CRITICAL_ACK,
      entityType: "LabOrder",
      entityId: order._id,
      patientId: order.patientId,
      description: `Acknowledged critical ${order.testName} (${order.orderNumber}): ${order.critical.acknowledgementNote}`,
    });
    sendSuccess(res, { data: orderDto(req, order) });
  }),

  recordCommunication: asyncHandler(async (req, res) => {
    const order = await laboratoryService.recordCommunication(
      req.user,
      req.validated.params.id,
      req.validated.body,
    );
    const { to, readBack } = req.validated.body;
    auditService.record(req, {
      action: AUDIT.LAB_CRITICAL_CALL,
      entityType: "LabOrder",
      entityId: order._id,
      patientId: order.patientId,
      description: `Critical ${order.testName} given to ${to}${readBack ? ", read back" : ", NOT read back"}`,
    });
    sendSuccess(res, { data: orderDto(req, order) });
  }),

  markReviewed: asyncHandler(async (req, res) => {
    const order = await laboratoryService.markReviewed(
      req.user,
      req.validated.params.id,
    );
    sendSuccess(res, { data: orderDto(req, order) });
  }),

  inbox: asyncHandler(async (req, res) => {
    sweepInBackground(req.user.hospitalId);
    // Doctors default to their own orders; laboratory staff see the hospital's.
    const scope =
      req.validated.query.scope ??
      (userHasPermission(req.user, PERMISSIONS.LAB_REQUEST_CREATE)
        ? "mine"
        : "all");
    const buckets = await laboratoryService.inbox(req.user, {
      scope,
      patientId: req.validated.query.patientId,
    });
    const map = (list) => list.map((o) => orderDto(req, o));
    sendSuccess(res, {
      data: {
        scope,
        critical: map(buckets.critical),
        needsReview: map(buckets.needsReview),
        reported: map(buckets.reported),
        pending: map(buckets.pending),
      },
    });
  }),
};

export { laboratoryController };
