import test from "node:test";
import assert from "node:assert/strict";
import {
  scoreCandidate,
  findDuplicates,
  namesAreSimilar,
  editDistance,
  normalisePhone,
  BLOCK_THRESHOLD,
  SURFACE_THRESHOLD,
} from "./duplicateMatch.js";

const existing = {
  patientId: "P-000001",
  firstName: "Sanjay",
  lastName: "Kumar",
  mobile: "9876543210",
  alternatePhone: "9812345678",
  gender: "male",
  dateOfBirth: new Date("1985-06-15"),
  address: { pincode: "560025" },
};

test("phone numbers compare on their last ten digits", () => {
  assert.equal(normalisePhone("+91 98765 43210"), "9876543210");
  assert.equal(normalisePhone("09876543210"), "9876543210");
  assert.equal(normalisePhone("9876543210"), "9876543210");
  assert.equal(normalisePhone(""), "");
  assert.equal(normalisePhone(null), "");
});

test("the same person re-registering is caught and blocked", () => {
  const { score, reasons } = scoreCandidate(
    {
      firstName: "Sanjay",
      lastName: "Kumar",
      mobile: "9876543210",
      gender: "male",
      dateOfBirth: new Date("1985-06-15"),
    },
    existing,
  );
  assert.ok(
    score >= BLOCK_THRESHOLD,
    `expected a blocking score, got ${score}`,
  );
  assert.ok(reasons.includes("Same mobile number"));
  assert.ok(reasons.includes("Same name"));
});

// The duplicates a hospital actually creates are not exact — they are the same
// person typed slightly differently by a different clerk.
test("a transliteration variant on the same number is caught", () => {
  const { score, reasons } = scoreCandidate(
    {
      firstName: "Sanjai",
      lastName: "Kumar",
      mobile: "9876543210",
      gender: "male",
    },
    existing,
  );
  assert.ok(
    score >= BLOCK_THRESHOLD,
    `expected a blocking score, got ${score}`,
  );
  assert.ok(reasons.some((r) => r.startsWith("Similar name")));
});

test("a family member sharing a phone is surfaced but not blocked", () => {
  // Same household, same number, different person. Blocking here would stop a
  // hospital registering a wife on her husband's number, which is extremely
  // common and would be worked around by typing a fake number.
  const { score } = scoreCandidate(
    {
      firstName: "Lakshmi",
      lastName: "Devi",
      mobile: "9876543210",
      gender: "female",
      dateOfBirth: new Date("1990-02-20"),
    },
    existing,
  );
  assert.ok(score >= SURFACE_THRESHOLD, `should be surfaced, got ${score}`);
  assert.ok(score < BLOCK_THRESHOLD, `should not be blocked, got ${score}`);
});

test("a namesake on a different number is not blocked", () => {
  const { score } = scoreCandidate(
    {
      firstName: "Sanjay",
      lastName: "Kumar",
      mobile: "9000000001",
      gender: "male",
      dateOfBirth: new Date("1972-01-01"),
    },
    existing,
  );
  assert.ok(
    score < BLOCK_THRESHOLD,
    `a namesake must not be blocked, got ${score}`,
  );
});

test("an unrelated patient scores below the surfacing line", () => {
  const { score } = scoreCandidate(
    {
      firstName: "Meera",
      lastName: "Pillai",
      mobile: "9000000002",
      gender: "female",
    },
    existing,
  );
  assert.ok(
    score < SURFACE_THRESHOLD,
    `should not be surfaced at all, got ${score}`,
  );
});

test("a matching ABHA number settles it outright", () => {
  const { score, reasons } = scoreCandidate(
    {
      firstName: "Totally",
      lastName: "Different",
      mobile: "9000000003",
      abhaNumber: "12345678901234",
    },
    { ...existing, abhaNumber: "12345678901234" },
  );
  assert.equal(score, 100);
  assert.deepEqual(reasons, ["Same ABHA number"]);
});

test("gender alone never drags an unrelated record over the line", () => {
  const { score } = scoreCandidate(
    {
      firstName: "Zzzz",
      lastName: "Qqqq",
      mobile: "9000000004",
      gender: "male",
    },
    existing,
  );
  assert.equal(score, 0);
});

test("an alternate-number match is weighed, but less than the primary", () => {
  const primary = scoreCandidate(
    { firstName: "Sanjay", lastName: "Kumar", mobile: "9876543210" },
    existing,
  ).score;
  const alternate = scoreCandidate(
    { firstName: "Sanjay", lastName: "Kumar", mobile: "9812345678" },
    existing,
  ).score;
  assert.ok(
    alternate > 0,
    "an alternate-number match should count for something",
  );
  assert.ok(
    alternate < primary,
    "it should count for less than the primary number",
  );
});

test("findDuplicates ranks, filters and reports whether to block", () => {
  const candidates = [
    existing,
    {
      ...existing,
      patientId: "P-000002",
      firstName: "Meera",
      lastName: "Pillai",
      mobile: "9111111111",
      alternatePhone: "",
    },
    {
      ...existing,
      patientId: "P-000003",
      firstName: "Sanjay",
      lastName: "Kumar",
      mobile: "9222222222",
      alternatePhone: "",
      dateOfBirth: null,
    },
  ];

  const result = findDuplicates(
    {
      firstName: "Sanjay",
      lastName: "Kumar",
      mobile: "9876543210",
      gender: "male",
      dateOfBirth: new Date("1985-06-15"),
    },
    candidates,
  );

  assert.equal(result.mustConfirm, true);
  assert.equal(result.blocking.length, 1);
  assert.equal(result.blocking[0].candidate.patientId, "P-000001");
  // Highest first, so the desk sees the most likely match at the top.
  assert.ok(
    result.matches[0].score >= result.matches[result.matches.length - 1].score,
  );
  // The unrelated patient is filtered out entirely.
  assert.ok(!result.matches.some((m) => m.candidate.patientId === "P-000002"));
});

test("no candidates means nothing to confirm", () => {
  const result = findDuplicates(
    { firstName: "New", lastName: "Patient", mobile: "9333333333" },
    [],
  );
  assert.equal(result.mustConfirm, false);
  assert.deepEqual(result.matches, []);
});

test("edit distance behaves", () => {
  assert.equal(editDistance("sanjay", "sanjay"), 0);
  assert.equal(editDistance("sanjay", "sanjai"), 1);
  assert.equal(editDistance("fatima", "fathima"), 1);
  assert.equal(editDistance("", "abc"), 3);
});

test("name similarity scales with length", () => {
  // A one-letter difference in a short name is a different name.
  assert.equal(namesAreSimilar("ram", "raj"), true); // 3 chars, 1 edit allowed
  assert.equal(namesAreSimilar("ram", "sita"), false);
  assert.equal(namesAreSimilar("krishnan", "krishnun"), true);
  assert.equal(namesAreSimilar("venkateswara", "venkateshwara"), true);
  assert.equal(namesAreSimilar("sanjay kumar", "meera pillai"), false);
});

test("missing values never crash the scorer", () => {
  assert.doesNotThrow(() => scoreCandidate({}, existing));
  assert.doesNotThrow(() => scoreCandidate({ firstName: "A" }, {}));
  assert.doesNotThrow(() => scoreCandidate({}, {}));
});
