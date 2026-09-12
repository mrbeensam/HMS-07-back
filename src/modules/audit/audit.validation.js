import { z } from "zod";
import {
  pageSchema,
  limitSchema,
  objectIdSchema,
  empty,
} from "../../utils/validationPrimitives.js";

export const listAuditSchema = z.object({
  query: z.object({
    page: pageSchema,
    limit: limitSchema,
    userId: objectIdSchema.optional(),
    patientId: objectIdSchema.optional(),
    action: z.string().trim().max(60).optional(),
    entityType: z.string().trim().max(40).optional(),
    outcome: z.enum(["success", "failure", "denied"]).optional(),
    breakGlass: z
      .enum(["true", "false"])
      .transform((v) => v === "true")
      .optional(),
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
  }),
  body: empty,
  params: empty,
});

export const patientAuditSchema = z.object({
  params: z.object({ patientId: objectIdSchema }),
  query: z.object({ page: pageSchema, limit: limitSchema }),
  body: empty,
});
