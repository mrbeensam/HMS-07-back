import mongoose from "mongoose";
import {
  WardModel,
  RoomModel,
  BedModel,
  UNAVAILABLE_BED_STATUSES,
} from "./ward.model.js";
import { DepartmentModel } from "../department/department.model.js";
import { AppError } from "../../utils/AppError.js";
import {
  runPagedQuery,
  escapeRegex,
  requireHospital,
} from "../common/shared-crud/resourceRepositoryHelpers.js";

/**
 * Manual bed status changes an administrator may make. Occupancy is never manual (IP-03);
 * only admission, transfer and discharge occupy or free a bed.
 */
const MANUAL_TRANSITIONS = Object.freeze({
  available: ["maintenance", "reserved"],
  maintenance: ["available"],
  reserved: ["available", "maintenance"],
  occupied: [],
});

/** Tenant-check a department id, since it is populated on ward reads. */
async function assertNoPatients(hospitalId, filter) {
  const occupied = await BedModel.exists({
    hospitalId,
    isDeleted: false,
    status: "occupied",
    ...filter,
  });
  if (occupied) {
    throw new AppError(
      "A patient is in this bed. Transfer or discharge them before taking it out of use.",
      409,
      { code: "BED_OCCUPIED" },
    );
  }
}

async function assertDepartment(hospitalId, departmentId) {
  if (
    departmentId &&
    !(await DepartmentModel.exists({
      _id: departmentId,
      hospitalId,
      isDeleted: false,
    }))
  ) {
    throw new AppError("Department not found", 404);
  }
}

class WardService {
  // ---- Wards --------------------------------------------------------------
  async createWard(hospitalId, data) {
    requireHospital(hospitalId, "wardService.createWard");
    await assertDepartment(hospitalId, data.departmentId);
    const clash = await WardModel.findOne({
      hospitalId,
      isDeleted: false,
      code: new RegExp(`^${escapeRegex(data.code)}$`, "i"),
    });
    if (clash) {
      throw new AppError("A ward with that code already exists", 409, {
        code: "WARD_EXISTS",
      });
    }
    return await WardModel.create({ ...data, hospitalId });
  }

  async listWards({ hospitalId, page, limit, search, type, isActive }) {
    requireHospital(hospitalId, "wardService.listWards");
    const query = { hospitalId, isDeleted: false };
    if (type) query.type = type;
    if (typeof isActive === "boolean") query.isActive = isActive;
    if (search) {
      const rx = new RegExp(escapeRegex(search), "i");
      query.$or = [{ name: rx }, { code: rx }];
    }
    return await runPagedQuery({
      model: WardModel,
      query,
      page,
      limit,
      sortBy: "name",
      sortDir: "asc",
      populate: { path: "departmentId", select: "name code" },
    });
  }

  async updateWard(id, hospitalId, patch) {
    requireHospital(hospitalId, "wardService.updateWard");
    await assertDepartment(hospitalId, patch.departmentId);
    const updated = await WardModel.findOneAndUpdate(
      { _id: id, hospitalId, isDeleted: false },
      patch,
      { new: true, runValidators: true },
    );
    if (!updated) throw new AppError("Ward not found", 404);
    return updated;
  }

  // ---- Rooms --------------------------------------------------------------
  async updateRoom(id, hospitalId, patch) {
    requireHospital(hospitalId, "wardService.updateRoom");
    if (patch.isActive === false) await assertNoPatients(hospitalId, { roomId: id });
    const updated = await RoomModel.findOneAndUpdate(
      { _id: id, hospitalId, isDeleted: false },
      patch,
      { new: true, runValidators: true },
    );
    if (!updated) throw new AppError("Room not found", 404);
    return updated;
  }

  /** Charges and equipment can change; an occupied bed cannot be taken off the list. */
  async updateBed(id, hospitalId, patch) {
    requireHospital(hospitalId, "wardService.updateBed");
    if (patch.isActive === false) await assertNoPatients(hospitalId, { _id: id });
    const updated = await BedModel.findOneAndUpdate(
      { _id: id, hospitalId, isDeleted: false },
      patch,
      { new: true, runValidators: true },
    );
    if (!updated) throw new AppError("Bed not found", 404);
    return updated;
  }

  async createRoom(hospitalId, data) {
    requireHospital(hospitalId, "wardService.createRoom");
    const ward = await WardModel.findOne({
      _id: data.wardId,
      hospitalId,
      isDeleted: false,
    });
    if (!ward) throw new AppError("Ward not found", 404);

    const clash = await RoomModel.findOne({
      hospitalId,
      wardId: data.wardId,
      number: data.number,
      isDeleted: false,
    });
    if (clash) {
      throw new AppError("That room number already exists in this ward", 409, {
        code: "ROOM_EXISTS",
      });
    }

    return await RoomModel.create({ ...data, hospitalId });
  }

  async listRooms({ hospitalId, wardId, page, limit }) {
    requireHospital(hospitalId, "wardService.listRooms");
    const query = { hospitalId, isDeleted: false };
    if (wardId) query.wardId = wardId;
    return await runPagedQuery({
      model: RoomModel,
      query,
      page,
      limit,
      sortBy: "number",
      sortDir: "asc",
      populate: { path: "wardId", select: "name code type" },
    });
  }

  // ---- Beds ---------------------------------------------------------------
  async createBed(hospitalId, data) {
    requireHospital(hospitalId, "wardService.createBed");

    const room = await RoomModel.findOne({
      _id: data.roomId,
      hospitalId,
      isDeleted: false,
    });
    if (!room) throw new AppError("Room not found", 404);

    const clash = await BedModel.findOne({
      hospitalId,
      roomId: data.roomId,
      number: data.number,
      isDeleted: false,
    });
    if (clash) {
      throw new AppError("That bed number already exists in this room", 409, {
        code: "BED_EXISTS",
      });
    }

    return await BedModel.create({
      ...data,
      hospitalId,
      // Derived from the room, never supplied.
      wardId: room.wardId,
      status: "available",
    });
  }

  /** Create a numbered run of beds. Existing numbers are skipped, not errors. */
  async createBedsBulk(hospitalId, { roomId, prefix = "", from, to, ...rest }) {
    requireHospital(hospitalId, "wardService.createBedsBulk");

    const room = await RoomModel.findOne({
      _id: roomId,
      hospitalId,
      isDeleted: false,
    });
    if (!room) throw new AppError("Room not found", 404);

    const existing = new Set(
      (
        await BedModel.find({ hospitalId, roomId, isDeleted: false }).select(
          "number",
        )
      ).map((b) => b.number),
    );

    const docs = [];
    for (let n = from; n <= to; n += 1) {
      const number = `${prefix}${n}`;
      if (existing.has(number)) continue;
      docs.push({
        ...rest,
        hospitalId,
        wardId: room.wardId,
        roomId,
        number,
        status: "available",
      });
    }

    if (docs.length === 0) {
      return {
        created: 0,
        skipped: to - from + 1,
        message: "Those beds already exist",
      };
    }

    const created = await BedModel.insertMany(docs);
    return {
      created: created.length,
      skipped: to - from + 1 - created.length,
      message: `${created.length} bed${created.length === 1 ? "" : "s"} added`,
    };
  }

  async listBeds({ hospitalId, wardId, roomId, status, page, limit }) {
    requireHospital(hospitalId, "wardService.listBeds");
    const query = { hospitalId, isDeleted: false };
    if (wardId) query.wardId = wardId;
    if (roomId) query.roomId = roomId;
    if (status) query.status = status;
    return await runPagedQuery({
      model: BedModel,
      query,
      page,
      limit: limit || 200,
      sortBy: "number",
      sortDir: "asc",
      populate: [
        { path: "wardId", select: "name code type" },
        { path: "roomId", select: "number type" },
      ],
    });
  }

  /** IP-02 ward board: bed counts by status per ward, in one aggregation. */
  async boardByWard(hospitalId) {
    requireHospital(hospitalId, "wardService.boardByWard");

    const rows = await BedModel.aggregate([
      {
        $match: {
          hospitalId: new mongoose.Types.ObjectId(String(hospitalId)),
          isDeleted: false,
          isActive: true,
        },
      },
      {
        $group: {
          _id: { wardId: "$wardId", status: "$status" },
          count: { $sum: 1 },
        },
      },
    ]);

    const wards = await WardModel.find({
      hospitalId,
      isDeleted: false,
      isActive: true,
    })
      .select("name code type")
      .sort({ name: 1 });

    const byWard = new Map();
    for (const w of wards) {
      byWard.set(String(w._id), {
        wardId: String(w._id),
        name: w.name,
        code: w.code,
        type: w.type,
        available: 0,
        occupied: 0,
        reserved: 0,
        maintenance: 0,
        total: 0,
      });
    }
    for (const r of rows) {
      const entry = byWard.get(String(r._id.wardId));
      if (!entry) continue;
      entry[r._id.status] = r.count;
      entry.total += r.count;
    }

    const wardList = [...byWard.values()];
    const totals = wardList.reduce(
      (acc, w) => ({
        available: acc.available + w.available,
        occupied: acc.occupied + w.occupied,
        reserved: acc.reserved + w.reserved,
        maintenance: acc.maintenance + w.maintenance,
        total: acc.total + w.total,
      }),
      { available: 0, occupied: 0, reserved: 0, maintenance: 0, total: 0 },
    );

    return { wards: wardList, totals };
  }

  /** Manual status change (out of service and back). Occupied beds are refused. */
  async setBedStatus(id, hospitalId, { status, maintenanceNote }) {
    requireHospital(hospitalId, "wardService.setBedStatus");

    const bed = await BedModel.findOne({
      _id: id,
      hospitalId,
      isDeleted: false,
    });
    if (!bed) throw new AppError("Bed not found", 404);

    if (bed.status === status) return bed;

    const allowed = MANUAL_TRANSITIONS[bed.status] || [];
    if (!allowed.includes(status)) {
      const why =
        bed.status === "occupied"
          ? "This bed has a patient in it. Discharge or transfer them instead."
          : `A bed cannot go from ${bed.status} to ${status}.`;
      throw new AppError(why, 409, {
        code: "BED_TRANSITION_NOT_ALLOWED",
        details: { from: bed.status, to: status, allowed },
      });
    }

    bed.status = status;
    // Out of service says why; reserved says what it is held for. Available clears both.
    bed.maintenanceNote = status === "available" ? "" : maintenanceNote || "";
    await bed.save();
    return bed;
  }

  /** Beds for a new admission (IP-01). Unavailable beds are included with a reason. */
  async selectableBeds({ hospitalId, wardId, gender }) {
    requireHospital(hospitalId, "wardService.selectableBeds");

    const query = { hospitalId, isDeleted: false, isActive: true };
    if (wardId) query.wardId = wardId;

    const beds = await BedModel.find(query)
      .populate("wardId", "name code type gender")
      .populate("roomId", "number type")
      .sort({ number: 1 });

    return beds.map((b) => {
      const ward = b.wardId;
      const genderClash =
        gender &&
        ward?.gender &&
        ward.gender !== "mixed" &&
        ward.gender !== gender;

      let reason = null;
      if (UNAVAILABLE_BED_STATUSES.includes(b.status)) {
        reason =
          b.status === "occupied"
            ? "Occupied"
            : b.status === "reserved"
              ? "Reserved"
              : b.maintenanceNote || "Under maintenance";
      } else if (genderClash) {
        reason = `${ward.gender === "male" ? "Male" : "Female"} ward`;
      }

      return { bed: b, selectable: reason === null, reason };
    });
  }
}

export const wardService = new WardService();
export { MANUAL_TRANSITIONS };
