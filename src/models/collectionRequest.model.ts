import mongoose, { type Model, type Types } from "mongoose";

const { Schema, model } = mongoose;

export const COLLECTION_STATUSES = [
  "PENDING",
  "REQUESTED",
  "APPROVED",
  "ASSIGNED",
  "IN_PROGRESS",
  "COLLECTED",
  "COMPLETED",
  "CANCELLED",
  "REJECTED",
] as const;

export type CollectionStatus = (typeof COLLECTION_STATUSES)[number];

export const QUANTITY_UNITS = ["kg", "lb", "tons", "liters", "pieces"] as const;

export type QuantityUnit = (typeof QUANTITY_UNITS)[number];

export const REQUEST_PAYMENT_STATUSES = [
  "UNPAID",
  "PENDING",
  "PAID",
  "FAILED",
  "CANCELLED",
] as const;

export type RequestPaymentStatus = (typeof REQUEST_PAYMENT_STATUSES)[number];

export interface ICollectionRequest {
  customer: Types.ObjectId;
  wasteCategory: Types.ObjectId;
  // Optional for backward compatibility with requests created before Phase 7.4.
  serviceArea?: Types.ObjectId | null;
  wasteDetails: string;
  quantity: number;
  unit: QuantityUnit;
  pickupAddress: string;
  preferredPickupDate: Date;
  preferredPickupTime: string;
  additionalNotes?: string;
  assignedOperator?: Types.ObjectId | null;
  collectionStatus: CollectionStatus;
  estimatedAmount?: number | null;
  finalAmount?: number | null;
  paymentStatus: RequestPaymentStatus;
  // Admin review metadata (additive; absent on legacy requests).
  rejectionReason?: string | null;
  reviewedAt?: Date | null;
  reviewedBy?: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const collectionRequestSchema = new Schema<ICollectionRequest>(
  {
    customer: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: [true, "Customer is required"],
    },
    wasteCategory: {
      type: Schema.Types.ObjectId,
      ref: "WasteCategory",
      required: [true, "Waste category is required"],
    },
    serviceArea: {
      type: Schema.Types.ObjectId,
      ref: "ServiceArea",
      default: null,
    },
    wasteDetails: {
      type: String,
      required: [true, "Waste details are required"],
      trim: true,
      minlength: [5, "Waste details must be at least 5 characters long"],
      maxlength: [2000, "Waste details cannot exceed 2000 characters"],
    },
    quantity: {
      type: Number,
      required: [true, "Quantity is required"],
      min: [0.01, "Quantity must be greater than 0"],
    },
    unit: {
      type: String,
      required: [true, "Quantity unit is required"],
      enum: {
        values: [...QUANTITY_UNITS],
        message: "{VALUE} is not a supported quantity unit",
      },
    },
    pickupAddress: {
      type: String,
      required: [true, "Pickup address is required"],
      trim: true,
      minlength: [5, "Pickup address must be at least 5 characters long"],
      maxlength: [500, "Pickup address cannot exceed 500 characters"],
    },
    preferredPickupDate: {
      type: Date,
      required: [true, "Preferred pickup date is required"],
    },
    preferredPickupTime: {
      type: String,
      required: [true, "Preferred pickup time is required"],
      trim: true,
      match: [
        /^([01]\d|2[0-3]):[0-5]\d$/,
        "Preferred pickup time must use HH:mm (24-hour) format",
      ],
    },
    additionalNotes: {
      type: String,
      trim: true,
      maxlength: [2000, "Additional notes cannot exceed 2000 characters"],
      default: undefined,
    },
    assignedOperator: {
      type: Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    collectionStatus: {
      type: String,
      required: true,
      enum: {
        values: [...COLLECTION_STATUSES],
        message: "{VALUE} is not a valid collection status",
      },
      default: "PENDING",
    },
    estimatedAmount: {
      type: Number,
      default: null,
      min: [0, "Estimated amount cannot be negative"],
    },
    finalAmount: {
      type: Number,
      min: [0, "Final amount cannot be negative"],
      default: null,
    },
    // Tracks the payment phase without changing the existing collection
    // workflow. Older documents without this field are treated as UNPAID.
    paymentStatus: {
      type: String,
      required: true,
      enum: {
        values: [...REQUEST_PAYMENT_STATUSES],
        message: "{VALUE} is not a valid payment status",
      },
      default: "UNPAID",
    },
    rejectionReason: {
      type: String,
      trim: true,
      maxlength: [1000, "Rejection reason cannot exceed 1000 characters"],
      default: null,
    },
    reviewedAt: {
      type: Date,
      default: null,
    },
    reviewedBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
  },
  {
    timestamps: true,
  },
);

collectionRequestSchema.index({ customer: 1, createdAt: -1 });
collectionRequestSchema.index({
  customer: 1,
  collectionStatus: 1,
  createdAt: -1,
});
collectionRequestSchema.index({ wasteCategory: 1, createdAt: -1 });
collectionRequestSchema.index({ serviceArea: 1, createdAt: -1 });
collectionRequestSchema.index({
  assignedOperator: 1,
  collectionStatus: 1,
  createdAt: -1,
});
collectionRequestSchema.index({ assignedOperator: 1, createdAt: -1 });
collectionRequestSchema.index({ collectionStatus: 1, createdAt: -1 });
collectionRequestSchema.index({ paymentStatus: 1, createdAt: -1 });

export const CollectionRequest =
  (mongoose.models.CollectionRequest as Model<ICollectionRequest>) ??
  model<ICollectionRequest>("CollectionRequest", collectionRequestSchema);
