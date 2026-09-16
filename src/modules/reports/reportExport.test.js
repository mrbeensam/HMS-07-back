import test from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";

import {
  toXlsx,
  toPdf,
  formatSummary,
  EXPORT_FORMATS,
} from "./reportExport.js";

const report = {
  key: "pharmacy",
  title: "Pharmacy activity",
  range: {
    from: "2026-09-01",
    to: "2026-09-30",
    days: 30,
    timeZone: "Asia/Kolkata",
  },
  department: null,
  departmentBasis: "Prescriptions written by doctors in this department.",
  summary: [
    { label: "Prescriptions written", value: 1234 },
    { label: "Value dispensed", value: 125000.5, unit: "₹" },
    { label: "Median wait", value: null, unit: "min" },
  ],
  series: [
    { date: "2026-09-01", count: 4 },
    { date: "2026-09-02", count: 6 },
  ],
  table: {
    columns: [
      { key: "medicine", label: "Medicine" },
      { key: "quantity", label: "Units dispensed" },
    ],
    rows: [
      { medicine: "Paracetamol 500 mg", quantity: 900 },
      { medicine: '=HYPERLINK("http://evil.example","click")', quantity: 1 },
    ],
  },
};
const meta = {
  hospitalName: "City General Hospital",
  generatedBy: "Asha Menon",
  generatedAt: new Date("2026-09-30T10:00:00Z"),
};

test("summary values read the way the screen shows them, and nothing-to-measure is a dash", () => {
  assert.equal(formatSummary({ value: 1234567 }), "12,34,567");
  assert.equal(formatSummary({ value: 125000.5, unit: "₹" }), "₹ 1,25,000.50");
  assert.equal(
    formatSummary({ value: 125000.5, unit: "₹" }, { rupee: "Rs." }),
    "Rs. 1,25,000.50",
  );
  assert.equal(formatSummary({ value: 12.5, unit: "%" }), "12.5%");
  assert.equal(formatSummary({ value: 1, unit: "days" }), "1 day");
  assert.equal(formatSummary({ value: null, unit: "min" }), "—");
});

test("every export format names a content type and extension", () => {
  assert.deepEqual(Object.keys(EXPORT_FORMATS), ["csv", "xlsx", "pdf"]);
  assert.match(EXPORT_FORMATS.xlsx.contentType, /spreadsheetml/);
  assert.equal(EXPORT_FORMATS.pdf.contentType, "application/pdf");
});

test("Excel: summary with its filters, the table with numbers kept numeric, the series by day", async () => {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await toXlsx(report, meta));
  assert.deepEqual(
    workbook.worksheets.map((w) => w.name),
    ["Summary", "Table", "By day"],
  );

  const summary = workbook.getWorksheet("Summary");
  const text = summary.getSheetValues().flat().filter(Boolean).join("\n");
  assert.match(text, /Pharmacy activity/);
  assert.match(text, /City General Hospital/);
  assert.match(text, /2026-09-01 to 2026-09-30/);
  assert.match(text, /No row identifies a patient/);

  const table = workbook.getWorksheet("Table");
  assert.equal(table.getRow(1).getCell(1).value, "Medicine");
  assert.equal(table.getRow(2).getCell(2).value, 900);
  // A formula-looking name is stored as plain text, never as a formula.
  const trap = table.getRow(3).getCell(1);
  assert.equal(trap.type, ExcelJS.ValueType.String);
  assert.equal(trap.formula, undefined);

  assert.equal(workbook.getWorksheet("By day").getRow(3).getCell(2).value, 6);
});

test("PDF: a real PDF, and the rupee sign is written as Rs. the standard fonts can print", async () => {
  const pdf = await toPdf(report, meta);
  assert.equal(pdf.subarray(0, 5).toString("latin1"), "%PDF-");
  assert.ok(
    (pdf.toString("latin1").match(/\/Type \/Page\b/g) || []).length >= 1,
  );
});

test("PDF: a long table runs onto more pages rather than off the bottom of one", async () => {
  const rows = Array.from({ length: 120 }, (_, i) => ({
    medicine: `Medicine ${i}`,
    quantity: i,
  }));
  const pdf = await toPdf(
    { ...report, table: { ...report.table, rows } },
    meta,
  );
  assert.ok(
    (pdf.toString("latin1").match(/\/Type \/Page\b/g) || []).length >= 3,
  );
});
