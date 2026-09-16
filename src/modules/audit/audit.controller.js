import { auditService } from "./audit.service.js";
import { toAuditListDto } from "./audit.dto.js";
import { sendSuccess } from "../../utils/response.js";
import { asyncHandler } from "../../utils/asyncHandler.js";

/** Read-only: entries are written only by `auditService.record()`, so no HTTP call can forge one. */
const auditController = {
  list: asyncHandler(async (req, res) => {
    const result = await auditService.list({
      hospitalId: req.user.hospitalId,
      ...req.validated.query,
    });
    sendSuccess(res, {
      data: toAuditListDto(result.items),
      meta: {
        total: result.total,
        totalCapped: Boolean(result.totalCapped),
        pages: result.totalPages,
        page: result.page,
      },
    });
  }),

  forPatient: asyncHandler(async (req, res) => {
    const result = await auditService.forPatient({
      hospitalId: req.user.hospitalId,
      patientId: req.validated.params.patientId,
      ...req.validated.query,
    });
    sendSuccess(res, {
      data: toAuditListDto(result.items),
      meta: {
        total: result.total,
        totalCapped: Boolean(result.totalCapped),
        pages: result.totalPages,
        page: result.page,
      },
    });
  }),
};

export { auditController };
