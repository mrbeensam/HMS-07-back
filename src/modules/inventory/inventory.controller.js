import { inventoryService, allowedLocations } from "./inventory.service.js";
import {
  toItemDto,
  toBatchDto,
  toMovementDto,
  toSupplierDto,
} from "./inventory.dto.js";
import { auditService, AUDIT } from "../audit/audit.service.js";
import { PERMISSIONS, userHasPermission } from "../../config/roles.js";
import { sendSuccess } from "../../utils/response.js";
import { asyncHandler } from "../../utils/asyncHandler.js";

/** Sections 6.5 and 6.7: pricing belongs to administration. */
const canPrice = (user) => userHasPermission(user, PERMISSIONS.HOSPITAL_CONFIG);

const inventoryController = {
  // ---- Items ----------------------------------------------------------------
  listItems: asyncHandler(async (req, res) => {
    const { search, category, location, lowOnly } = req.validated.query;
    const { rows, today } = await inventoryService.listItems({
      hospitalId: req.user.hospitalId,
      search,
      category,
      location,
      lowOnly: lowOnly === "true",
    });
    sendSuccess(res, {
      data: rows.map((r) => toItemDto(r.item, { stock: r.stock, low: r.low })),
      meta: { total: rows.length, today },
    });
  }),

  getItem: asyncHandler(async (req, res) => {
    const { item, batches, movements, today } = await inventoryService.getItem(
      req.user.hospitalId,
      req.validated.params.id,
    );
    sendSuccess(res, {
      data: {
        item: toItemDto(item),
        batches: batches.map((b) => toBatchDto(b, today)),
        movements: movements.map(toMovementDto),
        today,
      },
    });
  }),

  createItem: asyncHandler(async (req, res) => {
    const item = await inventoryService.createItem(
      req.user.hospitalId,
      req.validated.body,
      {
        canPrice: canPrice(req.user),
      },
    );
    auditService.record(req, {
      action: AUDIT.INVENTORY_ITEM_CREATE,
      entityType: "InventoryItem",
      entityId: item._id,
      description: `Added stock item ${item.code} ${item.name}`,
    });
    sendSuccess(res, { statusCode: 201, data: toItemDto(item) });
  }),

  updateItem: asyncHandler(async (req, res) => {
    const before = await inventoryService.getItem(
      req.user.hospitalId,
      req.validated.params.id,
    );
    const item = await inventoryService.updateItem(
      req.user.hospitalId,
      req.validated.params.id,
      req.validated.body,
      { canPrice: canPrice(req.user) },
    );

    const priceChanged =
      "unitPrice" in req.validated.body &&
      before.item.unitPrice !== item.unitPrice;
    auditService.record(req, {
      action: priceChanged
        ? AUDIT.INVENTORY_PRICE_CHANGE
        : AUDIT.INVENTORY_ITEM_UPDATE,
      entityType: "InventoryItem",
      entityId: item._id,
      description: priceChanged
        ? `Price of ${item.name} changed from ${before.item.unitPrice ?? "unpriced"} to ${item.unitPrice ?? "unpriced"}`
        : `Updated ${item.code} (${Object.keys(req.validated.body).join(", ")})`,
    });
    sendSuccess(res, { data: toItemDto(item) });
  }),

  // ---- Suppliers ------------------------------------------------------------
  listSuppliers: asyncHandler(async (req, res) => {
    const suppliers = await inventoryService.listSuppliers(
      req.user.hospitalId,
      req.validated.query,
    );
    sendSuccess(res, { data: suppliers.map(toSupplierDto) });
  }),

  createSupplier: asyncHandler(async (req, res) => {
    const supplier = await inventoryService.createSupplier(
      req.user.hospitalId,
      req.validated.body,
    );
    auditService.record(req, {
      action: AUDIT.INVENTORY_SUPPLIER_CREATE,
      entityType: "Supplier",
      entityId: supplier._id,
      description: `Added supplier ${supplier.name}`,
    });
    sendSuccess(res, { statusCode: 201, data: toSupplierDto(supplier) });
  }),

  // ---- Movements ------------------------------------------------------------
  receive: asyncHandler(async (req, res) => {
    const result = await inventoryService.receive(
      req.user,
      req.validated.body,
      allowedLocations(req.user),
    );
    const { invoiceNumber, location } = req.validated.body;
    auditService.record(req, {
      action: AUDIT.INVENTORY_RECEIPT,
      entityType: "StockMovement",
      entityId: result.movements[0]?._id,
      description: `${result.reference}: received ${result.movements.length} line(s) into ${location} against invoice ${invoiceNumber}`,
    });
    sendSuccess(res, {
      statusCode: 201,
      data: {
        reference: result.reference,
        movements: result.movements.map(toMovementDto),
        warnings: result.warnings,
      },
    });
  }),

  issue: asyncHandler(async (req, res) => {
    const result = await inventoryService.issue(
      req.user,
      req.validated.body,
      allowedLocations(req.user),
    );
    const toPharmacy = req.validated.body.destination.type === "pharmacy";
    auditService.record(req, {
      action: toPharmacy ? AUDIT.INVENTORY_TRANSFER : AUDIT.INVENTORY_ISSUE,
      entityType: "StockMovement",
      entityId: result.movements[0]?._id,
      description: `${result.reference}: ${toPharmacy ? "transferred to the pharmacy" : `issued to ${result.movements[0]?.departmentName}`}, received by ${req.validated.body.receivedByName}`,
    });
    sendSuccess(res, {
      statusCode: 201,
      data: {
        reference: result.reference,
        movements: result.movements.map(toMovementDto),
      },
    });
  }),

  dispose: asyncHandler(async (req, res) => {
    const result = await inventoryService.dispose(
      req.user,
      req.validated.body,
      allowedLocations(req.user),
    );
    auditService.record(req, {
      action: AUDIT.INVENTORY_DISPOSAL,
      entityType: "StockMovement",
      entityId: result.movement._id,
      description: `${result.reference}: removed ${-result.movement.quantityChange} ${result.movement.itemName} (batch ${result.movement.batchNumber})`,
      reason: result.movement.reason,
    });
    sendSuccess(res, {
      statusCode: 201,
      data: {
        reference: result.reference,
        movement: toMovementDto(result.movement),
      },
    });
  }),

  // ---- IN-03 / IN-04 --------------------------------------------------------
  lowStock: asyncHandler(async (req, res) => {
    const { low, expiring, expired, today } = await inventoryService.lowStock(
      req.user.hospitalId,
    );
    sendSuccess(res, {
      data: {
        today,
        low: low.map((r) => toItemDto(r.item, { stock: r.stock, low: true })),
        expiring: expiring.map((b) => toBatchDto(b, today)),
        expired: expired.map((b) => toBatchDto(b, today)),
      },
    });
  }),

  movements: asyncHandler(async (req, res) => {
    const result = await inventoryService.movements({
      hospitalId: req.user.hospitalId,
      ...req.validated.query,
    });
    sendSuccess(res, {
      data: result.items.map(toMovementDto),
      meta: {
        total: result.total,
        totalCapped: result.totalCapped,
        page: result.page,
        totalPages: result.totalPages,
      },
    });
  }),
};

export { inventoryController };
