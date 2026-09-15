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
 * Ten characters, not eight. These accounts reach a clinical record; the
 * marginal annoyance is worth it. Length alone passes "Password@123", so the
 * worst of the common list is refused as well — see passwordPolicy.js.
 *
 * The cap stops a megabyte "password" being handed to bcrypt, and bcrypt reads
 * only the first 72 bytes anyway.
 */
export const newPasswordSchema = z
  .string()
  .min(10, "Use at least 10 characters")
  .max(128)
  .superRefine((value, ctx) => {
    const problem = passwordWeakness(value);
    if (problem) ctx.addIssue({ code: z.ZodIssueCode.custom, message: problem });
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

export const dateSchema = z.coerce.date();

/** A date that cannot be in the future — birth dates, sample collection times. */
export const pastOrPresentDateSchema = z.coerce
  .date()
  .refine((d) => d.getTime() <= Date.now() + 36 * 60 * 60 * 1000, {
    message: "That date is in the future",
  });

/**
 * Idempotency key for a write replayed from a device that was offline.
 * Generated client-side before the first attempt, so an online try that dies on
 * the wire and its queued replay are the same operation server-side.
 */
export const clientOpIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{8,64}$/, "Not a valid operation id")
  .optional();

/**
 * ABHA (Ayushman Bharat Health Account) number — 14 digits, usually written
 * in 4-4-4-2 groups. Optional everywhere: a patient without one still gets care.
 */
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
 * A calendar date in the hospital's own timezone, as "YYYY-MM-DD".
 *
 * Deliberately NOT `z.coerce.date()`. Coercing "2026-09-15" produces UTC
 * midnight, which in any western zone is the previous day — so a clinic booked
 * for Tuesday would be looked up against Monday's roster. A date here is a
 * calendar fact and stays a string until the hospital's timezone is known.
 */
export const calendarDateSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a date as YYYY-MM-DD");

/** A wall-clock time on the ward or in clinic, as "HH:mm". Same reasoning. */
export const wallTimeSchema = z
  .string()
  .trim()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Enter a time as HH:mm");

/** An empty object, for the two of body/params/query a route does not use. */
export const empty = z.object({});
