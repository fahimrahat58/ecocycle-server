import type { HydratedDocument, QueryFilter, Types } from "mongoose";
import {
  CollectionRequest,
  User,
  WasteCategory,
  type CollectionStatus,
  type ICollectionRequest,
  type IWasteCategory,
  type QuantityUnit,
  type RequestPaymentStatus,
} from "../../models/index.js";
import { ApiError } from "../../utils/api-error.js";
import { escapeRegex, toObjectId } from "../../utils/validation.js";
import type {
  AdminListCollectionRequestsQuery,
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

export interface CustomerSummary {
  id: string;
  name: string;
  email?: string;
}

export interface OperatorSummary {
  id: string;
  name: string;
  email: string;
  role: "OPERATOR";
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

export interface AdminCollectionRequestListItem {
  id: string;
  customer: CustomerSummary | null;
  wasteCategory: CategorySummary | null;
  assignedOperator: OperatorSummary | null;
  collectionStatus: CollectionStatus;
  paymentStatus: RequestPaymentStatus;
  estimatedAmount: number | null;
  finalAmount: number | null;
  quantity: number;
  unit: QuantityUnit;
  pickupAddress: string;
  preferredPickupDate: Date;
  preferredPickupTime: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface AdminCollectionRequestDetail extends AdminCollectionRequestListItem {
  wasteDetails: string;
  additionalNotes?: string;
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

export interface AdminCollectionRequestListResult {
  collectionRequests: AdminCollectionRequestListItem[];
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

type PopulatedUser = { _id: Types.ObjectId; name?: string; email?: string; role?: string } | null;
type PopulatedCategory = CategorySummarySource | null;

interface PopulatedAdminRequest extends Omit<ICollectionRequest, "customer" | "wasteCategory" | "assignedOperator"> {
  _id: Types.ObjectId;
  customer: PopulatedUser;
  wasteCategory: PopulatedCategory;
  assignedOperator: PopulatedUser;
  createdAt: Date;
  updatedAt: Date;
}

const serializeAdminCustomer = (user: PopulatedUser): CustomerSummary | null => {
  if (!user?._id) return null;
  return {
    id: String(user._id),
    name: user.name ?? "Unknown customer",
    ...(user.email ? { email: user.email } : {}),
  };
};

const serializeAdminOperator = (user: PopulatedUser): OperatorSummary | null => {
  if (!user?._id || user.role !== "OPERATOR") return null;
  return {
    id: String(user._id),
    name: user.name ?? "Unknown operator",
    email: user.email ?? "",
    role: "OPERATOR",
  };
};

const serializeAdminCategory = (category: PopulatedCategory): CategorySummary | null => {
  if (!category?._id) return null;
  return serializeCategory(category);
};

const serializeAdminListItem = (request: PopulatedAdminRequest): AdminCollectionRequestListItem => ({
  id: String(request._id),
  customer: serializeAdminCustomer(request.customer),
  wasteCategory: serializeAdminCategory(request.wasteCategory),
  assignedOperator: serializeAdminOperator(request.assignedOperator),
  collectionStatus: request.collectionStatus,
  paymentStatus: request.paymentStatus ?? "UNPAID",
  estimatedAmount: request.estimatedAmount ?? null,
  finalAmount: request.finalAmount ?? null,
  quantity: request.quantity,
  unit: request.unit,
  pickupAddress: request.pickupAddress,
  preferredPickupDate: request.preferredPickupDate,
  preferredPickupTime: request.preferredPickupTime,
  createdAt: request.createdAt,
  updatedAt: request.updatedAt,
});

const serializeAdminDetail = (request: PopulatedAdminRequest): AdminCollectionRequestDetail => ({
  ...serializeAdminListItem(request),
  wasteDetails: request.wasteDetails,
  additionalNotes: request.additionalNotes,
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

export const listCollectionRequestsForAdmin = async (
  query: AdminListCollectionRequestsQuery,
): Promise<AdminCollectionRequestListResult> => {
  const filter: QueryFilter<ICollectionRequest> = {};

  if (query.collectionStatus) filter.collectionStatus = query.collectionStatus;
  if (query.paymentStatus) filter.paymentStatus = query.paymentStatus;
  if (query.category) filter.wasteCategory = toObjectId(query.category, "category id");
  if (query.assignedOperator) filter.assignedOperator = toObjectId(query.assignedOperator, "operator id");

  if (query.search) {
    const s = query.search.trim();
    if (/^[0-9a-fA-F]{24}$/.test(s)) {
      const oid = toObjectId(s, "search id");
      filter.$or = [{ _id: oid }, { customer: oid }, { assignedOperator: oid }, { wasteCategory: oid }];
    } else {
      const rx = new RegExp(escapeRegex(s), "i");
      const [matchingCustomers, matchingOperators] = await Promise.all([
        User.find({ role: "CUSTOMER", $or: [{ name: rx }, { email: rx }] }).select("_id").limit(200).lean(),
        User.find({ role: "OPERATOR", $or: [{ name: rx }, { email: rx }] }).select("_id").limit(200).lean(),
      ]);
      const or: QueryFilter<ICollectionRequest>[] = [
        { pickupAddress: rx },
        { wasteDetails: rx },
        { preferredPickupTime: rx },
      ];
      if (matchingCustomers.length > 0) or.push({ customer: { $in: matchingCustomers.map((u) => u._id) } });
      if (matchingOperators.length > 0) or.push({ assignedOperator: { $in: matchingOperators.map((u) => u._id) } });
      filter.$or = or;
    }
  }

  const skip = (query.page - 1) * query.limit;
  const [requests, total] = await Promise.all([
    CollectionRequest.find(filter)
      .select("-__v")
      .populate("customer", "name email role")
      .populate("wasteCategory", "name slug imageUrl isActive")
      .populate("assignedOperator", "name email role")
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(query.limit)
      .lean<PopulatedAdminRequest[]>(),
    CollectionRequest.countDocuments(filter),
  ]);

  return {
    collectionRequests: requests.map(serializeAdminListItem),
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

export const getCollectionRequestByIdForAdmin = async (
  id: Types.ObjectId,
): Promise<AdminCollectionRequestDetail> => {
  const request = await CollectionRequest.findById(id)
    .select("-__v")
    .populate("customer", "name email role")
    .populate("wasteCategory", "name slug imageUrl isActive")
    .populate("assignedOperator", "name email role")
    .lean<PopulatedAdminRequest | null>();

  if (!request) {
    throw new ApiError(404, "Collection request not found");
  }

  return serializeAdminDetail(request);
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
