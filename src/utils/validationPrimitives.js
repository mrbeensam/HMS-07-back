import { z } from "zod";
import { passwordWeakness } from "./passwordPolicy.js";

/** Mongo ObjectId as it arrives on the wire. */
export const objectIdSchema = z
  .string()
  .regex(/^[a-f\d]{24}$/i, "Not a valid id");

export const searchSchema = z.string().trim().max(120).optional();

export const pageSchema = z.coerce.number().int().min(1).default(1);

export const limitSchema = z.coerce.number().int().min(1).max(200).default(20);

export const sortDirSchema = z.enum(["asc", "desc"]).default("desc");

/** Query strings arrive as "true"/"false", never as booleans. */
export const booleanQuerySchema = z
  .enum(["true", "false"])
  .transform((v) => v === "true")
  .optional();

export const emailSchema = () =>
  z.string().trim().toLowerCase().email("Enter a valid email address");

/**
 * At least 10 characters plus the common-password check (passwordPolicy.js). The max stops huge
 * inputs reaching bcrypt, which reads only 72 bytes.
 */
export const newPasswordSchema = z
  .string()
  .min(10, "Use at least 10 characters")
  .max(128)
  .superRefine((value, ctx) => {
    const problem = passwordWeakness(value);
    if (problem)
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: problem });
  });

/** Indian mobile, stored E.164-ish. Accepts the forms staff actually type. */
export const phoneSchema = z
  .string()
  .trim()
  .regex(/^(\+?\d{1,3}[- ]?)?\d{10}$/, "Enter a valid 10-digit mobile number");

export const optionalPhoneSchema = z
  .union([phoneSchema, z.literal("")])
  .optional()
  .transform((v) => (v ? v : undefined));

/**
 * A hospital's own phone, which may be outside India: "+44 2071234567", or the
 * older 10-digit forms. An Indian (+91) number must still have 10 digits.
 * Patients and staff keep `phoneSchema`.
 */
const INDIAN_PHONE = /^(\+?\d{1,3}[- ]?)?\d{10}$/;
const INTERNATIONAL_PHONE = /^\+\d{1,3}[- ]?\d{4,14}$/;

export function isValidHospitalPhone(value) {
  const v = String(value ?? "").trim();
  if (v.startsWith("+91")) return v.replace(/\D/g, "").length === 12;
  return INTERNATIONAL_PHONE.test(v) || INDIAN_PHONE.test(v);
}

export const hospitalPhoneSchema = z
  .string()
  .trim()
  .refine(isValidHospitalPhone, "Enter a valid phone number");

export const optionalHospitalPhoneSchema = z
  .union([hospitalPhoneSchema, z.literal("")])
  .optional()
  .transform((v) => (v ? v : undefined));

export const dateSchema = z.coerce.date();

/** A date that cannot be in the future — birth dates, sample collection times. */
export const pastOrPresentDateSchema = z.coerce
  .date()
  .refine((d) => d.getTime() <= Date.now() + 36 * 60 * 60 * 1000, {
    message: "That date is in the future",
  });

/** Client-generated idempotency key, so a failed attempt and its offline replay dedupe. */
export const clientOpIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{8,64}$/, "Not a valid operation id")
  .optional();

/** ABHA number: 14 digits, hyphens optional and stripped. */
export const abhaNumberSchema = z
  .string()
  .trim()
  .regex(/^\d{2}-?\d{4}-?\d{4}-?\d{4}$/, "Enter a valid 14-digit ABHA number")
  .transform((v) => v.replace(/-/g, ""));

export const optionalAbhaSchema = z
  .union([abhaNumberSchema, z.literal("")])
  .optional()
  .transform((v) => (v ? v : undefined));

export const bloodGroupSchema = z.enum([
  "A+",
  "A-",
  "B+",
  "B-",
  "AB+",
  "AB-",
  "O+",
  "O-",
  "unknown",
]);

export const genderSchema = z.enum(["male", "female", "other"]);

/**
 * Hospital-local "YYYY-MM-DD", kept as a string. Not `z.coerce.date()`, which gives UTC midnight
 * and can shift the day.
 */
export const calendarDateSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a date as YYYY-MM-DD");

/** Hospital-local wall-clock time as "HH:mm", kept as a string. */
export const wallTimeSchema = z
  .string()
  .trim()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Enter a time as HH:mm");

/** An empty object, for the two of body/params/query a route does not use. */
export const empty = z.object({});
