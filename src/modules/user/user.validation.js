import { z } from "zod";
import {
  pageSchema,
  limitSchema,
  objectIdSchema,
  booleanQuerySchema,
  emailSchema,
  newPasswordSchema,
  optionalPhoneSchema,
  empty,
} from "../../utils/validationPrimitives.js";
import { ROLES } from "../../config/roles.js";

const roleSchema = z.enum(Object.values(ROLES));

const clinicalFields = {
  registrationNumber: z.string().trim().max(40).optional(),
  specialization: z.string().trim().max(80).optional(),
  qualifications: z.string().trim().max(160).optional(),
  icuAuthorized: z.boolean().optional(),
  /** US-23: the wards a nurse works on. Nurses only — refused for other roles. */
  wardIds: z.array(objectIdSchema).max(20).optional(),
};

export const createUserSchema = z.object({
  body: z.object({
    employeeId: z.string().trim().min(1).max(24),
    firstName: z.string().trim().min(1).max(60),
    lastName: z.string().trim().max(60).optional(),
    email: emailSchema(),
    phone: optionalPhoneSchema,
    role: roleSchema,
    designation: z.string().trim().max(80).optional(),
    departmentId: objectIdSchema.nullable().optional(),
    /** Omit to take the role default. Present means "adjust from the default". */
    permissions: z.array(z.string()).max(60).optional(),
    /** Omit and the server generates one. Present is for a supervised setup. */
    password: newPasswordSchema.optional(),
    ...clinicalFields,
  }),
  query: empty,
  params: empty,
});

export const updateUserSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z
    .object({
      firstName: z.string().trim().min(1).max(60).optional(),
      lastName: z.string().trim().max(60).optional(),
      email: emailSchema().optional(),
      phone: optionalPhoneSchema,
      role: roleSchema.optional(),
      designation: z.string().trim().max(80).optional(),
      departmentId: objectIdSchema.nullable().optional(),
      permissions: z.array(z.string()).max(60).optional(),
      ...clinicalFields,
    })
    .refine((b) => Object.keys(b).length > 0, { message: "Nothing to update" }),
  query: empty,
});

export const listUsersSchema = z.object({
  query: z.object({
    page: pageSchema,
    limit: limitSchema,
    search: z.string().trim().max(80).optional(),
    role: roleSchema.optional(),
    departmentId: objectIdSchema.optional(),
    isActive: booleanQuerySchema,
  }),
  body: empty,
  params: empty,
});

export const userIdParamSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  query: empty,
  body: empty,
});

export const listDoctorsSchema = z.object({
  query: z.object({ departmentId: objectIdSchema.optional() }),
  body: empty,
  params: empty,
});
