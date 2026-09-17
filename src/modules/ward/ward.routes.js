import express from "express";
import { authenticate } from "../../middlewares/auth.js";
import { requirePermission } from "../../middlewares/role.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.js";
import { PERMISSIONS } from "../../config/roles.js";
import { wardController } from "./ward.controller.js";
import {
  createWardSchema,
  updateWardSchema,
  updateRoomSchema,
  updateBedSchema,
  listWardsSchema,
  createRoomSchema,
  listRoomsSchema,
  createBedSchema,
  createBedsBulkSchema,
  listBedsSchema,
  setBedStatusSchema,
  selectableBedsSchema,
} from "./ward.validation.js";

const router = express.Router();

router.use(authenticate);

// Seeing the ward board is nursing and medical work; building the ward is
// configuration. Two different grants.
const VIEW = requirePermission(
  PERMISSIONS.BEDS_VIEW,
  PERMISSIONS.HOSPITAL_CONFIG,
);
const CONFIG = requirePermission(
  PERMISSIONS.HOSPITAL_CONFIG,
  PERMISSIONS.BEDS_MANAGE,
);

// ---- Wards ------------------------------------------------------------------
router.get(
  "/wards",
  VIEW,
  validateRequest(listWardsSchema),
  wardController.listWards,
);
router.post(
  "/wards",
  CONFIG,
  validateRequest(createWardSchema),
  wardController.createWard,
);
router.patch(
  "/wards/:id",
  CONFIG,
  validateRequest(updateWardSchema),
  wardController.updateWard,
);

// ---- Rooms ------------------------------------------------------------------
router.get(
  "/rooms",
  VIEW,
  validateRequest(listRoomsSchema),
  wardController.listRooms,
);
router.post(
  "/rooms",
  CONFIG,
  validateRequest(createRoomSchema),
  wardController.createRoom,
);

// ---- Beds -------------------------------------------------------------------
// Literal segments first — `/board` and `/selectable` must not be captured as
// a bed id by the `/:id` forms below.
router.get("/board", VIEW, wardController.board);
router.get(
  "/selectable",
  VIEW,
  validateRequest(selectableBedsSchema),
  wardController.selectable,
);

router.get("/", VIEW, validateRequest(listBedsSchema), wardController.listBeds);
router.post(
  "/",
  CONFIG,
  validateRequest(createBedSchema),
  wardController.createBed,
);
router.post(
  "/bulk",
  CONFIG,
  validateRequest(createBedsBulkSchema),
  wardController.createBedsBulk,
);

router.patch(
  "/rooms/:id",
  CONFIG,
  validateRequest(updateRoomSchema),
  wardController.updateRoom,
);
router.patch(
  "/:id",
  CONFIG,
  validateRequest(updateBedSchema),
  wardController.updateBed,
);
router.patch(
  "/:id/status",
  CONFIG,
  validateRequest(setBedStatusSchema),
  wardController.setBedStatus,
);

export default router;
