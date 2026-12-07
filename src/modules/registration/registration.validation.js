import { z } from "zod";
import {
  emailSchema,
  newPasswordSchema,
  hospitalPhoneSchema,
  optionalPhoneSchema,
  empty,
} from "../../utils/validationPrimitives.js";

export const registrationCodeSchema = z.object({
  body: z.object({ email: emailSchema() }),
  query: empty,
  params: empty,
});

/** Letters and digits only: the code is the prefix of every patient and bill number. */
export const hospitalCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9]{2,6}$/, "Use 2 to 6 letters or digits, no spaces");

const optionalText = (max) => z.string().trim().max(max).optional();

export const registerHospitalSchema = z.object({
  body: z.object({
    code: z
      .string()
      .trim()
      .regex(/^\d{6}$/, "Enter the 6-digit code"),
    hospital: z.object({
      name: z.string().trim().min(2, "Enter the hospital's name").max(120),
      code: z
        .union([hospitalCodeSchema, z.literal("")])
        .optional()
        .transform((v) => v || undefined),
      registrationNumber: optionalText(60),
      phone: hospitalPhoneSchema,
      email: z
        .union([emailSchema(), z.literal("")])
        .optional()
        .transform((v) => v || undefined),
      address: z.object({
        line1: optionalText(120),
        line2: optionalText(120),
        city: z.string().trim().min(1, "Enter the city").max(60),
        state: z.string().trim().min(1, "Enter the state").max(60),
        pincode: optionalText(10),
        country: optionalText(60),
      }),
    }),
    admin: z.object({
      firstName: z.string().trim().min(1, "Enter your first name").max(60),
      lastName: optionalText(60),
      email: emailSchema(),
      phone: optionalPhoneSchema,
      password: newPasswordSchema,
    }),
  }),
  query: empty,
  params: empty,
});
