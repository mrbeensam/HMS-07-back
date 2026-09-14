/**
 * Money, in paise.
 *
 * Every amount in billing is an integer number of paise from the moment it
 * enters this module until the moment it is shown. Floating-point rupees drift:
 * 3 × ₹33.33 with 5% tax, added up line by line and then as a total, disagree
 * by a paisa often enough that a receipt and its bill stop matching — and a
 * bill that does not add up is a bill a patient disputes.
 */

/** Rupees to paise, rounding half up. `1.005` is 101 paise, not 100. */
export function toPaise(rupees) {
  const n = Number(rupees);
  if (!Number.isFinite(n)) return NaN;
  // toFixed first: 1.005 * 100 is 100.49999999999999 in binary floating point.
  return roundHalfUp(Number((n * 100).toFixed(6)));
}

export const fromPaise = (paise) => Math.round(paise) / 100;

export function roundHalfUp(x) {
  return Math.sign(x) * Math.floor(Math.abs(x) + 0.5);
}

/** One line: quantity × unit price, and tax on it. */
export function lineTotals({ quantity, unitPricePaise, taxRate = 0 }) {
  if (unitPricePaise === null || unitPricePaise === undefined) {
    return { amountPaise: 0, taxPaise: 0 };
  }
  const amountPaise = roundHalfUp(unitPricePaise * quantity);
  const taxPaise = roundHalfUp((amountPaise * (taxRate || 0)) / 100);
  return { amountPaise, taxPaise };
}

/**
 * The bill's totals.
 *
 * A discount comes off the subtotal, and tax follows it proportionally: tax is
 * levied on what is actually charged. Applying the full tax and then
 * subtracting a discount would tax the patient on money they did not pay.
 */
export function computeTotals(lines, discountPaise = 0) {
  const subtotalPaise = lines.reduce((n, l) => n + (l.amountPaise || 0), 0);
  const taxBeforeDiscount = lines.reduce((n, l) => n + (l.taxPaise || 0), 0);
  const discount = Math.max(0, Math.min(discountPaise || 0, subtotalPaise));
  const taxPaise =
    subtotalPaise === 0 ? 0 : roundHalfUp((taxBeforeDiscount * (subtotalPaise - discount)) / subtotalPaise);
  return {
    subtotalPaise,
    discountPaise: discount,
    taxPaise,
    totalPaise: subtotalPaise - discount + taxPaise,
  };
}

/** "₹1,23,456.50" — Indian digit grouping. */
export function formatRupees(paise) {
  const negative = paise < 0;
  const abs = Math.abs(Math.round(paise));
  const rupees = String(Math.floor(abs / 100));
  const p = String(abs % 100).padStart(2, "0");
  const last3 = rupees.slice(-3);
  const rest = rupees.slice(0, -3);
  const grouped = rest ? `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",")},${last3}` : last3;
  return `${negative ? "-" : ""}₹${grouped}.${p}`;
}

const ONES = [
  "", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten",
  "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen",
];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

function belowHundred(n) {
  if (n < 20) return ONES[n];
  return `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ""}`;
}

function belowThousand(n) {
  const h = Math.floor(n / 100);
  const r = n % 100;
  return [h ? `${ONES[h]} Hundred` : "", r ? belowHundred(r) : ""].filter(Boolean).join(" ");
}

/**
 * The amount in words, in the Indian system: crore, lakh, thousand.
 *
 * A receipt carries this because it is what is checked against the figure — a
 * "1,250" misread as "12,50" is caught by "One Thousand Two Hundred Fifty".
 */
export function amountInWords(paise) {
  const total = Math.round(Math.abs(paise));
  let rupees = Math.floor(total / 100);
  const p = total % 100;

  const parts = [];
  const crore = Math.floor(rupees / 10_000_000);
  rupees %= 10_000_000;
  const lakh = Math.floor(rupees / 100_000);
  rupees %= 100_000;
  const thousand = Math.floor(rupees / 1000);
  rupees %= 1000;

  // Up to 999 crore — ₹9,990,000,000 — which is past any single hospital bill.
  if (crore) parts.push(`${belowThousand(crore)} Crore`);
  if (lakh) parts.push(`${belowHundred(lakh)} Lakh`);
  if (thousand) parts.push(`${belowHundred(thousand)} Thousand`);
  if (rupees) parts.push(belowThousand(rupees));

  const rupeeWords = parts.length ? parts.join(" ") : "Zero";
  return `Rupees ${rupeeWords}${p ? ` and ${belowHundred(p)} Paise` : ""} Only`;
}
