import express from "express";
import { z } from "zod";
import { authenticate } from "../../middlewares/auth.js";
import { requirePermission } from "../../middlewares/role.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.js";
import { PERMISSIONS as P } from "../../config/roles.js";
import {
  objectIdSchema,
  calendarDateSchema,
  empty,
} from "../../utils/validationPrimitives.js";
import { reportsService, REPORTS } from "./reports.service.js";
import { toCsv } from "./reportRange.js";
import { EXPORT_FORMATS, toXlsx, toPdf } from "./reportExport.js";
import { auditService, AUDIT } from "../audit/audit.service.js";
import { sendSuccess } from "../../utils/response.js";
import { asyncHandler } from "../../utils/asyncHandler.js";

const runSchema = z.object({
  params: z.object({ key: z.enum(Object.keys(REPORTS)) }),
  query: z.object({
    from: calendarDateSchema.optional(),
    to: calendarDateSchema.optional(),
    departmentId: objectIdSchema.optional(),
    format: z.enum(["json", ...Object.keys(EXPORT_FORMATS)]).default("json"),
  }),
  body: empty,
});

const router = express.Router();
router.use(authenticate);
router.use(requirePermission(P.REPORTS_VIEW));

router.get(
  "/",
  asyncHandler(async (req, res) => {
    sendSuccess(res, { data: reportsService.available(req.user) });
  }),
);

router.get(
  "/:key",
  validateRequest(runSchema),
  asyncHandler(async (req, res) => {
    const { key } = req.validated.params;
    const { format, ...filters } = req.validated.query;
    const report = await reportsService.run(req.user, key, filters);
    const exported = EXPORT_FORMATS[format];

    auditService.record(req, {
      action: exported ? AUDIT.REPORT_EXPORT : AUDIT.REPORT_RUN,
      entityType: "Report",
      description: `${report.title}, ${report.range.from} to ${report.range.to}${report.department ? `, ${report.department.name}` : ""}${exported ? ` (${exported.label} export)` : ""}`,
      metadata: { key, ...filters, ...(exported ? { format } : {}) },
    });

    if (!exported) {
      sendSuccess(res, { data: report });
      return;
    }

    const filename = `${key}_${report.range.from}_${report.range.to}.${exported.extension}`;
    let body;
    if (format === "csv") {
      // A BOM so a spreadsheet reads ₹ and names correctly rather than as mojibake.
      body =
        String.fromCharCode(0xfeff) +
        toCsv(report.table.rows, report.table.columns);
    } else {
      const meta = {
        hospitalName: req.hospital?.name || "Hospital",
        generatedBy: req.user.name || req.user.email,
        generatedAt: new Date(),
      };
      body =
        format === "xlsx"
          ? await toXlsx(report, meta)
          : await toPdf(report, meta);
    }
    res.setHeader("Content-Type", exported.contentType);
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.send(body);
  }),
);

export default router;
