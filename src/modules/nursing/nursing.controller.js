import { nursingService } from "./nursing.service.js";
import {
  toObservationDto,
  toEscalationDto,
  toNursingNoteDto,
  toAdministrationDto,
  toDrugRoundDto,
  toHandoverDto,
} from "./nursing.dto.js";
import { toAdmissionListDto } from "../admission/admission.dto.js";
import { auditService, AUDIT } from "../audit/audit.service.js";
import { breakGlassService } from "../breakglass/breakglass.service.js";
import { toAccessDto } from "../record/record.controller.js";

/**
 * Applies record restriction to ward reads; a read allowed only by break-the-glass is audited
 * as emergency access.
 */
async function guardWardRead(req, target, description) {
  const access = await breakGlassService.assertCanReadClinical(
    req.user,
    target,
  );
  if (access.viaBreakGlass) {
    auditService.record(req, {
      action: AUDIT.RECORD_VIEW,
      entityType: target.admissionId ? "Admission" : "Patient",
      entityId: target.admissionId || target.patientId,
      patientId: access.grant.patientId,
      breakGlass: true,
      reason: access.grant.reason,
      description: `EMERGENCY ACCESS: ${description}`,
      metadata: { grantId: String(access.grant._id) },
    });
  }
  return access;
}
import { sendSuccess } from "../../utils/response.js";
import { asyncHandler } from "../../utils/asyncHandler.js";

const nursingController = {
  /** NU-02 / NU-03 */
  recordObservation: asyncHandler(async (req, res) => {
    const { observation, escalation, replayed } =
      await nursingService.recordObservation(req.user, req.validated.body);

    // Already recorded and audited the first time it arrived. A second audit
    // entry would read as the patient being observed twice.
    if (replayed) {
      sendSuccess(res, {
        data: { ...toObservationDto(observation), replayed: true },
      });
      return;
    }

    auditService.record(req, {
      action: AUDIT.VITALS_RECORD,
      entityType: "Observation",
      entityId: observation._id,
      patientId: observation.patientId,
      description: observation.news2Complete
        ? `Observations recorded, NEWS2 ${observation.news2Total} (${observation.news2Band})`
        : `Observations recorded, incomplete set (${observation.news2Missing.join(", ")})`,
    });

    if (escalation.required) {
      auditService.record(req, {
        action: AUDIT.ESCALATION_RAISED,
        entityType: "Observation",
        entityId: observation._id,
        patientId: observation.patientId,
        description: escalation.reason,
      });
    }

    sendSuccess(res, { statusCode: 201, data: toObservationDto(observation) });
  }),

  observations: asyncHandler(async (req, res) => {
    await guardWardRead(req, req.validated.query, "viewed observations");
    const result = await nursingService.observationsFor({
      hospitalId: req.user.hospitalId,
      ...req.validated.query,
    });
    sendSuccess(res, {
      data: result.items.map(toObservationDto),
      meta: {
        total: result.total,
        page: result.page,
        limit: result.limit,
        totalPages: result.totalPages,
      },
    });
  }),

  escalations: asyncHandler(async (req, res) => {
    const rows = await nursingService.openEscalations(
      req.user.hospitalId,
      req.validated.query,
    );
    sendSuccess(res, {
      data: rows.map(toEscalationDto),
      meta: { total: rows.length },
    });
  }),

  acknowledgeEscalation: asyncHandler(async (req, res) => {
    const observation = await nursingService.acknowledgeEscalation(
      req.user,
      req.validated.params.id,
      req.validated.body.note,
    );
    auditService.record(req, {
      action: AUDIT.ESCALATION_ACKNOWLEDGED,
      entityType: "Observation",
      entityId: observation._id,
      patientId: observation.patientId,
      description: observation.acknowledgementNote,
    });
    sendSuccess(res, { data: toObservationDto(observation) });
  }),

  addNote: asyncHandler(async (req, res) => {
    const { note, replayed } = await nursingService.addNote(
      req.user,
      req.validated.body,
    );
    if (replayed) {
      sendSuccess(res, { data: { ...toNursingNoteDto(note), replayed: true } });
      return;
    }
    auditService.record(req, {
      action: AUDIT.NURSING_NOTE,
      entityType: "NursingNote",
      entityId: note._id,
      patientId: note.patientId,
      description: `Nursing note (${note.category})`,
    });
    sendSuccess(res, { statusCode: 201, data: toNursingNoteDto(note) });
  }),

  notes: asyncHandler(async (req, res) => {
    await guardWardRead(req, req.validated.query, "viewed nursing notes");
    const result = await nursingService.notesFor({
      hospitalId: req.user.hospitalId,
      ...req.validated.query,
    });
    sendSuccess(res, {
      data: result.items.map(toNursingNoteDto),
      meta: {
        total: result.total,
        page: result.page,
        limit: result.limit,
        totalPages: result.totalPages,
      },
    });
  }),

  /** NU-04 */
  drugRound: asyncHandler(async (req, res) => {
    await guardWardRead(req, req.validated.query, "viewed the drug round");
    const round = await nursingService.drugRound({
      hospitalId: req.user.hospitalId,
      ...req.validated.query,
    });
    sendSuccess(res, {
      data: {
        ...toDrugRoundDto(round),
        admission: toAdmissionListDto(round.admission),
      },
    });
  }),

  administer: asyncHandler(async (req, res) => {
    const record = await nursingService.administer(
      req.user,
      req.validated.body,
    );
    auditService.record(req, {
      action:
        record.status === "given"
          ? AUDIT.MEDICATION_ADMINISTER
          : AUDIT.MEDICATION_OMITTED,
      entityType: "MedicationAdministration",
      entityId: record._id,
      patientId: record.patientId,
      description:
        record.status === "given"
          ? `Gave ${record.drugName} ${record.dose} ${record.route}`
          : `${record.drugName} ${record.status}: ${record.reason}`,
    });
    sendSuccess(res, { statusCode: 201, data: toAdministrationDto(record) });
  }),

  /** NU-05 */
  submitHandover: asyncHandler(async (req, res) => {
    const handover = await nursingService.submitHandover(
      req.user,
      req.validated.body,
    );
    auditService.record(req, {
      action: AUDIT.HANDOVER_SUBMIT,
      entityType: "Handover",
      entityId: handover._id,
      patientId: handover.patientId,
      description: `SBAR handover ${handover.fromShift} → ${handover.toShift}`,
    });
    sendSuccess(res, { statusCode: 201, data: toHandoverDto(handover) });
  }),

  acknowledgeHandover: asyncHandler(async (req, res) => {
    const handover = await nursingService.acknowledgeHandover(
      req.user,
      req.validated.params.id,
    );
    sendSuccess(res, { data: toHandoverDto(handover) });
  }),

  handovers: asyncHandler(async (req, res) => {
    await guardWardRead(req, req.validated.query, "viewed handovers");
    const rows = await nursingService.handoversFor({
      hospitalId: req.user.hospitalId,
      ...req.validated.query,
    });
    sendSuccess(res, {
      data: rows.map(toHandoverDto),
      meta: { total: rows.length },
    });
  }),

  /** IP-04: everything the bedside screen shows, in one round trip. */
  bedside: asyncHandler(async (req, res) => {
    // Audited below with the chart itself, flagged when it is emergency access.
    const access = await breakGlassService.assertCanReadClinical(req.user, {
      admissionId: req.validated.params.id,
    });
    const data = await nursingService.bedside({
      hospitalId: req.user.hospitalId,
      admissionId: req.validated.params.id,
      actor: req.user,
    });

    auditService.record(req, {
      action: AUDIT.RECORD_VIEW,
      entityType: "Admission",
      entityId: req.validated.params.id,
      patientId: data.admission?.patientId?._id || data.admission?.patientId,
      breakGlass: Boolean(access.viaBreakGlass),
      reason: access.viaBreakGlass ? access.grant.reason : "",
      description: access.viaBreakGlass
        ? "EMERGENCY ACCESS: viewed bedside chart"
        : "Viewed bedside chart",
    });

    sendSuccess(res, {
      data: {
        admission: data.admission ? toAdmissionListDto(data.admission) : null,
        // How this read was allowed: drives the emergency-access banner, and
        // keeps a chart read under a grant out of the offline mirror.
        access: toAccessDto(access),
        observations: data.observations.map(toObservationDto),
        notes: data.notes.map(toNursingNoteDto),
        handovers: data.handovers.map(toHandoverDto),
        round: data.round ? toDrugRoundDto(data.round) : null,
        fluidBalance: data.fluidBalance,
        current: data.current
          ? {
              total: data.current.total,
              band: data.current.band
                ? {
                    key: data.current.band.key,
                    label: data.current.band.label,
                    tier: data.current.band.tier,
                    monitoringFrequency: data.current.band.monitoringFrequency,
                    response: data.current.band.response,
                  }
                : null,
              recordedAt: data.current.recordedAt,
              redFlagParameters: data.current.redFlagParameters,
            }
          : null,
      },
    });
  }),
};

export { nursingController };
