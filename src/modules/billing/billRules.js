import { formatRupees } from "./money.js";

/**
 * Bill and payment rules — section 7: "Draft, Finalised, Partially Paid, Paid.
 * Charges may be added only while Draft. Finalised bills accept payment, not
 * edits."
 */

export const BILL_STATUSES = Object.freeze(["draft", "finalised", "partially_paid", "paid", "cancelled"]);
export const PAYABLE_STATUSES = Object.freeze(["finalised", "partially_paid"]);

/**
 * BL-03 names cash, card, bank transfer and cheque. UPI is added: it is how a
 * large share of Indian patients pay at a counter, and recording it as "bank
 * transfer" loses the transaction reference format staff reconcile against.
 */
export const PAYMENT_METHODS = Object.freeze(["cash", "card", "upi", "bank_transfer", "cheque"]);
export const PAYMENT_METHOD_LABELS = Object.freeze({
  cash: "Cash",
  card: "Card",
  upi: "UPI",
  bank_transfer: "Bank transfer",
  cheque: "Cheque",
});

export const isDraft = (status) => status === "draft";
export const isPayable = (status) => PAYABLE_STATUSES.includes(status);

/** Status once `paidPaise` of `totalPaise` has been received. */
export function statusAfterPayments({ totalPaise, paidPaise }) {
  if (paidPaise >= totalPaise) return "paid";
  if (paidPaise > 0) return "partially_paid";
  return "finalised";
}

/**
 * Everything wrong with a payment, as sentences with codes.
 *
 * A payment above the balance is refused rather than recorded as an advance.
 * Advances and refunds are real, and they are their own flows with their own
 * accounting; quietly accepting an overpayment on a bill creates a negative
 * balance nobody is responsible for returning.
 */
export function validatePayment({ method, amountPaise, balancePaise, reference = "", bankName = "", chequeDate = "" }) {
  const problems = [];
  if (!PAYMENT_METHODS.includes(method)) {
    problems.push({ code: "INVALID_METHOD", message: "Choose cash, card, UPI, bank transfer or cheque." });
  }
  if (!Number.isInteger(amountPaise) || amountPaise <= 0) {
    problems.push({ code: "INVALID_AMOUNT", message: "Enter an amount greater than zero." });
  } else if (amountPaise > balancePaise) {
    problems.push({
      code: "OVERPAYMENT",
      message: `The balance is ${formatRupees(balancePaise)}. Record at most that — advances and refunds are not taken against a bill.`,
    });
  }
  const ref = String(reference || "").trim();
  if (["card", "upi", "bank_transfer"].includes(method) && !ref) {
    problems.push({
      code: "REFERENCE_REQUIRED",
      message:
        method === "card"
          ? "Enter the card approval code or the last four digits."
          : method === "upi"
            ? "Enter the UPI transaction reference."
            : "Enter the bank transfer reference (UTR).",
    });
  }
  if (method === "cheque" && (!ref || !String(bankName).trim() || !String(chequeDate).trim())) {
    problems.push({
      code: "CHEQUE_DETAILS_REQUIRED",
      message: "A cheque needs its number, bank and date — they are what is checked if it bounces.",
    });
  }
  return problems;
}

/**
 * Section 6.6: "Apply a discount without recorded approval ✗".
 *
 * The request is validated here; the approval is a separate person's decision.
 */
export function validateDiscountRequest({ amountPaise, subtotalPaise, reason }) {
  const problems = [];
  if (!Number.isInteger(amountPaise) || amountPaise <= 0) {
    problems.push({ code: "INVALID_AMOUNT", message: "Enter a discount greater than zero." });
  } else if (amountPaise > subtotalPaise) {
    problems.push({ code: "DISCOUNT_EXCEEDS_BILL", message: `A discount cannot exceed the bill's ${formatRupees(subtotalPaise)}.` });
  }
  if (String(reason || "").trim().length < 10) {
    problems.push({ code: "REASON_REQUIRED", message: "Say why the discount is being given — the approver decides on it." });
  }
  return problems;
}

/** What stops a draft from being finalised. */
export function finaliseProblems(bill) {
  const problems = [];
  const lines = bill.lines || [];
  if (lines.length === 0) {
    problems.push({ code: "EMPTY_BILL", message: "A bill needs at least one charge." });
  }
  const unpriced = lines.filter((l) => l.unpriced);
  if (unpriced.length) {
    problems.push({
      code: "UNPRICED_CHARGES",
      message: `${unpriced.map((l) => l.description).join(", ")} ${unpriced.length === 1 ? "has" : "have"} no price. Administration must set it before this bill is finalised — it is never charged as free.`,
    });
  }
  if (bill.discount?.status === "pending") {
    problems.push({ code: "DISCOUNT_PENDING", message: "A discount is waiting for approval." });
  }
  return problems;
}

/** Whole days since `from`. */
export function ageDays(from, now = new Date()) {
  return Math.max(0, Math.floor((now.getTime() - new Date(from).getTime()) / 86400000));
}

/** BL-05: the ageing buckets an accounts office works from. */
export function agingBucket(days) {
  if (days <= 30) return "0_30";
  if (days <= 60) return "31_60";
  if (days <= 90) return "61_90";
  return "90_plus";
}

export const AGING_LABELS = Object.freeze({
  "0_30": "0–30 days",
  "31_60": "31–60 days",
  "61_90": "61–90 days",
  "90_plus": "Over 90 days",
});
