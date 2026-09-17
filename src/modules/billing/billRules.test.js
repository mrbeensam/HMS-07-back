import test from "node:test";
import assert from "node:assert/strict";

import {
  settlement,
  validateCreditNote,
  validateRefund,
  statusAfterPayments,
  validatePayment,
  validateDiscountRequest,
  finaliseProblems,
  ageDays,
  agingBucket,
  isDraft,
  isPayable,
} from "./billRules.js";

test("section 7: bill status follows what has been paid", () => {
  assert.equal(
    statusAfterPayments({ totalPaise: 10000, paidPaise: 0 }),
    "finalised",
  );
  assert.equal(
    statusAfterPayments({ totalPaise: 10000, paidPaise: 4000 }),
    "partially_paid",
  );
  assert.equal(
    statusAfterPayments({ totalPaise: 10000, paidPaise: 10000 }),
    "paid",
  );
  assert.equal(statusAfterPayments({ totalPaise: 0, paidPaise: 0 }), "paid");
});

test("only a draft is editable, and only a finalised or part-paid bill is payable", () => {
  assert.equal(isDraft("draft"), true);
  assert.equal(isDraft("finalised"), false);
  assert.equal(isPayable("finalised"), true);
  assert.equal(isPayable("partially_paid"), true);
  assert.equal(isPayable("draft"), false);
  assert.equal(isPayable("paid"), false);
  assert.equal(isPayable("cancelled"), false);
});

// ---- BL-03 ------------------------------------------------------------------

const ok = { method: "cash", amountPaise: 5000, balancePaise: 10000 };

test("a cash payment within the balance is valid", () => {
  assert.deepEqual(validatePayment(ok), []);
});

test("paying more than the balance is refused, naming the balance", () => {
  const [p] = validatePayment({ ...ok, amountPaise: 10001 });
  assert.equal(p.code, "OVERPAYMENT");
  assert.match(p.message, /₹100\.00/);
});

test("a zero, negative or fractional amount is refused", () => {
  assert.equal(
    validatePayment({ ...ok, amountPaise: 0 })[0].code,
    "INVALID_AMOUNT",
  );
  assert.equal(
    validatePayment({ ...ok, amountPaise: -5 })[0].code,
    "INVALID_AMOUNT",
  );
  assert.equal(
    validatePayment({ ...ok, amountPaise: 10.5 })[0].code,
    "INVALID_AMOUNT",
  );
});

test("card, UPI and transfer need a reference; cash does not", () => {
  for (const method of ["card", "upi", "bank_transfer"]) {
    assert.equal(
      validatePayment({ ...ok, method })[0].code,
      "REFERENCE_REQUIRED",
      method,
    );
    assert.deepEqual(
      validatePayment({ ...ok, method, reference: "TXN123" }),
      [],
      method,
    );
  }
});

/** The details that are checked when a cheque bounces. */
test("a cheque needs its number, bank and date", () => {
  assert.equal(
    validatePayment({ ...ok, method: "cheque", reference: "004512" })[0].code,
    "CHEQUE_DETAILS_REQUIRED",
  );
  assert.deepEqual(
    validatePayment({
      ...ok,
      method: "cheque",
      reference: "004512",
      bankName: "SBI",
      chequeDate: "2026-09-14",
    }),
    [],
  );
});

test("an unknown method is refused", () => {
  assert.equal(
    validatePayment({ ...ok, method: "crypto" })[0].code,
    "INVALID_METHOD",
  );
});

// ---- Discounts --------------------------------------------------------------

test("a discount request needs an amount within the bill and a real reason", () => {
  assert.deepEqual(
    validateDiscountRequest({
      amountPaise: 5000,
      subtotalPaise: 10000,
      reason: "Staff family, per policy HR-12",
    }),
    [],
  );
  assert.equal(
    validateDiscountRequest({
      amountPaise: 20000,
      subtotalPaise: 10000,
      reason: "Hardship case reviewed",
    })[0].code,
    "DISCOUNT_EXCEEDS_BILL",
  );
  assert.equal(
    validateDiscountRequest({
      amountPaise: 5000,
      subtotalPaise: 10000,
      reason: "ok",
    })[0].code,
    "REASON_REQUIRED",
  );
});

// ---- Finalising -------------------------------------------------------------

test("an empty bill, an unpriced charge or a pending discount stops finalisation", () => {
  assert.equal(finaliseProblems({ lines: [] })[0].code, "EMPTY_BILL");

  const unpriced = finaliseProblems({
    lines: [{ description: "Pan-40 tablet", unpriced: true }],
  });
  assert.equal(unpriced[0].code, "UNPRICED_CHARGES");
  assert.match(unpriced[0].message, /Pan-40 tablet has no price/);
  assert.match(unpriced[0].message, /never charged as free/);

  const pending = finaliseProblems({
    lines: [{ description: "CBC" }],
    discount: { status: "pending" },
  });
  assert.equal(pending[0].code, "DISCOUNT_PENDING");

  assert.deepEqual(
    finaliseProblems({
      lines: [{ description: "CBC" }],
      discount: { status: "approved" },
    }),
    [],
  );
});

// ---- BL-05 ------------------------------------------------------------------

test("ageing buckets", () => {
  const now = new Date("2026-09-14T12:00:00Z");
  assert.equal(ageDays(new Date("2026-09-01T12:00:00Z"), now), 13);
  assert.equal(agingBucket(0), "0_30");
  assert.equal(agingBucket(30), "0_30");
  assert.equal(agingBucket(31), "31_60");
  assert.equal(agingBucket(90), "61_90");
  assert.equal(agingBucket(91), "90_plus");
});

test("a credit note lowers what is owed, and anything paid beyond the new total is owed back", () => {
  assert.deepEqual(
    settlement({ totalPaise: 100000, creditedPaise: 20000, amountPaidPaise: 50000 }),
    { netTotalPaise: 80000, balanceDuePaise: 30000, refundDuePaise: 0, status: "partially_paid" },
  );
  assert.deepEqual(
    settlement({ totalPaise: 100000, creditedPaise: 30000, amountPaidPaise: 100000 }),
    { netTotalPaise: 70000, balanceDuePaise: 0, refundDuePaise: 30000, status: "paid" },
  );
  assert.deepEqual(
    settlement({
      totalPaise: 100000,
      creditedPaise: 30000,
      amountPaidPaise: 100000,
      refundedPaise: 30000,
    }),
    { netTotalPaise: 70000, balanceDuePaise: 0, refundDuePaise: 0, status: "paid" },
  );
  // Credited to nothing and never paid: nothing is owed either way.
  assert.equal(
    settlement({ totalPaise: 50000, creditedPaise: 50000 }).status,
    "paid",
  );
});

test("a credit note needs a real reason and cannot exceed what is left to credit", () => {
  assert.deepEqual(
    validateCreditNote({ amountPaise: 5000, creditablePaise: 10000, reason: "Duplicate CBC charged twice" }),
    [],
  );
  const codes = (p) => p.map((x) => x.code);
  assert.deepEqual(
    codes(validateCreditNote({ amountPaise: 20000, creditablePaise: 10000, reason: "Duplicate CBC charged twice" })),
    ["CREDIT_EXCEEDS_BILL"],
  );
  assert.deepEqual(
    codes(validateCreditNote({ amountPaise: 0, creditablePaise: 10000, reason: "wrong" })),
    ["INVALID_AMOUNT", "REASON_REQUIRED"],
  );
});

test("a refund pays back no more than is owed, by a traceable method", () => {
  const codes = (p) => p.map((x) => x.code);
  assert.deepEqual(
    validateRefund({ method: "cash", amountPaise: 3000, refundDuePaise: 3000, reason: "Duplicate charge" }),
    [],
  );
  assert.deepEqual(
    codes(validateRefund({ method: "upi", amountPaise: 5000, refundDuePaise: 3000, reason: "Duplicate charge" })),
    ["REFERENCE_REQUIRED", "REFUND_EXCEEDS_DUE"],
  );
  assert.deepEqual(
    codes(validateRefund({ method: "cheque", amountPaise: 1000, refundDuePaise: 3000, reason: "no" })),
    ["REFERENCE_REQUIRED", "REASON_REQUIRED"],
  );
});
