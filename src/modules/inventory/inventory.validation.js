import { z } from "zod";
import {
  pageSchema,
  limitSchema,
  objectIdSchema,
  calendarDateSchema,
  empty,
} from "../../utils/validationPrimitives.js";
import { LOCATIONS } from "./inventory.model.js";

const locationSchema = z.enum(LOCATIONS);
const categorySchema = z.enum([
  "medicine",
  "consumable",
  "surgical",
  "equipment",
  "other",
]);
const wholeQuantity = z
  .number()
  .int("Quantities are whole units")
  .min(1)
  .max(1_000_000);

// ---- Items ------------------------------------------------------------------
export const listItemsSchema = z.object({
  query: z.object({
    search: z.string().trim().max(80).optional(),
    category: categorySchema.optional(),
    location: locationSchema.optional(),
    lowOnly: z.enum(["true", "false"]).optional(),
  }),
  body: empty,
  params: empty,
});

export const itemIdParamSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: empty,
  query: empty,
});

export const createItemSchema = z.object({
  body: z
    .object({
      code: z
        .string()
        .trim()
        .min(2)
        .max(30)
        .regex(/^[A-Za-z0-9_-]+$/, "Letters, digits, dash and underscore"),
      name: z.string().trim().min(2).max(160),
      category: categorySchema.optional(),
      medicineId: objectIdSchema.optional(),
      unit: z.string().trim().min(1).max(30).default("unit"),
      reorderLevel: z.number().int().min(0).max(1_000_000).default(0),
      unitPrice: z.number().min(0).max(10_000_000).nullable().optional(),
    })
    .strict(),
  query: empty,
  params: empty,
});

/**
 * Strict, with no quantity field: stock moves only through recorded events (section 7).
 * Sending `quantityOnHand` is refused, not silently ignored.
 */
export const updateItemSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z
    .object({
      name: z.string().trim().min(2).max(160).optional(),
      unit: z.string().trim().min(1).max(30).optional(),
      reorderLevel: z.number().int().min(0).max(1_000_000).optional(),
      isActive: z.boolean().optional(),
      unitPrice: z.number().min(0).max(10_000_000).nullable().optional(),
    })
    .strict(),
  query: empty,
});

// ---- Suppliers --------------------------------------------------------------
export const listSuppliersSchema = z.object({
  query: z.object({ search: z.string().trim().max(80).optional() }),
  body: empty,
  params: empty,
});

export const createSupplierSchema = z.object({
  body: z.object({
    name: z.string().trim().min(2).max(160),
    gstin: z
      .string()
      .trim()
      .regex(/^[0-9A-Za-z]{15}$/, "A GSTIN is 15 letters and digits")
      .optional()
      .or(z.literal("")),
    contactName: z.string().trim().max(120).optional(),
    phone: z.string().trim().max(20).optional(),
    email: z.string().trim().email().optional().or(z.literal("")),
    address: z.string().trim().max(400).optional(),
  }),
  query: empty,
  params: empty,
});

// ---- IN-01: receiving -------------------------------------------------------
export const receiveSchema = z.object({
  body: z.object({
    location: locationSchema,
    supplierId: objectIdSchema,
    invoiceNumber: z
      .string()
      .trim()
      .min(1, "Enter the supplier's invoice number")
      .max(60),
    invoiceDate: calendarDateSchema.optional(),
    lines: z
      .array(
        z.object({
          itemId: objectIdSchema,
          batchNumber: z
            .string()
            .trim()
            .min(1, "Enter the batch number")
            .max(40),
          /** As printed: "03/2027" or "2027-03-31". Parsed by stockRules.normaliseExpiry. */
          expiry: z.string().trim().min(4, "Enter the expiry date").max(10),
          quantity: wholeQuantity,
          unitCost: z.number().min(0).max(10_000_000).optional(),
        }),
      )
      .min(1, "Add at least one item")
      .max(100),
  }),
  query: empty,
  params: empty,
});

// ---- IN-02: issuing ---------------------------------------------------------
export const issueSchema = z.object({
  body: z.object({
    fromLocation: locationSchema,
    destination: z.discriminatedUnion("type", [
      z.object({ type: z.literal("department"), departmentId: objectIdSchema }),
      z.object({ type: z.literal("pharmacy") }),
    ]),
    /** IN-02: "both staff names". The issuer is the signed-in user. */
    receivedByName: z
      .string()
      .trim()
      .min(2, "Who received the stock?")
      .max(120),
    note: z.string().trim().max(500).optional(),
    lines: z
      .array(
        z.object({
          itemId: objectIdSchema.optional(),
          batchId: objectIdSchema,
          quantity: wholeQuantity,
        }),
      )
      .min(1)
      .max(100),
  }),
  query: empty,
  params: empty,
});

export const disposeSchema = z.object({
  body: z.object({
    batchId: objectIdSchema,
    quantity: wholeQuantity,
    reason: z
      .string()
      .trim()
      .min(5, "Say why — expired, damaged, recalled")
      .max(500),
  }),
  query: empty,
  params: empty,
});

// ---- IN-04 ------------------------------------------------------------------
export const movementsSchema = z.object({
  query: z.object({
    page: pageSchema,
    limit: limitSchema,
    itemId: objectIdSchema.optional(),
    batchId: objectIdSchema.optional(),
    type: z
      .enum([
        "receipt",
        "issue",
        "transfer_out",
        "transfer_in",
        "dispense",
        "disposal",
      ])
      .optional(),
    reference: z.string().trim().max(30).optional(),
  }),
  body: empty,
  params: empty,
});
