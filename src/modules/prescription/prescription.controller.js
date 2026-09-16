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
import { AppError } from "../../utils/AppError.js";
import { PERMISSIONS } from "../../config/roles.js";
import { sendSuccess } from "../../utils/response.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import {
  runPagedQuery,
  escapeRegex,
} from "../common/shared-crud/resourceRepositoryHelpers.js";

const prescriptionController = {
  /** Read-only safety check, called as each line is added so allergies are caught while prescribing. */
  check: asyncHandler(async (req, res) => {
    const result = await prescriptionService.check(
      req.user,
      req.validated.body,
    );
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

    // Each allergy override gets its own audit action so safety reviews can find it directly.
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

    const full = await prescriptionService.getById(
      prescription._id,
      req.user.hospitalId,
    );
    sendSuccess(res, {
      statusCode: 201,
      data: {
        prescription: toPrescriptionDto(full),
        safety: toSafetyDto(safety),
      },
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
      meta: {
        total: result.total,
        pages: result.totalPages,
        page: result.page,
      },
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
    const { page, limit, search, schedule, includeInactive } =
      req.validated.query;
    const query = {
      hospitalId: req.user.hospitalId,
      isDeleted: false,
    };
    if (!(includeInactive === "true" && managesFormulary(req.user)))
      query.isActive = true;
    if (schedule) query.schedule = schedule;
    if (search) {
      const rx = new RegExp(escapeRegex(search), "i");
      // Match brand, generic name or ingredient.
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
      meta: {
        total: result.total,
        pages: result.totalPages,
        page: result.page,
      },
    });
  }),

  createMedicine: asyncHandler(async (req, res) => {
    const medicine = await MedicineModel.create({
      ...req.validated.body,
      hospitalId: req.user.hospitalId,
    }).catch(duplicateMedicine);
    auditService.record(req, {
      action: "medicine.create",
      entityType: "Medicine",
      entityId: medicine._id,
      description: `Added ${medicine.name} to the formulary`,
    });
    sendSuccess(res, { statusCode: 201, data: toMedicineDto(medicine) });
  }),

  /** Edit or retire a formulary entry. Retiring hides it from prescribing; past prescriptions keep it. */
  updateMedicine: asyncHandler(async (req, res) => {
    const { id } = req.validated.params;
    const patch = req.validated.body;
    const medicine = await MedicineModel.findOneAndUpdate(
      { _id: id, hospitalId: req.user.hospitalId, isDeleted: false },
      patch,
      { new: true, runValidators: true },
    ).catch(duplicateMedicine);
    if (!medicine) throw new AppError("Medicine not found", 404);

    const retired = patch.isActive === false;
    const restored = patch.isActive === true;
    auditService.record(req, {
      action: retired
        ? "medicine.deactivate"
        : restored
          ? "medicine.activate"
          : "medicine.update",
      entityType: "Medicine",
      entityId: medicine._id,
      description: retired
        ? `Removed ${medicine.name} from prescribing`
        : restored
          ? `Returned ${medicine.name} to prescribing`
          : `Updated ${medicine.name} in the formulary (${Object.keys(patch).join(", ")})`,
    });
    sendSuccess(res, { data: toMedicineDto(medicine) });
  }),
};

function managesFormulary(user) {
  return [PERMISSIONS.PHARMACY_STOCK_VIEW, PERMISSIONS.HOSPITAL_CONFIG].some(
    (p) => user.permissions?.includes(p),
  );
}

/** The formulary is unique on name + strength + form within a hospital. */
function duplicateMedicine(err) {
  if (err?.code === 11000) {
    throw new AppError(
      "This medicine is already in the formulary with that strength and form",
      409,
      { code: "MEDICINE_EXISTS" },
    );
  }
  throw err;
}

export { prescriptionController };
