import mongoose, { type Model, type Types } from "mongoose";

const { Schema, model } = mongoose;

export const NOTIFICATION_TYPES = [
  "REQUEST_APPROVED",
  "REQUEST_REJECTED",
  "OPERATOR_ASSIGNED",
  "OPERATOR_REASSIGNED",
  "REQUEST_CREATED",
  "WASTE_COLLECTED",
  "PICKUP_SCHEDULED",
  "PAYMENT_PENDING",
  "PAYMENT_COMPLETED",
  "PAYMENT_REFUNDED",
  "RECYCLING_COMPLETED",
  "REQUEST_COMPLETED",
  "REQUEST_CANCELLED",
] as const;

export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export interface INotification {
  user: Types.ObjectId;
  title: string;
  message: string;
  type: NotificationType;
  relatedRequest?: Types.ObjectId | null;
  isRead: boolean;
  readAt?: Date | null;
  // Deterministic dedupe key for retry-safe emission.
  dedupeKey?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const notificationSchema = new Schema<INotification>(
  {
    user: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: [true, "Notification user is required"],
    },
    title: {
      type: String,
      required: [true, "Notification title is required"],
      trim: true,
      maxlength: [200, "Notification title cannot exceed 200 characters"],
    },
    message: {
      type: String,
      required: [true, "Notification message is required"],
      trim: true,
      maxlength: [1000, "Notification message cannot exceed 1000 characters"],
    },
    type: {
      type: String,
      required: true,
      enum: {
        values: [...NOTIFICATION_TYPES],
        message: "{VALUE} is not a valid notification type",
      },
    },
    relatedRequest: {
      type: Schema.Types.ObjectId,
      ref: "CollectionRequest",
      default: null,
    },
    isRead: {
      type: Boolean,
      default: false,
    },
    readAt: {
      type: Date,
      default: null,
    },
    dedupeKey: {
      type: String,
      trim: true,
      default: null,
    },
  },
  { timestamps: true },
);

notificationSchema.index({ user: 1, createdAt: -1, _id: -1 });
notificationSchema.index({ user: 1, isRead: 1, createdAt: -1 });
// Unique only when dedupeKey is present; allows legacy/manual docs without key.
notificationSchema.index(
  { dedupeKey: 1 },
  { unique: true, partialFilterExpression: { dedupeKey: { $type: "string" } } },
);

export const Notification =
  (mongoose.models.Notification as Model<INotification>) ??
  model<INotification>("Notification", notificationSchema);
