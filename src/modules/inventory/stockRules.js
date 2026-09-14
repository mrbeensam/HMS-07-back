/**
 * Stock rules: expiry, batch allocation and availability.
 *
 * Pure functions, so the rules the gate depends on — "an expired batch cannot
 * be selected by any role", "issuing more than is on hand is blocked" — are
 * testable without a database, and the service can only apply them, not
 * reinterpret them.
 *
 * ---------------------------------------------------------------------------
 * Expiry is a calendar date
 * ---------------------------------------------------------------------------
 * A pack says "EXP 03/2027". That means usable to the end of March 2027, in the
 * hospital's own calendar. It is not an instant: stored as a timestamp it
 * becomes midnight UTC, which in India is 05:30 on the last day and in New York
 * is the previous evening — so the same box would be expired in one branch and
 * not the other. Expiry is stored as "YYYY-MM-DD" and compared as a string
 * against the hospital's today.
 */

export const SHORT_DATED_DAYS = 90;

const pad = (n) => String(n).padStart(2, "0");
const daysInMonth = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/**
 * Read an expiry as printed on a pack.
 *
 * Accepts "2027-03-31", "03/2027", "3-2027" and "2027-03". A month-and-year
 * expiry means the LAST day of that month. A two-digit year ("03/27") is
 * refused: it is unambiguous to the person holding the box and meaningless
 * once typed into a system that will still be running in 2127.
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

export function expiryStatus(expiryDate, today, shortDatedDays = SHORT_DATED_DAYS) {
  const days = daysBetween(today, expiryDate);
  if (days < 0) return { status: "expired", days };
  if (days <= shortDatedDays) return { status: "short_dated", days };
  return { status: "ok", days };
}

const idOf = (b) => String(b._id ?? b.id);

/**
 * Batches that can be handed out, earliest expiry first.
 *
 * First-expiry-first-out is not a preference. Stock that is not rotated this
 * way expires on the shelf, and a pharmacy that routinely finds expired boxes
 * at the back is a pharmacy where one eventually gets handed over.
 */
export function usableBatches(batches, today) {
  return batches
    .filter((b) => b.quantityOnHand > 0 && !isExpired(b.expiryDate, today))
    .sort(
      (a, b) =>
        a.expiryDate.localeCompare(b.expiryDate) ||
        new Date(a.createdAt ?? 0).getTime() - new Date(b.createdAt ?? 0).getTime(),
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
 * Everything wrong with a chosen allocation, as sentences with codes.
 *
 * The pharmacist may pick a batch other than the suggested one — the box in
 * their hand is the box they have. What they may not pick is an expired batch,
 * a batch from another item or another location, or more than it holds.
 */
export function checkAllocations({ batches, allocations, today, itemId = null, location = null }) {
  const errors = [];
  const byId = new Map(batches.map((b) => [idOf(b), b]));
  const seen = new Set();

  for (const a of allocations) {
    const b = byId.get(String(a.batchId));
    if (!b) {
      errors.push({ code: "BATCH_NOT_FOUND", message: "One of the chosen batches does not exist here." });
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
 * PH-02: In Stock, Low Stock or Out of Stock.
 *
 * "Low" means two things and both matter at the counter: fewer than this
 * prescription needs, or at the reorder level. Stock that exists only in
 * expired batches is Out of Stock, and says so — "12 on the shelf" read off a
 * stock report is exactly how an expired box gets promised to a patient.
 */
export function availability({ usable, needed = 0, reorderLevel = 0, expiredQuantity = 0 }) {
  if (usable <= 0) {
    return {
      status: "out_of_stock",
      label: "Out of stock",
      note: expiredQuantity > 0 ? `${expiredQuantity} on the shelf, all expired` : "",
    };
  }
  if (needed > 0 && usable < needed) {
    return { status: "low_stock", label: "Low stock", note: `Only ${usable} of ${needed} available` };
  }
  if (usable <= reorderLevel) {
    return { status: "low_stock", label: "Low stock", note: `At or below the reorder level of ${reorderLevel}` };
  }
  return { status: "in_stock", label: "In stock", note: "" };
}

/** IN-03: at or below the reorder level. */
export function isLowStock({ usable, reorderLevel = 0 }) {
  return usable <= reorderLevel;
}
