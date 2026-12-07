import { z } from "zod";
import {
  emailSchema,
  optionalHospitalPhoneSchema,
  empty,
} from "../../utils/validationPrimitives.js";

export const updateHospitalSchema = z.object({
  body: z
    .object({
      name: z.string().trim().min(2).max(120).optional(),
      registrationNumber: z.string().trim().max(60).optional(),
      address: z
        .object({
          line1: z.string().trim().max(120).optional(),
          line2: z.string().trim().max(120).optional(),
          city: z.string().trim().max(60).optional(),
          state: z.string().trim().max(60).optional(),
          pincode: z.string().trim().max(10).optional(),
          country: z.string().trim().max(60).optional(),
        })
        .optional(),
      phone: optionalHospitalPhoneSchema,
      email: z.union([emailSchema(), z.literal("")]).optional(),
      website: z.string().trim().max(160).optional(),
      logoUrl: z.string().trim().max(400).optional(),
      hfrId: z.string().trim().max(40).optional(),
      gstin: z
        .union([
          z
            .string()
            .trim()
            .toUpperCase()
            .regex(
              /^\d{2}[A-Z]{5}\d{4}[A-Z]{1}[A-Z\d]{1}Z[A-Z\d]{1}$/,
              "Not a valid GSTIN",
            ),
          z.literal(""),
        ])
        .optional(),
      timezone: z.string().trim().max(60).optional(),
      currency: z.string().trim().length(3).optional(),
      sessionIdleMinutes: z
        .number()
        .int()
        .min(5, "At least 5 minutes — shorter signs people out mid-task")
        .max(480, "At most 8 hours")
        .optional(),
    })
    .refine((b) => Object.keys(b).length > 0, { message: "Nothing to update" }),
  query: empty,
  params: empty,
});
