import { Types, type HydratedDocument, type QueryFilter } from "mongoose";
import {
  CollectionRequest,
  Payment,
  RecyclingCenter,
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
import { assertNotBeforeScheduled, resolveScheduledInstant } from "../../utils/schedule-time.js";
import { formatRequestNumber } from "../../utils/request-display.js";
import { escapeRegex, toObjectId } from "../../utils/validation.js";
import { emitNotificationSafely, emitNotificationToAdminsSafely } from "../notifications/notification.service.js";
import { ensureActiveOperatorExistsForAssignment } from "../operator-workflow/operatorAssignment.guard.js";
import {
  CANCELLABLE_STATUSES,
  REVIEWABLE_STATUSES,
  assertPaymentStatusForStage,
  assertRequestInStatus,
  assertRequestTransition,
  nextRequiredStep,
} from "./workflow.js";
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

// Cancellation rules (authoritative): REQUESTED -> CANCELLED and APPROVED -> CANCELLED
// only, before collection starts. PENDING is the legacy alias of REQUESTED.
// REVIEWABLE_STATUSES (REQUESTED + legacy PENDING) are defined in workflow.ts.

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
  phoneNumber?: string;
}

export interface OperatorSummary {
  id: string;
  name: string;
  email: string;
  role: "OPERATOR";
  isActive?: boolean;
  phoneNumber?: string;
}

// Lightweight per-category summary exposed in the admin list (no N+1 detail calls).
export interface AdminRequestItemSummary {
  categoryName: string;
  categoryImageUrl: string | null;
  quantity: number;
  unit: QuantityUnit;
  estimatedWeight: number | null;
  actualCollectedWeight: number | null;
}

// Minimal, non-sensitive operator info exposed to the owning customer.
export interface CustomerOperatorSummary {
  id: string;
  name: string;
  email?: string;
}

export interface RequestItemResponse {
  wasteCategory: CategorySummary | null;
  quantity: number;
  unit: QuantityUnit;
  description: string | null;
  imageUrl: string | null;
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
  // Public short request number shown in the UI (e.g. #A1B2C3D4).
  requestNumber: string;
  wasteCategory: CategorySummary | null;
  items: RequestItemResponse[];
  // Optional for backward compatibility with legacy requests created before service-area integration.
  serviceArea?: ServiceAreaSummary | null;
  // Assigned operator summary (populated for customer list/detail responses).
  assignedOperator?: CustomerOperatorSummary | null;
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
  scheduleNotes?: string | null;
  scheduledAt?: Date | null;
  scheduledBy?: string | null;
  actualWasteRecordedAt?: Date | null;
  collectionProofImageUrl?: string | null;
  completedAt?: Date | null;
  completedBy?: string | null;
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
  itemSummary?: AdminRequestItemSummary[];
  estimatedWeight?: number | null;
  actualWeight?: number | null;
  pickupAddress: string;
  preferredPickupDate: Date;
  preferredPickupTime: string;
  rejectionReason?: string | null;
  reviewedAt?: Date | null;
  reviewedBy?: string | null;
  confirmedPickupDate?: Date | null;
  confirmedPickupTime?: string | null;
  scheduleNotes?: string | null;
  scheduledAt?: Date | null;
  scheduledBy?: string | null;
  actualWasteRecordedAt?: Date | null;
  collectionProofImageUrl?: string | null;
  completedAt?: Date | null;
  completedBy?: string | null;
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

// Only populated operator documents expose customer-safe info. An unpopulated
// ObjectId (or deleted user) yields null instead of leaking raw identifiers.
const serializeCustomerOperator = (value: unknown): CustomerOperatorSummary | null => {
  if (!value || typeof value !== "object") return null;
  const operator = value as { _id?: unknown; name?: unknown; email?: unknown };
  if (!operator._id) return null;
  return {
    id: String(operator._id),
    name: typeof operator.name === "string" && operator.name.trim().length > 0 ? operator.name : "Assigned operator",
    ...(typeof operator.email === "string" && operator.email.length > 0 ? { email: operator.email } : {}),
  };
};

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
    const itemKey = toId(item.wasteCategory) ?? toId(request.wasteCategory);
    const category: CategorySummary | null = (itemKey ? categories.get(String(itemKey)) : null) ?? null;
    // Prefer the stored snapshot; fall back to current category price only for legacy requests with no snapshot.
    const effectivePrice = snapshotPrice ?? (typeof category?.pricePerUnit === "number" && Number.isFinite(category.pricePerUnit) ? category.pricePerUnit : null);
    const estimatedLineTotal = effectivePrice !== null && Number.isFinite(quantity) ? Math.round(effectivePrice * quantity * 100) / 100 : null;
    return {
      wasteCategory: category,
      quantity,
      unit: item.unit,
      description: typeof item.description === "string" && item.description.trim().length > 0 ? item.description.trim() : null,
      imageUrl: typeof item.imageUrl === "string" && item.imageUrl.trim().length > 0 ? item.imageUrl.trim() : null,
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
  requestNumber: formatRequestNumber(request._id),
  wasteCategory: categories.get(String(request.wasteCategory)) ?? null,
  items: serializeRequestItems(request, categories),
  serviceArea: request.serviceArea ? serviceAreas.get(String(request.serviceArea)) ?? null : null,
  assignedOperator: serializeCustomerOperator((request as any).assignedOperator),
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
  scheduleNotes: (request as any).scheduleNotes ?? null,
  scheduledAt: (request as any).scheduledAt ?? null,
  scheduledBy: (request as any).scheduledBy ? String((request as any).scheduledBy) : null,
  actualWasteRecordedAt: (request as any).actualWasteRecordedAt ?? null,
  collectionProofImageUrl: (request as any).collectionProofImageUrl ?? null,
  completedAt: (request as any).completedAt ?? null,
  completedBy: (request as any).completedBy ? String((request as any).completedBy) : null,
  createdAt: request.createdAt,
  updatedAt: request.updatedAt,
});

type PopulatedUser = { _id: Types.ObjectId; name?: string; email?: string; role?: string; isActive?: boolean; phoneNumber?: string } | null;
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

const normalizePhone = (value?: string | null): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const serializeAdminCustomer = (user: PopulatedUser): CustomerSummary | null => {
  if (!user?._id) return null;
  const phoneNumber = normalizePhone(user.phoneNumber);
  return {
    id: String(user._id),
    name: user.name ?? "Unknown customer",
    ...(user.email ? { email: user.email } : {}),
    ...(phoneNumber ? { phoneNumber } : {}),
  };
};

const serializeAdminOperator = (user: PopulatedUser): OperatorSummary | null => {
  if (!user?._id || user.role !== "OPERATOR") return null;
  const phoneNumber = normalizePhone(user.phoneNumber);
  return {
    id: String(user._id),
    name: user.name ?? "Unknown operator",
    email: user.email ?? "",
    role: "OPERATOR",
    isActive: user.isActive !== false,
    ...(phoneNumber ? { phoneNumber } : {}),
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

const roundWeightValue = (value: number): number => Math.round(value * 1e6) / 1e6;

const buildAdminItemSummary = (
  request: PopulatedAdminRequest,
  categories: Map<string, CategorySummary>,
): AdminRequestItemSummary[] => {
  const primary = request.wasteCategory as any;
  const primaryKey = toId(primary) ?? toId(request.wasteCategory);
  const rawItems = Array.isArray((request as any).items) && (request as any).items.length > 0
    ? ((request as any).items as any[])
    : [{ wasteCategory: primaryKey ?? request.wasteCategory, quantity: request.quantity, unit: request.unit }];

  return rawItems.map((item) => {
    const populatedCategory = item?.wasteCategory && typeof item.wasteCategory === "object" && item.wasteCategory._id
      ? item.wasteCategory
      : null;
    const itemCategoryId = populatedCategory?._id ?? item?.wasteCategory;
    const itemKey = toId(itemCategoryId);
    const category: CategorySummary | null = populatedCategory
      ?? (itemKey ? categories.get(String(itemKey)) ?? null : null);
    const quantity = Number(item?.quantity);
    const isWeightUnit = item?.unit === "KG" || item?.unit === "kg";
    const actual = typeof item?.actualCollectedWeight === "number" && Number.isFinite(item.actualCollectedWeight)
      ? item.actualCollectedWeight
      : null;
    return {
      categoryName: category?.name ?? "Unknown category",
      categoryImageUrl: category?.imageUrl ?? null,
      quantity: Number.isFinite(quantity) ? quantity : 0,
      unit: item?.unit ?? request.unit,
      estimatedWeight: isWeightUnit && Number.isFinite(quantity) ? roundWeightValue(quantity) : null,
      actualCollectedWeight: actual !== null ? roundWeightValue(actual) : null,
    };
  });
};

const serializeAdminListItem = (
  request: PopulatedAdminRequest,
  categories: Map<string, CategorySummary>,
): AdminCollectionRequestListItem => {
  const itemSummary = buildAdminItemSummary(request, categories);
  const primaryKey = toId(request.wasteCategory);
  const primaryCategory = primaryKey ? categories.get(String(primaryKey)) ?? null : null;
  const estimatedWeightTotal = itemSummary.reduce((sum, item) => sum + (item.estimatedWeight ?? 0), 0);
  const actualWeights = itemSummary.filter((item) => item.actualCollectedWeight !== null);
  const actualWeightTotal = actualWeights.length > 0
    ? roundWeightValue(actualWeights.reduce((sum, item) => sum + (item.actualCollectedWeight ?? 0), 0))
    : null;
  return {
    id: String(request._id),
    customer: serializeAdminCustomer(request.customer),
    wasteCategory: primaryCategory ?? serializeAdminCategory(request.wasteCategory),
    serviceArea: serializeAdminServiceArea(request.serviceArea ?? null),
    assignedOperator: serializeAdminOperator(request.assignedOperator),
    collectionStatus: request.collectionStatus,
    paymentStatus: request.paymentStatus ?? "UNPAID",
    estimatedAmount: request.estimatedAmount ?? null,
    finalAmount: request.finalAmount ?? null,
    quantity: request.quantity,
    unit: request.unit,
    itemSummary,
    estimatedWeight: estimatedWeightTotal > 0 ? roundWeightValue(estimatedWeightTotal) : null,
    actualWeight: actualWeightTotal,
    pickupAddress: request.pickupAddress,
    preferredPickupDate: request.preferredPickupDate,
    preferredPickupTime: request.preferredPickupTime,
  rejectionReason: request.rejectionReason ?? null,
  reviewedAt: request.reviewedAt ?? null,
  reviewedBy: request.reviewedBy ? String(request.reviewedBy) : null,
  confirmedPickupDate: (request as any).confirmedPickupDate ?? null,
  confirmedPickupTime: (request as any).confirmedPickupTime ?? null,
  scheduleNotes: (request as any).scheduleNotes ?? null,
  scheduledAt: (request as any).scheduledAt ?? null,
  scheduledBy: (request as any).scheduledBy ? String((request as any).scheduledBy) : null,
  actualWasteRecordedAt: (request as any).actualWasteRecordedAt ?? null,
  collectionProofImageUrl: (request as any).collectionProofImageUrl ?? null,
  completedAt: (request as any).completedAt ?? null,
  completedBy: (request as any).completedBy ? String((request as any).completedBy) : null,
  createdAt: request.createdAt,
  updatedAt: request.updatedAt,
  };
};

const serializeAdminDetail = (
  request: PopulatedAdminRequest,
  categories: Map<string, CategorySummary>,
): AdminCollectionRequestDetail => ({
  ...serializeAdminListItem(request, categories),
  wasteDetails: request.wasteDetails,
  additionalNotes: request.additionalNotes,
  items: serializeRequestItems(request as unknown as CollectionRequestDocument, categories),
  feeCalculation: serializeFeeCalculation(request as unknown as CollectionRequestDocument),
});

const normalizeOptionalText = (value?: string | null): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const normalizeRequestedItems = (input: CreateCollectionRequestInput) => {
  const items = (input.items && input.items.length > 0)
    ? input.items
    : [{ wasteCategory: input.wasteCategory!, quantity: input.quantity!, unit: input.unit! }];
  return items.map((item) => ({
    wasteCategory: toObjectId(item.wasteCategory, "category id"),
    quantity: item.quantity,
    unit: item.unit,
    description: normalizeOptionalText((item as { description?: string }).description),
    imageUrl: normalizeOptionalText((item as { imageUrl?: string }).imageUrl),
    processingStatus: "NOT_PROCESSED" as const,
  }));
};

const roundMoney = (value: number): number => Math.round(value * 100) / 100;

export const createCollectionRequest = async (
  customerId: Types.ObjectId,
  categoryId: Types.ObjectId,
  input: CreateCollectionRequestInput,
): Promise<CollectionRequestResponse> => {
  // Server-side time restriction: preferred pickup date/time must not be in the past (interpreted in Asia/Dhaka).
  {
    const instant = resolveScheduledInstant(input.preferredPickupDate as any, input.preferredPickupTime as any);
    if (instant && instant.getTime() < Date.now()) {
      const err: any = new Error("Preferred pickup date/time cannot be in the past.");
      err.statusCode = 400; err.isOperational = true; throw err;
    }
  }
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

  // Optional per-category waste images must be uploads owned by this customer and not
  // already attached to another request. They are linked to the new request after creation.
  const imageUrls = [...new Set(items.map((item) => item.imageUrl).filter((url): url is string => Boolean(url)))];
  let imageUploadIds: Types.ObjectId[] = [];
  if (imageUrls.length > 0) {
    const uploads = await Upload.find({
      owner: customerId,
      secureUrl: { $in: imageUrls },
      mimeType: { $in: ["image/jpeg", "image/png", "image/webp"] },
      relatedRequest: null,
    })
      .select("_id secureUrl")
      .lean();
    const byUrl = new Map(uploads.map((upload) => [upload.secureUrl, upload._id as Types.ObjectId]));
    for (const url of imageUrls) {
      if (!byUrl.has(url)) {
        throw new ApiError(400, "Waste images must be images uploaded by this customer and not linked to another request");
      }
    }
    imageUploadIds = [...byUrl.values()];
  }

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
    // Canonical workflow status on submission; PENDING remains a legacy alias.
    collectionStatus: "REQUESTED",
    paymentStatus: "UNPAID",
  });

  if (imageUploadIds.length > 0) {
    await Upload.updateMany(
      { _id: { $in: imageUploadIds }, owner: customerId, relatedRequest: null },
      { $set: { relatedRequest: request._id } },
    );
  }

  await emitNotificationToAdminsSafely({
    title: "New collection request",
    message: `A new collection request (${formatRequestNumber(request._id)}) was submitted and is pending review.`,
    type: "REQUEST_CREATED",
    relatedRequestId: request._id as Types.ObjectId,
    dedupeKeyBase: `collection-request:${String(request._id)}:created`,
  });
  // Confirmation to the customer for their own submission (deduped per request).
  await emitNotificationSafely({
    userId: customerId,
    title: "Collection request received",
    message: `Your collection request ${formatRequestNumber(request._id)} has been submitted and is awaiting admin review.`,
    type: "REQUEST_CREATED",
    relatedRequestId: request._id as Types.ObjectId,
    dedupeKey: `collection-request:${String(request._id)}:created:customer:${String(customerId)}`,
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
    const shortNumber = s.replace(/^#/, "").toLowerCase();
    if (/^[0-9a-fA-F]{24}$/.test(s)) {
      // Allow customers to find a request by its own id (ownership still enforced by customer filter).
      filter._id = toObjectId(s, "request id");
    } else if (/^[0-9a-f]{8}$/.test(shortNumber)) {
      // Request numbers shown in the UI are the last 8 hex characters of the id.
      // Ownership is still enforced by the customer filter on the same query.
      (filter as Record<string, unknown>).$expr = {
        $regexMatch: {
          input: { $toLower: { $toString: "$_id" } },
          regex: `${shortNumber}$`,
        },
      };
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
    CollectionRequest.find(filter)
      .populate("assignedOperator", "name email")
      .sort(sort)
      .skip(skip)
      .limit(query.limit),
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
      .populate("customer", "name email role phoneNumber")
      .populate("wasteCategory", "name slug imageUrl isActive")
      .populate("serviceArea", "name description isActive")
      .populate("assignedOperator", "name email role isActive phoneNumber")
      .sort(query.sort === "oldest" ? { createdAt: 1, _id: 1 } : { createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(query.limit)
      .lean<PopulatedAdminRequest[]>(),
    CollectionRequest.countDocuments(filter),
  ]);

  const categoryIds = requests.flatMap((r) => collectCategoryIds(r as any));
  const categories = await loadCategorySummaries(categoryIds);
  for (const req of requests) {
    const primary = (req as any).wasteCategory;
    if (primary?._id && !categories.has(String(primary._id))) {
      categories.set(String(primary._id), serializeCategory(primary));
    }
  }

  return { collectionRequests: requests.map((r) => serializeAdminListItem(r, categories)), pagination: buildPagination(total, query.page, query.limit) };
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
  const request = await CollectionRequest.findOne({ _id: id, customer: customerId })
    .populate("assignedOperator", "name email");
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

const buildFeeSnapshotFromWeights = async (
  request: any,
  calculatedBy: Types.ObjectId,
  calculatedAt: Date,
) => {
  const items = ensureRequestItems(request);
  const categoryIds = [...new Set(items.map((it: any) => String(it.wasteCategory)))].map(
    (id) => new Types.ObjectId(id),
  );
  const categories = await WasteCategory.find({ _id: { $in: categoryIds } })
    .select("name pricePerUnit isActive")
    .lean();
  const byId = new Map(categories.map((c: any) => [String(c._id), c]));
  const lineItems: any[] = [];
  for (const item of items) {
    const cat = byId.get(String((item as any).wasteCategory));
    if (!cat) throw new ApiError(400, "A waste category used by this request no longer exists");
    // Historical price snapshot saved when the customer created the request.
    // Current category prices are only a fallback for legacy requests without a snapshot.
    const snapshotPrice =
      typeof (item as any).estimatedPricePerUnit === "number" &&
      Number.isFinite((item as any).estimatedPricePerUnit)
        ? Number((item as any).estimatedPricePerUnit)
        : null;
    const currentPrice =
      typeof (cat as any).pricePerUnit === "number" && Number.isFinite((cat as any).pricePerUnit)
        ? Number((cat as any).pricePerUnit)
        : null;
    const price = snapshotPrice ?? currentPrice;
    if (price === null) {
      throw new ApiError(409, `Category '${(cat as any).name}' has no configured price per unit`);
    }
    const actual =
      typeof (item as any).actualCollectedWeight === "number" &&
      Number.isFinite((item as any).actualCollectedWeight)
        ? (item as any).actualCollectedWeight
        : null;
    if (actual === null) {
      throw new ApiError(409, "Actual collected weight must be recorded for all categories before calculating fee");
    }
    const lineTotal = Math.round(actual * price * 100) / 100;
    lineItems.push({
      wasteCategory: (item as any).wasteCategory,
      categoryName: (cat as any).name,
      unit: (item as any).unit,
      actualCollectedWeight: actual,
      pricePerUnit: price,
      lineTotal,
    });
  }
  const totalAmount = Math.round(lineItems.reduce((s, li) => s + li.lineTotal, 0) * 100) / 100;
  return {
    calculatedAt,
    calculatedBy: calculatedBy as any,
    currency: stripeCurrency,
    totalAmount,
    lineItems,
    basis: "ACTUAL_COLLECTED_WEIGHT" as const,
  };
};

export const recordCollectedWeights = async (
  requestId: Types.ObjectId,
  actorId: Types.ObjectId,
  actorRole: "ADMIN" | "OPERATOR",
  input: {
    items: Array<{ wasteCategory: string; actualCollectedWeight: number; collectionNotes?: string }>;
    actualWasteRecordedAt?: Date;
    collectionProofImageUrl?: string | null;
  },
): Promise<AdminCollectionRequestDetail> => {
  if (actorRole !== "OPERATOR") {
    throw new ApiError(403, "Only the operator assigned to this request can collect the waste");
  }
  const request = await CollectionRequest.findById(requestId);
  if (!request) throw new ApiError(404, "Collection request not found");
  if (!request.assignedOperator || String(request.assignedOperator) !== String(actorId)) {
    throw new ApiError(404, "Assignment not found");
  }
  if (input.collectionProofImageUrl) {
    await verifyOperatorProofUpload(requestId, actorId, input.collectionProofImageUrl);
  }
  // Step 4: only SCHEDULED requests can become COLLECTED.
  assertRequestInStatus(request.collectionStatus, "SCHEDULED", "record waste collection");
  assertPaymentStatusForStage(request.collectionStatus, request.paymentStatus ?? "UNPAID");
  // Server-authoritative time check: collection cannot happen before the confirmed
  // pickup date/time. The browser clock is never trusted.
  assertNotBeforeScheduled({
    scheduledDate: (request as any).confirmedPickupDate ?? null,
    scheduledTime: (request as any).confirmedPickupTime ?? null,
    actionLabel: "Recording collected weights",
    requireSchedule: true,
  });

  const requestItems = ensureRequestItems(request);
  const requiredCategoryIds = requestItems.map((it: any) => String(it.wasteCategory));
  const submittedCategoryIds = input.items.map((it) => String(it.wasteCategory));
  if (new Set(submittedCategoryIds).size !== submittedCategoryIds.length) {
    throw new ApiError(400, "Duplicate waste category in collected weights");
  }
  const missing = requiredCategoryIds.filter((id) => !submittedCategoryIds.includes(id));
  const extra = submittedCategoryIds.filter((id) => !requiredCategoryIds.includes(id));
  if (missing.length > 0 || extra.length > 0) {
    throw new ApiError(
      400,
      "Provide an actual collected weight for every category in this request and no other categories",
    );
  }
  let totalWeight = 0;
  for (const itemInput of input.items) {
    if (
      typeof itemInput.actualCollectedWeight !== "number" ||
      !Number.isFinite(itemInput.actualCollectedWeight) ||
      itemInput.actualCollectedWeight < 0
    ) {
      throw new ApiError(400, "Actual collected weight must be a valid non-negative number");
    }
    totalWeight += itemInput.actualCollectedWeight;
  }
  if (totalWeight <= 0) {
    throw new ApiError(400, "Total collected weight must be greater than 0");
  }

  const now = new Date();
  const collectedAt = input.actualWasteRecordedAt ?? now;
  if (Number.isNaN(collectedAt.getTime())) {
    throw new ApiError(400, "Actual collection date/time is invalid");
  }
  if (collectedAt.getTime() > now.getTime() + 60_000) {
    throw new ApiError(400, "Actual collection date/time cannot be in the future");
  }

  // Apply actual weights in memory and calculate the authoritative fee snapshot
  // BEFORE persisting anything, so an incomplete/invalid collection never lands
  // in COLLECTED or AWAITING_PAYMENT.
  for (const itemInput of input.items) {
    const item = assertCategoryInRequest(request, itemInput.wasteCategory);
    item.actualCollectedWeight = itemInput.actualCollectedWeight;
    item.collectedAt = collectedAt;
    if (itemInput.collectionNotes !== undefined) {
      item.collectionNotes = itemInput.collectionNotes.trim() || null;
    }
  }
  const feeCalculation = await buildFeeSnapshotFromWeights(request, actorId, now);

  // Atomic conditional update: exactly one concurrent collection attempt can win.
  const updated = await CollectionRequest.findOneAndUpdate(
    {
      _id: requestId,
      assignedOperator: actorId,
      collectionStatus: "SCHEDULED",
      paymentStatus: "UNPAID",
    },
    {
      $set: {
        items: request.items,
        collectionStatus: "AWAITING_PAYMENT",
        paymentStatus: "UNPAID",
        actualWasteRecordedAt: collectedAt,
        ...(input.collectionProofImageUrl !== undefined
          ? { collectionProofImageUrl: input.collectionProofImageUrl }
          : {}),
        finalAmount: feeCalculation.totalAmount,
        feeCalculation,
      },
    },
    { returnDocument: "after", runValidators: true },
  );
  if (!updated) {
    const latest = await CollectionRequest.findById(requestId).select("collectionStatus").lean();
    throw new ApiError(
      409,
      `Collection could not be recorded while the request is ${latest?.collectionStatus ?? "unknown"}. Next required step: ${nextRequiredStep((latest?.collectionStatus ?? "SCHEDULED") as CollectionStatus)}.`,
    );
  }

  await emitNotificationSafely({
    userId: updated.customer as any,
    title: "Waste collected",
    message: `Waste for collection request ${formatRequestNumber(updated._id)} has been collected.`,
    type: "WASTE_COLLECTED",
    relatedRequestId: updated._id as any,
    dedupeKey: `collection-request:${String(updated._id)}:collected:customer:${String(updated.customer)}`,
  });
  await emitNotificationToAdminsSafely({
    title: "Waste collected",
    message: `Collection request ${formatRequestNumber(updated._id)} was marked as collected.`,
    type: "WASTE_COLLECTED",
    relatedRequestId: updated._id as any,
    dedupeKeyBase: `collection-request:${String(updated._id)}:collected`,
  });
  // Step 5 notification: final fee calculated and payment is now due.
  await emitNotificationSafely({
    userId: updated.customer as any,
    title: "Payment required",
    message: `Final fee for collection request ${formatRequestNumber(updated._id)} is ready. Please complete payment.`,
    type: "PAYMENT_PENDING",
    relatedRequestId: updated._id as any,
    dedupeKey: `collection-request:${String(updated._id)}:payment-pending:customer:${String(updated.customer)}`,
  });

  return getCollectionRequestByIdForAdmin(requestId);
};

export const processCollectionItems = async (
  requestId: Types.ObjectId,
  actorId: Types.ObjectId,
  input: { items: Array<{ wasteCategory: string; recyclableQuantity: number; nonRecyclableQuantity: number; processingNotes?: string; recyclingCenterName?: string }> },
  actorRole: "ADMIN" | "OPERATOR" = "ADMIN",
): Promise<AdminCollectionRequestDetail> => {
  // Step 7: only the assigned operator can record recycling, and only after verified payment.
  if (actorRole !== "OPERATOR") {
    throw new ApiError(403, "Only the operator assigned to this request can record recycling");
  }
  const request = await CollectionRequest.findById(requestId);
  if (!request) throw new ApiError(404, "Collection request not found");
  if (!request.assignedOperator || String(request.assignedOperator) !== String(actorId)) {
    throw new ApiError(404, "Assignment not found");
  }
  if (request.collectionStatus === "COMPLETED") {
    throw new ApiError(409, "This request is already COMPLETED and its recycling records cannot be changed");
  }
  assertRequestInStatus(request.collectionStatus, "PAID", "record recycling");
  assertPaymentStatusForStage(request.collectionStatus, request.paymentStatus ?? "UNPAID");
  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new ApiError(400, "Provide at least one category to process");
  }
  const submittedIds = input.items.map((it) => String(it.wasteCategory));
  if (new Set(submittedIds).size !== submittedIds.length) {
    throw new ApiError(400, "Duplicate waste category in recycling records");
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
    const recyclable = itemInput.recyclableQuantity;
    const nonRecyclable = itemInput.nonRecyclableQuantity;
    if (
      typeof recyclable !== "number" ||
      !Number.isFinite(recyclable) ||
      recyclable < 0 ||
      typeof nonRecyclable !== "number" ||
      !Number.isFinite(nonRecyclable) ||
      nonRecyclable < 0
    ) {
      throw new ApiError(400, "Recyclable and non-recyclable quantities must be valid non-negative numbers");
    }
    const total = recyclable + nonRecyclable;
    if (Math.abs(total - actual) > 0.0001) {
      throw new ApiError(400, "Recyclable + non-recyclable quantity must equal actual collected weight for a category");
    }
    item.recyclableQuantity = recyclable;
    item.nonRecyclableQuantity = nonRecyclable;
    item.processingStatus = "PROCESSED";
    item.processedAt = now;
    item.processedBy = actorId as any;
    if (itemInput.processingNotes !== undefined) item.processingNotes = itemInput.processingNotes.trim() || null;
    if (itemInput.recyclingCenterName !== undefined) {
      const centerName = itemInput.recyclingCenterName.trim();
      if (centerName) {
        // Only active recycling centers configured by an admin can be recorded.
        const normalizedName = centerName.replace(/\s+/g, " ").toLowerCase();
        const activeCenter = await RecyclingCenter.findOne({ normalizedName, isActive: true })
          .select("name")
          .lean();
        if (!activeCenter) {
          throw new ApiError(400, "Selected recycling center must be an active recycling center");
        }
        item.recyclingCenterName = (activeCenter as any).name;
      } else {
        item.recyclingCenterName = null;
      }
    }
  }
  const allProcessed = items.length > 0 && items.every((it: any) => it.processingStatus === "PROCESSED");
  // Optimistic-concurrency guard: two simultaneous processing requests cannot both
  // succeed because the version key must still match when the update is applied.
  const version = typeof (request as any).__v === "number" ? (request as any).__v : 0;
  const updated = await CollectionRequest.findOneAndUpdate(
    {
      _id: requestId,
      assignedOperator: actorId,
      collectionStatus: "PAID",
      paymentStatus: "PAID",
      __v: version,
    },
    { $set: { items: request.items }, $inc: { __v: 1 } },
    { returnDocument: "after", runValidators: true },
  );
  if (!updated) {
    throw new ApiError(409, "Recycling records changed concurrently. Reload the request and try again.");
  }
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

const recalculateFinalFeeFromSavedWeights = async (
  requestId: Types.ObjectId,
  actorId: Types.ObjectId,
  requiredOperatorId?: Types.ObjectId,
): Promise<AdminCollectionRequestDetail> => {
  const request = await CollectionRequest.findById(requestId);
  if (!request) throw new ApiError(404, "Collection request not found");
  if (requiredOperatorId) {
    if (!request.assignedOperator || String(request.assignedOperator) !== String(requiredOperatorId)) {
      throw new ApiError(404, "Assignment not found");
    }
  }
  if (request.collectionStatus === "COMPLETED" || request.paymentStatus === "PAID") {
    throw new ApiError(409, "Final fee is locked after payment has been verified");
  }
  if (request.paymentStatus === "PENDING") {
    throw new ApiError(409, "Final fee cannot be changed while a payment is in progress");
  }
  // Step 5: the backend calculates the final fee from actual weights immediately
  // when the operator records collection. This endpoint only re-derives the same
  // deterministic fee from the saved actual weights (historical price snapshots);
  // it can never be used to skip collection or inject a client-side amount.
  if (request.collectionStatus !== "AWAITING_PAYMENT") {
    throw new ApiError(
      409,
      `Final fee is calculated automatically when the assigned operator records the collected waste (current status: ${request.collectionStatus}). Next required step: ${nextRequiredStep(request.collectionStatus)}.`,
    );
  }
  const paidPayment = await Payment.exists({ collectionRequest: requestId, paymentStatus: "SUCCEEDED" });
  if (paidPayment) throw new ApiError(409, "Final fee cannot be recalculated after payment has completed");

  const feeCalculation = await buildFinalFeeCalculation(request, actorId);
  const updated = await CollectionRequest.findOneAndUpdate(
    {
      _id: requestId,
      collectionStatus: "AWAITING_PAYMENT",
      paymentStatus: { $in: ["UNPAID", "FAILED", "CANCELLED"] },
    },
    { $set: { feeCalculation, finalAmount: feeCalculation.totalAmount } },
    { returnDocument: "after", runValidators: true },
  );
  if (!updated) throw new ApiError(409, "Final fee could not be recalculated because the request changed");

  // Dedupe keeps repeated calculations from producing duplicate notifications.
  await emitNotificationSafely({
    userId: updated.customer as any,
    title: "Payment required",
    message: `Final fee for collection request ${formatRequestNumber(updated._id)} is ready. Please complete payment.`,
    type: "PAYMENT_PENDING",
    relatedRequestId: updated._id as any,
    dedupeKey: `collection-request:${String(updated._id)}:payment-pending:customer:${String(updated.customer)}`,
  });

  return getCollectionRequestByIdForAdmin(requestId);
};

export const calculateRequestFee = async (
  requestId: Types.ObjectId,
  adminId: Types.ObjectId,
): Promise<AdminCollectionRequestDetail> => {
  return recalculateFinalFeeFromSavedWeights(requestId, adminId);
};

export const calculateAssignmentFee = async (
  requestId: Types.ObjectId,
  operatorId: Types.ObjectId,
): Promise<AdminCollectionRequestDetail> => {
  return recalculateFinalFeeFromSavedWeights(requestId, operatorId, operatorId);
};

export const completeCollectionRequest = async (
  requestId: Types.ObjectId,
  actorId: Types.ObjectId,
  actorRole: "ADMIN" | "OPERATOR" = "ADMIN",
): Promise<AdminCollectionRequestDetail> => {
  // Step 8: only the assigned operator can complete a request.
  if (actorRole !== "OPERATOR") {
    throw new ApiError(403, "Only the operator assigned to this request can complete it");
  }
  const request = await CollectionRequest.findById(requestId);
  if (!request) throw new ApiError(404, "Collection request not found");
  if (!request.assignedOperator || String(request.assignedOperator) !== String(actorId)) {
    throw new ApiError(404, "Assignment not found");
  }
  // Idempotent retry by the assigned operator: already completed is returned as-is.
  if (request.collectionStatus === "COMPLETED") return getCollectionRequestByIdForAdmin(requestId);

  // Completion requires verified payment (PAID), never an unpaid or pending request.
  assertRequestInStatus(request.collectionStatus, "PAID", "complete the request");
  assertPaymentStatusForStage(request.collectionStatus, request.paymentStatus ?? "UNPAID");
  const items = ensureRequestItems(request);
  if (items.length === 0) throw new ApiError(409, "Request has no categories to validate before completion");
  const allProcessed = items.every((it: any) => it.processingStatus === "PROCESSED");
  if (!allProcessed) {
    throw new ApiError(409, "All request categories must be processed before completion. Record recycling for every remaining category first.");
  }
  for (const item of items) {
    const actual = typeof (item as any).actualCollectedWeight === "number" ? (item as any).actualCollectedWeight : null;
    const recyclable = typeof (item as any).recyclableQuantity === "number" ? (item as any).recyclableQuantity : null;
    const nonRecyclable = typeof (item as any).nonRecyclableQuantity === "number" ? (item as any).nonRecyclableQuantity : null;
    if (
      actual === null ||
      recyclable === null ||
      nonRecyclable === null ||
      actual < 0 ||
      recyclable < 0 ||
      nonRecyclable < 0 ||
      Math.abs(recyclable + nonRecyclable - actual) > 0.0001
    ) {
      throw new ApiError(409, "Recycling weight validation failed: recyclable + non-recyclable must equal actual collected weight for every category");
    }
  }

  const now = new Date();
  const updated = await CollectionRequest.findOneAndUpdate(
    {
      _id: requestId,
      assignedOperator: actorId,
      collectionStatus: "PAID",
      paymentStatus: "PAID",
    },
    {
      $set: {
        collectionStatus: "COMPLETED",
        completedAt: now,
        completedBy: actorId,
        reviewedAt: (request as any).reviewedAt ?? now,
        reviewedBy: (request as any).reviewedBy ?? actorId,
      },
    },
    { returnDocument: "after", runValidators: true },
  );
  if (!updated) {
    const latest = await CollectionRequest.findById(requestId).select("collectionStatus").lean();
    throw new ApiError(
      409,
      `Request could not be completed while it is ${latest?.collectionStatus ?? "unknown"}. Next required step: ${nextRequiredStep((latest?.collectionStatus ?? "PAID") as CollectionStatus)}.`,
    );
  }

  await emitNotificationSafely({
    userId: updated.customer as any,
    title: "Collection request completed",
    message: `Collection request ${formatRequestNumber(updated._id)} has been completed. Thank you for recycling with EcoCycle.`,
    type: "REQUEST_COMPLETED",
    relatedRequestId: updated._id as any,
    dedupeKey: `collection-request:${String(updated._id)}:completed:customer:${String(updated.customer)}`,
  });
  await emitNotificationToAdminsSafely({
    title: "Collection request completed",
    message: `Collection request ${formatRequestNumber(updated._id)} was completed by the assigned operator.`,
    type: "REQUEST_COMPLETED",
    relatedRequestId: updated._id as any,
    dedupeKeyBase: `collection-request:${String(updated._id)}:completed`,
  });

  return getCollectionRequestByIdForAdmin(requestId);
};

export const getCollectionRequestByIdForAdmin = async (id: Types.ObjectId): Promise<AdminCollectionRequestDetail> => {
  const request = await CollectionRequest.findById(id)
    .select("-__v")
    .populate("customer", "name email role phoneNumber")
    .populate("wasteCategory", "name slug imageUrl isActive pricePerUnit")
    .populate("serviceArea", "name description isActive")
    .populate("assignedOperator", "name email role isActive phoneNumber")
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
    { _id: id, customer: customerId, collectionStatus: { $in: CANCELLABLE_STATUSES }, paymentStatus: "UNPAID" },
    { $set: { collectionStatus: "CANCELLED" } },
    { returnDocument: "after", runValidators: true },
  );

  if (!request) {
    const existing = await CollectionRequest.findOne({ _id: id, customer: customerId }).select("collectionStatus paymentStatus").lean();
    if (!existing) throw new ApiError(404, "Collection request not found");
    if (existing.paymentStatus !== "UNPAID") {
      throw new ApiError(409, `This request cannot be cancelled because payment status is ${existing.paymentStatus}`);
    }
    throw new ApiError(
      409,
      `This request cannot be cancelled while it is ${existing.collectionStatus}. Next required step: ${nextRequiredStep(existing.collectionStatus)}.`,
    );
  }

  await emitNotificationSafely({
    userId: request.customer as any,
    title: "Collection request cancelled",
    message: `Collection request ${formatRequestNumber(request._id)} was cancelled.`,
    type: "REQUEST_CANCELLED",
    relatedRequestId: request._id as any,
    dedupeKey: `collection-request:${String(request._id)}:cancelled:customer:${String(request.customer)}`,
  });

  const [categories, serviceAreas] = await Promise.all([
    loadCategorySummaries(collectCategoryIds(request)),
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
  // Step 2: approval must assign an active operator in the same operation.
  if (!input.operatorId) {
    throw new ApiError(400, "Approving a request requires assigning an active operator");
  }
  const operatorId = toObjectId(input.operatorId, "operator id");
  await ensureActiveOperatorExistsForAssignment(operatorId);

  // Atomic conditional update prevents double-review/races and makes
  // approval+assignment a single DB operation (no partial state). The request
  // moves REQUESTED -> APPROVED; the operator is stored alongside.
  const update = {
    $set: {
      collectionStatus: "APPROVED" as const,
      assignedOperator: operatorId,
      reviewedAt: now,
      reviewedBy: adminId,
      rejectionReason: null,
    },
  };

  const updated = await CollectionRequest.findOneAndUpdate(
    {
      _id: requestId,
      collectionStatus: { $in: [...REVIEWABLE_STATUSES] },
      $or: [{ assignedOperator: null }, { assignedOperator: { $exists: false } }],
    },
    update,
    { returnDocument: "after", runValidators: true },
  ).select("customer assignedOperator").lean();

  if (!updated) {
    const existing = await CollectionRequest.findById(requestId).select("collectionStatus assignedOperator").lean();
    if (!existing) throw new ApiError(404, "Collection request not found");
    if (REVIEWABLE_STATUSES.includes(existing.collectionStatus) && existing.assignedOperator) {
      throw new ApiError(409, "This request already has an assigned operator; use reassignment instead of approving again");
    }
    return rejectInvalidReviewState(existing.collectionStatus);
  }
  const approvedRequest = updated;

  // Best-effort notifications; never fail the main operation.
  await emitNotificationSafely({
    userId: approvedRequest.customer as Types.ObjectId,
    title: "Collection request approved",
    message: `Your collection request ${formatRequestNumber(requestId)} was approved and assigned to an operator.`,
    type: "REQUEST_APPROVED",
    relatedRequestId: requestId,
    dedupeKey: `collection-request:${String(requestId)}:approved:${String(approvedRequest.customer)}`,
  });

  if (updated.assignedOperator) {
    await emitNotificationSafely({
      userId: approvedRequest.assignedOperator as Types.ObjectId,
      title: "New collection assignment",
      message: `You were assigned to collection request ${formatRequestNumber(requestId)}. Please confirm the pickup schedule.`,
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



