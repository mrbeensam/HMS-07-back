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

/**
 * The two fields a write charted offline carries. Both optional: an online
 * write sends neither and is filed at the server's time. See offlineWrites.js.
 */
const offlineFields = {
  clientOpId: clientOpIdSchema,
  takenAt: z.coerce.date().optional(),
};

/**
 * Ranges are PHYSIOLOGICAL LIMITS, not normal ranges.
 *
 * A respiratory rate of 6 is a peri-arrest patient and must be recordable; 600
 * is a typo and must not be. Rejecting alarming-but-real values would make the
 * form unusable exactly when it matters most, so every bound here is set at
 * what is survivable rather than at what is reassuring.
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
};

export const recordObservationSchema = z.object({
  body: z
    .object({
      admissionId: objectIdSchema.optional(),
      patientId: objectIdSchema.optional(),
      source: z.enum(["ward", "opd", "emergency", "theatre"]).optional(),
      /**
       * A nurse's stated worry. It escalates on its own — see decideEscalation.
       * Note there is no `escalationRequired` field a client can set: whether
       * this observation escalates is decided from the score, never sent.
       */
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
      .enum(["general", "assessment", "intervention", "incident", "family", "escalation"])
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
    status: z.enum(["given", "omitted", "refused", "withheld", "self_administered"]),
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
    /**
     * Each SBAR part is separately required. One free-text box with a suggested
     * layout is what SBAR replaced — the structure is what stops the
     * recommendation being left out at the end of a long shift.
     */
    situation: z.string().trim().min(5, "Situation: why is this patient here right now?"),
    background: z.string().trim().min(5, "Background: what led to this?"),
    assessment: z.string().trim().min(5, "Assessment: what do you think is going on?"),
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
