import type { QueryFilter, Types } from "mongoose";
import {
  CollectionRequest,
  Payment,
  Upload,
  User,
  type CollectionStatus,
  type IPayment,
  type PaymentStatus,
  type ProcessingStatus,
  type QuantityUnit,
  type UserRole,
} from "../../models/index.js";
import { ApiError } from "../../utils/api-error.js";
import { formatRequestNumber } from "../../utils/request-display.js";
import {
  buildPagination,
  loadCategorySummaries,
  type PaginationMetadata,
} from "../collection-requests/collectionRequest.service.js";
import type {
  ListCustomerPaymentsQuery,
  ListRecyclingResultsQuery,
  UpdateCustomerProfileInput,
} from "./customerProfile.validation.js";

export interface CustomerProfile {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  phoneNumber: string | null;
  image: string | null;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface CustomerPaymentListItem {
  id: string;
  // Public, non-secret reference derived from our own record (never a Stripe ID).
  transactionId: string;
  paymentMethod: string;
  amount: number;
  currency: string;
  paymentStatus: PaymentStatus;
  refundReason?: "REFUND" | "CHARGEBACK" | null;
  refundedAt?: Date | null;
  paidAt: Date | null;
  createdAt: Date;
  collectionRequest: {
    id: string;
    requestNumber?: string | null;
    collectionStatus: string | null;
    finalAmount: number | null;
    wasteCategoryName: string | null;
    pickupAddress: string | null;
  } | null;
}

export interface CustomerPaymentListResult {
  payments: CustomerPaymentListItem[];
  pagination: PaginationMetadata;
}

export interface RecyclingResult {
  requestId: string;
  requestStatus: CollectionStatus;
  completedAt: Date | null;
  categoryId: string;
  categoryName: string | null;
  unit: QuantityUnit;
  requestedQuantity: number;
  actualCollectedWeight: number | null;
  recyclableQuantity: number | null;
  nonRecyclableQuantity: number | null;
  processingStatus: ProcessingStatus;
  processedAt: Date | null;
  recyclingCenterName: string | null;
  processingNotes: string | null;
}

export interface RecyclingResultListResult {
  results: RecyclingResult[];
  pagination: PaginationMetadata;
}

type PopulatedRequest = {
  _id: Types.ObjectId;
  collectionStatus?: string;
  finalAmount?: number | null;
  wasteCategory?: Types.ObjectId;
  pickupAddress?: string;
};

type PopulatedPayment = {
  _id: Types.ObjectId;
  amount: number;
  currency: string;
  paymentStatus: PaymentStatus;
  refundReason?: "REFUND" | "CHARGEBACK" | null;
  refundedAt?: Date | null;
  paidAt?: Date | null;
  createdAt: Date;
  collectionRequest: PopulatedRequest | null;
};

type RecyclingRequestItem = {
  wasteCategory?: Types.ObjectId;
  quantity: number;
  unit: QuantityUnit;
  actualCollectedWeight?: number | null;
  recyclableQuantity?: number | null;
  nonRecyclableQuantity?: number | null;
  processingStatus: ProcessingStatus;
  processedAt?: Date | null;
  recyclingCenterName?: string | null;
  processingNotes?: string | null;
};

type RecyclingRequest = {
  _id: Types.ObjectId;
  collectionStatus: CollectionStatus;
  wasteCategory: Types.ObjectId;
  items?: RecyclingRequestItem[] | null;
  quantity: number;
  unit: QuantityUnit;
  updatedAt: Date;
};

const nullableNumber = (value?: number | null): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

const serializeProfile = (user: any): CustomerProfile => ({
  id: String(user._id),
  name: user.name,
  email: user.email,
  role: user.role,
  phoneNumber: user.phoneNumber ?? null,
  image: user.image ?? null,
  isActive: user.isActive !== false,
  createdAt: user.createdAt,
  updatedAt: user.updatedAt,
});

export const getCustomerProfile = async (
  customerId: Types.ObjectId,
): Promise<CustomerProfile> => {
  const user = await User.findById(customerId)
    .select("name email role phoneNumber image isActive createdAt updatedAt")
    .lean();

  if (!user) {
    throw new ApiError(404, "Customer not found");
  }
  if (user.role !== "CUSTOMER") {
    throw new ApiError(403, "Access denied");
  }

  return serializeProfile(user);
};

export const updateCustomerProfile = async (
  customerId: Types.ObjectId,
  input: UpdateCustomerProfileInput,
): Promise<CustomerProfile> => {
  // Ownership: only the authenticated customer can update their own record.
  const user = await User.findById(customerId).select("name email role phoneNumber image isActive createdAt updatedAt");
  if (!user) {
    throw new ApiError(404, "Customer not found");
  }
  if (user.role !== "CUSTOMER") {
    throw new ApiError(403, "Access denied");
  }

  // Image URLs must point to an upload already owned by this customer. This prevents using the
  // profile endpoint to embed arbitrary external URLs and keeps Cloudinary upload validation as
  // the file type/size gate (JPEG/PNG/WebP/PDF accepted by uploads; profile UI limits to images).
  if (input.image !== undefined && input.image !== null) {
    const ownedUpload = await Upload.exists({
      owner: customerId,
      secureUrl: input.image,
      mimeType: { $in: ["image/jpeg", "image/png", "image/webp"] },
    });
    if (!ownedUpload) throw new ApiError(400, "Profile image must be an image uploaded by this customer");
  }

  // Only allow explicitly safe, user-editable fields. Never role/email/emailVerified/isActive/password/auth ids.
  if (input.name !== undefined) user.name = input.name;
  if (input.phoneNumber !== undefined) user.phoneNumber = input.phoneNumber;
  if (input.image !== undefined) (user as any).image = input.image;

  await user.save();

  return serializeProfile(user.toObject());
};

export const listCustomerPayments = async (
  customerId: Types.ObjectId,
  query: ListCustomerPaymentsQuery,
): Promise<CustomerPaymentListResult> => {
  const filter: QueryFilter<IPayment> = { customer: customerId };
  if (query.status) filter.paymentStatus = query.status;

  const skip = (query.page - 1) * query.limit;
  const [payments, total] = await Promise.all([
    Payment.find(filter)
      .select("amount currency paymentStatus refundReason refundedAt paidAt createdAt collectionRequest")
      .populate(
        "collectionRequest",
        "collectionStatus finalAmount wasteCategory pickupAddress",
      )
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(query.limit)
      .lean<PopulatedPayment[]>(),
    Payment.countDocuments(filter),
  ]);

  const categoryIds = payments
    .map((payment) => payment.collectionRequest?.wasteCategory)
    .filter((id): id is Types.ObjectId => Boolean(id));
  const categories = await loadCategorySummaries(categoryIds);

  return {
    payments: payments.map((payment) => ({
      id: String(payment._id),
      transactionId: `ECO-${String(payment._id).slice(-8).toUpperCase()}`,
      paymentMethod: "Stripe Checkout",
      amount: payment.amount,
      currency: payment.currency,
      paymentStatus: payment.paymentStatus,
      refundReason: payment.refundReason ?? null,
      refundedAt: payment.refundedAt ?? null,
      paidAt: payment.paidAt ?? null,
      createdAt: payment.createdAt,
      collectionRequest: payment.collectionRequest
        ? {
            id: String(payment.collectionRequest._id),
            requestNumber: formatRequestNumber(payment.collectionRequest._id),
            collectionStatus: payment.collectionRequest.collectionStatus ?? null,
            finalAmount: payment.collectionRequest.finalAmount ?? null,
            wasteCategoryName: payment.collectionRequest.wasteCategory
              ? (categories.get(String(payment.collectionRequest.wasteCategory))?.name ?? null)
              : null,
            pickupAddress: payment.collectionRequest.pickupAddress ?? null,
          }
        : null,
    })),
    pagination: buildPagination(total, query.page, query.limit),
  };
};

export const listRecyclingResults = async (
  customerId: Types.ObjectId,
  query: ListRecyclingResultsQuery,
): Promise<RecyclingResultListResult> => {
  const rawRequests = await CollectionRequest.find({ customer: customerId })
    .select(
      "collectionStatus wasteCategory items quantity unit updatedAt",
    )
    .lean();
  const requests = rawRequests as unknown as RecyclingRequest[];

  const results: RecyclingResult[] = [];
  const categoryIds: Types.ObjectId[] = [];

  for (const request of requests) {
    const items = Array.isArray(request.items) ? request.items : [];

    if (items.length === 0) {
      // Legacy requests have no processing records. Only a COMPLETED request
      // can be represented, and no processing facts are invented for it.
      if (request.collectionStatus === "COMPLETED" && request.wasteCategory) {
        categoryIds.push(request.wasteCategory);
        results.push({
          requestId: String(request._id),
          requestStatus: request.collectionStatus,
          completedAt: request.updatedAt ?? null,
          categoryId: String(request.wasteCategory),
          categoryName: null,
          unit: request.unit,
          requestedQuantity: request.quantity,
          actualCollectedWeight: null,
          recyclableQuantity: null,
          nonRecyclableQuantity: null,
          processingStatus: "NOT_PROCESSED",
          processedAt: null,
          recyclingCenterName: null,
          processingNotes: null,
        });
      }
      continue;
    }

    for (const item of items) {
      if (item?.processingStatus !== "PROCESSED") continue;

      const categoryId = item.wasteCategory ?? request.wasteCategory;
      if (!categoryId) continue;
      categoryIds.push(categoryId);

      results.push({
        requestId: String(request._id),
        requestStatus: request.collectionStatus,
        completedAt: request.updatedAt ?? null,
        categoryId: String(categoryId),
        categoryName: null,
        unit: item.unit,
        requestedQuantity: item.quantity,
        actualCollectedWeight: nullableNumber(item.actualCollectedWeight),
        recyclableQuantity: nullableNumber(item.recyclableQuantity),
        nonRecyclableQuantity: nullableNumber(item.nonRecyclableQuantity),
        processingStatus: item.processingStatus,
        processedAt: item.processedAt ?? null,
        recyclingCenterName: item.recyclingCenterName ?? null,
        processingNotes: item.processingNotes ?? null,
      });
    }
  }

  const categories = await loadCategorySummaries(categoryIds);
  for (const result of results) {
    result.categoryName = categories.get(result.categoryId)?.name ?? null;
  }

  results.sort((a, b) => {
    const aTime = a.processedAt?.getTime() ?? 0;
    const bTime = b.processedAt?.getTime() ?? 0;
    return bTime - aTime || b.requestId.localeCompare(a.requestId);
  });

  const skip = (query.page - 1) * query.limit;
  return {
    results: results.slice(skip, skip + query.limit),
    pagination: buildPagination(results.length, query.page, query.limit),
  };
};
