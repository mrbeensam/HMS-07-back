import { z } from "zod";
import {
  pageSchema,
  limitSchema,
  objectIdSchema,
  booleanQuerySchema,
  genderSchema,
  empty,
} from "../../utils/validationPrimitives.js";

const codeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9-]{2,10}$/, "2–10 letters, digits or hyphens");

const WARD_TYPES = [
  "general",
  "icu",
  "hdu",
  "emergency",
  "maternity",
  "paediatric",
  "isolation",
  "private",
];

export const createWardSchema = z.object({
  body: z.object({
    name: z.string().trim().min(2).max(80),
    code: codeSchema,
    departmentId: objectIdSchema.nullable().optional(),
    type: z.enum(WARD_TYPES).optional(),
    gender: z.enum(["male", "female", "mixed"]).optional(),
    floor: z.string().trim().max(20).optional(),
    dailyCharge: z.number().min(0).max(1_000_000).optional(),
  }),
  query: empty,
  params: empty,
});

export const updateWardSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z
    .object({
      name: z.string().trim().min(2).max(80).optional(),
      departmentId: objectIdSchema.nullable().optional(),
      type: z.enum(WARD_TYPES).optional(),
      gender: z.enum(["male", "female", "mixed"]).optional(),
      floor: z.string().trim().max(20).optional(),
      dailyCharge: z.number().min(0).max(1_000_000).optional(),
      isActive: z.boolean().optional(),
    })
    .refine((b) => Object.keys(b).length > 0, { message: "Nothing to update" }),
  query: empty,
});

export const listWardsSchema = z.object({
  query: z.object({
    page: pageSchema,
    limit: limitSchema,
    search: z.string().trim().max(80).optional(),
    type: z.enum(WARD_TYPES).optional(),
    isActive: booleanQuerySchema,
  }),
  body: empty,
  params: empty,
});

export const createRoomSchema = z.object({
  body: z.object({
    wardId: objectIdSchema,
    number: z.string().trim().min(1).max(20),
    type: z
      .enum(["general", "semi-private", "private", "deluxe", "icu"])
      .optional(),
    dailyCharge: z.number().min(0).max(1_000_000).optional(),
  }),
  query: empty,
  params: empty,
});

export const listRoomsSchema = z.object({
  query: z.object({
    page: pageSchema,
    limit: limitSchema,
    wardId: objectIdSchema.optional(),
  }),
  body: empty,
  params: empty,
});

const bedFeatures = {
  dailyCharge: z.number().min(0).max(1_000_000).optional(),
  hasOxygen: z.boolean().optional(),
  hasVentilator: z.boolean().optional(),
  hasMonitor: z.boolean().optional(),
};

export const updateRoomSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z
    .object({
      type: z
        .enum(["general", "semi-private", "private", "deluxe", "icu"])
        .optional(),
      dailyCharge: z.number().min(0).max(1_000_000).optional(),
      isActive: z.boolean().optional(),
    })
    .strict()
    .refine((b) => Object.keys(b).length > 0, { message: "Nothing to update" }),
  query: empty,
});

/** A bed's number is part of every admission and movement that named it, so it stays. */
export const updateBedSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z
    .object({ ...bedFeatures, isActive: z.boolean().optional() })
    .strict()
    .refine((b) => Object.keys(b).length > 0, { message: "Nothing to update" }),
  query: empty,
});

export const createBedSchema = z.object({
  body: z.object({
    roomId: objectIdSchema,
    number: z.string().trim().min(1).max(20),
    ...bedFeatures,
  }),
  query: empty,
  params: empty,
});

export const createBedsBulkSchema = z.object({
  body: z
    .object({
      roomId: objectIdSchema,
      prefix: z.string().trim().max(10).optional(),
      from: z.number().int().min(1).max(9999),
      to: z.number().int().min(1).max(9999),
      ...bedFeatures,
    })
    .refine((b) => b.to >= b.from, {
      message: "The last number must not be lower than the first",
      path: ["to"],
    })
    // An unbounded range would let one request create ten thousand beds and
    // hold the event loop while it did.
    .refine((b) => b.to - b.from < 200, {
      message: "Add at most 200 beds at a time",
      path: ["to"],
    }),
  query: empty,
  params: empty,
});

export const listBedsSchema = z.object({
  query: z.object({
    page: pageSchema,
    limit: limitSchema,
    wardId: objectIdSchema.optional(),
    roomId: objectIdSchema.optional(),
    status: z
      .enum(["available", "occupied", "reserved", "maintenance"])
      .optional(),
  }),
  body: empty,
  params: empty,
});

export const setBedStatusSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z.object({
    // `occupied` is absent on purpose. A bed is occupied by admitting a
    // patient, never by asserting it here.
    status: z.enum(["available", "reserved", "maintenance"]),
    maintenanceNote: z.string().trim().max(200).optional(),
  }),
  query: empty,
});

export const selectableBedsSchema = z.object({
  query: z.object({
    wardId: objectIdSchema.optional(),
    gender: genderSchema.optional(),
  }),
  body: empty,
  params: empty,
});

export const idParamSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  query: empty,
  body: empty,
});
