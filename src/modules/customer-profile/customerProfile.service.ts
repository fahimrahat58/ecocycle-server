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
import { deleteUpload } from "../uploads/uploads.service.js";
import type {
  ListCustomerPaymentsQuery,
  ListRecyclingResultsQuery,
  UpdateAdminProfileInput,
  UpdateCustomerProfileInput,
  UpdateOperatorProfileInput,
} from "./customerProfile.validation.js";

export interface UserProfile {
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

// Backward-compatible alias for existing customer-profile consumers.
export type CustomerProfile = UserProfile;

type ProfileRole = "CUSTOMER" | "ADMIN" | "OPERATOR";
type ProfileUpdateInput = UpdateCustomerProfileInput | UpdateAdminProfileInput | UpdateOperatorProfileInput;

const PROFILE_FIELD_SELECT =
  "name email role phoneNumber image isActive createdAt updatedAt";

const ROLE_LABELS: Record<ProfileRole, string> = {
  CUSTOMER: "Customer",
  ADMIN: "Admin",
  OPERATOR: "Operator",
};

const PROFILE_IMAGE_MIME_TYPES = ["image/jpeg", "image/png", "image/webp"];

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

const serializeProfile = (user: any): UserProfile => ({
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

/**
 * Reads the profile of the authenticated user, verifying that the persisted
 * account role matches the role enforced by the route.
 */
export const getProfileForRole = async (
  userId: Types.ObjectId,
  role: ProfileRole,
): Promise<UserProfile> => {
  const user = await User.findById(userId).select(PROFILE_FIELD_SELECT).lean();

  if (!user) {
    throw new ApiError(404, `${ROLE_LABELS[role]} not found`);
  }
  if (user.role !== role) {
    throw new ApiError(403, "Access denied");
  }

  return serializeProfile(user);
};

/**
 * Removes the previous profile image's Upload record and Cloudinary asset once
 * it has been replaced or cleared. Only uploads owned by the user and not
 * attached to a collection request are touched, and failures are ignored so
 * cleanup can never block a successful profile update.
 */
const cleanupReplacedImage = async (
  userId: Types.ObjectId,
  role: ProfileRole,
  previousImage: string | null,
  nextImage: string | null,
): Promise<void> => {
  if (!previousImage || previousImage === nextImage) return;

  try {
    const previousUpload = await Upload.findOne({
      owner: userId,
      secureUrl: previousImage,
      relatedRequest: null,
    })
      .select("_id")
      .lean<{ _id: Types.ObjectId } | null>();

    if (!previousUpload) return;

    await deleteUpload(previousUpload._id, { id: String(userId), role });
  } catch {
    // Best-effort cleanup only; the profile update already succeeded.
  }
};

/**
 * Updates only the authenticated user's own safe, self-editable fields.
 * Role, email, emailVerified, isActive, password and auth ids can never be
 * changed through this path (also rejected by the strict Zod schemas).
 */
export const updateProfileForRole = async (
  userId: Types.ObjectId,
  role: ProfileRole,
  input: ProfileUpdateInput,
): Promise<UserProfile> => {
  const user = await User.findById(userId).select(PROFILE_FIELD_SELECT);
  if (!user) {
    throw new ApiError(404, `${ROLE_LABELS[role]} not found`);
  }
  if (user.role !== role) {
    throw new ApiError(403, "Access denied");
  }

  // Image URLs must point to an image upload already owned by this user. This prevents using the
  // profile endpoint to embed arbitrary external URLs and keeps Cloudinary upload validation as
  // the file type/size gate (uploads accepts images/PDF; profile restricts to image MIME types).
  if (input.image !== undefined && input.image !== null) {
    const ownedUpload = await Upload.exists({
      owner: userId,
      secureUrl: input.image,
      mimeType: { $in: PROFILE_IMAGE_MIME_TYPES },
    });
    if (!ownedUpload) {
      throw new ApiError(400, "Profile image must be an image uploaded by this account");
    }
  }

  const previousImage = user.image ?? null;
  const nextPhoneNumber = "phoneNumber" in input ? input.phoneNumber : undefined;

  // Only allow explicitly safe, user-editable fields. Never role/email/emailVerified/isActive/password/auth ids.
  if (input.name !== undefined) user.name = input.name;
  if (nextPhoneNumber !== undefined) user.phoneNumber = nextPhoneNumber;
  if (input.image !== undefined) (user as any).image = input.image;

  await user.save();

  const nextImage = input.image !== undefined ? input.image : previousImage;
  await cleanupReplacedImage(userId, role, previousImage, nextImage);

  return serializeProfile(user.toObject());
};

export const getCustomerProfile = async (
  customerId: Types.ObjectId,
): Promise<UserProfile> => getProfileForRole(customerId, "CUSTOMER");

export const updateCustomerProfile = async (
  customerId: Types.ObjectId,
  input: UpdateCustomerProfileInput,
): Promise<UserProfile> => updateProfileForRole(customerId, "CUSTOMER", input);

export const getAdminProfile = async (
  adminId: Types.ObjectId,
): Promise<UserProfile> => getProfileForRole(adminId, "ADMIN");

export const updateAdminProfile = async (
  adminId: Types.ObjectId,
  input: UpdateAdminProfileInput,
): Promise<UserProfile> => updateProfileForRole(adminId, "ADMIN", input);

export const getOperatorProfile = async (
  operatorId: Types.ObjectId,
): Promise<UserProfile> => getProfileForRole(operatorId, "OPERATOR");

export const updateOperatorProfile = async (
  operatorId: Types.ObjectId,
  input: UpdateOperatorProfileInput,
): Promise<UserProfile> => updateProfileForRole(operatorId, "OPERATOR", input);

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
      .sort(query.sort === "oldest" ? { createdAt: 1, _id: 1 } : { createdAt: -1, _id: -1 })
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
    // Tie-break on request + category so the order is a strict reverse when
    // flipping between newest and oldest even for identical timestamps.
    const tieBreak =
      a.requestId.localeCompare(b.requestId) || a.categoryId.localeCompare(b.categoryId);
    if (query.sort === "oldest") {
      return aTime - bTime || tieBreak;
    }
    return bTime - aTime || -tieBreak;
  });

  const skip = (query.page - 1) * query.limit;
  return {
    results: results.slice(skip, skip + query.limit),
    pagination: buildPagination(results.length, query.page, query.limit),
  };
};
