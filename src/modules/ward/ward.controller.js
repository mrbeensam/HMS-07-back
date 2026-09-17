import { wardService } from "./ward.service.js";
import {
  toWardDto,
  toWardListDto,
  toRoomDto,
  toRoomListDto,
  toBedDto,
  toBedListDto,
  toSelectableBedListDto,
} from "./ward.dto.js";
import { auditService, AUDIT } from "../audit/audit.service.js";
import { sendSuccess } from "../../utils/response.js";
import { asyncHandler } from "../../utils/asyncHandler.js";

const paged = (result) => ({
  total: result.total,
  pages: result.totalPages,
  page: result.page,
});

const wardController = {
  // ---- Wards --------------------------------------------------------------
  listWards: asyncHandler(async (req, res) => {
    const result = await wardService.listWards({
      hospitalId: req.user.hospitalId,
      ...req.validated.query,
    });
    sendSuccess(res, {
      data: toWardListDto(result.items),
      meta: paged(result),
    });
  }),

  createWard: asyncHandler(async (req, res) => {
    const ward = await wardService.createWard(
      req.user.hospitalId,
      req.validated.body,
    );
    auditService.record(req, {
      action: AUDIT.WARD_CREATE,
      entityType: "Ward",
      entityId: ward._id,
      description: `Created ward "${ward.name}" (${ward.code})`,
    });
    sendSuccess(res, { statusCode: 201, data: toWardDto(ward) });
  }),

  updateWard: asyncHandler(async (req, res) => {
    const ward = await wardService.updateWard(
      req.validated.params.id,
      req.user.hospitalId,
      req.validated.body,
    );
    auditService.record(req, {
      action: AUDIT.WARD_UPDATE,
      entityType: "Ward",
      entityId: ward._id,
      description: `Updated ward "${ward.name}"`,
    });
    sendSuccess(res, { data: toWardDto(ward) });
  }),

  // ---- Rooms --------------------------------------------------------------
  updateRoom: asyncHandler(async (req, res) => {
    const room = await wardService.updateRoom(
      req.validated.params.id,
      req.user.hospitalId,
      req.validated.body,
    );
    auditService.record(req, {
      action: AUDIT.ROOM_UPDATE,
      entityType: "Room",
      entityId: room._id,
      description: `Updated room ${room.number} (${Object.keys(req.validated.body).join(", ")})`,
    });
    sendSuccess(res, { data: toRoomDto(room) });
  }),

  updateBed: asyncHandler(async (req, res) => {
    const bed = await wardService.updateBed(
      req.validated.params.id,
      req.user.hospitalId,
      req.validated.body,
    );
    auditService.record(req, {
      action: AUDIT.BED_UPDATE,
      entityType: "Bed",
      entityId: bed._id,
      description: `Updated bed ${bed.number} (${Object.keys(req.validated.body).join(", ")})`,
    });
    sendSuccess(res, { data: toBedDto(bed) });
  }),

  listRooms: asyncHandler(async (req, res) => {
    const result = await wardService.listRooms({
      hospitalId: req.user.hospitalId,
      ...req.validated.query,
    });
    sendSuccess(res, {
      data: toRoomListDto(result.items),
      meta: paged(result),
    });
  }),

  createRoom: asyncHandler(async (req, res) => {
    const room = await wardService.createRoom(
      req.user.hospitalId,
      req.validated.body,
    );
    auditService.record(req, {
      action: AUDIT.ROOM_CREATE,
      entityType: "Room",
      entityId: room._id,
      description: `Created room ${room.number}`,
    });
    sendSuccess(res, { statusCode: 201, data: toRoomDto(room) });
  }),

  // ---- Beds ---------------------------------------------------------------
  listBeds: asyncHandler(async (req, res) => {
    const result = await wardService.listBeds({
      hospitalId: req.user.hospitalId,
      ...req.validated.query,
    });
    sendSuccess(res, { data: toBedListDto(result.items), meta: paged(result) });
  }),

  board: asyncHandler(async (req, res) => {
    const board = await wardService.boardByWard(req.user.hospitalId);
    sendSuccess(res, { data: board });
  }),

  selectable: asyncHandler(async (req, res) => {
    const beds = await wardService.selectableBeds({
      hospitalId: req.user.hospitalId,
      ...req.validated.query,
    });
    sendSuccess(res, { data: toSelectableBedListDto(beds) });
  }),

  createBed: asyncHandler(async (req, res) => {
    const bed = await wardService.createBed(
      req.user.hospitalId,
      req.validated.body,
    );
    auditService.record(req, {
      action: AUDIT.BED_CREATE,
      entityType: "Bed",
      entityId: bed._id,
      description: `Created bed ${bed.number}`,
    });
    sendSuccess(res, { statusCode: 201, data: toBedDto(bed) });
  }),

  createBedsBulk: asyncHandler(async (req, res) => {
    const result = await wardService.createBedsBulk(
      req.user.hospitalId,
      req.validated.body,
    );
    auditService.record(req, {
      action: AUDIT.BED_CREATE,
      entityType: "Bed",
      description: `Added ${result.created} beds in bulk`,
      metadata: { created: result.created, skipped: result.skipped },
    });
    sendSuccess(res, { statusCode: 201, data: result });
  }),

  setBedStatus: asyncHandler(async (req, res) => {
    const bed = await wardService.setBedStatus(
      req.validated.params.id,
      req.user.hospitalId,
      req.validated.body,
    );
    auditService.record(req, {
      action: AUDIT.BED_STATUS_CHANGE,
      entityType: "Bed",
      entityId: bed._id,
      description: `Bed ${bed.number} set to ${bed.status}`,
      metadata: { status: bed.status, note: bed.maintenanceNote || "" },
    });
    sendSuccess(res, { data: toBedDto(bed) });
  }),
};

export { wardController };
