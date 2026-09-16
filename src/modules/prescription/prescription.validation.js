import { z } from "zod";
import {
  pageSchema,
  limitSchema,
  objectIdSchema,
  empty,
} from "../../utils/validationPrimitives.js";

const lineSchema = z.object({
  medicineId: objectIdSchema,
  dose: z.string().trim().min(1, "Enter a dose").max(60),
  frequency: z.string().trim().min(1, "Enter a frequency").max(60),
  durationDays: z.coerce.number().int().min(1).max(365).nullable().optional(),
  route: z
    .enum([
      "oral",
      "iv",
      "im",
      "sc",
      "topical",
      "inhaled",
      "rectal",
      "ophthalmic",
      "otic",
      "nasal",
      "other",
    ])
    .optional(),
  instructions: z.string().trim().max(300).optional(),
  quantity: z.coerce.number().int().min(1).max(1000).nullable().optional(),
  /** Required by the service when this line raised a critical alert (validation cannot see that). */
  overrideReason: z.string().trim().max(500).optional(),
});

export const checkPrescriptionSchema = z.object({
  body: z.object({
    patientId: objectIdSchema,
    lines: z
      .array(
        z.object({ id: z.string().optional(), medicineId: objectIdSchema }),
      )
      .min(1)
      .max(30),
  }),
  query: empty,
  params: empty,
});

export const createPrescriptionSchema = z.object({
  body: z.object({
    patientId: objectIdSchema,
    consultationId: objectIdSchema.optional(),
    admissionId: objectIdSchema.optional(),
    lines: z.array(lineSchema).min(1, "Add at least one medicine").max(30),
    notes: z.string().trim().max(1000).optional(),
    urgency: z.enum(["routine", "urgent", "stat"]).optional(),
  }),
  query: empty,
  params: empty,
});

export const listPrescriptionsSchema = z.object({
  query: z.object({
    page: pageSchema,
    limit: limitSchema,
    patientId: objectIdSchema.optional(),
    doctorId: objectIdSchema.optional(),
    status: z
      .enum([
        "created",
        "pending_dispensing",
        "partially_dispensed",
        "dispensed",
        "cancelled",
      ])
      .optional(),
    urgency: z.enum(["routine", "urgent", "stat"]).optional(),
  }),
  body: empty,
  params: empty,
});

export const cancelPrescriptionSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z.object({ reason: z.string().trim().max(300).optional() }),
  query: empty,
});

export const prescriptionIdParamSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  query: empty,
  body: empty,
});

// ---- Formulary --------------------------------------------------------------
export const listMedicinesSchema = z.object({
  query: z.object({
    page: pageSchema,
    limit: limitSchema,
    search: z.string().trim().max(80).optional(),
    schedule: z.enum(["", "H", "H1", "X", "G"]).optional(),
    /** Honoured only for formulary managers; prescribers never see retired medicines. */
    includeInactive: z.enum(["true", "false"]).optional(),
  }),
  body: empty,
  params: empty,
});

const medicineFields = {
  name: z.string().trim().min(1).max(120),
  genericName: z.string().trim().max(160).optional(),
  /** Required: allergy checks match on ingredients, so combination drugs must list them all. */
  ingredients: z.array(z.string().trim().min(1).max(80)).min(1).max(10),
  allergyGroups: z.array(z.string().trim().max(40)).max(10).optional(),
  form: z
    .enum([
      "tablet",
      "capsule",
      "syrup",
      "suspension",
      "injection",
      "infusion",
      "cream",
      "ointment",
      "drops",
      "inhaler",
      "patch",
      "sachet",
      "other",
    ])
    .optional(),
  strength: z.string().trim().max(60).optional(),
  route: z
    .enum([
      "oral",
      "iv",
      "im",
      "sc",
      "topical",
      "inhaled",
      "rectal",
      "ophthalmic",
      "otic",
      "nasal",
      "other",
    ])
    .optional(),
  drugClass: z.string().trim().max(80).optional(),
  atcCode: z.string().trim().max(20).optional(),
  schedule: z.enum(["", "H", "H1", "X", "G"]).optional(),
  isNarcotic: z.boolean().optional(),
  defaultDose: z.string().trim().max(60).optional(),
  defaultFrequency: z.string().trim().max(60).optional(),
  defaultDurationDays: z.coerce
    .number()
    .int()
    .min(1)
    .max(365)
    .nullable()
    .optional(),
  cautionNote: z.string().trim().max(300).optional(),
};

export const createMedicineSchema = z.object({
  body: z.object(medicineFields),
  query: empty,
  params: empty,
});

export const updateMedicineSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z
    .object({ ...medicineFields, isActive: z.boolean() })
    .partial()
    .strict()
    .refine((b) => Object.keys(b).length > 0, { message: "Nothing to update" }),
  query: empty,
});
