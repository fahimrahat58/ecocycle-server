import mongoose, { type Model, type Types } from "mongoose";

const { Schema, model } = mongoose;

export const PAYMENT_STATUSES = [
  "PENDING",
  "PROCESSING",
  "SUCCEEDED",
  "FAILED",
  "CANCELLED",
  "REFUNDED",
] as const;

export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export interface IPayment {
  customer: Types.ObjectId;
  collectionRequest: Types.ObjectId;
  amount: number;
  currency: string;
  stripeCheckoutSessionId?: string | null;
  stripePaymentIntentId?: string | null;
  paymentStatus: PaymentStatus;
  refundReason?: "REFUND" | "CHARGEBACK" | null;
  refundedAt?: Date | null;
  paidAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const paymentSchema = new Schema<IPayment>(
  {
    customer: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: [true, "Customer is required"],
    },
    collectionRequest: {
      type: Schema.Types.ObjectId,
      ref: "CollectionRequest",
      required: [true, "Collection request is required"],
    },
    amount: {
      type: Number,
      required: [true, "Amount is required"],
      min: [0.01, "Amount must be greater than 0"],
    },
    currency: {
      type: String,
      required: [true, "Currency is required"],
      trim: true,
      uppercase: true,
      match: [/^[A-Z]{3}$/, "Currency must be a 3-letter ISO currency code"],
      default: "USD",
    },
    stripeCheckoutSessionId: {
      type: String,
      trim: true,
      default: undefined,
    },
    stripePaymentIntentId: {
      type: String,
      trim: true,
      default: undefined,
    },
    paymentStatus: {
      type: String,
      required: true,
      enum: {
        values: [...PAYMENT_STATUSES],
        message: "{VALUE} is not a valid payment status",
      },
      default: "PENDING",
    },
    paidAt: {
      type: Date,
      default: null,
    },
    refundReason: {
      type: String,
      enum: ["REFUND", "CHARGEBACK"],
      default: null,
    },
    refundedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  },
);

// Sparse indexes allow a payment to exist before its Stripe IDs are assigned.
paymentSchema.index(
  { stripeCheckoutSessionId: 1 },
  { unique: true, sparse: true },
);
paymentSchema.index(
  { stripePaymentIntentId: 1 },
  { unique: true, sparse: true },
);

// At most one payment per request may be active or successful. Failed and
// cancelled payments remain in history and allow a customer to retry.
paymentSchema.index(
  { collectionRequest: 1 },
  {
    unique: true,
    partialFilterExpression: {
      paymentStatus: { $in: ["PENDING", "PROCESSING", "SUCCEEDED"] },
    },
    name: "uniq_active_payment_per_collection_request",
  },
);

paymentSchema.index({ customer: 1, createdAt: -1 });
paymentSchema.index({ collectionRequest: 1, createdAt: -1 });
paymentSchema.index({ paymentStatus: 1, createdAt: -1 });

export const Payment =
  (mongoose.models.Payment as Model<IPayment>) ??
  model<IPayment>("Payment", paymentSchema);
