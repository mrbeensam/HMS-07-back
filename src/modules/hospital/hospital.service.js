import { HospitalModel } from "./hospital.model.js";
import { AppError } from "../../utils/AppError.js";
import { requireHospital } from "../common/shared-crud/resourceRepositoryHelpers.js";

/** Fields a hospital administrator may change about their own hospital. */
const TENANT_EDITABLE = [
  "name",
  "registrationNumber",
  "address",
  "phone",
  "email",
  "website",
  "logoUrl",
  "hfrId",
  "gstin",
  "timezone",
  "currency",
  "sessionIdleMinutes",
];

class HospitalService {
  async get(hospitalId) {
    requireHospital(hospitalId, "hospitalService.get");
    const hospital = await HospitalModel.findOne({ _id: hospitalId, isDeleted: false });
    if (!hospital) throw new AppError("Hospital not found", 404);
    return hospital;
  }

  /**
   * Update own hospital.
   *
   * `code`, `approvalStatus`, `subscription` and `limits` are deliberately not
   * editable here — they belong to the platform, not to the tenant. A hospital
   * that could edit its own code would break every identifier already issued
   * under the old one; one that could edit its own approval status would not be
   * gated at all.
   */
  async update(hospitalId, patch) {
    requireHospital(hospitalId, "hospitalService.update");

    const safe = {};
    for (const field of TENANT_EDITABLE) {
      if (patch[field] !== undefined) safe[field] = patch[field];
    }
    if (Object.keys(safe).length === 0) {
      throw new AppError("Nothing to update", 400);
    }

    const hospital = await HospitalModel.findOneAndUpdate(
      { _id: hospitalId, isDeleted: false },
      safe,
      { new: true, runValidators: true },
    );
    if (!hospital) throw new AppError("Hospital not found", 404);
    return hospital;
  }
}

export const hospitalService = new HospitalService();
export { TENANT_EDITABLE };
