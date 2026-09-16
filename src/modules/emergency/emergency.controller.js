import { emergencyService } from "./emergency.service.js";
import { toVisitDto } from "./emergency.dto.js";
import {
  computeEsi,
  RESOURCES,
  ESI_LABELS,
  ESI_TARGET_MINUTES,
} from "./esi.js";
import { exactAgeYears } from "../laboratory/labRanges.js";
import { PatientModel } from "../patient/patient.model.js";
import { auditService, AUDIT } from "../audit/audit.service.js";
import { emitToRole } from "../../config/socket.js";
import { PERMISSIONS, userHasPermission } from "../../config/roles.js";
import { sendSuccess } from "../../utils/response.js";
import { asyncHandler } from "../../utils/asyncHandler.js";

const isClinical = (user) =>
  userHasPermission(user, PERMISSIONS.VITALS_RECORD) ||
  userHasPermission(user, PERMISSIONS.CONSULTATION_MANAGE);

async function visitResponse(
  req,
  res,
  visit,
  { statusCode = 200, extra = {} } = {},
) {
  const full = await emergencyService.getById(req.user.hospitalId, visit._id);
  sendSuccess(res, {
    statusCode,
    data: { ...toVisitDto(full, { clinical: isClinical(req.user) }), ...extra },
  });
}

const emergencyController = {
  meta: asyncHandler(async (_req, res) => {
    sendSuccess(res, {
      data: {
        resources: Object.entries(RESOURCES).map(([key, r]) => ({
          key,
          label: r.label,
          weight: r.weight,
        })),
        levels: [1, 2, 3, 4, 5].map((l) => ({
          level: l,
          label: ESI_LABELS[l],
          targetMinutes: ESI_TARGET_MINUTES[l],
        })),
      },
    });
  }),

  board: asyncHandler(async (req, res) => {
    const { expected, active } = await emergencyService.board(
      req.user.hospitalId,
    );
    const clinical = isClinical(req.user);
    sendSuccess(res, {
      data: {
        expected: expected.map((r) =>
          toVisitDto(r.visit, { clinical, row: r }),
        ),
        active: active.map((r) => toVisitDto(r.visit, { clinical, row: r })),
      },
    });
  }),

  register: asyncHandler(async (req, res) => {
    const visit = await emergencyService.register(req.user, req.validated.body);
    auditService.record(req, {
      action: AUDIT.ED_REGISTER,
      entityType: "EmergencyVisit",
      entityId: visit._id,
      patientId: visit.patientId,
      description: `${visit.visitNumber}: ${visit.status === "expected" ? "ambulance pre-alert" : `arrival by ${visit.arrivalMode}`}${visit.unidentified ? ", unidentified patient" : ""}${visit.isMlc ? ", medico-legal" : ""}`,
    });
    if (visit.arrivalMode === "ambulance") {
      for (const role of ["doctor", "nurse"]) {
        emitToRole(String(req.user.hospitalId), role, "ed:ambulance", {
          visitId: String(visit._id),
          visitNumber: visit.visitNumber,
        });
      }
    }
    await visitResponse(req, res, visit, { statusCode: 201 });
  }),

  getById: asyncHandler(async (req, res) => {
    const visit = await emergencyService.getById(
      req.user.hospitalId,
      req.validated.params.id,
    );
    if (isClinical(req.user)) {
      auditService.record(req, {
        action: AUDIT.RECORD_VIEW,
        entityType: "EmergencyVisit",
        entityId: visit._id,
        patientId: visit.patientId?._id,
        description: `Viewed emergency attendance ${visit.visitNumber}`,
      });
    }
    sendSuccess(res, {
      data: toVisitDto(visit, { clinical: isClinical(req.user) }),
    });
  }),

  arrive: asyncHandler(async (req, res) => {
    const visit = await emergencyService.arrive(
      req.user,
      req.validated.params.id,
    );
    await visitResponse(req, res, visit);
  }),

  /** The live suggestion as the triage questions are answered. Writes nothing. */
  preview: asyncHandler(async (req, res) => {
    const { patientId, answers, vitals } = req.validated.body;
    const patient = patientId
      ? await PatientModel.findOne({
          _id: patientId,
          hospitalId: req.user.hospitalId,
        })
      : null;
    sendSuccess(res, {
      data: computeEsi({
        ...answers,
        painScore: vitals.painScore,
        vitals,
        ageYears: patient ? exactAgeYears(patient) : null,
      }),
    });
  }),

  triage: asyncHandler(async (req, res) => {
    const { visit, suggestion } = await emergencyService.triage(
      req.user,
      req.validated.params.id,
      req.validated.body,
    );
    auditService.record(req, {
      action: AUDIT.ED_TRIAGE,
      entityType: "EmergencyVisit",
      entityId: visit._id,
      patientId: visit.patientId,
      description: `${visit.visitNumber} triaged ESI ${visit.triage.esiLevel}${visit.triage.overridden ? ` (algorithm suggested ESI ${suggestion.level})` : ""}`,
      reason: visit.triage.overrideReason,
    });
    if (visit.triage.esiLevel <= 2) {
      for (const role of ["doctor", "nurse"]) {
        emitToRole(String(req.user.hospitalId), role, "ed:high-acuity", {
          visitId: String(visit._id),
          esiLevel: visit.triage.esiLevel,
        });
      }
    }
    await visitResponse(req, res, visit, { extra: { suggestion } });
  }),

  assign: asyncHandler(async (req, res) => {
    const visit = await emergencyService.assignDoctor(
      req.user,
      req.validated.params.id,
      req.validated.body.doctorId,
    );
    await visitResponse(req, res, visit);
  }),

  start: asyncHandler(async (req, res) => {
    const visit = await emergencyService.startTreatment(
      req.user,
      req.validated.params.id,
    );
    auditService.record(req, {
      action: AUDIT.ED_TREATMENT,
      entityType: "EmergencyVisit",
      entityId: visit._id,
      patientId: visit.patientId,
      description: `${visit.visitNumber} seen by Dr ${visit.assignedDoctorName}`,
    });
    await visitResponse(req, res, visit);
  }),

  dispose: asyncHandler(async (req, res) => {
    const visit = await emergencyService.dispose(
      req.user,
      req.validated.params.id,
      req.validated.body,
    );
    auditService.record(req, {
      action: AUDIT.ED_DISPOSITION,
      entityType: "EmergencyVisit",
      entityId: visit._id,
      patientId: visit.patientId,
      description: `${visit.visitNumber} disposition: ${visit.disposition.type}`,
    });
    await visitResponse(req, res, visit);
  }),

  left: asyncHandler(async (req, res) => {
    const visit = await emergencyService.leftWithoutBeingSeen(
      req.user,
      req.validated.params.id,
      req.validated.body.note,
    );
    auditService.record(req, {
      action: AUDIT.ED_DISPOSITION,
      entityType: "EmergencyVisit",
      entityId: visit._id,
      patientId: visit.patientId,
      description: `${visit.visitNumber} left without being seen`,
    });
    await visitResponse(req, res, visit);
  }),
};

export { emergencyController };
