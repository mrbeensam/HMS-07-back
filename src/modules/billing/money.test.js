import test from "node:test";
import assert from "node:assert/strict";

import {
  toPaise,
  fromPaise,
  lineTotals,
  computeTotals,
  formatRupees,
  amountInWords,
} from "./money.js";

test("rupees become paise, rounding half up", () => {
  assert.equal(toPaise(12), 1200);
  assert.equal(toPaise("0.8"), 80);
  // 1.005 * 100 is 100.49999999999999 in floating point.
  assert.equal(toPaise(1.005), 101);
  assert.equal(toPaise(33.335), 3334);
  assert.ok(Number.isNaN(toPaise("twelve")));
  assert.equal(fromPaise(12345), 123.45);
});

test("a line is quantity × price, with tax on the amount", () => {
  assert.deepEqual(
    lineTotals({ quantity: 3, unitPricePaise: 3333, taxRate: 5 }),
    { amountPaise: 9999, taxPaise: 500 },
  );
  assert.deepEqual(
    lineTotals({ quantity: 10, unitPricePaise: 1200, taxRate: 0 }),
    { amountPaise: 12000, taxPaise: 0 },
  );
});

test("an unpriced line contributes nothing, and is not silently priced at zero elsewhere", () => {
  assert.deepEqual(
    lineTotals({ quantity: 5, unitPricePaise: null, taxRate: 12 }),
    { amountPaise: 0, taxPaise: 0 },
  );
});

/** The drift this module exists to prevent: line totals and the bill total must agree to the paisa. */
test("totals add up exactly in paise", () => {
  const lines = [
    lineTotals({ quantity: 3, unitPricePaise: 3333, taxRate: 5 }),
    lineTotals({ quantity: 1, unitPricePaise: 1, taxRate: 5 }),
    lineTotals({ quantity: 7, unitPricePaise: 1429, taxRate: 12 }),
  ];
  const t = computeTotals(lines);
  assert.equal(t.subtotalPaise, 9999 + 1 + 10003);
  assert.equal(t.totalPaise, t.subtotalPaise + t.taxPaise);
  assert.ok(Number.isInteger(t.taxPaise));
});

test("a discount comes off the subtotal, and tax follows it", () => {
  const lines = [
    lineTotals({ quantity: 1, unitPricePaise: 100000, taxRate: 10 }),
  ];
  const t = computeTotals(lines, 20000);
  assert.equal(t.subtotalPaise, 100000);
  assert.equal(t.discountPaise, 20000);
  // Tax on ₹800 actually charged, not on ₹1000.
  assert.equal(t.taxPaise, 8000);
  assert.equal(t.totalPaise, 88000);
});

test("a discount can never exceed the subtotal", () => {
  const t = computeTotals([{ amountPaise: 5000, taxPaise: 0 }], 999999);
  assert.equal(t.discountPaise, 5000);
  assert.equal(t.totalPaise, 0);
});

test("an empty bill totals zero without dividing by zero", () => {
  assert.deepEqual(computeTotals([], 100), {
    subtotalPaise: 0,
    discountPaise: 0,
    taxPaise: 0,
    totalPaise: 0,
  });
});

test("rupees are grouped the Indian way", () => {
  assert.equal(formatRupees(12345650), "₹1,23,456.50");
  assert.equal(formatRupees(120000), "₹1,200.00");
  assert.equal(formatRupees(5), "₹0.05");
  assert.equal(formatRupees(1234567890), "₹1,23,45,678.90");
});

test("amounts in words use lakh and crore", () => {
  assert.equal(
    amountInWords(125050),
    "Rupees One Thousand Two Hundred Fifty and Fifty Paise Only",
  );
  assert.equal(
    amountInWords(12345600),
    "Rupees One Lakh Twenty Three Thousand Four Hundred Fifty Six Only",
  );
  assert.equal(amountInWords(250000000), "Rupees Twenty Five Lakh Only");
  assert.equal(amountInWords(2500000000), "Rupees Two Crore Fifty Lakh Only");
  assert.equal(amountInWords(0), "Rupees Zero Only");
  assert.equal(amountInWords(7), "Rupees Zero and Seven Paise Only");
  assert.equal(amountInWords(1100), "Rupees Eleven Only");
});
