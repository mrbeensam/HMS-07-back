import test from "node:test";
import assert from "node:assert/strict";
import {
  parseRange,
  dayKeys,
  median,
  percentile,
  pct,
  toCsv,
} from "./reportRange.js";

const now = new Date("2026-09-14T12:00:00Z");

test("a range defaults to the last 30 days, ending today in the hospital's calendar", () => {
  const r = parseRange({ timeZone: "Asia/Kolkata", now });
  assert.equal(r.toDate, "2026-09-14");
  assert.equal(r.fromDate, "2026-08-16");
  assert.equal(r.days, 30);
});

/** September in Bengaluru, not September in UTC. */
test("the range runs midnight to midnight in the hospital's timezone", () => {
  const r = parseRange({
    from: "2026-09-01",
    to: "2026-09-30",
    timeZone: "Asia/Kolkata",
    now,
  });
  assert.equal(r.fromInstant.toISOString(), "2026-08-31T18:30:00.000Z");
  assert.equal(r.toInstantExclusive.toISOString(), "2026-09-30T18:30:00.000Z");
});

test("a backwards or over-long range is refused", () => {
  assert.throws(
    () => parseRange({ from: "2026-09-10", to: "2026-09-01", now }),
    /start date is after/,
  );
  assert.throws(
    () => parseRange({ from: "2024-01-01", to: "2026-01-01", now }),
    /at most 366 days/,
  );
});

test("day keys cover every date with no gaps", () => {
  assert.deepEqual(dayKeys("2026-02-27", "2026-03-02"), [
    "2026-02-27",
    "2026-02-28",
    "2026-03-01",
    "2026-03-02",
  ]);
});

test("median and percentiles", () => {
  assert.equal(median([5, 1, 3]), 3);
  assert.equal(median([4, 1, 3, 2]), 2);
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90), 9);
  assert.equal(median([]), null, "no data is null, not zero");
  assert.equal(pct(1, 3), 33.3);
  assert.equal(pct(1, 0), null);
});

test("CSV escapes commas, quotes and newlines", () => {
  const csv = toCsv(
    [{ name: 'Ward "A", east', count: 3 }],
    [
      { key: "name", label: "Ward" },
      { key: "count", label: "Count" },
    ],
  );
  assert.equal(csv, 'Ward,Count\r\n"Ward ""A"", east",3');
});

/** A name typed as a formula must not run when the export is opened. */
test("CSV neutralises spreadsheet formulas", () => {
  const csv = toCsv(
    [
      { name: '=HYPERLINK("http://evil")' },
      { name: "+1" },
      { name: "-2" },
      { name: "@SUM(A1)" },
    ],
    [{ key: "name", label: "Name" }],
  );
  const cells = csv.split("\r\n").slice(1);
  assert.ok(cells.every((c) => c.replace(/^"/, "").startsWith("'")));
});

test("CSV neutralises a formula hidden behind a tab or a full-width equals sign", () => {
  const csv = toCsv(
    [{ name: "\t=1+1" }, { name: "＝SUM(A1)" }],
    [{ key: "name", label: "Name" }],
  );
  const cells = csv.split("\r\n").slice(1);
  assert.ok(cells.every((c) => c.replace(/^"/, "").startsWith("'")));
});

test("CSV leaves real negative numbers as numbers, so the column still sums", () => {
  const csv = toCsv(
    [{ variance: -3 }, { variance: -0.5 }],
    [{ key: "variance", label: "Variance" }],
  );
  assert.equal(csv, "Variance\r\n-3\r\n-0.5");
});
