import { recordService } from "./record.service.js";
import { toPatientClinicalDto } from "../patient/patient.dto.js";
import { auditService, AUDIT } from "../audit/audit.service.js";
import { sendSuccess } from "../../utils/response.js";
import { asyncHandler } from "../../utils/asyncHandler.js";

const recordController = {
  /**
   * MR-01: the whole record — as much of it as this role may see.
   *
   * The scope is decided server-side and named in the response, so the client
   * can say "you are seeing the nursing view" rather than leaving a clinician
   * to wonder whether a section is empty or withheld. A record that looks
   * complete but is not is worse than one that says what it is.
   */
  forPatient: asyncHandler(async (req, res) => {
    const record = await recordService.forPatient(req.user, req.validated.params.patientId);

    auditService.record(req, {
      action: AUDIT.RECORD_VIEW,
      entityType: "Patient",
      entityId: record.patient._id,
      patientId: record.patient._id,
      description: `Opened the medical record of ${record.patient.patientId} (${record.scope} view)`,
      metadata: { scope: record.scope },
    });

    sendSuccess(res, {
      data: {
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
      },
    });
  }),
};

export { recordController };
