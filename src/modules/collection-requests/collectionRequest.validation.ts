import { z } from "zod";
import {
  COLLECTION_STATUSES,
  QUANTITY_UNITS,
  REQUEST_PAYMENT_STATUSES,
} from "../../models/index.js";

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

const collectionRequestId = z
  .string()
  .regex(
    OBJECT_ID_PATTERN,
    "Collection request id must be a valid MongoDB ObjectId",
  );

const categoryId = z
  .string()
  .regex(OBJECT_ID_PATTERN, "Category id must be a valid MongoDB ObjectId");

const serviceAreaId = z
  .string()
  .regex(OBJECT_ID_PATTERN, "Service area id must be a valid MongoDB ObjectId");

const pickupDate = z
  .coerce.date()
  .refine(
    (value) => !Number.isNaN(value.getTime()),
    "Preferred pickup date must be a valid date",
  );

const pickupTime = z
  .string()
  .trim()
  .regex(
    /^([01]\d|2[0-3]):[0-5]\d$/,
    "Preferred pickup time must use HH:mm (24-hour) format",
  );

const collectionStatus = z.preprocess(
  (value) => (typeof value === "string" ? value.trim().toUpperCase() : value),
  z.enum([...COLLECTION_STATUSES]),
);

const paymentStatus = z.preprocess(
  (value) => (typeof value === "string" ? value.trim().toUpperCase() : value),
  z.enum([...REQUEST_PAYMENT_STATUSES]),
);

const objectIdFilter = (label: string) =>
  z.string().regex(OBJECT_ID_PATTERN, `${label} must be a valid MongoDB ObjectId`);

const search = z.string().trim().min(1).max(100);

export const createCollectionRequestSchema = z
  .object({
    wasteCategory: categoryId,
    serviceArea: serviceAreaId,
    wasteDetails: z.string().trim().min(5).max(2000),
    quantity: z
      .number()
      .finite()
      .min(0.01, "Quantity must be greater than 0")
      .max(Number.MAX_SAFE_INTEGER),
    unit: z.enum([...QUANTITY_UNITS]),
    pickupAddress: z.string().trim().min(5).max(500),
    preferredPickupDate: pickupDate,
    preferredPickupTime: pickupTime,
    additionalNotes: z.string().trim().max(2000).optional(),
  })
  .strict();

export const listCollectionRequestsQuerySchema = z
  .object({
    page,
    limit,
    status: collectionStatus.optional(),
  })
  .strict();

export const adminListCollectionRequestsQuerySchema = z
  .object({
    page,
    limit,
    search: search.optional(),
    collectionStatus: collectionStatus.optional(),
    paymentStatus: paymentStatus.optional(),
    category: objectIdFilter("Category id").optional(),
    assignedOperator: objectIdFilter("Operator id").optional(),
  })
  .strict();

export const collectionRequestIdParamSchema = z
  .object({
    id: collectionRequestId,
  })
  .strict();

export const cancelCollectionRequestSchema = z.preprocess(
  (value) => (value === undefined ? {} : value),
  z.object({}).strict(),
);

export const approveCollectionRequestSchema = z
  .object({
    // Optional: admin may approve and assign in one atomic action.
    operatorId: objectIdFilter("Operator id").optional(),
  })
  .strict();

export const rejectCollectionRequestSchema = z
  .object({
    reason: z.string().trim().min(5).max(1000),
  })
  .strict();

export type CreateCollectionRequestInput = z.infer<
  typeof createCollectionRequestSchema
>;
export type ListCollectionRequestsQuery = z.infer<
  typeof listCollectionRequestsQuerySchema
>;
export type AdminListCollectionRequestsQuery = z.infer<
  typeof adminListCollectionRequestsQuerySchema
>;
export type ApproveCollectionRequestInput = z.infer<
  typeof approveCollectionRequestSchema
>;
export type RejectCollectionRequestInput = z.infer<
  typeof rejectCollectionRequestSchema
>;
