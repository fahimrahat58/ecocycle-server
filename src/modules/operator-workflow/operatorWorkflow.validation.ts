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

// Operators own the physical collection work only. COMPLETED/CANCELLED are
// controlled by later verification rules and by the existing customer flow.
export const OPERATOR_UPDATABLE_STATUSES = ["IN_PROGRESS", "COLLECTED"] as const;

const operatorUpdatableStatus = z.preprocess(
  (value) => (typeof value === "string" ? value.trim().toUpperCase() : value),
  z.enum([...OPERATOR_UPDATABLE_STATUSES]),
);

export const listOperatorsQuerySchema = z
  .object({
    page,
    limit,
    search: search.optional(),
  })
  .strict();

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

export type ListOperatorsQuery = z.infer<typeof listOperatorsQuerySchema>;
export type AssignOperatorInput = z.infer<typeof assignOperatorSchema>;
export type ListMyAssignmentsQuery = z.infer<
  typeof listMyAssignmentsQuerySchema
>;
export type UpdateAssignmentStatusInput = z.infer<
  typeof updateAssignmentStatusSchema
>;
