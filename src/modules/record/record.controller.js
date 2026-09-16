import { recordService } from "./record.service.js";
import { toPatientClinicalDto } from "../patient/patient.dto.js";
import { auditService, AUDIT } from "../audit/audit.service.js";
import { sendSuccess } from "../../utils/response.js";
import { asyncHandler } from "../../utils/asyncHandler.js";

/** How this read was allowed. The client shows a countdown banner while a grant is in use. */
export function toAccessDto(access) {
  return {
    restricted: Boolean(access?.restricted),
    viaBreakGlass: Boolean(access?.viaBreakGlass),
    basis: access?.basis ?? null,
    expiresAt: access?.grant?.expiresAt ?? null,
  };
}

const recordController = {
  /** MR-01: the record as this role may see it; `scope` is returned so the client can label the view. */
  forPatient: asyncHandler(async (req, res) => {
    const record = await recordService.forPatient(
      req.user,
      req.validated.params.patientId,
    );

    const viaBreakGlass = Boolean(record.access?.viaBreakGlass);
    auditService.record(req, {
      action: AUDIT.RECORD_VIEW,
      entityType: "Patient",
      entityId: record.patient._id,
      patientId: record.patient._id,
      // Flag every read under emergency access, not just the grant.
      breakGlass: viaBreakGlass,
      reason: viaBreakGlass ? record.access.grant.reason : "",
      description: `${viaBreakGlass ? "EMERGENCY ACCESS: opened" : "Opened"} the medical record of ${record.patient.patientId} (${record.scope} view)`,
      metadata: {
        scope: record.scope,
        ...(viaBreakGlass ? { grantId: String(record.access.grant._id) } : {}),
      },
    });

    sendSuccess(res, {
      data: {
        access: toAccessDto(record.access),
        scope: record.scope,
        patient: toPatientClinicalDto(record.patient),
        allergies: record.allergies,
        allergiesRecorded: record.allergiesRecorded,
        chronicConditions: record.chronicConditions,
        diagnosisHistory: record.diagnosisHistory,
        consultations: record.consultations,
        prescriptions: record.prescriptions,
        visits: record.visits,
        // LB-05: reported results only, and only for scopes that hold them.
        labResults: record.labResults,
        pendingLabOrders: record.pendingLabOrders,
        // Per section: true when there is older history than the record carries.
        truncated: record.truncated,
      },
    });
  }),
};

export { recordController };
