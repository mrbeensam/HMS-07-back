import { prescriptionService } from "./prescription.service.js";
import { MedicineModel } from "../medicine/medicine.model.js";
import {
  toPrescriptionDto,
  toPrescriptionListDto,
  toMedicineListDto,
  toMedicineDto,
  toSafetyDto,
} from "./prescription.dto.js";
import { auditService } from "../audit/audit.service.js";
import { sendSuccess } from "../../utils/response.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import {
  runPagedQuery,
  escapeRegex,
} from "../common/shared-crud/resourceRepositoryHelpers.js";

const prescriptionController = {
  /**
   * The interception, run as each line is added.
   *
   * Writes nothing. The prescribing screen calls this while the doctor is still
   * choosing, which is the entire point of moving the allergy check here from
   * the dispensing screen.
   */
  check: asyncHandler(async (req, res) => {
    const result = await prescriptionService.check(req.user, req.validated.body);
    sendSuccess(res, { data: toSafetyDto(result) });
  }),

  create: asyncHandler(async (req, res) => {
    const { prescription, safety } = await prescriptionService.create(
      req.user,
      req.validated.body,
    );

    auditService.record(req, {
      action: "prescription.create",
      entityType: "Prescription",
      entityId: prescription._id,
      patientId: prescription.patientId,
      description: `Prescribed ${prescription.lines.length} medicine${prescription.lines.length === 1 ? "" : "s"} as ${prescription.prescriptionNumber}`,
      metadata: {
        medicines: prescription.lines.map((l) => l.medicineName),
        highestAlertTier: safety.highestTier,
      },
    });

    // An override of a critical allergy alert gets its OWN audit entry, at its
    // own action, so it can be found without reading every prescription. These
    // are the entries a safety review actually looks for.
    for (const line of prescription.lines) {
      if (!line.overrideReason) continue;
      auditService.record(req, {
        action: "prescription.allergy.override",
        entityType: "Prescription",
        entityId: prescription._id,
        patientId: prescription.patientId,
        outcome: "success",
        description: `Prescribed ${line.medicineName} despite a serious allergy alert`,
        reason: line.overrideReason,
        metadata: {
          medicine: line.medicineName,
          alerts: (line.safetyAlerts || []).map((a) => a.title),
        },
      });
    }

    const full = await prescriptionService.getById(prescription._id, req.user.hospitalId);
    sendSuccess(res, {
      statusCode: 201,
      data: { prescription: toPrescriptionDto(full), safety: toSafetyDto(safety) },
    });
  }),

  getById: asyncHandler(async (req, res) => {
    const prescription = await prescriptionService.getById(
      req.validated.params.id,
      req.user.hospitalId,
    );
    sendSuccess(res, { data: toPrescriptionDto(prescription) });
  }),

  list: asyncHandler(async (req, res) => {
    const result = await prescriptionService.list({
      hospitalId: req.user.hospitalId,
      ...req.validated.query,
    });
    sendSuccess(res, {
      data: toPrescriptionListDto(result.items),
      meta: { total: result.total, pages: result.totalPages, page: result.page },
    });
  }),

  cancel: asyncHandler(async (req, res) => {
    const prescription = await prescriptionService.cancel(
      req.user,
      req.validated.params.id,
      req.validated.body.reason,
    );
    auditService.record(req, {
      action: "prescription.cancel",
      entityType: "Prescription",
      entityId: prescription._id,
      patientId: prescription.patientId,
      description: `Cancelled ${prescription.prescriptionNumber}`,
      reason: prescription.cancelReason,
    });
    sendSuccess(res, { data: toPrescriptionDto(prescription) });
  }),

  // ---- Formulary ----------------------------------------------------------

  listMedicines: asyncHandler(async (req, res) => {
    const { page, limit, search, schedule } = req.validated.query;
    const query = { hospitalId: req.user.hospitalId, isDeleted: false, isActive: true };
    if (schedule) query.schedule = schedule;
    if (search) {
      const rx = new RegExp(escapeRegex(search), "i");
      // Brand, salt or ingredient — a doctor searches by whichever they think in.
      query.$or = [{ name: rx }, { genericName: rx }, { ingredients: rx }];
    }

    const result = await runPagedQuery({
      model: MedicineModel,
      query,
      page,
      limit,
      sortBy: "name",
      sortDir: "asc",
      lean: true,
    });

    sendSuccess(res, {
      data: toMedicineListDto(result.items),
      meta: { total: result.total, pages: result.totalPages, page: result.page },
    });
  }),

  createMedicine: asyncHandler(async (req, res) => {
    const medicine = await MedicineModel.create({
      ...req.validated.body,
      hospitalId: req.user.hospitalId,
    });
    auditService.record(req, {
      action: "medicine.create",
      entityType: "Medicine",
      entityId: medicine._id,
      description: `Added ${medicine.name} to the formulary`,
    });
    sendSuccess(res, { statusCode: 201, data: toMedicineDto(medicine) });
  }),
};

export { prescriptionController };
