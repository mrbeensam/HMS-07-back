import { UserModel } from "./user.model.js";
import {
  runPagedQuery,
  escapeRegex,
  requireHospital,
} from "../common/shared-crud/resourceRepositoryHelpers.js";

class UserRepository {
  /**
   * Unscoped by design: `authenticate` learns the hospital from this record.
   * No route handler should call it.
   */
  async findById(id) {
    return await UserModel.findById(id);
  }

  async findByIdScoped(id, hospitalId) {
    requireHospital(hospitalId, "userRepository.findByIdScoped");
    return await UserModel.findOne({ _id: id, hospitalId, isDeleted: false });
  }

  /** With the password hash, for the login path only. */
  async findByEmailWithSecret(email, hospitalId) {
    requireHospital(hospitalId, "userRepository.findByEmailWithSecret");
    return await UserModel.findOne({
      hospitalId,
      email: String(email).toLowerCase().trim(),
      isDeleted: false,
    }).select("+passwordHash +resetCodeHash");
  }

  /** Every hospital's match for an email; one person may hold accounts at two hospitals. */
  async findByEmailAcrossHospitals(email) {
    return await UserModel.find({
      email: String(email).toLowerCase().trim(),
      isDeleted: false,
    })
      .select("+passwordHash")
      .populate("hospitalId", "name code approvalStatus isActive");
  }

  async findByEmployeeId(employeeId, hospitalId) {
    requireHospital(hospitalId, "userRepository.findByEmployeeId");
    return await UserModel.findOne({
      hospitalId,
      employeeId: new RegExp(`^${escapeRegex(employeeId)}$`, "i"),
      isDeleted: false,
    });
  }

  async create(data) {
    return await UserModel.create(data);
  }

  async list({
    hospitalId,
    page,
    limit,
    search,
    role,
    departmentId,
    isActive,
  }) {
    requireHospital(hospitalId, "userRepository.list");
    const query = { hospitalId, isDeleted: false };
    if (role) query.role = role;
    if (departmentId) query.departmentId = departmentId;
    if (typeof isActive === "boolean") query.isActive = isActive;
    if (search) {
      const rx = new RegExp(escapeRegex(search), "i");
      query.$or = [
        { firstName: rx },
        { lastName: rx },
        { email: rx },
        { employeeId: rx },
      ];
    }
    return await runPagedQuery({
      model: UserModel,
      query,
      page,
      limit,
      sortBy: "firstName",
      sortDir: "asc",
      populate: { path: "departmentId", select: "name code" },
    });
  }

  async updateById(id, hospitalId, patch) {
    requireHospital(hospitalId, "userRepository.updateById");
    return await UserModel.findOneAndUpdate(
      { _id: id, hospitalId, isDeleted: false },
      patch,
      { new: true, runValidators: true },
    );
  }

  /** Deactivate only, so history survives; there is deliberately no hard delete. */
  async deactivate(id, hospitalId) {
    requireHospital(hospitalId, "userRepository.deactivate");
    return await UserModel.findOneAndUpdate(
      { _id: id, hospitalId, isDeleted: false },
      { isActive: false },
      { new: true },
    );
  }

  async activate(id, hospitalId) {
    requireHospital(hospitalId, "userRepository.activate");
    return await UserModel.findOneAndUpdate(
      { _id: id, hospitalId, isDeleted: false },
      { isActive: true, failedLoginAttempts: 0, lockedUntil: null },
      { new: true },
    );
  }

  async countByRole(hospitalId, role) {
    requireHospital(hospitalId, "userRepository.countByRole");
    return await UserModel.countDocuments({
      hospitalId,
      role,
      isDeleted: false,
      isActive: true,
    });
  }

  /** Doctors available to be picked in an appointment or admission. */
  async listDoctors(hospitalId, departmentId) {
    return await this.listClinicians(hospitalId, "doctor", departmentId);
  }

  async listClinicians(hospitalId, role, departmentId) {
    requireHospital(hospitalId, "userRepository.listClinicians");
    const query = {
      hospitalId,
      role,
      isActive: true,
      isDeleted: false,
    };
    if (departmentId) query.departmentId = departmentId;
    return await UserModel.find(query)
      .select(
        "firstName lastName designation specialization departmentId registrationNumber",
      )
      .sort({ firstName: 1 });
  }
}

export const userRepository = new UserRepository();
