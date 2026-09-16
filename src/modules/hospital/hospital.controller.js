import { hospitalService } from "./hospital.service.js";
import { toHospitalDto } from "./hospital.dto.js";
import { auditService, AUDIT } from "../audit/audit.service.js";
import { sendSuccess } from "../../utils/response.js";
import { asyncHandler } from "../../utils/asyncHandler.js";

const hospitalController = {
  get: asyncHandler(async (req, res) => {
    const hospital = await hospitalService.get(req.user.hospitalId);
    sendSuccess(res, { data: toHospitalDto(hospital) });
  }),

  update: asyncHandler(async (req, res) => {
    const hospital = await hospitalService.update(
      req.user.hospitalId,
      req.validated.body,
    );
    auditService.record(req, {
      action: AUDIT.HOSPITAL_UPDATE,
      entityType: "Hospital",
      entityId: hospital._id,
      description: "Updated hospital details",
      metadata: { fields: Object.keys(req.validated.body) },
    });
    sendSuccess(res, { data: toHospitalDto(hospital) });
  }),
};

export { hospitalController };
