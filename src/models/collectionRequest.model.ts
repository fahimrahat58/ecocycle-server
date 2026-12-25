import mongoose, { type Model, type Types } from "mongoose";

const { Schema, model } = mongoose;

export const COLLECTION_STATUSES = [
  "PENDING",
  "REQUESTED",
  "APPROVED",
  "ASSIGNED",
  "SCHEDULED",
  "IN_PROGRESS",
  "COLLECTED",
  "AWAITING_PAYMENT",
  "PAID",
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

export const PROCESSING_STATUSES = ["NOT_PROCESSED", "PROCESSED"] as const;
export type ProcessingStatus = (typeof PROCESSING_STATUSES)[number];

export interface ICollectionRequestItem {
  wasteCategory: Types.ObjectId;
  // Customer-requested quantity (legacy-compatible).
  quantity: number;
  unit: QuantityUnit;
  // Optional per-category customer notes (additive; never required).
  description?: string | null;
  // Optional customer-uploaded waste image URL (additive; verified against Upload ownership).
  imageUrl?: string | null;
  // Snapshot of category price at request creation (server-derived). Used for estimate and
  // as a stable fallback so future category price changes do not affect existing requests.
  estimatedPricePerUnit?: number | null;
  // Actual collected quantity recorded by operator/admin workflow.
  actualCollectedWeight?: number | null;
  // Processing / recycling record.
  recyclableQuantity?: number | null;
  nonRecyclableQuantity?: number | null;
  processingStatus: ProcessingStatus;
  processedAt?: Date | null;
  processedBy?: Types.ObjectId | null;
  processingNotes?: string | null;
  recyclingCenterName?: string | null;
  collectedAt?: Date | null;
  collectionNotes?: string | null;
}

export interface IFeeLineItem {
  wasteCategory: Types.ObjectId;
  categoryName: string;
  unit: QuantityUnit;
  actualCollectedWeight: number;
  pricePerUnit: number;
  lineTotal: number;
}

export interface IFeeCalculationSnapshot {
  calculatedAt: Date;
  calculatedBy?: Types.ObjectId | null;
  currency: string;
  totalAmount: number;
  lineItems: IFeeLineItem[];
  basis: "ACTUAL_COLLECTED_WEIGHT" | "MANUAL";
}

export interface ICollectionRequest {
  customer: Types.ObjectId;
  // Legacy primary category (kept for backward compatibility). For multi-category requests
  // this mirrors the first item.
  wasteCategory: Types.ObjectId;
  // Additive multi-category support. Legacy requests may have no items.
  items?: ICollectionRequestItem[];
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
  // Backend-calculated fee snapshot (source of truth for finalAmount when present).
  feeCalculation?: IFeeCalculationSnapshot | null;
  paymentStatus: RequestPaymentStatus;
  // Admin review metadata (additive; absent on legacy requests).
  rejectionReason?: string | null;
  reviewedAt?: Date | null;
  reviewedBy?: Types.ObjectId | null;
  // Operator-confirmed pickup schedule (additive). Preferred pickup remains the customer's request.
  confirmedPickupDate?: Date | null;
  confirmedPickupTime?: string | null;
  // Optional note recorded by the operator when confirming the schedule. Kept
  // separate from the customer's `additionalNotes` so scheduling never
  // overwrites customer instructions.
  scheduleNotes?: string | null;
  scheduledAt?: Date | null;
  scheduledBy?: Types.ObjectId | null;
  actualWasteRecordedAt?: Date | null;
  // Optional collection proof image (Cloudinary URL) uploaded by operator.
  collectionProofImageUrl?: string | null;
  completedAt?: Date | null;
  completedBy?: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const collectionRequestItemSchema = new Schema<ICollectionRequestItem>(
  {
    wasteCategory: { type: Schema.Types.ObjectId, ref: "WasteCategory", required: true },
    quantity: { type: Number, required: true, min: [0.01, "Quantity must be greater than 0"] },
    unit: { type: String, required: true, enum: { values: [...QUANTITY_UNITS], message: "{VALUE} is not a supported quantity unit" } },
    description: { type: String, trim: true, maxlength: [500, "Item description cannot exceed 500 characters"], default: null },
    imageUrl: { type: String, trim: true, maxlength: [500, "Item image URL cannot exceed 500 characters"], default: null },
    // Server-computed snapshot; never accepted from client.
    estimatedPricePerUnit: { type: Number, default: null, min: [0, "Estimated price per unit cannot be negative"] },
    actualCollectedWeight: { type: Number, default: null, min: [0, "Actual collected weight cannot be negative"] },
    recyclableQuantity: { type: Number, default: null, min: [0, "Recyclable quantity cannot be negative"] },
    nonRecyclableQuantity: { type: Number, default: null, min: [0, "Non-recyclable quantity cannot be negative"] },
    processingStatus: { type: String, required: true, enum: { values: [...PROCESSING_STATUSES], message: "{VALUE} is not a valid processing status" }, default: "NOT_PROCESSED" },
    processedAt: { type: Date, default: null },
    processedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    processingNotes: { type: String, trim: true, maxlength: [1000, "Processing notes cannot exceed 1000 characters"], default: null },
    recyclingCenterName: { type: String, trim: true, maxlength: [200, "Recycling center name cannot exceed 200 characters"], default: null },
    collectedAt: { type: Date, default: null },
    collectionNotes: { type: String, trim: true, maxlength: [1000, "Collection notes cannot exceed 1000 characters"], default: null },
  },
  { _id: false },
);

const feeLineItemSchema = new Schema<IFeeLineItem>(
  {
    wasteCategory: { type: Schema.Types.ObjectId, ref: "WasteCategory", required: true },
    categoryName: { type: String, required: true, trim: true },
    unit: { type: String, required: true, enum: { values: [...QUANTITY_UNITS] } },
    actualCollectedWeight: { type: Number, required: true, min: 0 },
    pricePerUnit: { type: Number, required: true, min: 0 },
    lineTotal: { type: Number, required: true, min: 0 },
  },
  { _id: false },
);

const feeCalculationSchema = new Schema<IFeeCalculationSnapshot>(
  {
    calculatedAt: { type: Date, required: true },
    calculatedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    currency: { type: String, required: true, trim: true, uppercase: true },
    totalAmount: { type: Number, required: true, min: 0 },
    lineItems: { type: [feeLineItemSchema], default: [] },
    basis: { type: String, required: true, enum: ["ACTUAL_COLLECTED_WEIGHT", "MANUAL"], default: "ACTUAL_COLLECTED_WEIGHT" },
  },
  { _id: false },
);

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
    // Additive multi-category support. Absent/empty on legacy requests.
    items: {
      type: [collectionRequestItemSchema],
      default: undefined,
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
    feeCalculation: {
      type: feeCalculationSchema,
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
    confirmedPickupDate: { type: Date, default: null },
    confirmedPickupTime: {
      type: String,
      trim: true,
      maxlength: [50, "Confirmed pickup time cannot exceed 50 characters"],
      default: null,
    },
    scheduleNotes: {
      type: String,
      trim: true,
      maxlength: [500, "Schedule notes cannot exceed 500 characters"],
      default: null,
    },
    scheduledAt: { type: Date, default: null },
    scheduledBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    actualWasteRecordedAt: { type: Date, default: null },
    collectionProofImageUrl: {
      type: String,
      trim: true,
      maxlength: [500, "Collection proof image URL cannot exceed 500 characters"],
      default: null,
    },
    completedAt: { type: Date, default: null },
    completedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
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
