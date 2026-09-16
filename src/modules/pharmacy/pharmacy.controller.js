import { pharmacyService } from "./pharmacy.service.js";
import {
  toQueueRowDto,
  toDispenseContextDto,
  toDispensingDto,
} from "./pharmacy.dto.js";
import { prescriptionService } from "../prescription/prescription.service.js";
import { toPrescriptionDto } from "../prescription/prescription.dto.js";
import { auditService, AUDIT } from "../audit/audit.service.js";
import { sendSuccess } from "../../utils/response.js";
import { asyncHandler } from "../../utils/asyncHandler.js";

const pharmacyController = {
  /** PH-01 */
  queue: asyncHandler(async (req, res) => {
    const rows = await pharmacyService.queue({
      hospitalId: req.user.hospitalId,
      ...req.validated.query,
    });
    sendSuccess(res, {
      data: rows.map(toQueueRowDto),
      meta: { total: rows.length },
    });
  }),

  /** PH-02, PH-03, PH-04 — the dispensing screen. */
  context: asyncHandler(async (req, res) => {
    const ctx = await pharmacyService.context(
      req.user.hospitalId,
      req.validated.params.id,
    );
    auditService.record(req, {
      action: AUDIT.RECORD_VIEW,
      entityType: "Prescription",
      entityId: ctx.prescription._id,
      patientId: ctx.patient?._id,
      description: `Opened ${ctx.prescription.prescriptionNumber} for dispensing`,
    });
    sendSuccess(res, { data: toDispenseContextDto(ctx) });
  }),

  /** PH-03 to PH-06 */
  dispense: asyncHandler(async (req, res) => {
    const { dispensing, prescription } = await pharmacyService.dispense(
      req.user,
      req.validated.params.id,
      req.validated.body,
    );

    auditService.record(req, {
      action: AUDIT.PHARMACY_DISPENSE,
      entityType: "Dispensing",
      entityId: dispensing._id,
      patientId: dispensing.patientId,
      description: `${dispensing.dispenseNumber}: dispensed ${dispensing.lines
        .map(
          (l) =>
            `${l.quantity} ${l.medicineName} (${l.batches.map((b) => b.batchNumber).join(", ")})`,
        )
        .join("; ")} against ${dispensing.prescriptionNumber}`,
    });

    // The acknowledgement of a prescriber's allergy override gets its own entry,
    // like the override itself — the pair is what a safety review looks for.
    for (const o of dispensing.allergyAcknowledgement.overridesShown) {
      auditService.record(req, {
        action: AUDIT.PHARMACY_ALLERGY_ACKNOWLEDGED,
        entityType: "Dispensing",
        entityId: dispensing._id,
        patientId: dispensing.patientId,
        description: `Dispensed ${o.medicineName} after reading the prescriber's override for ${o.substance}`,
        reason: o.overrideReason,
      });
    }

    const full = await prescriptionService.getById(
      prescription._id,
      req.user.hospitalId,
    );
    sendSuccess(res, {
      statusCode: 201,
      data: {
        dispensing: toDispensingDto(dispensing),
        prescription: toPrescriptionDto(full),
      },
    });
  }),

  dispensings: asyncHandler(async (req, res) => {
    const list = await pharmacyService.dispensingsFor(
      req.user.hospitalId,
      req.validated.params.id,
    );
    sendSuccess(res, { data: list.map(toDispensingDto) });
  }),
};

export { pharmacyController };
