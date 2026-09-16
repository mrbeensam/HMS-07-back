import { authService } from "./auth.service.js";
import {
  toAuthUserDto,
  toHospitalDto,
  toSessionListDto,
} from "./auth.dto.js";
import { auditService, AUDIT } from "../audit/audit.service.js";
import { sendSuccess } from "../../utils/response.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { DepartmentModel } from "../department/department.model.js";

const authController = {
  /** Which hospitals this email and password open, for the login picker. */
  hospitalsForEmail: asyncHandler(async (req, res) => {
    const hospitals = await authService.hospitalsForCredentials(req.validated.body);
    sendSuccess(res, { data: { hospitals } });
  }),

  login: asyncHandler(async (req, res) => {
    const { identifier, password, hospitalId, deviceId, deviceName } = req.validated.body;

    try {
      const result = await authService.login({
        identifier,
        password,
        hospitalId,
        deviceId,
        deviceName,
        ip: req.clientIp,
        userAgent: req.headers["user-agent"],
      });

      const department = result.user.departmentId
        ? await DepartmentModel.findById(result.user.departmentId).select("name")
        : null;

      auditService.record(
        { ...req, user: { ...toAuthUserDto(result.user, department), name: `${result.user.firstName} ${result.user.lastName || ""}`.trim() } },
        {
          hospitalId: String(result.user.hospitalId),
          action: AUDIT.LOGIN,
          entityType: "User",
          entityId: result.user._id,
          description: `Signed in from ${deviceName || "an unnamed device"}`,
        },
      );

      sendSuccess(res, {
        data: {
          user: toAuthUserDto(result.user, department),
          hospital: toHospitalDto(result.hospital),
          accessToken: result.accessToken,
          refreshToken: result.refreshToken,
        },
      });
    } catch (err) {
      // A refused sign-in is recorded too. A run of these against one account
      // is what an attack looks like, and it is invisible if only successes are
      // logged.
      //
      // The hospital is resolved from the email or employee ID when the caller did not name
      // one, because the audit trail is tenant-scoped and an entry without a
      // hospital is dropped. Without this lookup, every failed sign-in from the
      // ordinary login form — which does not send a hospitalId — vanished, and
      // the one event an administrator most needs to see was the one event
      // never recorded.
      //
      // An email matching no account anywhere has no tenant to file under and
      // is genuinely not this hospital's business; the rate limiter is what
      // answers that case.
      let auditHospitalId = hospitalId;
      if (!auditHospitalId) {
        const accounts = await authService.resolveAccounts(identifier).catch(() => []);
        if (accounts.length === 1) auditHospitalId = accounts[0].hospitalId;
      }

      if (auditHospitalId) {
        auditService.recordAnonymous(req, {
          hospitalId: auditHospitalId,
          action: AUDIT.LOGIN_FAILED,
          outcome: err?.code === "ACCOUNT_LOCKED" ? "denied" : "failure",
          description: `Failed sign-in for ${identifier}`,
          metadata: { code: err?.code || "UNKNOWN", deviceName: deviceName || "" },
        });
      }
      throw err;
    }
  }),

  refresh: asyncHandler(async (req, res) => {
    let result;
    try {
      result = await authService.refresh({
        refreshToken: req.validated.body.refreshToken,
        ip: req.clientIp,
        userAgent: req.headers["user-agent"],
      });
    } catch (err) {
      // An idle sign-out is an access event an administrator may be asked
      // about ("was the ward PC left signed in?"), so it is on the trail.
      if (err?.code === "SESSION_IDLE" && err.audit) {
        auditService.recordAnonymous(req, {
          hospitalId: err.audit.hospitalId,
          actor: { id: err.audit.userId },
          action: AUDIT.SESSION_IDLE_TIMEOUT,
          entityType: "User",
          entityId: err.audit.userId,
          description: `Signed out for inactivity on ${err.audit.deviceName || "an unnamed device"}`,
        });
      }
      throw err;
    }
    sendSuccess(res, {
      data: { accessToken: result.accessToken, refreshToken: result.refreshToken },
    });
  }),

  logout: asyncHandler(async (req, res) => {
    const { message, session } = await authService.logout({
      refreshToken: req.validated.body.refreshToken,
    });
    // The route takes no access token — a client whose access token has
    // already expired must still be able to sign out — so the session that was
    // ended is what says who signed out. Before, this read `req.user`, which
    // is never set here, and no sign-out was ever audited.
    if (session) {
      auditService.recordAnonymous(req, {
        hospitalId: String(session.hospitalId),
        actor: { id: String(session.userId) },
        action: AUDIT.LOGOUT,
        entityType: "User",
        entityId: session.userId,
        description: `Signed out from ${session.deviceName || "an unnamed device"}`,
      });
    }
    sendSuccess(res, { data: { message } });
  }),

  me: asyncHandler(async (req, res) => {
    const { UserModel } = await import("../user/user.model.js");
    const { HospitalModel } = await import("../hospital/hospital.model.js");

    const user = await UserModel.findById(req.user.id);
    const hospital = await HospitalModel.findById(req.user.hospitalId);
    const department = user?.departmentId
      ? await DepartmentModel.findById(user.departmentId).select("name")
      : null;

    sendSuccess(res, {
      data: {
        user: toAuthUserDto(user, department),
        hospital: toHospitalDto(hospital),
      },
    });
  }),

  changePassword: asyncHandler(async (req, res) => {
    const { currentPassword, newPassword, deviceId } = req.validated.body;
    const result = await authService.changePassword({
      userId: req.user.id,
      currentPassword,
      newPassword,
      keepDeviceId: deviceId || req.headers["x-device-id"],
      ip: req.clientIp,
      userAgent: req.headers["user-agent"],
    });

    auditService.record(req, {
      action: AUDIT.PASSWORD_CHANGED,
      entityType: "User",
      entityId: req.user.id,
      description: "Changed their own password",
    });

    sendSuccess(res, { data: result });
  }),

  forgotPassword: asyncHandler(async (req, res) => {
    const result = await authService.requestPasswordReset(req.validated.body);
    auditService.recordAnonymous(req, {
      hospitalId: req.validated.body.hospitalId,
      action: AUDIT.PASSWORD_RESET_REQUESTED,
      description: `Reset requested for ${req.validated.body.email}`,
    });
    sendSuccess(res, { data: result });
  }),

  resetPassword: asyncHandler(async (req, res) => {
    const result = await authService.resetPassword(req.validated.body);
    auditService.recordAnonymous(req, {
      hospitalId: req.validated.body.hospitalId,
      action: AUDIT.PASSWORD_RESET_COMPLETED,
      description: `Password reset completed for ${req.validated.body.email}`,
    });
    sendSuccess(res, { data: result });
  }),

  listSessions: asyncHandler(async (req, res) => {
    const sessions = await authService.listSessions(req.user.id);
    sendSuccess(res, {
      data: toSessionListDto(sessions, req.headers["x-device-id"]),
    });
  }),

  revokeSession: asyncHandler(async (req, res) => {
    const result = await authService.revokeSession({
      userId: req.user.id,
      sessionId: req.validated.params.id,
    });
    sendSuccess(res, { data: result });
  }),

  signOutOthers: asyncHandler(async (req, res) => {
    const result = await authService.signOutOthers({
      userId: req.user.id,
      keepDeviceId: req.validated.body.deviceId,
    });
    sendSuccess(res, { data: result });
  }),
};

export { authController };
