import mongoose from "mongoose";

import {
  SupplierModel,
  InventoryItemModel,
  StockBatchModel,
  StockMovementModel,
  LOCATIONS,
  LOCATION_LABELS,
} from "./inventory.model.js";
import {
  SHORT_DATED_DAYS,
  normaliseExpiry,
  isExpired,
  expiryStatus,
  checkAllocations,
  isLowStock,
} from "./stockRules.js";
import { MedicineModel } from "../medicine/medicine.model.js";
import { DepartmentModel } from "../department/department.model.js";
import { hospitalTimezone } from "../roster/roster.service.js";
import { nextFormattedId } from "../common/counter.model.js";
import { txSupported } from "../../config/db.js";
import { PERMISSIONS, userHasPermission } from "../../config/roles.js";
import { todayIn, addDays } from "../../utils/hospitalTime.js";
import { AppError } from "../../utils/AppError.js";
import {
  requireHospital,
  runPagedQuery,
  escapeRegex,
} from "../common/shared-crud/resourceRepositoryHelpers.js";

/**
 * Stock: what the hospital holds, where, and every movement of it.
 *
 * ---------------------------------------------------------------------------
 * The rule the whole module is shaped by
 * ---------------------------------------------------------------------------
 * Section 7: "Stock moves only through recorded events. Dispensing and issuing
 * deduct automatically; there is no manual adjustment field."
 *
 * So there is no endpoint that sets a quantity. Receipts add, issues and
 * dispensing subtract, disposal removes expired or damaged stock with a
 * reason — and every one of them writes a ledger entry in the same unit of
 * work as the quantity change. A count that disagrees with the ledger is a bug,
 * not a correction someone made.
 *
 * Quantities change by CONDITIONAL atomic updates: a deduction only matches a
 * batch that still holds enough and has not expired. Two pharmacists taking the
 * last ten tablets at once get one success and one clear refusal, never a
 * batch at minus ten.
 */

export const toObjectId = (id) => new mongoose.Types.ObjectId(String(id));

/**
 * Where this user may move stock.
 *
 * Store staff work both locations — they receive centrally and transfer to the
 * pharmacy. Pharmacy staff receive and dispose only within the pharmacy
 * (section 6.5: "record stock received"), and cannot touch the main store.
 */
export function allowedLocations(user) {
  if (userHasPermission(user, PERMISSIONS.INVENTORY_MANAGE)) return [...LOCATIONS];
  if (userHasPermission(user, PERMISSIONS.PHARMACY_DISPENSE)) return ["pharmacy"];
  return [];
}

/**
 * Run `work` as one unit.
 *
 * With transactions, everything commits or nothing does. Without them (a
 * standalone mongod), each stock change registers its own undo, and a failure
 * part-way runs them in reverse. Ledger entries are written LAST in every
 * operation, so the undo never has to remove one — the ledger never records a
 * movement that did not happen.
 */
export async function runAtomically(work) {
  if (txSupported()) {
    const session = await mongoose.startSession();
    try {
      let result;
      await session.withTransaction(async () => {
        result = await work(session, () => {});
      });
      return result;
    } finally {
      await session.endSession();
    }
  }

  const undo = [];
  try {
    return await work(null, (fn) => undo.push(fn));
  } catch (err) {
    for (const fn of undo.reverse()) {
      await fn().catch(() => {});
    }
    throw err;
  }
}

async function todayFor(hospitalId) {
  return todayIn(await hospitalTimezone(hospitalId));
}

class InventoryService {
  // =========================================================================
  // Suppliers
  // =========================================================================

  async listSuppliers(hospitalId, { search } = {}) {
    requireHospital(hospitalId, "inventoryService.listSuppliers");
    const query = { hospitalId, isDeleted: false, isActive: true };
    if (search) query.name = new RegExp(escapeRegex(search), "i");
    return await SupplierModel.find(query).sort({ name: 1 }).limit(200);
  }

  async createSupplier(hospitalId, data) {
    requireHospital(hospitalId, "inventoryService.createSupplier");
    try {
      return await SupplierModel.create({ ...data, hospitalId });
    } catch (err) {
      if (err?.code === 11000) {
        throw new AppError(`${data.name} is already a supplier`, 409, { code: "SUPPLIER_EXISTS" });
      }
      throw err;
    }
  }

  // =========================================================================
  // Items
  // =========================================================================

  async createItem(hospitalId, data, { canPrice = false } = {}) {
    requireHospital(hospitalId, "inventoryService.createItem");

    if (data.medicineId) {
      const medicine = await MedicineModel.findOne({ _id: data.medicineId, hospitalId, isDeleted: false });
      if (!medicine) throw new AppError("That medicine is not in the formulary", 404);
    }
    if (data.unitPrice !== undefined && data.unitPrice !== null && !canPrice) {
      throw new AppError("Prices are set by administration", 403, { code: "PRICE_NOT_ALLOWED" });
    }

    try {
      return await InventoryItemModel.create({
        ...data,
        category: data.medicineId ? "medicine" : data.category || "consumable",
        hospitalId,
      });
    } catch (err) {
      if (err?.code === 11000) {
        const which = err.keyPattern?.medicineId ? "That medicine already has a stock item" : `Item code ${data.code} is already used`;
        throw new AppError(which, 409, { code: "ITEM_EXISTS" });
      }
      throw err;
    }
  }

  async updateItem(hospitalId, id, patch, { canPrice = false } = {}) {
    requireHospital(hospitalId, "inventoryService.updateItem");
    const item = await InventoryItemModel.findOne({ _id: id, hospitalId, isDeleted: false });
    if (!item) throw new AppError("Item not found", 404);

    if ("unitPrice" in patch && !canPrice) {
      // Sections 6.5 and 6.7: pharmacy and store staff may not set prices.
      throw new AppError("Prices are set by administration", 403, { code: "PRICE_NOT_ALLOWED" });
    }
    for (const key of ["name", "unit", "reorderLevel", "isActive", "unitPrice"]) {
      if (key in patch) item[key] = patch[key];
    }
    await item.save();
    return item;
  }

  /**
   * Stock per item and location, relative to today.
   *
   * Usable and expired are counted separately and never added together.
   * "Stock on hand: 60" where 50 expired last month is the number that gets a
   * box promised to a patient.
   */
  async stockSummary(hospitalId, { itemIds = null, today = null } = {}) {
    requireHospital(hospitalId, "inventoryService.stockSummary");
    const day = today || (await todayFor(hospitalId));
    const shortCutoff = addDays(day, SHORT_DATED_DAYS);

    const match = { hospitalId: toObjectId(hospitalId), quantityOnHand: { $gt: 0 } };
    if (itemIds) match.itemId = { $in: itemIds.map(toObjectId) };

    const rows = await StockBatchModel.aggregate([
      { $match: match },
      {
        $group: {
          _id: { itemId: "$itemId", location: "$location" },
          usable: { $sum: { $cond: [{ $gte: ["$expiryDate", day] }, "$quantityOnHand", 0] } },
          expired: { $sum: { $cond: [{ $lt: ["$expiryDate", day] }, "$quantityOnHand", 0] } },
          shortDated: {
            $sum: {
              $cond: [
                { $and: [{ $gte: ["$expiryDate", day] }, { $lte: ["$expiryDate", shortCutoff] }] },
                "$quantityOnHand",
                0,
              ],
            },
          },
          nextExpiry: { $min: { $cond: [{ $gte: ["$expiryDate", day] }, "$expiryDate", null] } },
        },
      },
    ]);

    const summary = new Map();
    for (const r of rows) {
      const key = String(r._id.itemId);
      if (!summary.has(key)) {
        summary.set(key, { byLocation: {}, totalUsable: 0, totalExpired: 0, totalShortDated: 0, nextExpiry: null });
      }
      const s = summary.get(key);
      s.byLocation[r._id.location] = {
        usable: r.usable,
        expired: r.expired,
        shortDated: r.shortDated,
        nextExpiry: r.nextExpiry,
      };
      s.totalUsable += r.usable;
      s.totalExpired += r.expired;
      s.totalShortDated += r.shortDated;
      if (r.nextExpiry && (!s.nextExpiry || r.nextExpiry < s.nextExpiry)) s.nextExpiry = r.nextExpiry;
    }
    return { summary, today: day };
  }

  async listItems({ hospitalId, search, category, location, lowOnly = false }) {
    requireHospital(hospitalId, "inventoryService.listItems");
    const query = { hospitalId, isDeleted: false };
    if (category) query.category = category;
    if (search) {
      const rx = new RegExp(escapeRegex(search), "i");
      query.$or = [{ name: rx }, { code: rx }];
    }
    const items = await InventoryItemModel.find(query)
      .populate("medicineId", "name genericName strength form schedule")
      .sort({ name: 1 })
      .limit(500);

    const { summary, today } = await this.stockSummary(hospitalId, {
      itemIds: items.map((i) => i._id),
    });

    const rows = items.map((item) => {
      const s = summary.get(String(item._id)) || { byLocation: {}, totalUsable: 0, totalExpired: 0, totalShortDated: 0, nextExpiry: null };
      const usable = location ? s.byLocation[location]?.usable ?? 0 : s.totalUsable;
      return { item, stock: s, usable, low: isLowStock({ usable: s.totalUsable, reorderLevel: item.reorderLevel }) };
    });

    return { rows: lowOnly ? rows.filter((r) => r.low) : rows, today };
  }

  async getItem(hospitalId, id) {
    requireHospital(hospitalId, "inventoryService.getItem");
    const item = await InventoryItemModel.findOne({ _id: id, hospitalId, isDeleted: false }).populate(
      "medicineId",
      "name genericName strength form schedule",
    );
    if (!item) throw new AppError("Item not found", 404);

    const today = await todayFor(hospitalId);
    const [batches, movements] = await Promise.all([
      StockBatchModel.find({ hospitalId, itemId: item._id }).sort({ location: 1, expiryDate: 1 }),
      StockMovementModel.find({ hospitalId, itemId: item._id }).sort({ at: -1 }).limit(50),
    ]);
    return { item, batches, movements, today };
  }

  // =========================================================================
  // IN-01: receiving stock
  // =========================================================================

  /**
   * Stock received against a supplier and invoice.
   *
   * Three things are refused that a register would silently accept:
   *  - a batch that is ALREADY expired on arrival;
   *  - an expiry that cannot be read ("03/27");
   *  - a batch number already held with a DIFFERENT expiry. That is either a
   *    typo or two different batches sharing a number, and both end with the
   *    wrong expiry on a box.
   */
  async receive(actor, data, locations) {
    const hospitalId = actor.hospitalId;
    requireHospital(hospitalId, "inventoryService.receive");

    if (!locations.includes(data.location)) {
      throw new AppError(`You cannot receive stock into the ${LOCATION_LABELS[data.location] ?? data.location}`, 403, {
        code: "LOCATION_NOT_ALLOWED",
      });
    }

    const supplier = await SupplierModel.findOne({ _id: data.supplierId, hospitalId, isDeleted: false });
    if (!supplier) throw new AppError("Supplier not found", 404);

    const today = await todayFor(hospitalId);
    const itemIds = [...new Set(data.lines.map((l) => String(l.itemId)))];
    const items = await InventoryItemModel.find({ _id: { $in: itemIds }, hospitalId, isDeleted: false });
    const itemById = new Map(items.map((i) => [String(i._id), i]));

    const prepared = [];
    const problems = [];
    const warnings = [];
    data.lines.forEach((line, i) => {
      const item = itemById.get(String(line.itemId));
      const row = `Line ${i + 1}`;
      if (!item) return problems.push(`${row}: item not found.`);
      if (!item.isActive) return problems.push(`${row}: ${item.name} is no longer stocked.`);

      const expiryDate = normaliseExpiry(line.expiry);
      if (!expiryDate) {
        return problems.push(`${row}: "${line.expiry}" is not an expiry date. Use MM/YYYY or YYYY-MM-DD with a four-digit year.`);
      }
      if (isExpired(expiryDate, today)) {
        return problems.push(`${row}: ${item.name} batch ${line.batchNumber} expired on ${expiryDate}. Expired stock cannot be received.`);
      }
      const status = expiryStatus(expiryDate, today);
      if (status.status === "short_dated") {
        warnings.push(`${item.name} batch ${line.batchNumber} expires in ${status.days} days.`);
      }
      prepared.push({ ...line, item, expiryDate, batchNumber: String(line.batchNumber).trim().toUpperCase() });
    });

    if (problems.length) {
      throw new AppError(problems.join(" "), 400, { code: "RECEIPT_REFUSED", details: { problems } });
    }

    const reference = await nextFormattedId(hospitalId, "grn", "GRN");
    const now = new Date();

    const result = await runAtomically(async (session, onRollback) => {
      const movements = [];
      for (const line of prepared) {
        let batch;
        try {
          batch = await StockBatchModel.findOneAndUpdate(
            {
              hospitalId,
              itemId: line.item._id,
              location: data.location,
              batchNumber: line.batchNumber,
              expiryDate: line.expiryDate,
            },
            {
              $inc: { quantityOnHand: line.quantity },
              $set: { lastMovementAt: now },
              $setOnInsert: {
                unitCost: line.unitCost ?? null,
                supplierId: supplier._id,
                firstReceivedAt: now,
              },
            },
            { upsert: true, new: true, ...(session ? { session } : {}) },
          );
        } catch (err) {
          if (err?.code === 11000) {
            const existing = await StockBatchModel.findOne({
              hospitalId,
              itemId: line.item._id,
              location: data.location,
              batchNumber: line.batchNumber,
            });
            throw new AppError(
              `${line.item.name} batch ${line.batchNumber} is already held with expiry ${existing?.expiryDate}, not ${line.expiryDate}. Check the pack.`,
              409,
              { code: "BATCH_EXPIRY_MISMATCH" },
            );
          }
          throw err;
        }
        onRollback(() =>
          StockBatchModel.updateOne({ _id: batch._id }, { $inc: { quantityOnHand: -line.quantity } }),
        );

        movements.push({
          hospitalId,
          reference,
          type: "receipt",
          itemId: line.item._id,
          itemCode: line.item.code,
          itemName: line.item.name,
          batchId: batch._id,
          batchNumber: batch.batchNumber,
          expiryDate: batch.expiryDate,
          location: data.location,
          quantityChange: line.quantity,
          balanceAfter: batch.quantityOnHand,
          unitCost: line.unitCost ?? null,
          supplierId: supplier._id,
          supplierName: supplier.name,
          invoiceNumber: data.invoiceNumber,
          invoiceDate: data.invoiceDate || "",
          performedBy: actor.id,
          performedByName: actor.name,
          at: now,
        });
      }
      const written = await StockMovementModel.insertMany(movements, session ? { session } : {});
      return written;
    });

    return { reference, movements: result, warnings };
  }

  // =========================================================================
  // IN-02: issuing stock
  // =========================================================================

  /**
   * Stock issued to a department, or transferred to the pharmacy.
   *
   * "Issuing more than available is blocked" is enforced twice: by checking
   * the chosen batches first, for a readable refusal, and by the conditional
   * update itself, which is what actually holds when two people issue the
   * last box at once.
   */
  async issue(actor, data, locations) {
    const hospitalId = actor.hospitalId;
    requireHospital(hospitalId, "inventoryService.issue");

    const from = data.fromLocation;
    if (!locations.includes(from)) {
      throw new AppError(`You cannot issue stock from the ${LOCATION_LABELS[from] ?? from}`, 403, {
        code: "LOCATION_NOT_ALLOWED",
      });
    }

    const toPharmacy = data.destination.type === "pharmacy";
    if (toPharmacy && from !== "main_store") {
      throw new AppError("Transfers to the pharmacy come from the main store", 400, { code: "INVALID_TRANSFER" });
    }

    let department = null;
    if (!toPharmacy) {
      department = await DepartmentModel.findOne({
        _id: data.destination.departmentId,
        hospitalId,
        isDeleted: false,
      });
      if (!department) throw new AppError("Receiving department not found", 404);
    }

    const today = await todayFor(hospitalId);
    const batchIds = data.lines.map((l) => l.batchId);
    const batches = await StockBatchModel.find({ _id: { $in: batchIds }, hospitalId });
    const items = await InventoryItemModel.find({
      _id: { $in: [...new Set(batches.map((b) => String(b.itemId)))] },
      hospitalId,
    });
    const itemById = new Map(items.map((i) => [String(i._id), i]));

    const errors = checkAllocations({
      batches,
      allocations: data.lines.map((l) => ({ batchId: l.batchId, quantity: l.quantity })),
      today,
      location: from,
    });
    data.lines.forEach((l) => {
      if (!l.itemId) return;
      const b = batches.find((x) => String(x._id) === String(l.batchId));
      if (b && String(b.itemId) !== String(l.itemId)) {
        errors.push({ code: "WRONG_ITEM", batchNumber: b.batchNumber, message: `Batch ${b.batchNumber} is a different item.` });
      }
    });
    if (errors.length) {
      throw new AppError(errors.map((e) => e.message).join(" "), 409, {
        code: errors[0].code,
        details: { errors },
      });
    }

    const reference = await nextFormattedId(hospitalId, "issue", "ISS");
    const now = new Date();
    const base = {
      hospitalId,
      reference,
      departmentId: department?._id ?? null,
      departmentName: toPharmacy ? "Pharmacy" : department.name,
      receivedByName: data.receivedByName.trim(),
      reason: data.note?.trim() || "",
      performedBy: actor.id,
      performedByName: actor.name,
      at: now,
    };

    const movements = await runAtomically(async (session, onRollback) => {
      const out = [];
      for (const line of data.lines) {
        const source = batches.find((b) => String(b._id) === String(line.batchId));
        const item = itemById.get(String(source.itemId));

        const updated = await this.deduct({ hospitalId, batchId: source._id, quantity: line.quantity, today, session });
        onRollback(() => StockBatchModel.updateOne({ _id: source._id }, { $inc: { quantityOnHand: line.quantity } }));

        const common = {
          ...base,
          itemId: item._id,
          itemCode: item.code,
          itemName: item.name,
          batchNumber: source.batchNumber,
          expiryDate: source.expiryDate,
          unitCost: source.unitCost,
        };

        out.push({
          ...common,
          type: toPharmacy ? "transfer_out" : "issue",
          batchId: source._id,
          location: from,
          quantityChange: -line.quantity,
          balanceAfter: updated.quantityOnHand,
        });

        if (toPharmacy) {
          const target = await StockBatchModel.findOneAndUpdate(
            {
              hospitalId,
              itemId: item._id,
              location: "pharmacy",
              batchNumber: source.batchNumber,
              expiryDate: source.expiryDate,
            },
            {
              $inc: { quantityOnHand: line.quantity },
              $set: { lastMovementAt: now },
              $setOnInsert: { unitCost: source.unitCost, supplierId: source.supplierId, firstReceivedAt: now },
            },
            { upsert: true, new: true, ...(session ? { session } : {}) },
          );
          onRollback(() => StockBatchModel.updateOne({ _id: target._id }, { $inc: { quantityOnHand: -line.quantity } }));
          out.push({
            ...common,
            type: "transfer_in",
            batchId: target._id,
            location: "pharmacy",
            quantityChange: line.quantity,
            balanceAfter: target.quantityOnHand,
          });
        }
      }
      return await StockMovementModel.insertMany(out, session ? { session } : {});
    });

    return { reference, movements };
  }

  /**
   * Expired or damaged stock taken out of the count, with a reason.
   *
   * Not an adjustment: it can only REMOVE, only from a real batch, and only
   * with a recorded reason. Without it, expired stock would sit in the count
   * for ever, and "12 on hand" would keep including boxes nobody may use.
   */
  async dispose(actor, data, locations) {
    const hospitalId = actor.hospitalId;
    requireHospital(hospitalId, "inventoryService.dispose");

    const batch = await StockBatchModel.findOne({ _id: data.batchId, hospitalId });
    if (!batch) throw new AppError("Batch not found", 404);
    if (!locations.includes(batch.location)) {
      throw new AppError(`You cannot remove stock from the ${LOCATION_LABELS[batch.location]}`, 403, {
        code: "LOCATION_NOT_ALLOWED",
      });
    }
    if (data.quantity > batch.quantityOnHand) {
      throw new AppError(`Batch ${batch.batchNumber} has only ${batch.quantityOnHand} on hand.`, 409, {
        code: "INSUFFICIENT_STOCK",
      });
    }
    const item = await InventoryItemModel.findOne({ _id: batch.itemId, hospitalId });
    const reference = await nextFormattedId(hospitalId, "disposal", "DSL");
    const now = new Date();

    return await runAtomically(async (session, onRollback) => {
      const updated = await StockBatchModel.findOneAndUpdate(
        { _id: batch._id, hospitalId, quantityOnHand: { $gte: data.quantity } },
        { $inc: { quantityOnHand: -data.quantity }, $set: { lastMovementAt: now } },
        { new: true, ...(session ? { session } : {}) },
      );
      if (!updated) {
        throw new AppError("That batch changed a moment ago. Reload it.", 409, { code: "INSUFFICIENT_STOCK" });
      }
      onRollback(() => StockBatchModel.updateOne({ _id: batch._id }, { $inc: { quantityOnHand: data.quantity } }));

      const [movement] = await StockMovementModel.create(
        [
          {
            hospitalId,
            reference,
            type: "disposal",
            itemId: item._id,
            itemCode: item.code,
            itemName: item.name,
            batchId: batch._id,
            batchNumber: batch.batchNumber,
            expiryDate: batch.expiryDate,
            location: batch.location,
            quantityChange: -data.quantity,
            balanceAfter: updated.quantityOnHand,
            reason: data.reason.trim(),
            performedBy: actor.id,
            performedByName: actor.name,
            at: now,
          },
        ],
        session ? { session } : {},
      );
      return { reference, movement };
    });
  }

  /**
   * The deduction every outgoing movement uses.
   *
   * The filter carries both conditions — enough on hand, not expired — so the
   * rules hold at the moment of the write, not just when they were checked.
   */
  async deduct({ hospitalId, batchId, quantity, today, session = null }) {
    const updated = await StockBatchModel.findOneAndUpdate(
      { _id: batchId, hospitalId, quantityOnHand: { $gte: quantity }, expiryDate: { $gte: today } },
      { $inc: { quantityOnHand: -quantity }, $set: { lastMovementAt: new Date() } },
      { new: true, ...(session ? { session } : {}) },
    );
    if (!updated) {
      const batch = await StockBatchModel.findOne({ _id: batchId, hospitalId }).session(session ?? null);
      if (batch && isExpired(batch.expiryDate, today)) {
        throw new AppError(`Batch ${batch.batchNumber} expired on ${batch.expiryDate}.`, 409, { code: "BATCH_EXPIRED" });
      }
      throw new AppError(
        batch
          ? `Batch ${batch.batchNumber} has only ${batch.quantityOnHand} left — someone took stock from it a moment ago.`
          : "Batch not found",
        409,
        { code: "INSUFFICIENT_STOCK" },
      );
    }
    return updated;
  }

  // =========================================================================
  // IN-03 / IN-04
  // =========================================================================

  /**
   * Low stock, expiring stock and expired stock still on the shelf.
   *
   * An item counts as low when it is at or below its reorder level. An item
   * with no reorder level counts only once it has actually run out after being
   * stocked — otherwise every catalogue entry never ordered would sit on the
   * alert list and the real shortages would drown in it.
   */
  async lowStock(hospitalId) {
    requireHospital(hospitalId, "inventoryService.lowStock");
    const { low, today } = await this.#lowItems(hospitalId);

    const shortCutoff = addDays(today, SHORT_DATED_DAYS);
    const [expiring, expired] = await Promise.all([
      StockBatchModel.find({ hospitalId, quantityOnHand: { $gt: 0 }, expiryDate: { $gte: today, $lte: shortCutoff } })
        .populate("itemId", "code name unit")
        .sort({ expiryDate: 1 })
        .limit(200)
        .lean(),
      StockBatchModel.find({ hospitalId, quantityOnHand: { $gt: 0 }, expiryDate: { $lt: today } })
        .populate("itemId", "code name unit")
        .sort({ expiryDate: 1 })
        .limit(200)
        .lean(),
    ]);

    return { low, expiring, expired, today };
  }

  /**
   * Items at or below their reorder level.
   *
   * Every batch in the hospital is summarised in one aggregation rather than
   * filtered by an `$in` of every item id — for a full catalogue that list is
   * thousands long and costs more to match than the batches it narrows.
   */
  async #lowItems(hospitalId) {
    // Three reads that do not depend on each other, side by side: on a full
    // catalogue each is tens of milliseconds, and in sequence they were the
    // whole of the low-stock screen's wait.
    const [items, { summary, today }, stocked] = await Promise.all([
      InventoryItemModel.find({ hospitalId, isDeleted: false, isActive: true })
        .select("code name category medicineId unit reorderLevel unitPrice isActive")
        .sort({ name: 1 })
        .lean(),
      this.stockSummary(hospitalId),
      StockBatchModel.distinct("itemId", { hospitalId }),
    ]);

    const everStocked = new Set(stocked.map(String));

    const low = [];
    for (const item of items) {
      const s = summary.get(String(item._id));
      const usable = s?.totalUsable ?? 0;
      const flagged =
        item.reorderLevel > 0
          ? isLowStock({ usable, reorderLevel: item.reorderLevel })
          : usable === 0 && everStocked.has(String(item._id));
      if (flagged) low.push({ item, stock: s, usable });
    }
    return { low, today };
  }

  async movements({ hospitalId, itemId, batchId, type, reference, page, limit }) {
    requireHospital(hospitalId, "inventoryService.movements");
    const query = { hospitalId };
    if (itemId) query.itemId = itemId;
    if (batchId) query.batchId = batchId;
    if (type) query.type = type;
    if (reference) query.reference = reference;
    // Counted to 10,000: an exact total of a year's ledger walked hundreds of
    // thousands of keys on every page turn. See runPagedQuery.
    return await runPagedQuery({ model: StockMovementModel, query, page, limit: limit || 50, sortBy: "at", sortDir: "desc", countLimit: 10_000, lean: true });
  }

  /** Pharmacy batches for a set of items, for the dispensing screen. */
  async pharmacyBatches(hospitalId, itemIds, session = null) {
    return await StockBatchModel.find({ hospitalId, location: "pharmacy", itemId: { $in: itemIds } })
      .sort({ expiryDate: 1, createdAt: 1 })
      .session(session);
  }

  /**
   * The dashboard tiles: counts, without loading and populating the lists the
   * low-stock screen shows. Expiring and expired are exact counts, where the
   * lists stop at 200.
   */
  async pendingCounts(hospitalId) {
    requireHospital(hospitalId, "inventoryService.pendingCounts");
    const { low, today } = await this.#lowItems(hospitalId);
    const shortCutoff = addDays(today, SHORT_DATED_DAYS);
    const [expiringSoon, expiredOnShelf] = await Promise.all([
      StockBatchModel.countDocuments({ hospitalId, quantityOnHand: { $gt: 0 }, expiryDate: { $gte: today, $lte: shortCutoff } }),
      StockBatchModel.countDocuments({ hospitalId, quantityOnHand: { $gt: 0 }, expiryDate: { $lt: today } }),
    ]);
    return { lowStock: low.length, expiringSoon, expiredOnShelf };
  }
}

export const inventoryService = new InventoryService();
