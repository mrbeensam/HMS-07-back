import { z } from "zod";
import {
  pageSchema,
  limitSchema,
  objectIdSchema,
  booleanQuerySchema,
  empty,
} from "../../utils/validationPrimitives.js";

const codeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9-]{2,10}$/, "2–10 letters, digits or hyphens");

export const createDepartmentSchema = z.object({
  body: z.object({
    name: z.string().trim().min(2).max(80),
    code: codeSchema,
    description: z.string().trim().max(300).optional(),
    isClinical: z.boolean().optional(),
    headOfDepartmentId: objectIdSchema.nullable().optional(),
    consultationFee: z.number().min(0).max(1_000_000).optional(),
    opdTimings: z.string().trim().max(200).optional(),
  }),
  query: empty,
  params: empty,
});

export const updateDepartmentSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z
    .object({
      name: z.string().trim().min(2).max(80).optional(),
      code: codeSchema.optional(),
      description: z.string().trim().max(300).optional(),
      isClinical: z.boolean().optional(),
      headOfDepartmentId: objectIdSchema.nullable().optional(),
      consultationFee: z.number().min(0).max(1_000_000).optional(),
      opdTimings: z.string().trim().max(200).optional(),
      isActive: z.boolean().optional(),
    })
    .refine((b) => Object.keys(b).length > 0, { message: "Nothing to update" }),
  query: empty,
});

export const listDepartmentsSchema = z.object({
  query: z.object({
    page: pageSchema,
    limit: limitSchema,
    search: z.string().trim().max(80).optional(),
    isClinical: booleanQuerySchema,
    isActive: booleanQuerySchema,
  }),
  body: empty,
  params: empty,
});

export const departmentIdParamSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  query: empty,
  body: empty,
});
