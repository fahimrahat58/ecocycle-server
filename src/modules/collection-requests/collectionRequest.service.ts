import type { HydratedDocument, QueryFilter, Types } from "mongoose";
import {
  CollectionRequest,
  User,
  ServiceArea,
  WasteCategory,
  type CollectionStatus,
  type ICollectionRequest,
  type IServiceArea,
  type IWasteCategory,
  type QuantityUnit,
  type RequestPaymentStatus,
} from "../../models/index.js";
import { ApiError } from "../../utils/api-error.js";
import { escapeRegex, toObjectId } from "../../utils/validation.js";
import { emitNotificationSafely, emitNotificationToAdminsSafely } from "../notifications/notification.service.js";
import { ensureActiveOperatorExistsForAssignment } from "../operator-workflow/operatorAssignment.guard.js";
import type {
  AdminListCollectionRequestsQuery,
  ApproveCollectionRequestInput,
  CreateCollectionRequestInput,
  ListCollectionRequestsQuery,
  RejectCollectionRequestInput,
} from "./collectionRequest.validation.js";

export type CollectionRequestDocument = HydratedDocument<ICollectionRequest>;
type CategorySummarySource = Pick<IWasteCategory, "name" | "slug" | "imageUrl" | "isActive"> & {
  _id: Types.ObjectId;
};

const CANCELLABLE_STATUSES: readonly CollectionStatus[] = ["PENDING"];
const REVIEWABLE_STATUSES: readonly CollectionStatus[] = ["PENDING", "REQUESTED"];

export interface CategorySummary {
  id: string;
  name: string;
  slug: string;
  imageUrl: string;
  isActive: boolean;
}

export interface ServiceAreaSummary {
  id: string;
  name: string;
  description?: string;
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
  isActive?: boolean;
}

export interface CollectionRequestResponse {
  id: string;
  wasteCategory: CategorySummary | null;
  // Optional for backward compatibility with legacy requests created before service-area integration.
  serviceArea?: ServiceAreaSummary | null;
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
  rejectionReason?: string | null;
  reviewedAt?: Date | null;
  reviewedBy?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AdminCollectionRequestListItem {
  id: string;
  customer: CustomerSummary | null;
  wasteCategory: CategorySummary | null;
  serviceArea?: ServiceAreaSummary | null;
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
  rejectionReason?: string | null;
  reviewedAt?: Date | null;
  reviewedBy?: string | null;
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

export const buildPagination = (total: number, page: number, limit: number): PaginationMetadata => {
  const totalPages = Math.max(1, Math.ceil(total / limit));
  return { page, limit, total, totalPages, hasNext: page < totalPages, hasPrevious: page > 1 };
};

type ServiceAreaSummarySource = Pick<IServiceArea, "name" | "description" | "isActive"> & { _id: Types.ObjectId };

const serializeCategory = (category: CategorySummarySource): CategorySummary => ({
  id: String(category._id),
  name: category.name,
  slug: category.slug,
  imageUrl: category.imageUrl,
  isActive: category.isActive,
});

const serializeServiceArea = (area: ServiceAreaSummarySource): ServiceAreaSummary => ({
  id: String(area._id),
  name: area.name,
  ...(area.description ? { description: area.description } : {}),
  isActive: area.isActive,
});

export const loadCategorySummaries = async (categoryIds: Types.ObjectId[]): Promise<Map<string, CategorySummary>> => {
  const uniqueIds = [...new Set(categoryIds.map((id) => id.toString()))];
  if (uniqueIds.length === 0) return new Map();
  const categories = await WasteCategory.find({ _id: { $in: uniqueIds } })
    .select("name slug imageUrl isActive")
    .lean();
  return new Map(categories.map((category) => [String(category._id), serializeCategory(category as CategorySummarySource)]));
};

export const loadServiceAreaSummaries = async (
  serviceAreaIds: Array<Types.ObjectId | null | undefined>,
): Promise<Map<string, ServiceAreaSummary>> => {
  const uniqueIds = [...new Set(serviceAreaIds.filter(Boolean).map((id) => String(id)))];
  if (uniqueIds.length === 0) return new Map();
  const areas = await ServiceArea.find({ _id: { $in: uniqueIds } })
    .select("name description isActive")
    .lean();
  return new Map(areas.map((area) => [String(area._id), serializeServiceArea(area as ServiceAreaSummarySource)]));
};

export const serializeCollectionRequest = (
  request: CollectionRequestDocument,
  categories: Map<string, CategorySummary>,
  serviceAreas: Map<string, ServiceAreaSummary> = new Map(),
): CollectionRequestResponse => ({
  id: String(request._id),
  wasteCategory: categories.get(String(request.wasteCategory)) ?? null,
  serviceArea: request.serviceArea ? serviceAreas.get(String(request.serviceArea)) ?? null : null,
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
  rejectionReason: request.rejectionReason ?? null,
  reviewedAt: request.reviewedAt ?? null,
  reviewedBy: request.reviewedBy ? String(request.reviewedBy) : null,
  createdAt: request.createdAt,
  updatedAt: request.updatedAt,
});

type PopulatedUser = { _id: Types.ObjectId; name?: string; email?: string; role?: string; isActive?: boolean } | null;
type PopulatedCategory = CategorySummarySource | null;
type PopulatedServiceArea = ServiceAreaSummarySource | null;

interface PopulatedAdminRequest extends Omit<ICollectionRequest, "customer" | "wasteCategory" | "assignedOperator" | "reviewedBy" | "serviceArea"> {
  _id: Types.ObjectId;
  customer: PopulatedUser;
  wasteCategory: PopulatedCategory;
  serviceArea?: PopulatedServiceArea;
  assignedOperator: PopulatedUser;
  reviewedBy?: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const serializeAdminCustomer = (user: PopulatedUser): CustomerSummary | null => {
  if (!user?._id) return null;
  return { id: String(user._id), name: user.name ?? "Unknown customer", ...(user.email ? { email: user.email } : {}) };
};

const serializeAdminOperator = (user: PopulatedUser): OperatorSummary | null => {
  if (!user?._id || user.role !== "OPERATOR") return null;
  return {
    id: String(user._id),
    name: user.name ?? "Unknown operator",
    email: user.email ?? "",
    role: "OPERATOR",
    isActive: user.isActive !== false,
  };
};

const serializeAdminCategory = (category: PopulatedCategory): CategorySummary | null => {
  if (!category?._id) return null;
  return serializeCategory(category);
};

const serializeAdminServiceArea = (area: PopulatedServiceArea): ServiceAreaSummary | null => {
  if (!area?._id) return null;
  return serializeServiceArea(area);
};

const serializeAdminListItem = (request: PopulatedAdminRequest): AdminCollectionRequestListItem => ({
  id: String(request._id),
  customer: serializeAdminCustomer(request.customer),
  wasteCategory: serializeAdminCategory(request.wasteCategory),
  serviceArea: serializeAdminServiceArea(request.serviceArea ?? null),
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
  rejectionReason: request.rejectionReason ?? null,
  reviewedAt: request.reviewedAt ?? null,
  reviewedBy: request.reviewedBy ? String(request.reviewedBy) : null,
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
  const serviceAreaId = toObjectId(input.serviceArea, "service area id");

  const [category, serviceArea] = await Promise.all([
    WasteCategory.findOne({ _id: categoryId, isActive: true }).select("name slug imageUrl isActive"),
    ServiceArea.findById(serviceAreaId).select("name description isActive"),
  ]);

  if (!category) {
    const categoryExists = await WasteCategory.exists({ _id: categoryId });
    throw new ApiError(400, categoryExists ? "Category is not available" : "Category not found");
  }
  if (!serviceArea) {
    throw new ApiError(400, "Service area not found");
  }
  if (!serviceArea.isActive) {
    throw new ApiError(400, "Service area is not available");
  }

  const request = await CollectionRequest.create({
    customer: customerId,
    wasteCategory: categoryId,
    serviceArea: serviceAreaId,
    wasteDetails: input.wasteDetails,
    quantity: input.quantity,
    unit: input.unit,
    pickupAddress: input.pickupAddress,
    preferredPickupDate: input.preferredPickupDate,
    preferredPickupTime: input.preferredPickupTime,
    ...(input.additionalNotes === undefined ? {} : { additionalNotes: input.additionalNotes }),
    estimatedAmount: null,
  });

  // Best-effort: notify admins after successful save (never before, never blocking).
  await emitNotificationToAdminsSafely({
    title: "New collection request",
    message: `A new collection request (${String(request._id)}) was submitted and is pending review.`,
    type: "REQUEST_CREATED",
    relatedRequestId: request._id as Types.ObjectId,
    dedupeKeyBase: `collection-request:${String(request._id)}:created`,
  });

  return serializeCollectionRequest(
    request,
    new Map([[String(category._id), serializeCategory(category as CategorySummarySource)]]),
    new Map([[String(serviceArea._id), serializeServiceArea(serviceArea as ServiceAreaSummarySource)]]),
  );
};

export const listCollectionRequests = async (
  customerId: Types.ObjectId,
  query: ListCollectionRequestsQuery,
): Promise<CollectionRequestListResult> => {
  const filter: QueryFilter<ICollectionRequest> = { customer: customerId };
  if (query.status) filter.collectionStatus = query.status;
  const skip = (query.page - 1) * query.limit;
  const [requests, total] = await Promise.all([
    CollectionRequest.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(query.limit),
    CollectionRequest.countDocuments(filter),
  ]);
  const [categories, serviceAreas] = await Promise.all([
    loadCategorySummaries(requests.map((request) => request.wasteCategory)),
    loadServiceAreaSummaries(requests.map((request) => request.serviceArea)),
  ]);
  return {
    collectionRequests: requests.map((request) => serializeCollectionRequest(request, categories, serviceAreas)),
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
      .populate("serviceArea", "name description isActive")
      .populate("assignedOperator", "name email role isActive")
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(query.limit)
      .lean<PopulatedAdminRequest[]>(),
    CollectionRequest.countDocuments(filter),
  ]);

  return { collectionRequests: requests.map(serializeAdminListItem), pagination: buildPagination(total, query.page, query.limit) };
};

export const getCollectionRequestById = async (
  customerId: Types.ObjectId,
  id: Types.ObjectId,
): Promise<CollectionRequestResponse> => {
  const request = await CollectionRequest.findOne({ _id: id, customer: customerId });
  if (!request) throw new ApiError(404, "Collection request not found");
  const [categories, serviceAreas] = await Promise.all([
    loadCategorySummaries([request.wasteCategory]),
    loadServiceAreaSummaries([request.serviceArea]),
  ]);
  return serializeCollectionRequest(request, categories, serviceAreas);
};

export const getCollectionRequestByIdForAdmin = async (id: Types.ObjectId): Promise<AdminCollectionRequestDetail> => {
  const request = await CollectionRequest.findById(id)
    .select("-__v")
    .populate("customer", "name email role")
    .populate("wasteCategory", "name slug imageUrl isActive")
    .populate("serviceArea", "name description isActive")
    .populate("assignedOperator", "name email role isActive")
    .lean<PopulatedAdminRequest | null>();
  if (!request) throw new ApiError(404, "Collection request not found");
  return serializeAdminDetail(request);
};

export const cancelCollectionRequest = async (
  customerId: Types.ObjectId,
  id: Types.ObjectId,
): Promise<CollectionRequestResponse> => {
  const request = await CollectionRequest.findOneAndUpdate(
    { _id: id, customer: customerId, collectionStatus: { $in: CANCELLABLE_STATUSES } },
    { $set: { collectionStatus: "CANCELLED" } },
    { returnDocument: "after", runValidators: true },
  );

  if (!request) {
    const existing = await CollectionRequest.findOne({ _id: id, customer: customerId }).select("collectionStatus").lean();
    if (!existing) throw new ApiError(404, "Collection request not found");
    throw new ApiError(409, `This request cannot be cancelled while it is ${existing.collectionStatus}`);
  }

  const [categories, serviceAreas] = await Promise.all([
    loadCategorySummaries([request.wasteCategory]),
    loadServiceAreaSummaries([request.serviceArea]),
  ]);
  return serializeCollectionRequest(request, categories, serviceAreas);
};

const loadPopulatedAdminRequest = async (id: Types.ObjectId): Promise<AdminCollectionRequestDetail> => {
  return getCollectionRequestByIdForAdmin(id);
};

const rejectInvalidReviewState = (status: CollectionStatus): never => {
  if (status === "REJECTED") throw new ApiError(409, "This request has already been rejected");
  if (status === "APPROVED") throw new ApiError(409, "This request has already been approved");
  if (status === "ASSIGNED" || status === "IN_PROGRESS" || status === "COLLECTED" || status === "COMPLETED") {
    throw new ApiError(409, `This request cannot be reviewed while it is ${status}`);
  }
  if (status === "CANCELLED") throw new ApiError(409, "Cancelled requests cannot be reviewed");
  throw new ApiError(409, `This request cannot be reviewed while it is ${status}`);
};

export const approveCollectionRequest = async (
  requestId: Types.ObjectId,
  adminId: Types.ObjectId,
  input: ApproveCollectionRequestInput,
): Promise<AdminCollectionRequestDetail> => {
  const now = new Date();
  const operatorId = input.operatorId ? toObjectId(input.operatorId, "operator id") : null;

  if (operatorId) {
    await ensureActiveOperatorExistsForAssignment(operatorId);
  }

  // Atomic conditional update prevents double-review/races and, when assigning,
  // makes approval+assignment a single DB operation (no partial state).
  const update = operatorId
    ? {
        $set: {
          collectionStatus: "ASSIGNED" as const,
          assignedOperator: operatorId,
          reviewedAt: now,
          reviewedBy: adminId,
          rejectionReason: null,
        },
      }
    : {
        $set: {
          collectionStatus: "APPROVED" as const,
          reviewedAt: now,
          reviewedBy: adminId,
          rejectionReason: null,
        },
      };

  const updated = await CollectionRequest.findOneAndUpdate(
    { _id: requestId, collectionStatus: { $in: [...REVIEWABLE_STATUSES] } },
    update,
    { returnDocument: "after", runValidators: true },
  ).select("customer assignedOperator").lean();

  if (!updated) {
    const existing = await CollectionRequest.findById(requestId).select("collectionStatus").lean();
    if (!existing) throw new ApiError(404, "Collection request not found");
    return rejectInvalidReviewState(existing.collectionStatus);
  }
  const approvedRequest = updated;

  // Best-effort notifications; never fail the main operation.
  await emitNotificationSafely({
    userId: approvedRequest.customer as Types.ObjectId,
    title: "Collection request approved",
    message: `Your collection request ${String(requestId)} was approved.`,
    type: "REQUEST_APPROVED",
    relatedRequestId: requestId,
    dedupeKey: `collection-request:${String(requestId)}:approved:${String(approvedRequest.customer)}`,
  });

  if (operatorId && updated.assignedOperator) {
    await emitNotificationSafely({
      userId: approvedRequest.assignedOperator as Types.ObjectId,
      title: "New collection assignment",
      message: `You were assigned to collection request ${String(requestId)}.`,
      type: "OPERATOR_ASSIGNED",
      relatedRequestId: requestId,
      dedupeKey: `collection-request:${String(requestId)}:assigned:${String(approvedRequest.assignedOperator)}`,
    });
  }

  return loadPopulatedAdminRequest(requestId);
};

export const rejectCollectionRequest = async (
  requestId: Types.ObjectId,
  adminId: Types.ObjectId,
  input: RejectCollectionRequestInput,
): Promise<AdminCollectionRequestDetail> => {
  const now = new Date();
  const updated = await CollectionRequest.findOneAndUpdate(
    { _id: requestId, collectionStatus: { $in: [...REVIEWABLE_STATUSES] } },
    {
      $set: {
        collectionStatus: "REJECTED",
        rejectionReason: input.reason.trim(),
        reviewedAt: now,
        reviewedBy: adminId,
      },
    },
    { returnDocument: "after", runValidators: true },
  ).select("customer").lean();

  if (!updated) {
    const existing = await CollectionRequest.findById(requestId).select("collectionStatus").lean();
    if (!existing) throw new ApiError(404, "Collection request not found");
    return rejectInvalidReviewState(existing.collectionStatus);
  }
  const rejectedRequest = updated;

  await emitNotificationSafely({
    userId: rejectedRequest.customer as Types.ObjectId,
    title: "Collection request rejected",
    message: `Your collection request ${String(requestId)} was rejected. Reason: ${input.reason.trim()}`,
    type: "REQUEST_REJECTED",
    relatedRequestId: requestId,
    dedupeKey: `collection-request:${String(requestId)}:rejected:${String(rejectedRequest.customer)}`,
  });

  return loadPopulatedAdminRequest(requestId);
};



