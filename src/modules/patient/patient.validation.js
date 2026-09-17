import { z } from "zod";
import {
  pageSchema,
  limitSchema,
  objectIdSchema,
  phoneSchema,
  optionalPhoneSchema,
  genderSchema,
  bloodGroupSchema,
  optionalAbhaSchema,
  abhaNumberSchema,
  pastOrPresentDateSchema,
  empty,
} from "../../utils/validationPrimitives.js";

const addressSchema = z
  .object({
    line1: z.string().trim().max(120).optional(),
    line2: z.string().trim().max(120).optional(),
    city: z.string().trim().max(60).optional(),
    state: z.string().trim().max(60).optional(),
    pincode: z
      .union([
        z
          .string()
          .trim()
          .regex(/^\d{6}$/, "Enter a 6-digit PIN code"),
        z.literal(""),
      ])
      .optional(),
    country: z.string().trim().max(60).optional(),
  })
  .optional();

const allergyEntrySchema = z.object({
  substance: z.string().trim().min(1, "Name the substance").max(80),
  severity: z.enum(["mild", "moderate", "severe", "anaphylaxis"]),
  reaction: z.string().trim().max(200).optional(),
  category: z.enum(["drug", "food", "environmental", "other"]).optional(),
});

/** Core identity (RG-02). "Age OR date of birth" is enforced by the refine below. */
const patientCore = {
  firstName: z.string().trim().min(1, "Enter the patient's name").max(60),
  lastName: z.string().trim().max(60).optional(),

  dateOfBirth: pastOrPresentDateSchema.optional(),
  approximateAgeYears: z.coerce.number().int().min(0).max(130).optional(),
  approximateAgeMonths: z.coerce.number().int().min(0).max(11).optional(),

  gender: genderSchema,
  bloodGroup: bloodGroupSchema.optional(),

  mobile: phoneSchema,
  alternatePhone: optionalPhoneSchema,
  email: z
    .union([z.string().trim().email("Enter a valid email"), z.literal("")])
    .optional(),

  address: addressSchema,

  emergencyContact: z
    .object({
      name: z.string().trim().max(60).optional(),
      relationship: z.string().trim().max(40).optional(),
      phone: optionalPhoneSchema,
    })
    .optional(),

  abhaNumber: optionalAbhaSchema,
  governmentIdType: z
    .enum([
      "aadhaar",
      "pan",
      "voter",
      "passport",
      "driving_licence",
      "other",
      "",
    ])
    .optional(),
  governmentIdLast4: z
    .union([
      z
        .string()
        .trim()
        .regex(/^\d{4}$/, "Last 4 digits only"),
      z.literal(""),
    ])
    .optional(),

  chronicConditions: z.array(z.string().trim().max(80)).max(30).optional(),
  isMlc: z.boolean().optional(),
  mlcNumber: z.string().trim().max(40).optional(),
};

const hasAgeOrDob = (b) =>
  Boolean(b.dateOfBirth) ||
  b.approximateAgeYears !== undefined ||
  b.approximateAgeMonths !== undefined;

export const registerPatientSchema = z.object({
  body: z
    .object({
      ...patientCore,
      allergies: z.array(allergyEntrySchema).max(40).optional(),
      /** True means "asked, and there are none" — not the same as omitting it. */
      allergiesRecorded: z.boolean().optional(),
      /** Set after a human reviewed the matches; without it a likely duplicate is refused. */
      confirmedNotDuplicate: z.boolean().optional(),
    })
    .refine(hasAgeOrDob, {
      message: "Enter a date of birth, or an approximate age",
      path: ["dateOfBirth"],
    }),
  query: empty,
  params: empty,
});

export const checkDuplicatesSchema = z.object({
  body: z.object({
    firstName: z.string().trim().max(60).optional(),
    lastName: z.string().trim().max(60).optional(),
    mobile: z.string().trim().max(20).optional(),
    dateOfBirth: z.coerce.date().optional(),
    approximateAgeYears: z.coerce.number().int().min(0).max(130).optional(),
    gender: genderSchema.optional(),
    abhaNumber: z.string().trim().max(20).optional(),
    address: addressSchema,
  }),
  query: empty,
  params: empty,
});

export const updatePatientSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z
    .object({
      firstName: z.string().trim().min(1).max(60).optional(),
      lastName: z.string().trim().max(60).optional(),
      dateOfBirth: pastOrPresentDateSchema.optional(),
      approximateAgeYears: z.coerce.number().int().min(0).max(130).optional(),
      approximateAgeMonths: z.coerce.number().int().min(0).max(11).optional(),
      gender: genderSchema.optional(),
      bloodGroup: bloodGroupSchema.optional(),
      mobile: phoneSchema.optional(),
      alternatePhone: optionalPhoneSchema,
      email: z.union([z.string().trim().email(), z.literal("")]).optional(),
      address: addressSchema,
      emergencyContact: z
        .object({
          name: z.string().trim().max(60).optional(),
          relationship: z.string().trim().max(40).optional(),
          phone: optionalPhoneSchema,
        })
        .optional(),
      // An empty string clears it: a mistyped ABHA number must be removable.
      abhaNumber: z.union([abhaNumberSchema, z.literal("")]).optional(),
      governmentIdType: z
        .enum([
          "aadhaar",
          "pan",
          "voter",
          "passport",
          "driving_licence",
          "other",
          "",
        ])
        .optional(),
      governmentIdLast4: z
        .union([
          z
            .string()
            .trim()
            .regex(/^\d{4}$/),
          z.literal(""),
        ])
        .optional(),
      chronicConditions: z.array(z.string().trim().max(80)).max(30).optional(),
      isMlc: z.boolean().optional(),
      mlcNumber: z.string().trim().max(40).optional(),
      confirmedNotDuplicate: z.boolean().optional(),
    })
    .refine((b) => Object.keys(b).length > 0, { message: "Nothing to update" }),
  query: empty,
});

export const setAllergiesSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z.object({
    allergies: z.array(allergyEntrySchema).max(40),
    /** False resets to "not recorded", so a wrong-patient entry does not leave a false "no known allergies". */
    recorded: z.boolean().optional(),
  }),
  query: empty,
});

export const listPatientsSchema = z.object({
  query: z.object({
    page: pageSchema,
    limit: limitSchema,
    search: z.string().trim().max(80).optional(),
    status: z
      .enum([
        "registered",
        "scheduled",
        "arrived",
        "in_consultation",
        "admitted",
        "discharged",
      ])
      .optional(),
    gender: genderSchema.optional(),
    sortBy: z.enum(["createdAt", "firstName", "lastVisitAt"]).optional(),
    sortDir: z.enum(["asc", "desc"]).optional(),
  }),
  body: empty,
  params: empty,
});

export const patientIdParamSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  query: empty,
  body: empty,
});

export const byPatientIdSchema = z.object({
  params: z.object({ patientId: z.string().trim().min(3).max(30) }),
  query: empty,
  body: empty,
});

/** Length bound only; parseScanCode interprets the code and gives a clearer refusal. */
export const scanCodeSchema = z.object({
  params: z.object({ code: z.string().min(1).max(80) }),
  query: empty,
  body: empty,
});
