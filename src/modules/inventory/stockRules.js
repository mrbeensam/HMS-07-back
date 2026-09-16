/**
 * Pure stock rules: expiry, FEFO allocation, availability.
 * Expiry is a "YYYY-MM-DD" calendar date compared as a string with the hospital's today, not an instant.
 */

export const SHORT_DATED_DAYS = 90;

const pad = (n) => String(n).padStart(2, "0");
const daysInMonth = (year, month) =>
  new Date(Date.UTC(year, month, 0)).getUTCDate();

/**
 * Parse a pack expiry: "2027-03-31", "03/2027", "3-2027", "2027-03". Month-year means the last
 * day of that month. Two-digit years are refused.
 */
export function normaliseExpiry(input) {
  if (input === null || input === undefined) return null;
  const s = String(input).trim();
  let m;

  if ((m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s))) {
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) return null;
    return s;
  }
  if ((m = /^(\d{1,2})[/-](\d{4})$/.exec(s))) {
    const [mo, y] = [Number(m[1]), Number(m[2])];
    if (mo < 1 || mo > 12) return null;
    return `${y}-${pad(mo)}-${pad(daysInMonth(y, mo))}`;
  }
  if ((m = /^(\d{4})-(\d{1,2})$/.exec(s))) {
    const [y, mo] = [Number(m[1]), Number(m[2])];
    if (mo < 1 || mo > 12) return null;
    return `${y}-${pad(mo)}-${pad(daysInMonth(y, mo))}`;
  }
  return null;
}

function toUtcDays(dateStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  return Date.UTC(y, m - 1, d) / 86400000;
}

/** Whole calendar days from `from` to `to`. Negative when `to` is earlier. */
export function daysBetween(from, to) {
  return Math.round(toUtcDays(to) - toUtcDays(from));
}

/** Usable through the whole of its expiry date; expired the day after. */
export function isExpired(expiryDate, today) {
  return expiryDate < today;
}

export function expiryStatus(
  expiryDate,
  today,
  shortDatedDays = SHORT_DATED_DAYS,
) {
  const days = daysBetween(today, expiryDate);
  if (days < 0) return { status: "expired", days };
  if (days <= shortDatedDays) return { status: "short_dated", days };
  return { status: "ok", days };
}

const idOf = (b) => String(b._id ?? b.id);

/** Non-empty, unexpired batches, earliest expiry first (FEFO). */
export function usableBatches(batches, today) {
  return batches
    .filter((b) => b.quantityOnHand > 0 && !isExpired(b.expiryDate, today))
    .sort(
      (a, b) =>
        a.expiryDate.localeCompare(b.expiryDate) ||
        new Date(a.createdAt ?? 0).getTime() -
          new Date(b.createdAt ?? 0).getTime(),
    );
}

/** A suggested allocation of `quantity` across usable batches. */
export function planFefo(batches, quantity, today) {
  let remaining = quantity;
  const allocations = [];
  for (const b of usableBatches(batches, today)) {
    if (remaining <= 0) break;
    const take = Math.min(b.quantityOnHand, remaining);
    allocations.push({
      batchId: idOf(b),
      batchNumber: b.batchNumber,
      expiryDate: b.expiryDate,
      quantity: take,
    });
    remaining -= take;
  }
  return { allocations, shortBy: Math.max(0, remaining) };
}

/**
 * Validation errors for a chosen allocation. Any batch may be chosen, but not an expired one,
 * one of another item or location, or more than it holds.
 */
export function checkAllocations({
  batches,
  allocations,
  today,
  itemId = null,
  location = null,
}) {
  const errors = [];
  const byId = new Map(batches.map((b) => [idOf(b), b]));
  const seen = new Set();

  for (const a of allocations) {
    const b = byId.get(String(a.batchId));
    if (!b) {
      errors.push({
        code: "BATCH_NOT_FOUND",
        message: "One of the chosen batches does not exist here.",
      });
      continue;
    }
    if (seen.has(idOf(b))) {
      errors.push({
        code: "DUPLICATE_BATCH",
        batchNumber: b.batchNumber,
        message: `Batch ${b.batchNumber} is listed twice. Enter its total once.`,
      });
      continue;
    }
    seen.add(idOf(b));

    if (itemId && String(b.itemId) !== String(itemId)) {
      errors.push({
        code: "WRONG_ITEM",
        batchNumber: b.batchNumber,
        message: `Batch ${b.batchNumber} is a different item.`,
      });
    }
    if (location && b.location !== location) {
      errors.push({
        code: "WRONG_LOCATION",
        batchNumber: b.batchNumber,
        message: `Batch ${b.batchNumber} is not held in this location.`,
      });
    }
    if (isExpired(b.expiryDate, today)) {
      errors.push({
        code: "BATCH_EXPIRED",
        batchNumber: b.batchNumber,
        message: `Batch ${b.batchNumber} expired on ${b.expiryDate}. Expired stock cannot be dispensed or issued.`,
      });
    }
    if (!Number.isInteger(a.quantity) || a.quantity <= 0) {
      errors.push({
        code: "INVALID_QUANTITY",
        batchNumber: b.batchNumber,
        message: `Enter a whole number greater than zero for batch ${b.batchNumber}.`,
      });
    } else if (a.quantity > b.quantityOnHand) {
      errors.push({
        code: "INSUFFICIENT_STOCK",
        batchNumber: b.batchNumber,
        message: `Batch ${b.batchNumber} has only ${b.quantityOnHand} on hand.`,
      });
    }
  }
  return errors;
}

/**
 * PH-02 stock status. Low = less than needed or at reorder level. Only-expired stock is
 * out of stock, with a note saying so.
 */
export function availability({
  usable,
  needed = 0,
  reorderLevel = 0,
  expiredQuantity = 0,
}) {
  if (usable <= 0) {
    return {
      status: "out_of_stock",
      label: "Out of stock",
      note:
        expiredQuantity > 0
          ? `${expiredQuantity} on the shelf, all expired`
          : "",
    };
  }
  if (needed > 0 && usable < needed) {
    return {
      status: "low_stock",
      label: "Low stock",
      note: `Only ${usable} of ${needed} available`,
    };
  }
  if (usable <= reorderLevel) {
    return {
      status: "low_stock",
      label: "Low stock",
      note: `At or below the reorder level of ${reorderLevel}`,
    };
  }
  return { status: "in_stock", label: "In stock", note: "" };
}

/** IN-03: at or below the reorder level. */
export function isLowStock({ usable, reorderLevel = 0 }) {
  return usable <= reorderLevel;
}
