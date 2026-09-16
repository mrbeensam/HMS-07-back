import { z } from "zod";
import { empty } from "../../utils/validationPrimitives.js";
import { ROLES } from "../../config/roles.js";

const roleParams = z.object({ role: z.enum(Object.values(ROLES)) });

/** `applyToStaff` defaults to false so existing staff are only changed by an explicit choice. */
export const updateRoleSchema = z.object({
  params: roleParams,
  body: z.object({
    permissions: z.array(z.string().max(60)).max(60),
    applyToStaff: z.boolean().default(false),
  }),
  query: empty,
});

export const resetRoleSchema = z.object({
  params: roleParams,
  body: z.object({ applyToStaff: z.boolean().default(false) }),
  query: empty,
});
