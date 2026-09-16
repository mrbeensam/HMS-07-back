import { z } from "zod";
import { objectIdSchema, empty } from "../../utils/validationPrimitives.js";

export const queueSchema = z.object({
  query: z.object({
    urgency: z.enum(["routine", "urgent", "stat"]).optional(),
    search: z.string().trim().max(60).optional(),
  }),
  body: empty,
  params: empty,
});

export const prescriptionIdParamSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: empty,
  query: empty,
});

export const dispenseSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z.object({
    /** PH-03. Boolean, not literal `true`, so the service refuses `false` with its own error code. */
    allergiesAcknowledged: z.boolean(),
    /** Echoed from the dispensing context. See dispenseRules.allergyFingerprint. */
    allergyFingerprint: z.string().trim().min(8).max(64),
    note: z.string().trim().max(500).optional(),
    lines: z
      .array(
        z.object({
          lineId: objectIdSchema,
          /** Quantities are per batch only, so batch and expiry are always recorded (PH-04). */
          allocations: z
            .array(
              z.object({
                batchId: objectIdSchema,
                quantity: z
                  .number()
                  .int("Quantities are whole units")
                  .min(1)
                  .max(100_000),
              }),
            )
            .min(1, "Choose a batch"),
        }),
      )
      .min(1, "Choose at least one medicine to dispense")
      .max(30),
  }),
  query: empty,
});
