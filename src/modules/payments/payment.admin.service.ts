import type { QueryFilter, Types } from "mongoose";
import { Payment, type IPayment, type PaymentStatus } from "../../models/index.js";
import { User } from "../../models/index.js";
import { ApiError } from "../../utils/api-error.js";
import { escapeRegex, toObjectId } from "../../utils/validation.js";
import { buildPagination, type PaginationMetadata } from "../collection-requests/collectionRequest.service.js";
import type { ListAdminPaymentsQuery } from "./payment.validation.js";

type PopulatedUser = { _id: Types.ObjectId; name?: string; email?: string; role?: string } | null;
type PopulatedRequest = {
  _id: Types.ObjectId;
  collectionStatus?: string;
  paymentStatus?: string;
  finalAmount?: number | null;
  pickupAddress?: string;
  preferredPickupDate?: Date;
  customer?: Types.ObjectId;
} | null;

interface PopulatedPayment extends Omit<IPayment, "customer" | "collectionRequest"> {
  _id: Types.ObjectId;
  customer: PopulatedUser;
  collectionRequest: PopulatedRequest;
  createdAt: Date;
  updatedAt: Date;
}

export interface AdminPaymentListItem {
  id: string;
  customer: { id: string; name: string; email?: string } | null;
  collectionRequest: {
    id: string;
    collectionStatus: string | null;
    paymentStatus: string | null;
    finalAmount: number | null;
    pickupAddress: string | null;
    preferredPickupDate: Date | null;
  } | null;
  amount: number;
  currency: string;
  paymentStatus: PaymentStatus;
  transactionId: string | null;
  paymentMethod: string | null;
  paidAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AdminPaymentListResult {
  payments: AdminPaymentListItem[];
  pagination: PaginationMetadata;
}

const serializePayment = (payment: PopulatedPayment): AdminPaymentListItem => ({
  id: String(payment._id),
  customer: payment.customer?._id
    ? {
        id: String(payment.customer._id),
        name: payment.customer.name ?? "Unknown customer",
        ...(payment.customer.email ? { email: payment.customer.email } : {}),
      }
    : null,
  collectionRequest: payment.collectionRequest?._id
    ? {
        id: String(payment.collectionRequest._id),
        collectionStatus: payment.collectionRequest.collectionStatus ?? null,
        paymentStatus: payment.collectionRequest.paymentStatus ?? null,
        finalAmount: payment.collectionRequest.finalAmount ?? null,
        pickupAddress: payment.collectionRequest.pickupAddress ?? null,
        preferredPickupDate: payment.collectionRequest.preferredPickupDate ?? null,
      }
    : null,
  amount: payment.amount,
  currency: payment.currency,
  paymentStatus: payment.paymentStatus,
  // Admin-only read-only identifier for reconciliation. Stripe identifiers are
  // never exposed through the API; use a stable internal reference instead.
  transactionId: `ECO-${String(payment._id).slice(-8).toUpperCase()}`,
  paymentMethod: payment.stripePaymentIntentId || payment.stripeCheckoutSessionId ? "Stripe Checkout" : null,
  paidAt: payment.paidAt ?? null,
  createdAt: payment.createdAt,
  updatedAt: payment.updatedAt,
});

export const listPaymentsForAdmin = async (
  query: ListAdminPaymentsQuery,
): Promise<AdminPaymentListResult> => {
  const filter: QueryFilter<IPayment> = {};

  if (query.paymentStatus) filter.paymentStatus = query.paymentStatus;
  if (query.currency) filter.currency = query.currency.toUpperCase();

  if (query.createdFrom || query.createdTo) {
    const createdAt: { $gte?: Date; $lte?: Date } = {};
    if (query.createdFrom) createdAt.$gte = query.createdFrom;
    if (query.createdTo) createdAt.$lte = query.createdTo;
    filter.createdAt = createdAt;
  }

  if (query.search) {
    const s = query.search.trim();
    if (/^[0-9a-fA-F]{24}$/.test(s)) {
      const oid = toObjectId(s, "search id");
      filter.$or = [{ _id: oid }, { collectionRequest: oid }, { customer: oid }];
    } else {
      const rx = new RegExp(escapeRegex(s), "i");
      const customers = await User.find({ role: "CUSTOMER", $or: [{ name: rx }, { email: rx }] })
        .select("_id")
        .limit(200)
        .lean();
      const ids = customers.map((c) => c._id);
      // No matches should return empty result set, not all payments.
      filter.customer = { $in: ids };
    }
  }

  const skip = (query.page - 1) * query.limit;
  const sortSpec: Record<string, 1 | -1> =
    query.sort === "oldest"
      ? { createdAt: 1, _id: 1 }
      : query.sort === "amount_desc"
        ? { amount: -1, createdAt: -1, _id: -1 }
        : query.sort === "amount_asc"
          ? { amount: 1, createdAt: -1, _id: -1 }
          : { createdAt: -1, _id: -1 };
  const [payments, total] = await Promise.all([
    Payment.find(filter)
      .select("-__v")
      .populate("customer", "name email role")
      .populate("collectionRequest", "collectionStatus paymentStatus finalAmount pickupAddress preferredPickupDate")
      .sort(sortSpec)
      .skip(skip)
      .limit(query.limit)
      .lean<PopulatedPayment[]>(),
    Payment.countDocuments(filter),
  ]);

  return {
    payments: payments.map(serializePayment),
    pagination: buildPagination(total, query.page, query.limit),
  };
};

export const getPaymentByIdForAdmin = async (id: Types.ObjectId): Promise<AdminPaymentListItem> => {
  const payment = await Payment.findById(id)
    .select("-__v")
    .populate("customer", "name email role")
    .populate("collectionRequest", "collectionStatus paymentStatus finalAmount pickupAddress preferredPickupDate")
    .lean<PopulatedPayment | null>();

  if (!payment) {
    throw new ApiError(404, "Payment not found");
  }

  return serializePayment(payment);
};
