import { Types, type HydratedDocument, type QueryFilter } from "mongoose";
import {
  CollectionRequest,
  Payment,
  User,
  ServiceArea,
  Upload,
  WasteCategory,
  type CollectionStatus,
  type ICollectionRequest,
  type IServiceArea,
  type IWasteCategory,
  type QuantityUnit,
  type RequestPaymentStatus,
} from "../../models/index.js";
import { stripeCurrency } from "../../config/stripe.js";
import { ApiError } from "../../utils/api-error.js";
import { formatRequestNumber } from "../../utils/request-display.js";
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

// Assignment: customers may cancel only while REQUESTED, APPROVED, or SCHEDULED.
// PENDING/ASSIGNED are this codebase's pre-collection aliases for REQUESTED/APPROVED.
const CANCELLABLE_STATUSES: readonly CollectionStatus[] = [
  "PENDING",
  "REQUESTED",
  "APPROVED",
  "ASSIGNED",
  "SCHEDULED",
];
const REVIEWABLE_STATUSES: readonly CollectionStatus[] = ["PENDING", "REQUESTED"];

export interface CategorySummary {
  id: string;
  name: string;
  slug: string;
  imageUrl: string;
  pricePerUnit: number | null;
  isActive: boolean;
}

export interface ServiceAreaSummary {
  id: string;
  name: string;
  cityOrDistrict?: string;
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

export interface RequestItemResponse {
  wasteCategory: CategorySummary | null;
  quantity: number;
  unit: QuantityUnit;
  estimatedPricePerUnit: number | null;
  estimatedLineTotal: number | null;
  actualCollectedWeight: number | null;
  recyclableQuantity: number | null;
  nonRecyclableQuantity: number | null;
  processingStatus: "NOT_PROCESSED" | "PROCESSED";
  processedAt: Date | null;
  processedBy: string | null;
  processingNotes: string | null;
  recyclingCenterName: string | null;
  collectedAt: Date | null;
  collectionNotes: string | null;
}

export interface FeeLineItemResponse {
  wasteCategoryId: string;
  categoryName: string;
  unit: QuantityUnit;
  actualCollectedWeight: number;
  pricePerUnit: number;
  lineTotal: number;
}

export interface FeeCalculationResponse {
  calculatedAt: Date;
  calculatedBy: string | null;
  currency: string;
  totalAmount: number;
  basis: "ACTUAL_COLLECTED_WEIGHT" | "MANUAL";
  lineItems: FeeLineItemResponse[];
}

export interface CollectionRequestResponse {
  id: string;
  wasteCategory: CategorySummary | null;
  items: RequestItemResponse[];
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
  feeCalculation: FeeCalculationResponse | null;
  rejectionReason?: string | null;
  reviewedAt?: Date | null;
  reviewedBy?: string | null;
  confirmedPickupDate?: Date | null;
  confirmedPickupTime?: string | null;
  scheduledAt?: Date | null;
  scheduledBy?: string | null;
  actualWasteRecordedAt?: Date | null;
  collectionProofImageUrl?: string | null;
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
  confirmedPickupDate?: Date | null;
  confirmedPickupTime?: string | null;
  scheduledAt?: Date | null;
  scheduledBy?: string | null;
  actualWasteRecordedAt?: Date | null;
  collectionProofImageUrl?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AdminCollectionRequestDetail extends AdminCollectionRequestListItem {
  wasteDetails: string;
  additionalNotes?: string;
  items: RequestItemResponse[];
  feeCalculation: FeeCalculationResponse | null;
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
  pricePerUnit: typeof (category as any).pricePerUnit === "number" && Number.isFinite((category as any).pricePerUnit) ? (category as any).pricePerUnit : null,
  isActive: category.isActive,
});

const serializeServiceArea = (area: ServiceAreaSummarySource): ServiceAreaSummary => ({
  id: String(area._id),
  name: area.name,
  ...((area as any).cityOrDistrict ? { cityOrDistrict: (area as any).cityOrDistrict } : {}),
  ...(area.description ? { description: area.description } : {}),
  isActive: area.isActive,
});

export const loadCategorySummaries = async (categoryIds: Types.ObjectId[]): Promise<Map<string, CategorySummary>> => {
  const uniqueIds = [...new Set(categoryIds.map((id) => id.toString()))];
  if (uniqueIds.length === 0) return new Map();
  const categories = await WasteCategory.find({ _id: { $in: uniqueIds } })
    .select("name slug imageUrl isActive pricePerUnit")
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

export const serializeRequestItems = (
  request: CollectionRequestDocument,
  categories: Map<string, CategorySummary>,
): RequestItemResponse[] => {
  const rawItems = Array.isArray((request as any).items) && (request as any).items.length > 0
    ? ((request as any).items as any[])
    : [{ wasteCategory: request.wasteCategory, quantity: request.quantity, unit: request.unit, processingStatus: "NOT_PROCESSED" }];

  return rawItems.map((item) => {
    const quantity = Number(item.quantity);
    const snapshotPrice = typeof item.estimatedPricePerUnit === "number" && Number.isFinite(item.estimatedPricePerUnit)
      ? item.estimatedPricePerUnit
      : null;
    const category = categories.get(String(item.wasteCategory)) ?? null;
    // Prefer the stored snapshot; fall back to current category price only for legacy requests with no snapshot.
    const effectivePrice = snapshotPrice ?? (typeof category?.pricePerUnit === "number" && Number.isFinite(category.pricePerUnit) ? category.pricePerUnit : null);
    const estimatedLineTotal = effectivePrice !== null && Number.isFinite(quantity) ? Math.round(effectivePrice * quantity * 100) / 100 : null;
    return {
      wasteCategory: category,
      quantity,
      unit: item.unit,
      estimatedPricePerUnit: effectivePrice,
      estimatedLineTotal,
      actualCollectedWeight: typeof item.actualCollectedWeight === "number" ? item.actualCollectedWeight : item.actualCollectedWeight === 0 ? 0 : null,
      recyclableQuantity: typeof item.recyclableQuantity === "number" ? item.recyclableQuantity : item.recyclableQuantity === 0 ? 0 : null,
      nonRecyclableQuantity: typeof item.nonRecyclableQuantity === "number" ? item.nonRecyclableQuantity : item.nonRecyclableQuantity === 0 ? 0 : null,
      processingStatus: item.processingStatus === "PROCESSED" ? "PROCESSED" : "NOT_PROCESSED",
      processedAt: item.processedAt ? new Date(item.processedAt) : null,
      processedBy: item.processedBy ? String(item.processedBy) : null,
      processingNotes: item.processingNotes ?? null,
      recyclingCenterName: item.recyclingCenterName ?? null,
      collectedAt: item.collectedAt ? new Date(item.collectedAt) : null,
      collectionNotes: item.collectionNotes ?? null,
    };
  });
};

const serializeFeeCalculation = (request: CollectionRequestDocument): FeeCalculationResponse | null => {
  const fee = (request as any).feeCalculation;
  if (!fee || typeof fee !== "object") return null;
  return {
    calculatedAt: fee.calculatedAt ? new Date(fee.calculatedAt) : new Date(0),
    calculatedBy: fee.calculatedBy ? String(fee.calculatedBy) : null,
    currency: typeof fee.currency === "string" ? fee.currency : "USD",
    totalAmount: typeof fee.totalAmount === "number" ? fee.totalAmount : 0,
    basis: fee.basis === "MANUAL" ? "MANUAL" : "ACTUAL_COLLECTED_WEIGHT",
    lineItems: Array.isArray(fee.lineItems)
      ? fee.lineItems.map((li: any) => ({
          wasteCategoryId: String(li.wasteCategory),
          categoryName: String(li.categoryName ?? ""),
          unit: li.unit,
          actualCollectedWeight: Number(li.actualCollectedWeight ?? 0),
          pricePerUnit: Number(li.pricePerUnit ?? 0),
          lineTotal: Number(li.lineTotal ?? 0),
        }))
      : [],
  };
};

export const serializeCollectionRequest = (
  request: CollectionRequestDocument,
  categories: Map<string, CategorySummary>,
  serviceAreas: Map<string, ServiceAreaSummary> = new Map(),
): CollectionRequestResponse => ({
  id: String(request._id),
  wasteCategory: categories.get(String(request.wasteCategory)) ?? null,
  items: serializeRequestItems(request, categories),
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
  feeCalculation: serializeFeeCalculation(request),
  rejectionReason: request.rejectionReason ?? null,
  reviewedAt: request.reviewedAt ?? null,
  reviewedBy: request.reviewedBy ? String(request.reviewedBy) : null,
  confirmedPickupDate: (request as any).confirmedPickupDate ?? null,
  confirmedPickupTime: (request as any).confirmedPickupTime ?? null,
  scheduledAt: (request as any).scheduledAt ?? null,
  scheduledBy: (request as any).scheduledBy ? String((request as any).scheduledBy) : null,
  actualWasteRecordedAt: (request as any).actualWasteRecordedAt ?? null,
  collectionProofImageUrl: (request as any).collectionProofImageUrl ?? null,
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
  confirmedPickupDate: (request as any).confirmedPickupDate ?? null,
  confirmedPickupTime: (request as any).confirmedPickupTime ?? null,
  scheduledAt: (request as any).scheduledAt ?? null,
  scheduledBy: (request as any).scheduledBy ? String((request as any).scheduledBy) : null,
  actualWasteRecordedAt: (request as any).actualWasteRecordedAt ?? null,
  collectionProofImageUrl: (request as any).collectionProofImageUrl ?? null,
  createdAt: request.createdAt,
  updatedAt: request.updatedAt,
});

const serializeAdminDetail = (
  request: PopulatedAdminRequest,
  categories: Map<string, CategorySummary>,
): AdminCollectionRequestDetail => ({
  ...serializeAdminListItem(request),
  wasteDetails: request.wasteDetails,
  additionalNotes: request.additionalNotes,
  items: serializeRequestItems(request as unknown as CollectionRequestDocument, categories),
  feeCalculation: serializeFeeCalculation(request as unknown as CollectionRequestDocument),
});

const normalizeRequestedItems = (input: CreateCollectionRequestInput) => {
  const items = (input.items && input.items.length > 0)
    ? input.items
    : [{ wasteCategory: input.wasteCategory!, quantity: input.quantity!, unit: input.unit! }];
  return items.map((item) => ({
    wasteCategory: toObjectId(item.wasteCategory, "category id"),
    quantity: item.quantity,
    unit: item.unit,
    processingStatus: "NOT_PROCESSED" as const,
  }));
};

const roundMoney = (value: number): number => Math.round(value * 100) / 100;

export const createCollectionRequest = async (
  customerId: Types.ObjectId,
  categoryId: Types.ObjectId,
  input: CreateCollectionRequestInput,
): Promise<CollectionRequestResponse> => {
  const serviceAreaId = toObjectId(input.serviceArea, "service area id");
  const baseItems = normalizeRequestedItems(input);
  const primaryCategoryId = baseItems[0]?.wasteCategory ?? categoryId;
  const uniqueCategoryIds = [...new Set(baseItems.map((i) => String(i.wasteCategory)))].map((id) => new Types.ObjectId(id));

  const [categories, serviceArea] = await Promise.all([
    WasteCategory.find({ _id: { $in: uniqueCategoryIds } }).select("name slug imageUrl isActive pricePerUnit"),
    ServiceArea.findById(serviceAreaId).select("name description isActive"),
  ]);

  const byId = new Map(categories.map((c) => [String((c as any)._id), c]));
  for (const id of uniqueCategoryIds) {
    const cat = byId.get(String(id));
    if (!cat) throw new ApiError(400, "Category not found");
    if (!cat.isActive) throw new ApiError(400, `Category '${cat.name}' is not available`);
  }
  if (!serviceArea) throw new ApiError(400, "Service area not found");
  if (!serviceArea.isActive) throw new ApiError(400, "Service area is not available");

  // Server-side estimate: requested quantity * current active category price.
  // Snapshot the unit price per item so future category price changes do not affect this request.
  let estimatedTotal = 0;
  let estimateComplete = true;
  const items = baseItems.map((item) => {
    const cat = byId.get(String(item.wasteCategory));
    const pricePerUnit = typeof (cat as any)?.pricePerUnit === "number" && Number.isFinite((cat as any).pricePerUnit)
      ? Number((cat as any).pricePerUnit)
      : null;
    if (pricePerUnit === null) {
      estimateComplete = false;
    } else {
      estimatedTotal += pricePerUnit * item.quantity;
    }
    return { ...item, estimatedPricePerUnit: pricePerUnit };
  });
  const estimatedAmount = estimateComplete ? roundMoney(estimatedTotal) : null;

  const legacyQuantity = items.length === 1 ? items[0].quantity : items.reduce((sum, it) => sum + it.quantity, 0);
  const legacyUnit = items[0].unit;

  const request = await CollectionRequest.create({
    customer: customerId,
    wasteCategory: primaryCategoryId,
    items,
    serviceArea: serviceAreaId,
    wasteDetails: input.wasteDetails,
    quantity: legacyQuantity,
    unit: legacyUnit,
    pickupAddress: input.pickupAddress,
    preferredPickupDate: input.preferredPickupDate,
    preferredPickupTime: input.preferredPickupTime,
    ...(input.additionalNotes === undefined ? {} : { additionalNotes: input.additionalNotes }),
    estimatedAmount,
  });

  await emitNotificationToAdminsSafely({
    title: "New collection request",
    message: `A new collection request (${String(request._id)}) was submitted and is pending review.`,
    type: "REQUEST_CREATED",
    relatedRequestId: request._id as Types.ObjectId,
    dedupeKeyBase: `collection-request:${String(request._id)}:created`,
  });

  const categorySummaries = new Map(categories.map((category) => [String((category as any)._id), serializeCategory(category as CategorySummarySource)]));
  return serializeCollectionRequest(
    request,
    categorySummaries,
    new Map([[String((serviceArea as any)._id), serializeServiceArea(serviceArea as ServiceAreaSummarySource)]]),
  );
};

export const listCollectionRequests = async (
  customerId: Types.ObjectId,
  query: ListCollectionRequestsQuery,
): Promise<CollectionRequestListResult> => {
  const filter: QueryFilter<ICollectionRequest> = { customer: customerId };
  if (query.status) filter.collectionStatus = query.status;
  if (query.search) {
    const s = query.search.trim();
    if (/^[0-9a-fA-F]{24}$/.test(s)) {
      // Allow customers to find a request by its own id (ownership still enforced by customer filter).
      filter._id = toObjectId(s, "request id");
    } else {
      const rx = new RegExp(escapeRegex(s), "i");
      const matchingCategories = await WasteCategory.find({ name: rx }).select("_id").limit(100).lean();
      const or: QueryFilter<ICollectionRequest>[] = [
        { pickupAddress: rx },
        { wasteDetails: rx },
        { preferredPickupTime: rx },
      ];
      if (matchingCategories.length > 0) {
        const catIds = matchingCategories.map((c) => c._id);
        or.push({ wasteCategory: { $in: catIds } }, { "items.wasteCategory": { $in: catIds } });
      }
      filter.$or = or;
    }
  }
  const sortNewestFirst = (query.sort ?? "newest") !== "oldest";
  const sort: Record<string, 1 | -1> = sortNewestFirst ? { createdAt: -1, _id: -1 } : { createdAt: 1, _id: 1 };
  const skip = (query.page - 1) * query.limit;
  const [requests, total] = await Promise.all([
    CollectionRequest.find(filter).sort(sort).skip(skip).limit(query.limit),
    CollectionRequest.countDocuments(filter),
  ]);
  const [categories, serviceAreas] = await Promise.all([
    loadCategorySummaries(requests.flatMap((request) => collectCategoryIds(request))),
    loadServiceAreaSummaries(requests.map((request) => request.serviceArea)),
  ]);
  return {
    collectionRequests: requests.map((request) => serializeCollectionRequest(request, categories, serviceAreas)),
    pagination: buildPagination(total, query.page, query.limit),
  };
};

const findRequestIdsByShortNumber = async (search: string): Promise<Types.ObjectId[]> => {
  const normalized = search.trim().replace(/^#/, "").toLowerCase();
  if (!/^[0-9a-f]{8}$/.test(normalized)) return [];
  const matches = await CollectionRequest.find({
    $expr: {
      $regexMatch: {
        input: { $toLower: { $toString: "$_id" } },
        regex: `${normalized}$`,
      },
    },
  })
    .select("_id")
    .limit(50)
    .lean();
  return matches.map((m) => m._id as Types.ObjectId);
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
      const [matchingCustomers, matchingOperators, shortIdMatches] = await Promise.all([
        User.find({ role: "CUSTOMER", $or: [{ name: rx }, { email: rx }] }).select("_id").limit(200).lean(),
        User.find({ role: "OPERATOR", $or: [{ name: rx }, { email: rx }] }).select("_id").limit(200).lean(),
        findRequestIdsByShortNumber(s),
      ]);
      const or: QueryFilter<ICollectionRequest>[] = [
        { pickupAddress: rx },
        { wasteDetails: rx },
        { preferredPickupTime: rx },
      ];
      if (shortIdMatches.length > 0) or.push({ _id: { $in: shortIdMatches } });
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

const toId = (value: any): Types.ObjectId | null => {
  if (!value) return null;
  if (value instanceof Types.ObjectId) return value;
  if (typeof value === "string" && Types.ObjectId.isValid(value)) return new Types.ObjectId(value);
  if (typeof value === "object" && value._id) return toId(value._id);
  return null;
};

const collectCategoryIds = (request: CollectionRequestDocument | any): Types.ObjectId[] => {
  const ids: Types.ObjectId[] = [];
  const primary = toId(request.wasteCategory);
  if (primary) ids.push(primary);
  if (Array.isArray(request.items)) {
    for (const item of request.items) {
      const id = toId(item?.wasteCategory);
      if (id) ids.push(id);
    }
  }
  return ids;
};

export const getCollectionRequestById = async (
  customerId: Types.ObjectId,
  id: Types.ObjectId,
): Promise<CollectionRequestResponse> => {
  const request = await CollectionRequest.findOne({ _id: id, customer: customerId });
  if (!request) throw new ApiError(404, "Collection request not found");
  const [categories, serviceAreas] = await Promise.all([
    loadCategorySummaries(collectCategoryIds(request)),
    loadServiceAreaSummaries([request.serviceArea]),
  ]);
  return serializeCollectionRequest(request, categories, serviceAreas);
};

const ensureRequestItems = (request: any) => {
  const items = Array.isArray(request.items) && request.items.length > 0
    ? request.items
    : [{ wasteCategory: request.wasteCategory, quantity: request.quantity, unit: request.unit, processingStatus: "NOT_PROCESSED" }];
  request.items = items;
  return items as any[];
};

const assertCategoryInRequest = (request: any, categoryId: string) => {
  const items = ensureRequestItems(request);
  const found = items.find((it) => String(it.wasteCategory) === String(categoryId));
  if (!found) throw new ApiError(400, `Category ${categoryId} is not part of this request`);
  return found;
};

const verifyOperatorProofUpload = async (
  requestId: Types.ObjectId,
  operatorId: Types.ObjectId,
  secureUrl: string,
): Promise<void> => {
  const upload = await Upload.findOne({
    secureUrl,
    relatedRequest: requestId,
    owner: operatorId,
  })
    .select("_id")
    .lean();

  if (!upload) {
    throw new ApiError(
      400,
      "Collection proof must be an upload owned by this operator and linked to this request",
    );
  }
};

export const recordCollectedWeights = async (
  requestId: Types.ObjectId,
  actorId: Types.ObjectId,
  actorRole: "ADMIN" | "OPERATOR",
  input: { items: Array<{ wasteCategory: string; actualCollectedWeight: number; collectionNotes?: string }>; actualWasteRecordedAt?: Date; collectionProofImageUrl?: string | null; markCollected?: boolean },
): Promise<AdminCollectionRequestDetail> => {
  const request = await CollectionRequest.findById(requestId);
  if (!request) throw new ApiError(404, "Collection request not found");
  if (actorRole === "OPERATOR") {
    if (!request.assignedOperator || String(request.assignedOperator) !== String(actorId)) throw new ApiError(404, "Assignment not found");
    if (input.collectionProofImageUrl) {
      await verifyOperatorProofUpload(requestId, actorId, input.collectionProofImageUrl);
    }
  }
  if (!["SCHEDULED", "IN_PROGRESS", "COLLECTED"].includes(request.collectionStatus)) {
    throw new ApiError(409, `Collected weights can only be recorded for scheduled/in-progress/collected requests (current: ${request.collectionStatus})`);
  }
  const now = new Date();
  for (const itemInput of input.items) {
    const item = assertCategoryInRequest(request, itemInput.wasteCategory);
    if (item.processingStatus === "PROCESSED") {
      throw new ApiError(409, "Cannot change collected weight for a category that has already been processed");
    }
    item.actualCollectedWeight = itemInput.actualCollectedWeight;
    item.collectedAt = item.collectedAt ?? (input.actualWasteRecordedAt ?? now);
    if (itemInput.collectionNotes !== undefined) item.collectionNotes = itemInput.collectionNotes.trim() || null;
  }
  if (input.actualWasteRecordedAt !== undefined) (request as any).actualWasteRecordedAt = input.actualWasteRecordedAt;
  if (input.collectionProofImageUrl !== undefined) (request as any).collectionProofImageUrl = input.collectionProofImageUrl;
  if (request.collectionStatus !== "COLLECTED" && input.markCollected !== false) {
    request.collectionStatus = "COLLECTED" as any;
  }
  request.markModified("items");
  await request.save();

  if (request.collectionStatus === "COLLECTED") {
    await emitNotificationSafely({
      userId: request.customer as any,
      title: "Waste collected",
      message: `Waste for collection request ${formatRequestNumber(request._id)} has been collected.`,
      type: "WASTE_COLLECTED",
      relatedRequestId: request._id as any,
      dedupeKey: `collection-request:${String(request._id)}:collected:customer:${String(request.customer)}`,
    });
    await emitNotificationToAdminsSafely({
      title: "Waste collected",
      message: `Collection request ${formatRequestNumber(request._id)} was marked as collected.`,
      type: "WASTE_COLLECTED",
      relatedRequestId: request._id as any,
      dedupeKeyBase: `collection-request:${String(request._id)}:collected`,
    });
  }
  return getCollectionRequestByIdForAdmin(requestId);
};

export const processCollectionItems = async (
  requestId: Types.ObjectId,
  actorId: Types.ObjectId,
  input: { items: Array<{ wasteCategory: string; recyclableQuantity: number; nonRecyclableQuantity: number; processingNotes?: string; recyclingCenterName?: string }> },
  actorRole: "ADMIN" | "OPERATOR" = "ADMIN",
): Promise<AdminCollectionRequestDetail> => {
  const request = await CollectionRequest.findById(requestId);
  if (!request) throw new ApiError(404, "Collection request not found");
  if (actorRole === "OPERATOR") {
    if (!request.assignedOperator || String(request.assignedOperator) !== String(actorId)) throw new ApiError(404, "Assignment not found");
  }
  // Processing happens after collection. If a payable amount exists, require successful payment first.
  if (!["COLLECTED", "PAID", "COMPLETED", "AWAITING_PAYMENT"].includes(request.collectionStatus)) {
    throw new ApiError(409, `Items can only be processed after collection/payment as applicable (current status: ${request.collectionStatus})`);
  }
  const amountDue = typeof request.finalAmount === "number" ? request.finalAmount : (request as any).feeCalculation?.totalAmount;
  if (typeof amountDue === "number" && amountDue > 0 && request.paymentStatus !== "PAID") {
    throw new ApiError(409, "Payment must be completed before recording recycling/processing results for this request");
  }
  const now = new Date();
  const items = ensureRequestItems(request);
  for (const itemInput of input.items) {
    const item = assertCategoryInRequest(request, itemInput.wasteCategory);
    if (item.processingStatus === "PROCESSED") {
      throw new ApiError(409, "This category has already been processed");
    }
    const actual = typeof item.actualCollectedWeight === "number" ? item.actualCollectedWeight : null;
    if (actual === null) throw new ApiError(409, "Actual collected weight must be recorded before processing this category");
    const total = itemInput.recyclableQuantity + itemInput.nonRecyclableQuantity;
    if (Math.abs(total - actual) > 0.0001) {
      throw new ApiError(400, "Recyclable + non-recyclable quantity must equal actual collected weight for a category");
    }
    item.recyclableQuantity = itemInput.recyclableQuantity;
    item.nonRecyclableQuantity = itemInput.nonRecyclableQuantity;
    item.processingStatus = "PROCESSED";
    item.processedAt = now;
    item.processedBy = actorId as any;
    if (itemInput.processingNotes !== undefined) item.processingNotes = itemInput.processingNotes.trim() || null;
    if (itemInput.recyclingCenterName !== undefined) item.recyclingCenterName = itemInput.recyclingCenterName.trim() || null;
  }
  const allProcessed = items.length > 0 && items.every((it: any) => it.processingStatus === "PROCESSED");
  request.markModified("items");
  await request.save();
  if (allProcessed) {
    await emitNotificationSafely({
      userId: request.customer as any,
      title: "Recycling completed",
      message: `Recycling/processing for collection request ${formatRequestNumber(request._id)} has been completed.`,
      type: "RECYCLING_COMPLETED" as any,
      relatedRequestId: request._id as any,
      dedupeKey: `collection-request:${String(request._id)}:recycling-completed:customer:${String(request.customer)}`,
    });
  }
  return getCollectionRequestByIdForAdmin(requestId);
};

const buildFinalFeeCalculation = async (
  request: any,
  calculatedBy: Types.ObjectId,
) => {
  const items = ensureRequestItems(request);
  const categoryIds = [...new Set(items.map((it: any) => String(it.wasteCategory)))].map((id) => new Types.ObjectId(id));
  const categories = await WasteCategory.find({ _id: { $in: categoryIds } }).select("name pricePerUnit isActive").lean();
  const byId = new Map(categories.map((c: any) => [String(c._id), c]));
  const lineItems: any[] = [];
  for (const item of items) {
    const cat = byId.get(String((item as any).wasteCategory));
    if (!cat) throw new ApiError(400, "A waste category used by this request no longer exists");
    // Use server-saved per-item price snapshot when present (protects existing requests from future price changes).
    // Fall back to current category price for legacy requests created before snapshots existed.
    const snapshotPrice = typeof (item as any).estimatedPricePerUnit === "number" && Number.isFinite((item as any).estimatedPricePerUnit)
      ? Number((item as any).estimatedPricePerUnit)
      : null;
    const currentPrice = typeof (cat as any).pricePerUnit === "number" && Number.isFinite((cat as any).pricePerUnit)
      ? Number((cat as any).pricePerUnit)
      : null;
    const price = snapshotPrice ?? currentPrice;
    if (price === null) throw new ApiError(409, `Category '${(cat as any).name}' has no configured price per unit`);
    const actual = typeof (item as any).actualCollectedWeight === "number" ? (item as any).actualCollectedWeight : null;
    if (actual === null) throw new ApiError(409, "Actual collected weight must be recorded for all categories before calculating fee");
    const lineTotal = Math.round(actual * price * 100) / 100;
    lineItems.push({ wasteCategory: (item as any).wasteCategory, categoryName: (cat as any).name, unit: (item as any).unit, actualCollectedWeight: actual, pricePerUnit: price, lineTotal });
  }
  const totalAmount = Math.round(lineItems.reduce((s, li) => s + li.lineTotal, 0) * 100) / 100;
  return {
    calculatedAt: new Date(),
    calculatedBy: calculatedBy as any,
    currency: stripeCurrency,
    totalAmount,
    lineItems,
    basis: "ACTUAL_COLLECTED_WEIGHT" as const,
  };
};

export const calculateRequestFee = async (
  requestId: Types.ObjectId,
  adminId: Types.ObjectId,
): Promise<AdminCollectionRequestDetail> => {
  const request = await CollectionRequest.findById(requestId);
  if (!request) throw new ApiError(404, "Collection request not found");
  if (request.collectionStatus !== "COLLECTED" && request.collectionStatus !== "COMPLETED") {
    throw new ApiError(409, `Fee can only be calculated after collection (current status: ${request.collectionStatus})`);
  }
  if (request.paymentStatus === "PAID" || request.paymentStatus === "PENDING") {
    throw new ApiError(409, "Fee cannot be recalculated after payment has started or completed");
  }
  const paidPayment = await Payment.exists({ collectionRequest: requestId, paymentStatus: "SUCCEEDED" });
  if (paidPayment) throw new ApiError(409, "Fee cannot be recalculated after payment has completed");
  const feeCalculation = await buildFinalFeeCalculation(request, adminId);
  (request as any).feeCalculation = feeCalculation;
  (request as any).finalAmount = feeCalculation.totalAmount;
  if (request.collectionStatus === "COLLECTED") {
    request.collectionStatus = "AWAITING_PAYMENT" as any;
  }
  request.markModified("feeCalculation");
  await request.save();

  // Match the operator confirmation flow: customers must be notified when the
  // final amount becomes payable. Dedupe keeps repeated calculations harmless.
  if (request.collectionStatus === "AWAITING_PAYMENT") {
    await emitNotificationSafely({
      userId: request.customer as any,
      title: "Payment required",
      message: `Final fee for collection request ${formatRequestNumber(request._id)} is ready. Please complete payment.`,
      type: "PAYMENT_PENDING",
      relatedRequestId: request._id as any,
      dedupeKey: `collection-request:${String(request._id)}:payment-pending:customer:${String(request.customer)}`,
    });
  }

  return getCollectionRequestByIdForAdmin(requestId);
};

export const calculateAssignmentFee = async (
  requestId: Types.ObjectId,
  operatorId: Types.ObjectId,
): Promise<AdminCollectionRequestDetail> => {
  const request = await CollectionRequest.findById(requestId);
  if (!request) throw new ApiError(404, "Collection request not found");
  if (!request.assignedOperator || String(request.assignedOperator) !== String(operatorId)) {
    throw new ApiError(404, "Assignment not found");
  }
  if (request.collectionStatus !== "COLLECTED") {
    throw new ApiError(409, `Final fee can only be confirmed after collection (current status: ${request.collectionStatus})`);
  }
  if (request.paymentStatus === "PAID" || request.paymentStatus === "PENDING") {
    throw new ApiError(409, "Final fee cannot be changed after payment has started or completed");
  }
  const paidPayment = await Payment.exists({ collectionRequest: requestId, paymentStatus: "SUCCEEDED" });
  if (paidPayment) throw new ApiError(409, "Final fee cannot be changed after payment has completed");

  const feeCalculation = await buildFinalFeeCalculation(request, operatorId);
  (request as any).feeCalculation = feeCalculation;
  (request as any).finalAmount = feeCalculation.totalAmount;
  request.collectionStatus = "AWAITING_PAYMENT" as any;
  request.markModified("feeCalculation");
  await request.save();

  await emitNotificationSafely({
    userId: request.customer as any,
    title: "Payment required",
    message: `Final fee for collection request ${formatRequestNumber(request._id)} is ready. Please complete payment.`,
    type: "PAYMENT_PENDING",
    relatedRequestId: request._id as any,
    dedupeKey: `collection-request:${String(request._id)}:payment-pending:customer:${String(request.customer)}`,
  });

  return getCollectionRequestByIdForAdmin(requestId);
};

export const completeCollectionRequest = async (
  requestId: Types.ObjectId,
  adminId: Types.ObjectId,
): Promise<AdminCollectionRequestDetail> => {
  const request = await CollectionRequest.findById(requestId);
  if (!request) throw new ApiError(404, "Collection request not found");
  if (request.collectionStatus === "COMPLETED") return getCollectionRequestByIdForAdmin(requestId);
  // Completion requires collected work, processed categories, and verified
  // payment whenever a fee exists (never trust frontend state).
  if (!["COLLECTED", "PAID", "AWAITING_PAYMENT"].includes(request.collectionStatus)) {
    throw new ApiError(409, `Request cannot be completed in status ${request.collectionStatus}`);
  }
  const items = ensureRequestItems(request);
  const allProcessed = items.length > 0 && items.every((it: any) => it.processingStatus === "PROCESSED");
  if (!allProcessed) throw new ApiError(409, "All request categories must be processed before completion");
  const hasFee = (request.finalAmount ?? 0) > 0 || (request as any).feeCalculation?.totalAmount > 0;
  if (hasFee && request.paymentStatus !== "PAID") {
    throw new ApiError(409, "Verified payment is required before this request can be completed");
  }
  request.collectionStatus = "COMPLETED" as any;
  (request as any).reviewedAt = (request as any).reviewedAt ?? new Date();
  (request as any).reviewedBy = (request as any).reviewedBy ?? (adminId as any);
  await request.save();

  // Defensive emit (also emitted when all items processed). Dedupe prevents duplicates.
  await emitNotificationSafely({
    userId: request.customer as any,
    title: "Recycling completed",
    message: `Recycling/processing for collection request ${formatRequestNumber(request._id)} has been completed.`,
    type: "RECYCLING_COMPLETED" as any,
    relatedRequestId: request._id as any,
    dedupeKey: `collection-request:${String(request._id)}:recycling-completed:customer:${String(request.customer)}`,
  });

  return getCollectionRequestByIdForAdmin(requestId);
};

export const getCollectionRequestByIdForAdmin = async (id: Types.ObjectId): Promise<AdminCollectionRequestDetail> => {
  const request = await CollectionRequest.findById(id)
    .select("-__v")
    .populate("customer", "name email role")
    .populate("wasteCategory", "name slug imageUrl isActive pricePerUnit")
    .populate("serviceArea", "name description isActive")
    .populate("assignedOperator", "name email role isActive")
    .lean<PopulatedAdminRequest | null>();
  if (!request) throw new ApiError(404, "Collection request not found");
  const categories = await loadCategorySummaries(collectCategoryIds(request as any));
  // also ensure primary category present in map when populated object was used
  const primary = request.wasteCategory as any;
  if (primary?._id && !categories.has(String(primary._id))) {
    categories.set(String(primary._id), serializeCategory(primary));
  }
  // ensure item categories present when they were populated-like? (items store ids only) - map covers.
  return serializeAdminDetail(request, categories);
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
  // Approve without assignment => APPROVED. Approve + assign => ASSIGNED,
  // consistent with the dedicated assign endpoint and admin/operator UIs.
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
    message: `Your collection request ${formatRequestNumber(requestId)} was approved.`,
    type: "REQUEST_APPROVED",
    relatedRequestId: requestId,
    dedupeKey: `collection-request:${String(requestId)}:approved:${String(approvedRequest.customer)}`,
  });

  if (operatorId && updated.assignedOperator) {
    await emitNotificationSafely({
      userId: approvedRequest.assignedOperator as Types.ObjectId,
      title: "New collection assignment",
      message: `You were assigned to collection request ${formatRequestNumber(requestId)}.`,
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
    message: `Your collection request ${formatRequestNumber(requestId)} was rejected. Reason: ${input.reason.trim()}`,
    type: "REQUEST_REJECTED",
    relatedRequestId: requestId,
    dedupeKey: `collection-request:${String(requestId)}:rejected:${String(rejectedRequest.customer)}`,
  });

  return loadPopulatedAdminRequest(requestId);
};



