import test from "node:test";
import assert from "node:assert/strict";

import {
  normaliseExpiry,
  daysBetween,
  isExpired,
  expiryStatus,
  usableBatches,
  planFefo,
  checkAllocations,
  availability,
  isLowStock,
} from "./stockRules.js";

// ---- Reading an expiry off a pack -----------------------------------------

test("a month-and-year expiry means the last day of that month", () => {
  assert.equal(normaliseExpiry("03/2027"), "2027-03-31");
  assert.equal(normaliseExpiry("3-2027"), "2027-03-31");
  assert.equal(normaliseExpiry("2027-04"), "2027-04-30");
});

test("February's last day depends on the year", () => {
  assert.equal(normaliseExpiry("02/2028"), "2028-02-29");
  assert.equal(normaliseExpiry("02/2027"), "2027-02-28");
});

test("a full date is kept, and an impossible one is refused", () => {
  assert.equal(normaliseExpiry("2027-06-15"), "2027-06-15");
  assert.equal(normaliseExpiry("2027-02-30"), null);
  assert.equal(normaliseExpiry("13/2027"), null);
});

/** "03/27" is 2027 to the person holding the box and nothing to the system. */
test("a two-digit year is refused rather than guessed", () => {
  assert.equal(normaliseExpiry("03/27"), null);
  assert.equal(normaliseExpiry(""), null);
  assert.equal(normaliseExpiry(null), null);
  assert.equal(normaliseExpiry("next March"), null);
});

// ---- Expiry against today --------------------------------------------------

test("a batch is usable through its expiry date and expired the day after", () => {
  assert.equal(isExpired("2026-09-14", "2026-09-14"), false);
  assert.equal(isExpired("2026-09-13", "2026-09-14"), true);
});

test("expiry status: expired, short-dated, fine", () => {
  assert.equal(expiryStatus("2026-09-13", "2026-09-14").status, "expired");
  assert.equal(expiryStatus("2026-09-14", "2026-09-14").status, "short_dated");
  assert.equal(expiryStatus("2026-12-13", "2026-09-14").status, "short_dated");
  assert.equal(expiryStatus("2026-12-14", "2026-09-14").status, "ok");
  assert.equal(daysBetween("2026-09-14", "2026-12-13"), 90);
});

// ---- First expiry, first out -----------------------------------------------

const today = "2026-09-14";
const batches = [
  {
    _id: "late",
    itemId: "amox",
    location: "pharmacy",
    batchNumber: "B-LATE",
    expiryDate: "2027-12-31",
    quantityOnHand: 100,
  },
  {
    _id: "expired",
    itemId: "amox",
    location: "pharmacy",
    batchNumber: "B-OLD",
    expiryDate: "2026-08-31",
    quantityOnHand: 50,
  },
  {
    _id: "soon",
    itemId: "amox",
    location: "pharmacy",
    batchNumber: "B-SOON",
    expiryDate: "2026-10-31",
    quantityOnHand: 10,
  },
  {
    _id: "empty",
    itemId: "amox",
    location: "pharmacy",
    batchNumber: "B-EMPTY",
    expiryDate: "2026-09-30",
    quantityOnHand: 0,
  },
];

test("usable batches exclude expired and empty ones, earliest expiry first", () => {
  assert.deepEqual(
    usableBatches(batches, today).map((b) => b.batchNumber),
    ["B-SOON", "B-LATE"],
  );
});

test("FEFO takes the soonest-expiring batch first and spills into the next", () => {
  const plan = planFefo(batches, 15, today);
  assert.deepEqual(
    plan.allocations.map((a) => [a.batchNumber, a.quantity]),
    [
      ["B-SOON", 10],
      ["B-LATE", 5],
    ],
  );
  assert.equal(plan.shortBy, 0);
});

/** Fifty tablets on the shelf, all expired: none of them count. */
test("FEFO never plans from an expired batch, and says how short it is", () => {
  const onlyExpired = [batches[1]];
  const plan = planFefo(onlyExpired, 20, today);
  assert.deepEqual(plan.allocations, []);
  assert.equal(plan.shortBy, 20);
});

// ---- Checking a chosen allocation -----------------------------------------

test("an expired batch is refused even when it holds enough", () => {
  const errors = checkAllocations({
    batches,
    allocations: [{ batchId: "expired", quantity: 5 }],
    today,
  });
  assert.equal(errors[0].code, "BATCH_EXPIRED");
  assert.match(errors[0].message, /expired on 2026-08-31/);
});

test("taking more than a batch holds is refused", () => {
  const errors = checkAllocations({
    batches,
    allocations: [{ batchId: "soon", quantity: 11 }],
    today,
  });
  assert.equal(errors[0].code, "INSUFFICIENT_STOCK");
  assert.match(errors[0].message, /only 10/);
});

test("a batch from another item or location is refused", () => {
  const errors = checkAllocations({
    batches,
    allocations: [{ batchId: "late", quantity: 1 }],
    today,
    itemId: "paracetamol",
    location: "main_store",
  });
  assert.deepEqual(errors.map((e) => e.code).sort(), [
    "WRONG_ITEM",
    "WRONG_LOCATION",
  ]);
});

test("the same batch twice, a zero quantity and an unknown batch are all refused", () => {
  const errors = checkAllocations({
    batches,
    allocations: [
      { batchId: "late", quantity: 1 },
      { batchId: "late", quantity: 2 },
      { batchId: "soon", quantity: 0 },
      { batchId: "nope", quantity: 1 },
    ],
    today,
  });
  assert.deepEqual(
    errors.map((e) => e.code),
    ["DUPLICATE_BATCH", "INVALID_QUANTITY", "BATCH_NOT_FOUND"],
  );
});

test("a fractional quantity is refused", () => {
  const errors = checkAllocations({
    batches,
    allocations: [{ batchId: "late", quantity: 1.5 }],
    today,
  });
  assert.equal(errors[0].code, "INVALID_QUANTITY");
});

test("a valid allocation has no errors", () => {
  assert.deepEqual(
    checkAllocations({
      batches,
      allocations: [
        { batchId: "soon", quantity: 10 },
        { batchId: "late", quantity: 5 },
      ],
      today,
      itemId: "amox",
      location: "pharmacy",
    }),
    [],
  );
});

// ---- PH-02 availability ----------------------------------------------------

test("stock only in expired batches is out of stock, and says so", () => {
  const a = availability({ usable: 0, needed: 15, expiredQuantity: 50 });
  assert.equal(a.status, "out_of_stock");
  assert.match(a.note, /50 on the shelf, all expired/);
});

test("fewer than the prescription needs is low stock", () => {
  const a = availability({ usable: 10, needed: 15, reorderLevel: 0 });
  assert.equal(a.status, "low_stock");
  assert.match(a.note, /Only 10 of 15/);
});

test("enough for this prescription but at the reorder level is still low", () => {
  const a = availability({ usable: 20, needed: 15, reorderLevel: 20 });
  assert.equal(a.status, "low_stock");
  assert.match(a.note, /reorder level of 20/);
});

test("enough, above the reorder level, is in stock", () => {
  assert.equal(
    availability({ usable: 100, needed: 15, reorderLevel: 20 }).status,
    "in_stock",
  );
});

test("IN-03: at or below the reorder level is low", () => {
  assert.equal(isLowStock({ usable: 20, reorderLevel: 20 }), true);
  assert.equal(isLowStock({ usable: 21, reorderLevel: 20 }), false);
  assert.equal(isLowStock({ usable: 0, reorderLevel: 0 }), true);
});
