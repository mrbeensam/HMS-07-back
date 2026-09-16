import { z } from "zod";
import {
  pageSchema,
  limitSchema,
  objectIdSchema,
  booleanQuerySchema,
  empty,
} from "../../utils/validationPrimitives.js";

const vitalsSchema = z
  .object({
    // Ranges are physiological limits, not normal ranges. A temperature of 41
    // is alarming and must be recordable; 410 is a typo and must not be.
    temperatureC: z.number().min(25).max(45).nullable().optional(),
    pulse: z.number().int().min(20).max(300).nullable().optional(),
    systolic: z.number().int().min(40).max(300).nullable().optional(),
    diastolic: z.number().int().min(20).max(200).nullable().optional(),
    respiratoryRate: z.number().int().min(4).max(80).nullable().optional(),
    spo2: z.number().int().min(30).max(100).nullable().optional(),
    weightKg: z.number().min(0.3).max(400).nullable().optional(),
    heightCm: z.number().min(20).max(260).nullable().optional(),
    bloodSugar: z.number().min(10).max(1000).nullable().optional(),
  })
  .optional();

const diagnosisSchema = z.object({
  code: z.string().trim().max(20).optional(),
  description: z.string().trim().min(1, "Describe the diagnosis").max(300),
  type: z
    .enum(["provisional", "final", "differential", "comorbidity"])
    .optional(),
  isPrimary: z.boolean().optional(),
});

export const openConsultationSchema = z.object({
  body: z.object({
    patientId: objectIdSchema,
    appointmentId: objectIdSchema.optional(),
    admissionId: objectIdSchema.optional(),
    type: z
      .enum(["opd", "follow_up", "ward_round", "emergency", "teleconsult"])
      .optional(),
  }),
  query: empty,
  params: empty,
});

export const updateConsultationSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z
    .object({
      chiefComplaint: z.string().trim().max(1000).optional(),
      historyOfPresentIllness: z.string().trim().max(5000).optional(),
      examination: z.string().trim().max(5000).optional(),
      vitals: vitalsSchema,
      diagnoses: z.array(diagnosisSchema).max(20).optional(),
      treatmentPlan: z.string().trim().max(5000).optional(),
      advice: z.string().trim().max(2000).optional(),
      followUpDate: z
        .union([
          z
            .string()
            .trim()
            .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD"),
          z.literal(""),
        ])
        .optional(),
      followUpNote: z.string().trim().max(500).optional(),
      admissionRecommended: z.boolean().optional(),
      admissionReason: z.string().trim().max(1000).optional(),
    })
    .refine((b) => Object.keys(b).length > 0, { message: "Nothing to update" }),
  query: empty,
});

export const addendumSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z.object({
    // A correction to a permanent clinical record needs to actually say
    // something. "typo" is not a correction anybody can act on later.
    text: z
      .string()
      .trim()
      .min(10, "Say what is being corrected or added")
      .max(2000),
    reason: z
      .enum([
        "correction",
        "clarification",
        "additional_finding",
        "late_result",
      ])
      .optional(),
  }),
  query: empty,
});

export const listConsultationsSchema = z.object({
  query: z.object({
    page: pageSchema,
    limit: limitSchema,
    patientId: objectIdSchema.optional(),
    doctorId: objectIdSchema.optional(),
    signed: booleanQuerySchema,
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
  }),
  body: empty,
  params: empty,
});

export const consultationIdParamSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  query: empty,
  body: empty,
});

export const patientIdParamSchema = z.object({
  params: z.object({ patientId: objectIdSchema }),
  query: empty,
  body: empty,
});
