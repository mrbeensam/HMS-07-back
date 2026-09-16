/**
 * "Crocin 650" + "650 mg" reads "Crocin 650 mg", not "Crocin 650 650 mg": many brands carry the
 * strength in the name, so only the unit is added when the name already ends with the number.
 */
export function nameWithStrength(name, strength) {
  const brand = String(name || "").trim();
  const dose = String(strength || "").trim();
  if (!dose) return brand;
  const number = dose.match(/^\d+(?:\.\d+)?/)?.[0];
  const endsWithNumber =
    number && (brand === number || brand.endsWith(` ${number}`));
  return endsWithNumber
    ? `${brand}${dose.slice(number.length)}`
    : `${brand} ${dose}`;
}
