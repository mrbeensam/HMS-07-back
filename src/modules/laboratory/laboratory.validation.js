import { z } from "zod";
import { objectIdSchema, empty } from "../../utils/validationPrimitives.js";
import { STAGES } from "./labStages.js";

const urgencySchema = z.enum(["routine", "urgent", "stat"]);
const flagQuery = z.enum(["true", "false"]).optional();

// ---- The catalogue ----------------------------------------------------------

const rangeSchema = z.object({
  sex: z.enum(["any", "male", "female"]).default("any"),
  ageMinYears: z.number().min(0).max(150).default(0),
  ageMaxYears: z.number().min(0).max(150).nullable().default(null),
  low: z.number().nullable().default(null),
  high: z.number().nullable().default(null),
  criticalLow: z.number().nullable().optional(),
  criticalHigh: z.number().nullable().optional(),
  text: z.string().trim().max(120).optional(),
});

const parameterSchema = z.object({
  code: z
    .string()
    .trim()
    .min(1)
    .max(20)
    .regex(/^[A-Za-z0-9_]+$/, "Letters, digits and underscores only"),
  name: z.string().trim().min(1).max(120),
  unit: z.string().trim().max(30).optional(),
  type: z.enum(["numeric", "choice", "text"]).default("numeric"),
  decimals: z.number().int().min(0).max(4).nullable().optional(),
  required: z.boolean().default(true),
  ranges: z.array(rangeSchema).max(20).default([]),
  criticalLow: z.number().nullable().optional(),
  criticalHigh: z.number().nullable().optional(),
  deltaPercent: z.number().positive().max(1000).nullable().optional(),
  deltaAbsolute: z.number().positive().nullable().optional(),
  physicalMin: z.number().nullable().optional(),
  choices: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
  abnormalValues: z.array(z.string().trim().max(60)).max(20).optional(),
  criticalValues: z.array(z.string().trim().max(60)).max(20).optional(),
  normalText: z.string().trim().max(120).optional(),
});

const testBody = {
  code: z
    .string()
    .trim()
    .min(2)
    .max(20)
    .regex(/^[A-Za-z0-9_]+$/, "Letters, digits and underscores only"),
  name: z.string().trim().min(2).max(120),
  category: z.string().trim().max(60).optional(),
  sampleType: z.string().trim().max(60).optional(),
  container: z.string().trim().max(120).optional(),
  preparation: z.string().trim().max(500).optional(),
  targetMinutes: z
    .object({
      routine: z.number().int().positive().max(20160),
      urgent: z.number().int().positive().max(20160),
      stat: z.number().int().positive().max(20160),
    })
    .optional(),
  duplicateWindowHours: z.number().min(0).max(8760).optional(),
  price: z.number().min(0).max(10_000_000).optional(),
  parameters: z.array(parameterSchema).min(1).max(60),
  isActive: z.boolean().optional(),
};

export const listTestsSchema = z.object({
  query: z.object({
    search: z.string().trim().max(60).optional(),
    category: z.string().trim().max(60).optional(),
    includeInactive: flagQuery,
  }),
  body: empty,
  params: empty,
});

export const createTestSchema = z.object({
  body: z.object(testBody),
  query: empty,
  params: empty,
});

export const updateTestSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z
    .object({
      ...testBody,
      parameters: testBody.parameters.optional(),
    })
    // The code is the identity old orders refer to. Renaming it would break the
    // "prior results for the same test" link.
    .omit({ code: true })
    .partial(),
  query: empty,
});

// ---- LB-01: ordering --------------------------------------------------------

export const orderSchema = z.object({
  body: z
    .object({
      patientId: objectIdSchema,
      consultationId: objectIdSchema.optional(),
      admissionId: objectIdSchema.optional(),
      testIds: z.array(objectIdSchema).min(1, "Choose at least one test").max(20),
      clinicalIndication: z
        .string()
        .trim()
        .min(5, "Say why the test is needed — the lab interprets the result against it")
        .max(1000),
      urgency: urgencySchema.default("routine"),
      /** The doctor has seen the duplicate warning and is ordering anyway. */
      acknowledgeDuplicates: z.boolean().optional(),
    })
    /**
     * STRICT. LB-01: "No free-typing of patient identity." A client that sends
     * a patient name alongside the id is refused, rather than having the name
     * silently dropped — the second hides a client that believes it is
     * identifying the patient by what somebody typed.
     */
    .strict(),
  query: empty,
  params: empty,
});

export const cancelSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z.object({
    reason: z.string().trim().min(5, "Say why the test is being cancelled").max(500),
  }),
  query: empty,
});

// ---- LB-02 / LB-03 ----------------------------------------------------------

export const queueSchema = z.object({
  query: z.object({
    status: z.enum([...STAGES, "cancelled"]).optional(),
    urgency: urgencySchema.optional(),
    search: z.string().trim().max(60).optional(),
  }),
  body: empty,
  params: empty,
});

export const orderIdParamSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: empty,
  query: empty,
});

export const advanceSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z.object({
    to: z.enum(STAGES),
    note: z.string().trim().max(500).optional(),
  }),
  query: empty,
});

export const rejectSampleSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z.object({
    reason: z
      .string()
      .trim()
      .min(5, "Say what was wrong with the sample — haemolysed, clotted, unlabelled")
      .max(500),
  }),
  query: empty,
});

// ---- LB-04 ------------------------------------------------------------------

export const saveResultsSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z.object({
    /**
     * Values as typed, keyed by parameter code. Strings, deliberately: "<0.01"
     * is a result, and parsing happens once, on the server, where an unreadable
     * value is refused rather than coerced.
     */
    values: z.record(z.string().max(20), z.union([z.string().max(200), z.number(), z.null()])),
    labComment: z.string().trim().max(2000).optional(),
  }),
  query: empty,
});

// ---- LB-05 ------------------------------------------------------------------

export const acknowledgeCriticalSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z.object({
    note: z
      .string()
      .trim()
      .min(10, "Say what you are doing about it. \"Seen\" is not an action.")
      .max(1000),
  }),
  query: empty,
});

export const communicationSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z.object({
    to: z.string().trim().min(2, "Who was the result given to?").max(120),
    method: z.enum(["phone", "in_person", "system"]).default("phone"),
    readBack: z.boolean(),
    note: z.string().trim().max(500).optional(),
  }),
  query: empty,
});

export const inboxSchema = z.object({
  query: z.object({
    scope: z.enum(["mine", "all"]).optional(),
    patientId: objectIdSchema.optional(),
  }),
  body: empty,
  params: empty,
});
