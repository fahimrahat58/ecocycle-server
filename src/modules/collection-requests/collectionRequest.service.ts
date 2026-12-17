import type { HydratedDocument, QueryFilter, Types } from "mongoose";
import {
  CollectionRequest,
  WasteCategory,
  type CollectionStatus,
  type ICollectionRequest,
  type IWasteCategory,
  type QuantityUnit,
  type RequestPaymentStatus,
} from "../../models/index.js";
import { ApiError } from "../../utils/api-error.js";
import type {
  CreateCollectionRequestInput,
  ListCollectionRequestsQuery,
} from "./collectionRequest.validation.js";

export type CollectionRequestDocument = HydratedDocument<ICollectionRequest>;
type CategorySummarySource = Pick<
  IWasteCategory,
  "name" | "slug" | "imageUrl" | "isActive"
> & {
  _id: Types.ObjectId;
};

// Only a still-pending request is safe for a customer to cancel. Once an
// operator has been assigned, the request is locked from customer changes.
const CANCELLABLE_STATUSES: readonly CollectionStatus[] = ["PENDING"];

export interface CategorySummary {
  id: string;
  name: string;
  slug: string;
  imageUrl: string;
  isActive: boolean;
}

export interface CollectionRequestResponse {
  id: string;
  wasteCategory: CategorySummary | null;
  wasteDetails: string;
  quantity: number;
  unit: QuantityUnit;
  pickupAddress: string;
  preferredPickupDate: Date;
  preferredPickupTime: string;
  additionalNotes?: string;
  collectionStatus: CollectionStatus;
  paymentStatus: RequestPaymentStatus;
  estimatedAmount: number | null;
  finalAmount: number | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PaginationMetadata {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasNext: boolean;
  hasPrevious: boolean;
}

export interface CollectionRequestListResult {
  collectionRequests: CollectionRequestResponse[];
  pagination: PaginationMetadata;
}

export const buildPagination = (
  total: number,
  page: number,
  limit: number,
): PaginationMetadata => {
  const totalPages = Math.max(1, Math.ceil(total / limit));

  return {
    page,
    limit,
    total,
    totalPages,
    hasNext: page < totalPages,
    hasPrevious: page > 1,
  };
};

const serializeCategory = (
  category: CategorySummarySource,
): CategorySummary => ({
  id: String(category._id),
  name: category.name,
  slug: category.slug,
  imageUrl: category.imageUrl,
  isActive: category.isActive,
});

export const loadCategorySummaries = async (
  categoryIds: Types.ObjectId[],
): Promise<Map<string, CategorySummary>> => {
  const uniqueIds = [...new Set(categoryIds.map((id) => id.toString()))];

  if (uniqueIds.length === 0) {
    return new Map();
  }

  const categories = await WasteCategory.find({ _id: { $in: uniqueIds } })
    .select("name slug imageUrl isActive")
    .lean();

  return new Map(
    categories.map((category) => [
      String(category._id),
      serializeCategory(category),
    ]),
  );
};

export const serializeCollectionRequest = (
  request: CollectionRequestDocument,
  categories: Map<string, CategorySummary>,
): CollectionRequestResponse => ({
  id: String(request._id),
  wasteCategory: categories.get(String(request.wasteCategory)) ?? null,
  wasteDetails: request.wasteDetails,
  quantity: request.quantity,
  unit: request.unit,
  pickupAddress: request.pickupAddress,
  preferredPickupDate: request.preferredPickupDate,
  preferredPickupTime: request.preferredPickupTime,
  additionalNotes: request.additionalNotes,
  collectionStatus: request.collectionStatus,
  paymentStatus: request.paymentStatus ?? "UNPAID",
  estimatedAmount: request.estimatedAmount ?? null,
  finalAmount: request.finalAmount ?? null,
  createdAt: request.createdAt,
  updatedAt: request.updatedAt,
});

export const createCollectionRequest = async (
  customerId: Types.ObjectId,
  categoryId: Types.ObjectId,
  input: CreateCollectionRequestInput,
): Promise<CollectionRequestResponse> => {
  const category = await WasteCategory.findOne({
    _id: categoryId,
    isActive: true,
  }).select("name slug imageUrl isActive");

  if (!category) {
    const categoryExists = await WasteCategory.exists({ _id: categoryId });

    throw new ApiError(
      400,
      categoryExists ? "Category is not available" : "Category not found",
    );
  }

  const request = await CollectionRequest.create({
    customer: customerId,
    wasteCategory: categoryId,
    wasteDetails: input.wasteDetails,
    quantity: input.quantity,
    unit: input.unit,
    pickupAddress: input.pickupAddress,
    preferredPickupDate: input.preferredPickupDate,
    preferredPickupTime: input.preferredPickupTime,
    ...(input.additionalNotes === undefined
      ? {}
      : { additionalNotes: input.additionalNotes }),
    // No pricing rule exists in the current domain schema. Never infer a
    // price from the category, quantity or unit, so the estimate stays null.
    estimatedAmount: null,
  });

  return serializeCollectionRequest(
    request,
    new Map([[String(category._id), serializeCategory(category)]]),
  );
};

export const listCollectionRequests = async (
  customerId: Types.ObjectId,
  query: ListCollectionRequestsQuery,
): Promise<CollectionRequestListResult> => {
  const filter: QueryFilter<ICollectionRequest> = { customer: customerId };

  if (query.status) {
    filter.collectionStatus = query.status;
  }

  const skip = (query.page - 1) * query.limit;

  const [requests, total] = await Promise.all([
    CollectionRequest.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(query.limit),
    CollectionRequest.countDocuments(filter),
  ]);

  const categories = await loadCategorySummaries(
    requests.map((request) => request.wasteCategory),
  );

  return {
    collectionRequests: requests.map((request) =>
      serializeCollectionRequest(request, categories),
    ),
    pagination: buildPagination(total, query.page, query.limit),
  };
};

export const getCollectionRequestById = async (
  customerId: Types.ObjectId,
  id: Types.ObjectId,
): Promise<CollectionRequestResponse> => {
  const request = await CollectionRequest.findOne({ _id: id, customer: customerId });

  if (!request) {
    throw new ApiError(404, "Collection request not found");
  }

  const categories = await loadCategorySummaries([request.wasteCategory]);

  return serializeCollectionRequest(request, categories);
};

export const cancelCollectionRequest = async (
  customerId: Types.ObjectId,
  id: Types.ObjectId,
): Promise<CollectionRequestResponse> => {
  const request = await CollectionRequest.findOneAndUpdate(
    {
      _id: id,
      customer: customerId,
      collectionStatus: { $in: CANCELLABLE_STATUSES },
    },
    { $set: { collectionStatus: "CANCELLED" } },
    { returnDocument: "after", runValidators: true },
  );

  if (!request) {
    const existing = await CollectionRequest.findOne({
      _id: id,
      customer: customerId,
    })
      .select("collectionStatus")
      .lean();

    if (!existing) {
      throw new ApiError(404, "Collection request not found");
    }

    throw new ApiError(
      409,
      `This request cannot be cancelled while it is ${existing.collectionStatus}`,
    );
  }

  const categories = await loadCategorySummaries([request.wasteCategory]);

  return serializeCollectionRequest(request, categories);
};
