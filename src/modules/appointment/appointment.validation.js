import { z } from "zod";
import {
  pageSchema,
  limitSchema,
  objectIdSchema,
  clientOpIdSchema,
  calendarDateSchema,
  wallTimeSchema as timeSchema,
  empty,
} from "../../utils/validationPrimitives.js";

const STATUSES = [
  "scheduled",
  "arrived",
  "in_consultation",
  "completed",
  "cancelled",
  "no_show",
];

export const bookAppointmentSchema = z.object({
  body: z.object({
    patientId: objectIdSchema,
    doctorId: objectIdSchema,
    departmentId: objectIdSchema.optional(),
    date: calendarDateSchema,
    time: timeSchema,
    visitType: z.enum(["new", "follow_up"]).optional(),
    reason: z.string().trim().max(300).optional(),
    notes: z.string().trim().max(500).optional(),
    clientOpId: clientOpIdSchema,
  }),
  query: empty,
  params: empty,
});

export const walkInSchema = z.object({
  body: z.object({
    patientId: objectIdSchema,
    doctorId: objectIdSchema,
    departmentId: objectIdSchema.optional(),
    visitType: z.enum(["walk_in", "emergency"]).optional(),
    reason: z.string().trim().max(300).optional(),
  }),
  query: empty,
  params: empty,
});

export const rescheduleSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z.object({
    date: calendarDateSchema,
    time: timeSchema,
    doctorId: objectIdSchema.optional(),
    departmentId: objectIdSchema.optional(),
    reason: z.string().trim().max(300).optional(),
  }),
  query: empty,
});

export const cancelSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z.object({
    reason: z.string().trim().max(300).optional(),
  }),
  query: empty,
});

export const listAppointmentsSchema = z.object({
  query: z.object({
    page: pageSchema,
    limit: limitSchema,
    patientId: objectIdSchema.optional(),
    doctorId: objectIdSchema.optional(),
    departmentId: objectIdSchema.optional(),
    status: z.enum(STATUSES).optional(),
    date: calendarDateSchema.optional(),
    from: calendarDateSchema.optional(),
    to: calendarDateSchema.optional(),
    search: z.string().trim().max(40).optional(),
  }),
  body: empty,
  params: empty,
});

export const queueSchema = z.object({
  query: z.object({
    doctorId: objectIdSchema.optional(),
    departmentId: objectIdSchema.optional(),
    date: calendarDateSchema.optional(),
  }),
  body: empty,
  params: empty,
});

export const appointmentIdParamSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  query: empty,
  body: empty,
});

// ---- Roster -----------------------------------------------------------------

export const createRosterRowSchema = z.object({
  body: z
    .object({
      doctorId: objectIdSchema,
      departmentId: objectIdSchema.optional(),
      dayOfWeek: z.coerce.number().int().min(0).max(6),
      startTime: timeSchema,
      endTime: timeSchema,
      slotMinutes: z.coerce.number().int().min(5).max(120).optional(),
      slotCapacity: z.coerce.number().int().min(1).max(20).optional(),
      location: z.string().trim().max(80).optional(),
      effectiveFrom: z.coerce.date().optional(),
      effectiveTo: z.coerce.date().nullable().optional(),
    })
    .refine((b) => b.endTime > b.startTime, {
      message: "The clinic must end after it starts",
      path: ["endTime"],
    }),
  query: empty,
  params: empty,
});

export const updateRosterRowSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  body: z
    .object({
      startTime: timeSchema.optional(),
      endTime: timeSchema.optional(),
      slotMinutes: z.coerce.number().int().min(5).max(120).optional(),
      slotCapacity: z.coerce.number().int().min(1).max(20).optional(),
      location: z.string().trim().max(80).optional(),
      effectiveTo: z.coerce.date().nullable().optional(),
      isActive: z.boolean().optional(),
    })
    .refine((b) => Object.keys(b).length > 0, { message: "Nothing to update" }),
  query: empty,
});

export const listRosterSchema = z.object({
  query: z.object({
    doctorId: objectIdSchema.optional(),
    dayOfWeek: z.coerce.number().int().min(0).max(6).optional(),
  }),
  body: empty,
  params: empty,
});

export const createExceptionSchema = z.object({
  body: z
    .object({
      doctorId: objectIdSchema,
      date: calendarDateSchema,
      type: z.enum(["leave", "blocked", "extra"]),
      startTime: timeSchema.optional(),
      endTime: timeSchema.optional(),
      slotMinutes: z.coerce.number().int().min(5).max(120).optional(),
      slotCapacity: z.coerce.number().int().min(1).max(20).optional(),
      reason: z.string().trim().max(200).optional(),
    })
    // An extra clinic with no hours is not a clinic.
    .refine((b) => b.type !== "extra" || (b.startTime && b.endTime), {
      message: "An extra clinic needs a start and end time",
      path: ["startTime"],
    })
    .refine((b) => !b.startTime || !b.endTime || b.endTime > b.startTime, {
      message: "The end time must be after the start time",
      path: ["endTime"],
    }),
  query: empty,
  params: empty,
});

export const listExceptionsSchema = z.object({
  query: z.object({
    doctorId: objectIdSchema.optional(),
    from: calendarDateSchema.optional(),
    to: calendarDateSchema.optional(),
  }),
  body: empty,
  params: empty,
});

export const availabilitySchema = z.object({
  query: z.object({
    doctorId: objectIdSchema,
    date: calendarDateSchema,
  }),
  body: empty,
  params: empty,
});

export const doctorsAvailableSchema = z.object({
  query: z.object({
    date: calendarDateSchema,
    departmentId: objectIdSchema.optional(),
  }),
  body: empty,
  params: empty,
});

export const idParamSchema = z.object({
  params: z.object({ id: objectIdSchema }),
  query: empty,
  body: empty,
});
