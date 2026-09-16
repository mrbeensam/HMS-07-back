import ExcelJS from "exceljs";
import PDFDocument from "pdfkit";

/**
 * US-41: a report as an Excel workbook or a PDF.
 *
 * Both are built from the same object the screen draws and the CSV carries —
 * summary, day-by-day series, table — so the formats cannot disagree about a
 * number. Like every report, neither names a patient; both say so on the page,
 * because an export is read by people who never saw the screen that promised it.
 */

const INR = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
const RUPEES = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const EXPORT_FORMATS = Object.freeze({
  csv: { contentType: "text/csv; charset=utf-8", extension: "csv", label: "CSV" },
  xlsx: {
    contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    extension: "xlsx",
    label: "Excel",
  },
  pdf: { contentType: "application/pdf", extension: "pdf", label: "PDF" },
});

const AGGREGATE_NOTICE = "Aggregate figures only. No row identifies a patient.";

/** "12 Sept 2026, 14:05" in the hospital's own zone. */
export function generatedAtText(date, timeZone) {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone,
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

/**
 * A summary value as a reader should see it. Null is "nothing to measure" —
 * a median of no waits — and is shown as a dash so it never reads as zero.
 */
export function formatSummary({ value, unit }, { rupee = "₹" } = {}) {
  if (value === null || value === undefined) return "—";
  switch (unit) {
    case "₹":
      return `${rupee} ${RUPEES.format(value)}`;
    case "%":
      return `${INR.format(value)}%`;
    case "min":
      return `${INR.format(value)} min`;
    case "days":
      return `${INR.format(value)} ${value === 1 ? "day" : "days"}`;
    default:
      return INR.format(value);
  }
}

function headerLines(report, meta) {
  return [
    meta.hospitalName,
    `${report.range.from} to ${report.range.to} · ${report.range.days} ${report.range.days === 1 ? "day" : "days"} · ${report.range.timeZone}`,
    `Department: ${report.department?.name ?? "All departments"}`,
    ...(report.department ? [`What the department filter counts: ${report.departmentBasis}`] : []),
    `Generated ${generatedAtText(meta.generatedAt, report.range.timeZone)} by ${meta.generatedBy}`,
    AGGREGATE_NOTICE,
  ];
}

// ---------------------------------------------------------------------------
// Excel
// ---------------------------------------------------------------------------

/**
 * Three sheets: the summary with the filters it was run with, the table, and
 * the day-by-day series. Numbers stay numbers so a column still sums.
 *
 * Text is written as text cells. ExcelJS only writes a formula when handed a
 * `{ formula }` object, so a department named "=HYPERLINK(...)" is inert here —
 * the protection the CSV needs its apostrophe for.
 */
export async function toXlsx(report, meta) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = meta.hospitalName;
  workbook.created = meta.generatedAt;
  workbook.title = report.title;

  const bold = { bold: true };

  const summary = workbook.addWorksheet("Summary");
  summary.columns = [{ width: 48 }, { width: 22 }, { width: 10 }];
  summary.addRow([report.title]).font = { bold: true, size: 14 };
  for (const line of headerLines(report, meta)) summary.addRow([line]);
  summary.addRow([]);
  summary.addRow(["Measure", "Value", "Unit"]).font = bold;
  for (const item of report.summary) {
    // Null stays a visible dash, never an empty cell a formula would read as zero.
    summary.addRow([item.label, item.value ?? "—", item.unit ?? ""]);
  }

  const columns = report.table.columns;
  const table = workbook.addWorksheet("Table");
  table.columns = columns.map((c) => ({
    header: c.label,
    key: c.key,
    width: Math.min(Math.max(c.label.length + 4, 12), 40),
  }));
  table.getRow(1).font = bold;
  table.views = [{ state: "frozen", ySplit: 1 }];
  for (const r of report.table.rows) {
    table.addRow(Object.fromEntries(columns.map((c) => [c.key, r[c.key] ?? null])));
  }
  if (columns.length) {
    table.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
  }

  if (report.series?.length) {
    const fields = Object.keys(report.series[0]).filter((k) => k !== "date");
    const series = workbook.addWorksheet("By day");
    series.columns = [
      { header: "Date", key: "date", width: 14 },
      ...fields.map((f) => ({ header: f, key: f, width: 16 })),
    ];
    series.getRow(1).font = bold;
    series.views = [{ state: "frozen", ySplit: 1 }];
    for (const point of report.series) series.addRow(point);
  }

  return Buffer.from(await workbook.xlsx.writeBuffer());
}

// ---------------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------------

/**
 * The standard PDF fonts carry Windows-1252 only, which has no rupee sign; a
 * "₹" would print as a stray glyph. "Rs." is how a printed Indian invoice
 * writes it anyway.
 */
const pdfText = (value) => String(value ?? "").replace(/₹/g, "Rs.");

function cellText(key, value) {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "number") return INR.format(value);
  return pdfText(value);
}

/**
 * A4, landscape when the table is wide. The table header repeats on every
 * page and every page carries its number and the no-patient notice, because a
 * printed page gets separated from the first one.
 */
export function toPdf(report, meta) {
  return new Promise((resolve, reject) => {
    const columns = report.table.columns;
    const landscape = columns.length > 5;
    const doc = new PDFDocument({
      size: "A4",
      layout: landscape ? "landscape" : "portrait",
      margins: { top: 40, bottom: 50, left: 40, right: 40 },
      bufferPages: true,
      info: { Title: pdfText(report.title), Author: pdfText(meta.hospitalName), Creator: "HMS" },
    });

    const chunks = [];
    doc.on("data", (c) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const left = doc.page.margins.left;
    const width = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const bottom = () => doc.page.height - doc.page.margins.bottom;
    const ink = "#1F2937";
    const muted = "#6B7280";
    const rule = "#D1D5DB";

    // ---- Heading --------------------------------------------------------
    doc.fillColor(ink).font("Helvetica-Bold").fontSize(16).text(pdfText(meta.hospitalName), left, doc.y, { width });
    doc.moveDown(0.2);
    doc.font("Helvetica-Bold").fontSize(13).text(pdfText(report.title), { width });
    doc.moveDown(0.3);
    doc.font("Helvetica").fontSize(9).fillColor(muted);
    for (const line of headerLines(report, meta).slice(1)) doc.text(pdfText(line), { width });
    doc.moveDown(0.8);

    // ---- Summary, two columns of label and value ------------------------
    doc.fillColor(ink).font("Helvetica-Bold").fontSize(11).text("Summary", left, doc.y, { width });
    doc.moveDown(0.3);
    const pairWidth = width / 2;
    const summaryRowHeight = 18;
    report.summary.forEach((item, i) => {
      const column = i % 2;
      if (column === 0 && doc.y + summaryRowHeight > bottom()) doc.addPage();
      const y = column === 0 ? doc.y : doc.y - summaryRowHeight;
      const x = left + column * pairWidth;
      doc.font("Helvetica").fontSize(9).fillColor(muted).text(pdfText(item.label), x, y + 4, { width: pairWidth * 0.62, lineBreak: false, ellipsis: true });
      doc.font("Helvetica-Bold").fontSize(9).fillColor(ink).text(formatSummary(item, { rupee: "Rs." }), x + pairWidth * 0.62, y + 4, { width: pairWidth * 0.34, align: "right", lineBreak: false });
      doc.moveTo(x, y + summaryRowHeight).lineTo(x + pairWidth - 8, y + summaryRowHeight).strokeColor(rule).lineWidth(0.5).stroke();
      doc.y = y + summaryRowHeight;
    });
    if (report.summary.length % 2 === 1) doc.y += 0;
    doc.moveDown(1);

    // ---- Table ----------------------------------------------------------
    const numeric = columns.map((c) => report.table.rows.some((r) => typeof r[c.key] === "number"));
    // The first (label) column gets twice a numeric column's share.
    const weights = columns.map((_, i) => (numeric[i] ? 1 : 2));
    const unit = width / weights.reduce((a, b) => a + b, 0);
    const widths = weights.map((w) => w * unit);
    const rowHeight = 18;
    const pad = 4;

    const drawHeader = () => {
      const y = doc.y;
      doc.rect(left, y, width, rowHeight).fill("#F3F4F6");
      let x = left;
      columns.forEach((c, i) => {
        doc.fillColor(ink).font("Helvetica-Bold").fontSize(8).text(pdfText(c.label), x + pad, y + 5, {
          width: widths[i] - pad * 2,
          align: numeric[i] ? "right" : "left",
          lineBreak: false,
          ellipsis: true,
        });
        x += widths[i];
      });
      doc.y = y + rowHeight;
    };

    doc.fillColor(ink).font("Helvetica-Bold").fontSize(11).text("Detail", left, doc.y, { width });
    doc.moveDown(0.3);

    if (report.table.rows.length === 0) {
      doc.font("Helvetica").fontSize(9).fillColor(muted).text("No activity in this range.", left, doc.y, { width });
    } else {
      if (doc.y + rowHeight * 2 > bottom()) doc.addPage();
      drawHeader();
      report.table.rows.forEach((r) => {
        if (doc.y + rowHeight > bottom()) {
          doc.addPage();
          drawHeader();
        }
        const y = doc.y;
        let x = left;
        columns.forEach((c, i) => {
          doc.fillColor(ink).font("Helvetica").fontSize(8).text(cellText(c.key, r[c.key]), x + pad, y + 5, {
            width: widths[i] - pad * 2,
            align: numeric[i] ? "right" : "left",
            lineBreak: false,
            ellipsis: true,
          });
          x += widths[i];
        });
        doc.moveTo(left, y + rowHeight).lineTo(left + width, y + rowHeight).strokeColor(rule).lineWidth(0.5).stroke();
        doc.y = y + rowHeight;
      });
    }

    // ---- Footer on every page -----------------------------------------
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i += 1) {
      doc.switchToPage(i);
      // Written inside the bottom margin; lifting the margin for the footer
      // stops pdfkit treating it as overflow and starting a new page.
      const saved = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;
      doc.font("Helvetica").fontSize(7.5).fillColor(muted).text(
        pdfText(`${report.title} · ${meta.hospitalName} · ${AGGREGATE_NOTICE} · Page ${i + 1} of ${range.count}`),
        left,
        doc.page.height - 32,
        { width, align: "center", lineBreak: false },
      );
      doc.page.margins.bottom = saved;
    }

    doc.end();
  });
}
