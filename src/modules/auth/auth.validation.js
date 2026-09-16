import { z } from "zod";
import {
  emailSchema,
  newPasswordSchema,
  objectIdSchema,
  empty,
} from "../../utils/validationPrimitives.js";

const deviceSchema = z.object({
  deviceId: z.string().trim().min(8).max(64),
  deviceName: z.string().trim().max(80).optional(),
});

/**
 * Who is signing in: an email address, or the employee ID printed on the staff
 * badge (US-01 "username"). `email` is still accepted on its own so an app
 * build from before `identifier` existed keeps signing in.
 */
const identifierFields = {
  identifier: z.string().trim().min(1, "Enter your email or employee ID").max(254).optional(),
  email: emailSchema().optional(),
};

const withIdentifier = (schema) =>
  schema
    .refine((b) => Boolean(b.identifier || b.email), {
      message: "Enter your email or employee ID",
      path: ["identifier"],
    })
    .transform(({ email, identifier, ...rest }) => ({ ...rest, identifier: identifier || email }));

export const loginSchema = z.object({
  body: withIdentifier(
    z
      .object({
        ...identifierFields,
        // Not `newPasswordSchema` — an existing password predates any rule change
        // and must still be accepted, or a policy tightening locks staff out.
        password: z.string().min(1, "Enter your password").max(128),
        hospitalId: objectIdSchema.optional(),
      })
      .merge(deviceSchema),
  ),
  query: empty,
  params: empty,
});

/**
 * The password travels with the identifier. Without it this endpoint told
 * anyone which hospitals a named person works at — see
 * authService.#accountsMatching.
 */
export const hospitalsForEmailSchema = z.object({
  body: withIdentifier(
    z.object({
      ...identifierFields,
      password: z.string().min(1, "Enter your password").max(128),
    }),
  ),
  query: empty,
  params: empty,
});

// A token is a few hundred bytes. The ceiling stops a megabyte string being
// handed to the JWT parser, which is where the work happens.
const tokenSchema = z.string().min(10).max(4096);

export const refreshSchema = z.object({
  body: z.object({ refreshToken: tokenSchema }),
  query: empty,
  params: empty,
});

export const logoutSchema = z.object({
  body: z.object({ refreshToken: tokenSchema.optional() }),
  query: empty,
  params: empty,
});

export const changePasswordSchema = z.object({
  body: z
    .object({
      currentPassword: z.string().min(1, "Enter your current password"),
      newPassword: newPasswordSchema,
      deviceId: z.string().trim().min(8).max(64).optional(),
    })
    .refine((b) => b.currentPassword !== b.newPassword, {
      message: "Your new password must be different",
      path: ["newPassword"],
    }),
  query: empty,
  params: empty,
});

export const forgotPasswordSchema = z.object({
  body: z.object({
    email: emailSchema(),
    hospitalId: objectIdSchema.optional(),
  }),
  query: empty,
  params: empty,
});

export const resetPasswordSchema = z.object({
  body: z.object({
    email: emailSchema(),
    code: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code"),
    newPassword: newPasswordSchema,
    hospitalId: objectIdSchema.optional(),
  }),
  query: empty,
  params: empty,
});

export const sessionIdParamSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  query: empty,
  body: empty,
});

export const signOutOthersSchema = z.object({
  body: z.object({ deviceId: z.string().trim().min(8).max(64) }),
  query: empty,
  params: empty,
});
