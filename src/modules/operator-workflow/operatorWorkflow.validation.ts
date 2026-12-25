import { z } from "zod";
import { COLLECTION_STATUSES } from "../../models/index.js";

const OBJECT_ID_PATTERN = /^[0-9a-fA-F]{24}$/;

const positiveInteger = (max: number) =>
  z.preprocess(
    (value) => {
      if (typeof value !== "string" || !/^\d+$/.test(value)) {
        return value;
      }

      return Number(value);
    },
    z.number().int().min(1).max(max),
  );

const page = positiveInteger(100000).default(1);
const limit = positiveInteger(100).default(10);
const search = z.string().trim().min(1).max(100);

const collectionRequestId = z
  .string()
  .regex(
    OBJECT_ID_PATTERN,
    "Collection request id must be a valid MongoDB ObjectId",
  );

const operatorId = z
  .string()
  .regex(
    OBJECT_ID_PATTERN,
    "Operator id must be a valid MongoDB ObjectId",
  );

const collectionStatus = z.preprocess(
  (value) => (typeof value === "string" ? value.trim().toUpperCase() : value),
  z.enum([...COLLECTION_STATUSES]),
);

const assignmentSort = z.preprocess(
  (value) => (typeof value === "string" ? value.trim().toLowerCase() : value),
  z.enum(["newest", "oldest"]).default("newest"),
);

// Operators own physical pickup work through COLLECTED. Final fee confirmation,
// processing, and completion use dedicated operator endpoints with workflow guards.
export const OPERATOR_UPDATABLE_STATUSES = ["SCHEDULED", "IN_PROGRESS", "COLLECTED"] as const;

const operatorUpdatableStatus = z.preprocess(
  (value) => (typeof value === "string" ? value.trim().toUpperCase() : value),
  z.enum([...OPERATOR_UPDATABLE_STATUSES]),
);

const directorySort = z.preprocess(
  (value) => (typeof value === "string" ? value.trim().toLowerCase() : value),
  z
    .enum(["newest", "oldest", "name_asc", "name_desc", "status_asc", "status_desc"])
    .default("newest"),
);

export const listOperatorsQuerySchema = z
  .object({
    page,
    limit,
    search: search.optional(),
    // Optional admin filter. Public/assignment picker can request activeOnly.
    active: z.enum(["true", "false"]).optional(),
    activeOnly: z.enum(["true", "false"]).optional(),
    sort: directorySort.optional(),
  })
  .strict();

export type DirectorySort = z.infer<typeof directorySort>;

export const collectionRequestIdParamSchema = z
  .object({
    id: collectionRequestId,
  })
  .strict();

const operatorAssignmentBodySchema = z
  .object({
    operatorId,
  })
  .strict();

export const assignOperatorSchema = operatorAssignmentBodySchema;
export const reassignOperatorSchema = operatorAssignmentBodySchema;

export const listMyAssignmentsQuerySchema = z
  .object({
    page,
    limit,
    status: collectionStatus.optional(),
    search: search.optional(),
    sort: assignmentSort.optional(),
  })
  .strict();

export const updateAssignmentStatusSchema = z
  .object({
    collectionStatus: operatorUpdatableStatus,
  })
  .strict();

export const completeAssignmentSchema = z.preprocess(
  (value) => (value === undefined ? {} : value),
  z.object({}).strict(),
);

export const operatorIdParamSchema = z
  .object({
    id: operatorId,
  })
  .strict();

const operatorName = z.string().trim().min(2).max(100);
const operatorEmail = z
  .string()
  .trim()
  .toLowerCase()
  .email("Email must be a valid email address")
  .max(254);
const operatorPhone = z.string().trim().min(5).max(30).optional();
const operatorPassword = z
  .string()
  .min(8, "Password must be at least 8 characters long")
  .max(128, "Password must be at most 128 characters long");

export const createOperatorSchema = z
  .object({
    name: operatorName,
    email: operatorEmail,
    password: operatorPassword,
    phoneNumber: operatorPhone,
  })
  .strict();

export const updateOperatorSchema = z
  .object({
    name: operatorName.optional(),
    email: operatorEmail.optional(),
    phoneNumber: z.union([operatorPhone, z.literal(null)]).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one field must be provided for update",
  });

export const setOperatorActiveSchema = z
  .object({
    isActive: z.boolean(),
  })
  .strict();

export type ListOperatorsQuery = z.infer<typeof listOperatorsQuerySchema>;
export type AssignOperatorInput = z.infer<typeof assignOperatorSchema>;
export type ListMyAssignmentsQuery = z.infer<
  typeof listMyAssignmentsQuerySchema
>;
export type UpdateAssignmentStatusInput = z.infer<
  typeof updateAssignmentStatusSchema
>;
export type CreateOperatorInput = z.infer<typeof createOperatorSchema>;
export type UpdateOperatorInput = z.infer<typeof updateOperatorSchema>;
export const schedulePickupSchema = z.object({
  confirmedPickupDate: z.coerce.date(),
  confirmedPickupTime: z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Confirmed pickup time must use HH:mm (24-hour) format"),
  notes: z.string().trim().max(500).optional(),
}).strict();

export type SetOperatorActiveInput = z.infer<typeof setOperatorActiveSchema>;
export type SchedulePickupInput = z.infer<typeof schedulePickupSchema>;
