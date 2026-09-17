import { z } from "zod";
import {
  pageSchema,
  limitSchema,
  objectIdSchema,
  calendarDateSchema,
  wallTimeSchema,
  clientOpIdSchema,
  empty,
} from "../../utils/validationPrimitives.js";

/** Offline-charted writes carry these; online writes omit them. See offlineWrites.js. */
const offlineFields = {
  clientOpId: clientOpIdSchema,
  takenAt: z.coerce.date().optional(),
};

/**
 * Bounds are PHYSIOLOGICAL LIMITS, not normal ranges: alarming-but-real values (RR 6)
 * must be recordable; only impossible typos (RR 600) are rejected.
 */
const observationFields = {
  respiratoryRate: z.number().int().min(2).max(90).nullable().optional(),
  spo2: z.number().int().min(20).max(100).nullable().optional(),
  onOxygen: z.boolean().nullable().optional(),
  oxygenLitresPerMin: z.number().min(0).max(60).nullable().optional(),
  oxygenDevice: z.string().trim().max(60).optional(),
  systolic: z.number().int().min(30).max(300).nullable().optional(),
  diastolic: z.number().int().min(10).max(200).nullable().optional(),
  pulse: z.number().int().min(15).max(300).nullable().optional(),
  consciousness: z
    .enum(["alert", "confusion", "voice", "pain", "unresponsive"])
    .nullable()
    .optional(),
  temperatureC: z.number().min(25).max(45).nullable().optional(),
  painScore: z.number().int().min(0).max(10).nullable().optional(),
  bloodSugar: z.number().min(10).max(1000).nullable().optional(),
  weightKg: z.number().min(0.3).max(400).nullable().optional(),
  urineOutputMl: z.number().min(0).max(20000).nullable().optional(),
  oralIntakeMl: z.number().min(0).max(20000).nullable().optional(),
  ivIntakeMl: z.number().min(0).max(20000).nullable().optional(),
};

export const recordObservationSchema = z.object({
  body: z
    .object({
      admissionId: objectIdSchema.optional(),
      patientId: objectIdSchema.optional(),
      source: z.enum(["ward", "opd", "emergency", "theatre"]).optional(),
      /** Nurse concern escalates on its own; escalation itself is never client-settable. */
      clinicalConcern: z.string().trim().max(500).optional(),
      ...observationFields,
      ...offlineFields,
    })
    .refine((b) => b.admissionId || b.patientId, {
      message: "An admission or a patient is required",
    }),
  query: empty,
  params: empty,
});

export const observationListSchema = z.object({
  query: z.object({
    page: pageSchema,
    limit: limitSchema,
    admissionId: objectIdSchema.optional(),
    patientId: objectIdSchema.optional(),
  }),
  body: empty,
  params: empty,
});

export const acknowledgeEscalationSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z.object({
    note: z
      .string()
      .trim()
      .min(5, "Say what you found and what you are doing about it"),
  }),
  query: empty,
});

export const escalationListSchema = z.object({
  query: z.object({ wardId: objectIdSchema.optional() }),
  body: empty,
  params: empty,
});

export const addNoteSchema = z.object({
  body: z.object({
    admissionId: objectIdSchema,
    category: z
      .enum([
        "general",
        "assessment",
        "intervention",
        "incident",
        "family",
        "escalation",
      ])
      .optional(),
    note: z.string().trim().min(3, "Write the note").max(5000),
    correctsNoteId: objectIdSchema.optional(),
    ...offlineFields,
  }),
  query: empty,
  params: empty,
});

export const noteListSchema = z.object({
  query: z.object({
    page: pageSchema,
    limit: limitSchema,
    admissionId: objectIdSchema,
  }),
  body: empty,
  params: empty,
});

export const drugRoundSchema = z.object({
  query: z.object({
    admissionId: objectIdSchema,
    date: calendarDateSchema.optional(),
  }),
  body: empty,
  params: empty,
});

export const administerSchema = z.object({
  body: z.object({
    admissionId: objectIdSchema,
    prescriptionId: objectIdSchema,
    prescriptionItemId: objectIdSchema,
    status: z.enum([
      "given",
      "omitted",
      "refused",
      "withheld",
      "self_administered",
    ]),
    /** Required by the service for anything other than `given`. */
    reason: z.string().trim().max(500).optional(),
    /** The scheduled slot. Sent as the ward's calendar date plus wall time. */
    dueDate: calendarDateSchema.optional(),
    dueTime: wallTimeSchema.optional(),
    witnessedBy: objectIdSchema.optional(),
    witnessedByName: z.string().trim().max(120).optional(),
    note: z.string().trim().max(1000).optional(),
  }),
  query: empty,
  params: empty,
});

export const handoverSchema = z.object({
  body: z.object({
    admissionId: objectIdSchema,
    fromShift: z.enum(["morning", "evening", "night"]),
    toShift: z.enum(["morning", "evening", "night"]),
    /** Each SBAR part is required separately so none (especially the recommendation) is skipped. */
    situation: z
      .string()
      .trim()
      .min(5, "Situation: why is this patient here right now?"),
    background: z.string().trim().min(5, "Background: what led to this?"),
    assessment: z
      .string()
      .trim()
      .min(5, "Assessment: what do you think is going on?"),
    recommendation: z
      .string()
      .trim()
      .min(5, "Recommendation: what does the next shift need to do?"),
    outstandingTasks: z.array(z.string().trim().max(300)).max(20).optional(),
    alerts: z.array(z.string().trim().max(300)).max(20).optional(),
  }),
  query: empty,
  params: empty,
});

export const handoverListSchema = z.object({
  query: z.object({ admissionId: objectIdSchema, limit: limitSchema }),
  body: empty,
  params: empty,
});

export const idParamSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: empty,
  query: empty,
});

export const bedsideSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: empty,
  query: empty,
});
