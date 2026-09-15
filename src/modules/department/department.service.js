import { DepartmentModel } from "./department.model.js";
import { UserModel } from "../user/user.model.js";
import { WardModel } from "../ward/ward.model.js";
import { AppError } from "../../utils/AppError.js";
import {
  runPagedQuery,
  escapeRegex,
  requireHospital,
} from "../common/shared-crud/resourceRepositoryHelpers.js";

/**
 * The head is populated on every department read, so an id from another
 * hospital would put that hospital's staff member's name on this one's list.
 */
async function assertHeadInHospital(hospitalId, headId) {
  if (headId && !(await UserModel.exists({ _id: headId, hospitalId, isDeleted: false }))) {
    throw new AppError("Head of department not found", 404);
  }
}

class DepartmentService {
  async create(hospitalId, data) {
    requireHospital(hospitalId, "departmentService.create");
    await assertHeadInHospital(hospitalId, data.headOfDepartmentId);

    const clash = await DepartmentModel.findOne({
      hospitalId,
      isDeleted: false,
      $or: [
        { code: new RegExp(`^${escapeRegex(data.code)}$`, "i") },
        { name: new RegExp(`^${escapeRegex(data.name)}$`, "i") },
      ],
    });
    if (clash) {
      throw new AppError("A department with that name or code already exists", 409, {
        code: "DEPARTMENT_EXISTS",
      });
    }

    return await DepartmentModel.create({ ...data, hospitalId });
  }

  async list({ hospitalId, page, limit, search, isClinical, isActive }) {
    requireHospital(hospitalId, "departmentService.list");
    const query = { hospitalId, isDeleted: false };
    if (typeof isClinical === "boolean") query.isClinical = isClinical;
    if (typeof isActive === "boolean") query.isActive = isActive;
    if (search) {
      const rx = new RegExp(escapeRegex(search), "i");
      query.$or = [{ name: rx }, { code: rx }];
    }
    return await runPagedQuery({
      model: DepartmentModel,
      query,
      page,
      limit,
      sortBy: "name",
      sortDir: "asc",
      populate: { path: "headOfDepartmentId", select: "firstName lastName designation" },
    });
  }

  async getById(id, hospitalId) {
    requireHospital(hospitalId, "departmentService.getById");
    const dept = await DepartmentModel.findOne({
      _id: id,
      hospitalId,
      isDeleted: false,
    }).populate("headOfDepartmentId", "firstName lastName designation");
    if (!dept) throw new AppError("Department not found", 404);
    return dept;
  }

  async update(id, hospitalId, patch) {
    requireHospital(hospitalId, "departmentService.update");
    await assertHeadInHospital(hospitalId, patch.headOfDepartmentId);

    if (patch.code || patch.name) {
      const or = [];
      if (patch.code) or.push({ code: new RegExp(`^${escapeRegex(patch.code)}$`, "i") });
      if (patch.name) or.push({ name: new RegExp(`^${escapeRegex(patch.name)}$`, "i") });
      const clash = await DepartmentModel.findOne({
        hospitalId,
        isDeleted: false,
        _id: { $ne: id },
        $or: or,
      });
      if (clash) {
        throw new AppError("A department with that name or code already exists", 409, {
          code: "DEPARTMENT_EXISTS",
        });
      }
    }

    const updated = await DepartmentModel.findOneAndUpdate(
      { _id: id, hospitalId, isDeleted: false },
      patch,
      { new: true, runValidators: true },
    );
    if (!updated) throw new AppError("Department not found", 404);
    return updated;
  }

  /**
   * Deactivate, and refuse while anything still points at it.
   *
   * A department with staff or wards attached is load-bearing. Deactivating it
   * anyway would leave doctors unreachable in the appointment picker and wards
   * orphaned, and the person clicking the button would have no way to know that
   * happened — so they are told what is in the way instead.
   */
  async deactivate(id, hospitalId) {
    requireHospital(hospitalId, "departmentService.deactivate");

    const [staff, wards] = await Promise.all([
      UserModel.countDocuments({ hospitalId, departmentId: id, isDeleted: false, isActive: true }),
      WardModel.countDocuments({ hospitalId, departmentId: id, isDeleted: false, isActive: true }),
    ]);

    if (staff > 0 || wards > 0) {
      const parts = [];
      if (staff) parts.push(`${staff} active ${staff === 1 ? "person" : "people"}`);
      if (wards) parts.push(`${wards} ${wards === 1 ? "ward" : "wards"}`);
      throw new AppError(
        `This department still has ${parts.join(" and ")} attached. Move them first.`,
        409,
        { code: "DEPARTMENT_IN_USE", details: { staff, wards } },
      );
    }

    const dept = await DepartmentModel.findOneAndUpdate(
      { _id: id, hospitalId, isDeleted: false },
      { isActive: false },
      { new: true },
    );
    if (!dept) throw new AppError("Department not found", 404);
    return { message: "Department deactivated" };
  }

  async activate(id, hospitalId) {
    requireHospital(hospitalId, "departmentService.activate");
    const dept = await DepartmentModel.findOneAndUpdate(
      { _id: id, hospitalId, isDeleted: false },
      { isActive: true },
      { new: true },
    );
    if (!dept) throw new AppError("Department not found", 404);
    return dept;
  }
}

export const departmentService = new DepartmentService();
