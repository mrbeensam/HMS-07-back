import { z } from "zod";
import {
  pageSchema,
  limitSchema,
  objectIdSchema,
  calendarDateSchema,
  empty,
} from "../../utils/validationPrimitives.js";
import { BILL_STATUSES, PAYMENT_METHODS } from "./billRules.js";

const rate = z.number().min(0).max(40);
const rupees = z.number().min(0).max(100_000_000);

// ---- Configuration ----------------------------------------------------------
export const updateSettingsSchema = z.object({
  body: z
    .object({
      taxRates: z
        .object({
          consultation: rate,
          room: rate,
          laboratory: rate,
          pharmacy: rate,
          procedure: rate,
        })
        .partial()
        .optional(),
      receiptFooter: z.string().trim().max(500).optional(),
    })
    .strict(),
  query: empty,
  params: empty,
});

export const listTariffSchema = z.object({
  query: z.object({
    includeInactive: z.enum(["true", "false"]).optional(),
  }),
  body: empty,
  params: empty,
});

export const createTariffSchema = z.object({
  body: z.object({
    code: z
      .string()
      .trim()
      .min(2)
      .max(20)
      .regex(/^[A-Za-z0-9_-]+$/),
    name: z.string().trim().min(2).max(120),
    category: z
      .enum(["procedure", "service", "registration", "other"])
      .default("procedure"),
    price: rupees,
    taxRate: rate.optional(),
  }),
  query: empty,
  params: empty,
});

export const updateTariffSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z
    .object({
      name: z.string().trim().min(2).max(120),
      price: rupees,
      taxRate: rate,
      isActive: z.boolean(),
    })
    .partial()
    .strict(),
  query: empty,
});

// ---- Bills ------------------------------------------------------------------
export const patientParamSchema = z.object({
  params: z.object({ patientId: objectIdSchema }),
  body: empty,
  query: empty,
});

/**
 * Strict, with no amount: charges compile from source records (section 7).
 * Client-sent lines or prices are refused, not silently dropped.
 */
export const generateSchema = z.object({
  body: z
    .object({
      patientId: objectIdSchema,
      billType: z.enum(["opd", "ipd"]),
      admissionId: objectIdSchema.optional(),
      notes: z.string().trim().max(500).optional(),
    })
    .strict()
    .refine((b) => b.billType !== "ipd" || b.admissionId, {
      message: "An inpatient bill is for a specific admission",
      path: ["admissionId"],
    }),
  query: empty,
  params: empty,
});

export const listBillsSchema = z.object({
  query: z.object({
    page: pageSchema,
    limit: limitSchema,
    status: z.enum(BILL_STATUSES).optional(),
    patientId: objectIdSchema.optional(),
    search: z.string().trim().max(60).optional(),
  }),
  body: empty,
  params: empty,
});

export const billIdParamSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: empty,
  query: empty,
});

export const addServiceSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z
    .object({
      tariffId: objectIdSchema,
      quantity: z.number().int().min(1).max(100).default(1),
      serviceDate: calendarDateSchema.optional(),
    })
    .strict(),
  query: empty,
});

export const removeLineSchema = z.object({
  params: z.object({ id: objectIdSchema, lineId: objectIdSchema }),
  body: z.object({
    reason: z
      .string()
      .trim()
      .min(5, "Say why this charge is coming off the bill")
      .max(300),
  }),
  query: empty,
});

export const discountRequestSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z.object({
    amount: z.number().positive().max(100_000_000),
    reason: z.string().trim().max(500),
  }),
  query: empty,
});

export const discountDecisionSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z.object({
    approve: z.boolean(),
    note: z.string().trim().max(300).optional(),
  }),
  query: empty,
});

export const creditNoteRequestSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z.object({
    amount: z.number().positive().max(100_000_000),
    reason: z.string().trim().max(500),
  }),
  query: empty,
});

export const creditNoteDecisionSchema = z.object({
  params: z.object({ id: objectIdSchema, creditNoteId: objectIdSchema }),
  body: z.object({
    approve: z.boolean(),
    note: z.string().trim().max(300).optional(),
  }),
  query: empty,
});

export const refundSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z.object({
    amount: z.number().positive().max(100_000_000),
    method: z.enum(PAYMENT_METHODS),
    reference: z.string().trim().max(60).optional(),
    reason: z.string().trim().max(300),
  }),
  query: empty,
});

export const refundIdParamSchema = z.object({
  params: z.object({ refundId: objectIdSchema }),
  body: empty,
  query: empty,
});

export const cancelDraftSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z.object({
    reason: z
      .string()
      .trim()
      .min(5, "Say why the draft is being cancelled")
      .max(300),
  }),
  query: empty,
});

// ---- Payments ---------------------------------------------------------------
export const paymentSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z.object({
    amount: z.number().positive().max(100_000_000),
    method: z.enum(PAYMENT_METHODS),
    reference: z.string().trim().max(60).optional(),
    bankName: z.string().trim().max(80).optional(),
    chequeDate: calendarDateSchema.optional(),
    note: z.string().trim().max(300).optional(),
  }),
  query: empty,
});

export const paymentIdParamSchema = z.object({
  params: z.object({ paymentId: objectIdSchema }),
  body: empty,
  query: empty,
});

export const voidPaymentSchema = z.object({
  params: z.object({ paymentId: objectIdSchema }),
  body: z.object({
    reason: z
      .string()
      .trim()
      .min(5, "Say why — a bounced cheque, a mistaken entry")
      .max(300),
  }),
  query: empty,
});
