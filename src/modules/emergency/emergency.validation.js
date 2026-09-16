import { z } from "zod";
import { objectIdSchema, empty } from "../../utils/validationPrimitives.js";
import { ARRIVAL_MODES, DISPOSITIONS } from "./emergency.model.js";
import { RESOURCES } from "./esi.js";

const optionalNumber = (min, max) =>
  z.number().min(min).max(max).nullable().optional();

const answersSchema = z
  .object({
    lifeSavingIntervention: z.boolean().optional(),
    highRisk: z.boolean().optional(),
    alteredMentalStatus: z.boolean().optional(),
    severePainOrDistress: z.boolean().optional(),
    expectedResources: z
      .array(z.enum(Object.keys(RESOURCES)))
      .max(10)
      .optional(),
  })
  .default({});

const vitalsSchema = z
  .object({
    pulse: optionalNumber(20, 300),
    respiratoryRate: optionalNumber(2, 90),
    spo2: optionalNumber(20, 100),
    systolic: optionalNumber(30, 300),
    temperatureC: optionalNumber(25, 45),
    painScore: optionalNumber(0, 10),
  })
  .default({});

export const registerSchema = z.object({
  body: z
    .object({
      patientId: objectIdSchema.optional(),
      unidentified: z
        .object({
          gender: z.enum(["male", "female", "other"]),
          approximateAgeYears: z.number().int().min(0).max(120).optional(),
        })
        .optional(),
      arrivalMode: z.enum(ARRIVAL_MODES).default("walk_in"),
      chiefComplaint: z
        .string()
        .trim()
        .min(3, "What brought them in?")
        .max(500),
      broughtBy: z.string().trim().max(120).optional(),
      ambulance: z
        .object({
          service: z.string().trim().max(80).optional(),
          vehicleNumber: z.string().trim().max(30).optional(),
          crew: z.string().trim().max(120).optional(),
          preAlertNote: z.string().trim().max(500).optional(),
        })
        .optional(),
      referredFrom: z.string().trim().max(120).optional(),
      isMlc: z.boolean().optional(),
      /** An ambulance pre-alert: registered now, arrives later. */
      expected: z.boolean().optional(),
      expectedAt: z.coerce.date().optional(),
    })
    .refine((b) => Boolean(b.patientId) !== Boolean(b.unidentified), {
      message:
        "Choose the registered patient, or register them as unidentified — not both",
      path: ["patientId"],
    }),
  query: empty,
  params: empty,
});

export const idParamSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: empty,
  query: empty,
});

export const previewSchema = z.object({
  body: z.object({
    patientId: objectIdSchema.optional(),
    answers: answersSchema,
    vitals: vitalsSchema,
  }),
  query: empty,
  params: empty,
});

export const triageSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z.object({
    answers: answersSchema,
    vitals: vitalsSchema,
    /** Omit to accept the algorithm's level. Set to override it — a reason is then required. */
    esiLevel: z.number().int().min(1).max(5).optional(),
    overrideReason: z.string().trim().max(500).optional(),
  }),
  query: empty,
});

export const assignSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z.object({ doctorId: objectIdSchema }),
  query: empty,
});

export const disposeSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z.object({
    type: z.enum(DISPOSITIONS),
    note: z.string().trim().max(1000).optional(),
    admissionId: objectIdSchema.optional(),
  }),
  query: empty,
});

export const leftSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z.object({ note: z.string().trim().max(500).optional() }),
  query: empty,
});
