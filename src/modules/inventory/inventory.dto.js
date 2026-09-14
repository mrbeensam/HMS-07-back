import { LOCATION_LABELS } from "./inventory.model.js";
import { expiryStatus } from "./stockRules.js";

export function toSupplierDto(s) {
  return {
    id: String(s._id),
    name: s.name,
    gstin: s.gstin || "",
    contactName: s.contactName || "",
    phone: s.phone || "",
    email: s.email || "",
    address: s.address || "",
  };
}

function medicineSummary(m) {
  if (!m || typeof m !== "object" || !m.name) return null;
  return {
    id: String(m._id),
    name: m.name,
    genericName: m.genericName || "",
    strength: m.strength || "",
    form: m.form || "",
    schedule: m.schedule || "",
  };
}

const emptyStock = { byLocation: {}, totalUsable: 0, totalExpired: 0, totalShortDated: 0, nextExpiry: null };

export function toItemDto(item, { stock = emptyStock, low = false } = {}) {
  return {
    id: String(item._id),
    code: item.code,
    name: item.name,
    category: item.category,
    medicine: medicineSummary(item.medicineId),
    medicineId: item.medicineId ? String(item.medicineId._id ?? item.medicineId) : null,
    unit: item.unit,
    reorderLevel: item.reorderLevel,
    /** Null is "not priced", which billing surfaces — not the same as free. */
    unitPrice: item.unitPrice ?? null,
    isActive: item.isActive,
    stock: {
      // Usable and expired are never added together. See stockSummary.
      totalUsable: stock.totalUsable,
      totalExpired: stock.totalExpired,
      totalShortDated: stock.totalShortDated,
      nextExpiry: stock.nextExpiry,
      byLocation: Object.fromEntries(
        Object.entries(stock.byLocation).map(([loc, s]) => [loc, { ...s, label: LOCATION_LABELS[loc] }]),
      ),
    },
    low,
  };
}

export function toBatchDto(b, today) {
  const exp = expiryStatus(b.expiryDate, today);
  return {
    id: String(b._id),
    itemId: String(b.itemId?._id ?? b.itemId),
    item: b.itemId?.name ? { id: String(b.itemId._id), code: b.itemId.code, name: b.itemId.name, unit: b.itemId.unit } : undefined,
    location: b.location,
    locationLabel: LOCATION_LABELS[b.location],
    batchNumber: b.batchNumber,
    expiryDate: b.expiryDate,
    expiryStatus: exp.status,
    daysToExpiry: exp.days,
    quantityOnHand: b.quantityOnHand,
    unitCost: b.unitCost ?? null,
    /** Section 7: "an expired batch cannot be selected … regardless of role". */
    selectable: exp.status !== "expired" && b.quantityOnHand > 0,
  };
}

/**
 * A ledger entry.
 *
 * The patient is deliberately not in it. Store staff read the ledger and hold
 * no patient access at all; a dispense is traceable to its prescription number
 * and dispensing record, which clinical users can open, without the store
 * learning who took the morphine.
 */
export function toMovementDto(m) {
  return {
    id: String(m._id),
    reference: m.reference,
    type: m.type,
    itemId: String(m.itemId),
    itemCode: m.itemCode,
    itemName: m.itemName,
    batchNumber: m.batchNumber,
    expiryDate: m.expiryDate,
    location: m.location,
    locationLabel: LOCATION_LABELS[m.location],
    quantityChange: m.quantityChange,
    balanceAfter: m.balanceAfter,
    unitCost: m.unitCost ?? null,
    supplierName: m.supplierName || "",
    invoiceNumber: m.invoiceNumber || "",
    invoiceDate: m.invoiceDate || "",
    departmentName: m.departmentName || "",
    receivedByName: m.receivedByName || "",
    prescriptionNumber: m.prescriptionNumber || "",
    reason: m.reason || "",
    performedByName: m.performedByName,
    at: m.at,
  };
}
