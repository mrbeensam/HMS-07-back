import { departmentService } from "./department.service.js";
import { toDepartmentDto, toDepartmentListDto } from "./department.dto.js";
import { auditService, AUDIT } from "../audit/audit.service.js";
import { sendSuccess } from "../../utils/response.js";
import { asyncHandler } from "../../utils/asyncHandler.js";

const departmentController = {
  list: asyncHandler(async (req, res) => {
    const result = await departmentService.list({
      hospitalId: req.user.hospitalId,
      ...req.validated.query,
    });
    sendSuccess(res, {
      data: toDepartmentListDto(result.items),
      meta: {
        total: result.total,
        pages: result.totalPages,
        page: result.page,
      },
    });
  }),

  getById: asyncHandler(async (req, res) => {
    const dept = await departmentService.getById(
      req.validated.params.id,
      req.user.hospitalId,
    );
    sendSuccess(res, { data: toDepartmentDto(dept) });
  }),

  create: asyncHandler(async (req, res) => {
    const dept = await departmentService.create(
      req.user.hospitalId,
      req.validated.body,
    );
    auditService.record(req, {
      action: AUDIT.DEPARTMENT_CREATE,
      entityType: "Department",
      entityId: dept._id,
      description: `Created department "${dept.name}" (${dept.code})`,
    });
    sendSuccess(res, { statusCode: 201, data: toDepartmentDto(dept) });
  }),

  update: asyncHandler(async (req, res) => {
    const dept = await departmentService.update(
      req.validated.params.id,
      req.user.hospitalId,
      req.validated.body,
    );
    auditService.record(req, {
      action: AUDIT.DEPARTMENT_UPDATE,
      entityType: "Department",
      entityId: dept._id,
      description: `Updated department "${dept.name}"`,
      metadata: { fields: Object.keys(req.validated.body) },
    });
    sendSuccess(res, { data: toDepartmentDto(dept) });
  }),

  deactivate: asyncHandler(async (req, res) => {
    const result = await departmentService.deactivate(
      req.validated.params.id,
      req.user.hospitalId,
    );
    auditService.record(req, {
      action: AUDIT.DEPARTMENT_REMOVE,
      entityType: "Department",
      entityId: req.validated.params.id,
      description: "Deactivated a department",
    });
    sendSuccess(res, { data: result });
  }),

  activate: asyncHandler(async (req, res) => {
    const dept = await departmentService.activate(
      req.validated.params.id,
      req.user.hospitalId,
    );
    auditService.record(req, {
      action: AUDIT.DEPARTMENT_UPDATE,
      entityType: "Department",
      entityId: dept._id,
      description: `Reactivated department "${dept.name}"`,
    });
    sendSuccess(res, { data: toDepartmentDto(dept) });
  }),
};

export { departmentController };
