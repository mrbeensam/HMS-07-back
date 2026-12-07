import { registrationService } from "./registration.service.js";
import { auditService, AUDIT } from "../audit/audit.service.js";
import { sendSuccess } from "../../utils/response.js";
import { asyncHandler } from "../../utils/asyncHandler.js";

const registrationController = {
  sendCode: asyncHandler(async (req, res) => {
    const result = await registrationService.sendCode(req.validated.body);
    sendSuccess(res, { data: result });
  }),

  register: asyncHandler(async (req, res) => {
    const { hospital, admin } = await registrationService.register(
      req.validated.body,
    );

    const approved = hospital.approvalStatus === "approved";

    // The first entry in the new hospital's audit trail is its own creation.
    auditService.recordAnonymous(req, {
      hospitalId: String(hospital._id),
      actor: {
        id: String(admin._id),
        name: `${admin.firstName} ${admin.lastName || ""}`.trim(),
        role: admin.role,
        employeeId: admin.employeeId,
      },
      action: AUDIT.HOSPITAL_REGISTER,
      entityType: "Hospital",
      entityId: hospital._id,
      description: `Registered ${hospital.name} (${hospital.code}); ${approved ? "approved automatically" : "awaiting approval"}`,
    });

    sendSuccess(res, {
      statusCode: 201,
      message: approved
        ? "Your hospital is ready. Sign in to set it up."
        : "Registration received. You can sign in once the hospital is approved.",
      data: {
        hospital: {
          id: String(hospital._id),
          name: hospital.name,
          code: hospital.code,
          approvalStatus: hospital.approvalStatus,
        },
        admin: { email: admin.email, employeeId: admin.employeeId },
      },
    });
  }),
};

export { registrationController };
