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

const requestItemSchema = z
  .object({
    wasteCategory: categoryId,
    quantity: z.number().finite().min(0.01, "Quantity must be greater than 0").max(Number.MAX_SAFE_INTEGER),
    unit: z.enum([...QUANTITY_UNITS]),
    description: z.string().trim().max(500, "Item description cannot exceed 500 characters").optional(),
    imageUrl: z.string().trim().url("Item image must be a valid URL").max(500).optional(),
  })
  .strict();

// Backward compatible: legacy single-category fields still accepted.
// New multi-category requests may send `items[]`; legacy fields are derived from first item when omitted.
export const createCollectionRequestSchema = z
  .object({
    wasteCategory: categoryId.optional(),
    items: z.array(requestItemSchema).min(1).max(20).optional(),
    serviceArea: serviceAreaId,
    wasteDetails: z.string().trim().min(5).max(2000),
    quantity: z.number().finite().min(0.01, "Quantity must be greater than 0").max(Number.MAX_SAFE_INTEGER).optional(),
    unit: z.enum([...QUANTITY_UNITS]).optional(),
    pickupAddress: z.string().trim().min(5).max(500),
    preferredPickupDate: pickupDate,
    preferredPickupTime: pickupTime,
    additionalNotes: z.string().trim().max(2000).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const hasLegacy = Boolean(value.wasteCategory && value.quantity !== undefined && value.unit);
    const hasItems = Array.isArray(value.items) && value.items.length > 0;
    if (!hasLegacy && !hasItems) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Provide wasteCategory/quantity/unit or items[]" , path: ["items"] });
    }
    if (hasLegacy && hasItems) {
      // ensure first item matches legacy primary for consistency
      const first = value.items![0];
      if (first.wasteCategory !== value.wasteCategory || first.quantity !== value.quantity || first.unit !== value.unit) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Legacy fields must match the first item when both are provided", path: ["items"] });
      }
    }
    if (hasItems) {
      const ids = new Set<string>();
      for (const [i, item] of value.items!.entries()) {
        if (ids.has(item.wasteCategory)) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Duplicate waste category in items", path: ["items", i, "wasteCategory"] });
        }
        ids.add(item.wasteCategory);
      }
    }
  });

const sortOrder = z.preprocess(
  (value) => (typeof value === "string" ? value.trim().toLowerCase() : value),
  z.enum(["newest", "oldest"]).default("newest"),
);

export const listCollectionRequestsQuerySchema = z
  .object({
    page,
    limit,
    status: collectionStatus.optional(),
    search: search.optional(),
    sort: sortOrder.optional(),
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
    sort: z.enum(["newest", "oldest"]).default("newest"),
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
    // Step 2: approving a request requires assigning an active operator.
    operatorId: objectIdFilter("Operator id"),
  })
  .strict();

export const rejectCollectionRequestSchema = z
  .object({
    reason: z.string().trim().min(5).max(1000),
  })
  .strict();

const nonNegativeNumber = z.number().finite().min(0);

export const recordCollectionSchema = z
  .object({
    items: z.array(z.object({
      wasteCategory: categoryId,
      // Non-negative per category; the service additionally requires a total > 0.
      actualCollectedWeight: nonNegativeNumber.max(1_000_000),
      collectionNotes: z.string().trim().max(1000).optional(),
    }).strict()).min(1).max(20),
    actualWasteRecordedAt: z.coerce.date().optional(),
    collectionProofImageUrl: z.string().trim().url().max(500).optional().nullable(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const ids = new Set<string>();
    value.items.forEach((item, i) => {
      if (ids.has(item.wasteCategory)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Duplicate waste category", path: ["items", i, "wasteCategory"] });
      ids.add(item.wasteCategory);
    });
  });

export const processItemsSchema = z
  .object({
    items: z.array(z.object({
      wasteCategory: categoryId,
      recyclableQuantity: nonNegativeNumber.max(1_000_000),
      nonRecyclableQuantity: nonNegativeNumber.max(1_000_000),
      processingNotes: z.string().trim().max(1000).optional(),
      recyclingCenterName: z.string().trim().max(200).optional(),
    }).strict()).min(1).max(20),
  })
  .strict()
  .superRefine((value, ctx) => {
    const ids = new Set<string>();
    value.items.forEach((item, i) => {
      if (ids.has(item.wasteCategory)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Duplicate waste category", path: ["items", i, "wasteCategory"] });
      ids.add(item.wasteCategory);
      if (item.recyclableQuantity + item.nonRecyclableQuantity <= 0) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Recyclable + non-recyclable quantity must be greater than 0", path: ["items", i] });
      }
    });
  });

export const calculateFeeSchema = z.preprocess((v) => (v === undefined ? {} : v), z.object({}).strict());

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
