/**
 * Duplicate detection for patient registration (RG-01). Scores candidates rather than
 * deciding: at or above BLOCK_THRESHOLD the desk must confirm a new patient.
 */

/** Same phone and same name: almost certainly the same person. */

export const BLOCK_THRESHOLD = 80;
/** Minimum score to show a candidate. */
export const SURFACE_THRESHOLD = 40;

const SCORE = Object.freeze({
  EXACT_PHONE: 50,
  ALTERNATE_PHONE: 35,
  EXACT_FULL_NAME: 30,
  EXACT_FIRST_NAME: 12,
  SIMILAR_NAME: 18,
  EXACT_DOB: 25,
  SAME_AGE: 8,
  SAME_GENDER: 4,
  SAME_ADDRESS_PIN: 6,
  ABHA_MATCH: 100,
  /**
   * Bonus for phone and name together. Kept separate from the phone weight because
   * families commonly share a number and must not be blocked on phone alone.
   */
  PHONE_AND_NAME: 12,
});

const normalise = (s) =>
  String(s || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** Last 10 digits, so +91 and 0 prefixes compare equal. */
export const normalisePhone = (s) =>
  String(s || "")
    .replace(/\D/g, "")
    .slice(-10);

/** Levenshtein distance on normalised names, to catch transliteration variants (Sanjay/Sanjai). */
export function editDistance(a, b) {
  const s = normalise(a);
  const t = normalise(b);
  if (s === t) return 0;
  if (!s.length || !t.length) return Math.max(s.length, t.length);

  let prev = Array.from({ length: t.length + 1 }, (_, i) => i);
  for (let i = 1; i <= s.length; i += 1) {
    const curr = [i];
    for (let j = 1; j <= t.length; j += 1) {
      curr[j] = Math.min(
        prev[j] + 1,
        curr[j - 1] + 1,
        prev[j - 1] + (s[i - 1] === t[j - 1] ? 0 : 1),
      );
    }
    prev = curr;
  }
  return prev[t.length];
}

/** Similar enough to be worth a second look, scaled to the length of the name. */
export function namesAreSimilar(a, b) {
  const s = normalise(a);
  const t = normalise(b);
  if (!s || !t) return false;
  if (s === t) return true;
  const longest = Math.max(s.length, t.length);
  const allowed = longest <= 4 ? 1 : longest <= 8 ? 2 : 3;
  return editDistance(s, t) <= allowed;
}

function sameDay(a, b) {
  if (!a || !b) return false;
  const x = new Date(a);
  const y = new Date(b);
  return (
    x.getFullYear() === y.getFullYear() &&
    x.getMonth() === y.getMonth() &&
    x.getDate() === y.getDate()
  );
}

/** Score one candidate against the incoming details. Returns `{ score, reasons }`. */
export function scoreCandidate(incoming, candidate) {
  let score = 0;
  const reasons = [];

  // A matching ABHA (national health id) is conclusive.
  if (
    incoming.abhaNumber &&
    candidate.abhaNumber &&
    incoming.abhaNumber === candidate.abhaNumber
  ) {
    return { score: SCORE.ABHA_MATCH, reasons: ["Same ABHA number"] };
  }

  const inPhone = normalisePhone(incoming.mobile);
  const candPhone = normalisePhone(candidate.mobile);
  const candAlt = normalisePhone(candidate.alternatePhone);

  if (inPhone && inPhone === candPhone) {
    score += SCORE.EXACT_PHONE;
    reasons.push("Same mobile number");
  } else if (inPhone && candAlt && inPhone === candAlt) {
    score += SCORE.ALTERNATE_PHONE;
    reasons.push("Matches their alternate number");
  }

  const phoneMatched = reasons.length > 0;

  const inFull = normalise(`${incoming.firstName} ${incoming.lastName || ""}`);
  const candFull = normalise(
    `${candidate.firstName} ${candidate.lastName || ""}`,
  );

  let nameMatched = false;
  if (inFull && inFull === candFull) {
    score += SCORE.EXACT_FULL_NAME;
    reasons.push("Same name");
    nameMatched = true;
  } else if (namesAreSimilar(inFull, candFull)) {
    score += SCORE.SIMILAR_NAME;
    reasons.push(
      `Similar name (${candidate.firstName} ${candidate.lastName || ""})`.trim(),
    );
    nameMatched = true;
  } else if (normalise(incoming.firstName) === normalise(candidate.firstName)) {
    score += SCORE.EXACT_FIRST_NAME;
    reasons.push("Same first name");
  }

  // See PHONE_AND_NAME.
  if (phoneMatched && nameMatched) {
    score += SCORE.PHONE_AND_NAME;
  }

  if (incoming.dateOfBirth && candidate.dateOfBirth) {
    if (sameDay(incoming.dateOfBirth, candidate.dateOfBirth)) {
      score += SCORE.EXACT_DOB;
      reasons.push("Same date of birth");
    }
  } else if (
    incoming.approximateAgeYears !== null &&
    incoming.approximateAgeYears !== undefined &&
    candidate.approximateAgeYears !== null &&
    candidate.approximateAgeYears !== undefined &&
    Math.abs(incoming.approximateAgeYears - candidate.approximateAgeYears) <= 1
  ) {
    score += SCORE.SAME_AGE;
    reasons.push("About the same age");
  }

  // Tie-breaker only; never scores on its own.
  if (
    incoming.gender &&
    candidate.gender &&
    incoming.gender === candidate.gender &&
    score > 0
  ) {
    score += SCORE.SAME_GENDER;
  }

  const inPin = String(incoming.address?.pincode || "").trim();
  const candPin = String(candidate.address?.pincode || "").trim();
  if (inPin && inPin === candPin && score > 0) {
    score += SCORE.SAME_ADDRESS_PIN;
    reasons.push("Same area");
  }

  return { score: Math.min(100, score), reasons };
}

/** Rank candidates and say whether registration needs confirmation. */
export function findDuplicates(incoming, candidates) {
  const scored = candidates
    .map((c) => {
      const { score, reasons } = scoreCandidate(incoming, c);
      return { candidate: c, score, reasons };
    })
    .filter((m) => m.score >= SURFACE_THRESHOLD)
    .sort((a, b) => b.score - a.score);

  return {
    matches: scored,
    blocking: scored.filter((m) => m.score >= BLOCK_THRESHOLD),
    mustConfirm: scored.some((m) => m.score >= BLOCK_THRESHOLD),
  };
}
