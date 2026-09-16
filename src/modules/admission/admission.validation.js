import { z } from "zod";
import {
  pageSchema,
  limitSchema,
  objectIdSchema,
  empty,
} from "../../utils/validationPrimitives.js";
import { CLOSURE_OUTCOMES } from "./admissionRequest.model.js";

export const admitSchema = z.object({
  body: z.object({
    patientId: objectIdSchema,
    doctorId: objectIdSchema.optional(),
    departmentId: objectIdSchema.optional(),
    consultationId: objectIdSchema.optional(),
    bedId: objectIdSchema,
    reason: z.string().trim().min(3, "Say why the patient is being admitted").max(1000),
    provisionalDiagnosis: z.string().trim().max(500).optional(),
    expectedStayDays: z.number().int().min(1).max(365).nullable().optional(),
    admissionType: z.enum(["planned", "emergency", "transfer_in", "day_care"]).optional(),
  }),
  query: empty,
  params: empty,
});

export const transferSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z.object({
    bedId: objectIdSchema,
    // A transfer without a reason is untraceable at the next handover.
    reason: z.string().trim().min(3, "Say why the patient is moving").max(500),
  }),
  query: empty,
});

/**
 * IP-05.
 *
 * The three required fields are enforced here AND in the service. Here so the
 * clinician is told before they submit; there because validation only guards
 * this one route, and a discharge that slips through another path is a patient
 * sent home with nothing written down.
 */
export const dischargeSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z.object({
    dischargeSummary: z
      .string()
      .trim()
      .min(20, "The summary is what the next clinician will read. Write more than a line."),
    dischargeMedication: z
      .string()
      .trim()
      .min(1, "Write the discharge medication, or 'None' if there is none"),
    followUpInstructions: z
      .string()
      .trim()
      .min(1, "Write the follow-up instructions, or 'None required'"),
    dischargeDiagnosis: z.string().trim().max(500).optional(),
    dischargeType: z
      .enum(["routine", "against_advice", "referred", "absconded", "deceased"])
      .optional(),
  }),
  query: empty,
});

export const listAdmissionsSchema = z.object({
  query: z.object({
    page: pageSchema,
    limit: limitSchema,
    status: z.enum(["admitted", "discharged", "transferred_out", "lama", "deceased"]).optional(),
    wardId: objectIdSchema.optional(),
    wardType: z
      .enum(["general", "icu", "hdu", "emergency", "maternity", "paediatric", "isolation", "private"])
      .optional(),
    /** The ICU workspace (IP-04) is `critical`: every ICU and HDU ward at once. */
    acuity: z.enum(["critical"]).optional(),
    doctorId: objectIdSchema.optional(),
    nurseId: objectIdSchema.optional(),
    patientId: objectIdSchema.optional(),
  }),
  body: empty,
  params: empty,
});

export const admissionIdParamSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: empty,
  query: empty,
});

export const assignNurseSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z.object({ nurseId: objectIdSchema }),
  query: empty,
});

/**
 * Closing a recommendation without admitting asks for a sentence, as every
 * other decision not to act on a clinician's instruction does here.
 */
export const closeRequestSchema = z.object({
  params: z.object({ consultationId: objectIdSchema }),
  body: z.object({
    outcome: z.enum(CLOSURE_OUTCOMES),
    note: z.string().trim().min(3, "Say briefly why this patient is not being admitted").max(500),
  }),
  query: empty,
});

export const news2ScaleSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z.object({
    useScale2: z.boolean(),
    /**
     * Scale 2 changes how a saturation is scored, so switching it on without a
     * stated indication is a silent change to how sick the patient looks.
     */
    indication: z.string().trim().max(300).optional(),
  }),
  query: empty,
});
