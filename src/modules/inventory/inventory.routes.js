import express from "express";
import { authenticate } from "../../middlewares/auth.js";
import { requirePermission } from "../../middlewares/role.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.js";
import { PERMISSIONS as P } from "../../config/roles.js";
import { inventoryController as c } from "./inventory.controller.js";
import {
  listItemsSchema,
  itemIdParamSchema,
  createItemSchema,
  updateItemSchema,
  listSuppliersSchema,
  createSupplierSchema,
  receiveSchema,
  issueSchema,
  disposeSchema,
  movementsSchema,
} from "./inventory.validation.js";

const router = express.Router();
router.use(authenticate);

const VIEW = requirePermission(P.INVENTORY_VIEW, P.PHARMACY_STOCK_VIEW);

/**
 * Moving stock. Which LOCATION is decided in the service: store staff work
 * both, pharmacy staff only the pharmacy. Administration views stock and sets
 * prices, and moves none of it.
 */
const MOVE = requirePermission(P.INVENTORY_MANAGE, P.PHARMACY_DISPENSE);

const ITEM_WRITE = requirePermission(P.INVENTORY_MANAGE, P.HOSPITAL_CONFIG);
const SUPPLIER_READ = requirePermission(P.INVENTORY_VIEW, P.PHARMACY_STOCK_VIEW);
const SUPPLIER_WRITE = requirePermission(P.INVENTORY_MANAGE, P.HOSPITAL_CONFIG);

router.get("/items", VIEW, validateRequest(listItemsSchema), c.listItems);
router.post("/items", ITEM_WRITE, validateRequest(createItemSchema), c.createItem);
router.get("/items/:id", VIEW, validateRequest(itemIdParamSchema), c.getItem);
router.patch("/items/:id", ITEM_WRITE, validateRequest(updateItemSchema), c.updateItem);

router.get("/suppliers", SUPPLIER_READ, validateRequest(listSuppliersSchema), c.listSuppliers);
router.post("/suppliers", SUPPLIER_WRITE, validateRequest(createSupplierSchema), c.createSupplier);

router.post("/receipts", MOVE, validateRequest(receiveSchema), c.receive);
router.post("/issues", MOVE, validateRequest(issueSchema), c.issue);
router.post("/disposals", MOVE, validateRequest(disposeSchema), c.dispose);

router.get(
  "/low-stock",
  requirePermission(P.INVENTORY_VIEW, P.PHARMACY_STOCK_VIEW),
  c.lowStock,
);
router.get("/movements", VIEW, validateRequest(movementsSchema), c.movements);

export default router;
