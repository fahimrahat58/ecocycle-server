import mongoose, { type Model } from "mongoose";

const { Schema, model } = mongoose;

export const STRIPE_WEBHOOK_EVENT_STATUSES = [
  "PROCESSING",
  "PROCESSED",
] as const;

export type StripeWebhookEventStatus =
  (typeof STRIPE_WEBHOOK_EVENT_STATUSES)[number];

export interface IStripeWebhookEvent {
  eventId: string;
  type: string;
  status: StripeWebhookEventStatus;
  createdAt: Date;
  updatedAt: Date;
}

const stripeWebhookEventSchema = new Schema<IStripeWebhookEvent>(
  {
    eventId: {
      type: String,
      required: [true, "Stripe event id is required"],
      trim: true,
      unique: true,
    },
    type: {
      type: String,
      required: [true, "Stripe event type is required"],
      trim: true,
    },
    status: {
      type: String,
      required: true,
      enum: {
        values: [...STRIPE_WEBHOOK_EVENT_STATUSES],
        message: "{VALUE} is not a valid webhook event status",
      },
      default: "PROCESSING",
    },
  },
  { timestamps: true },
);

export const StripeWebhookEvent =
  (mongoose.models.StripeWebhookEvent as Model<IStripeWebhookEvent>) ??
  model<IStripeWebhookEvent>("StripeWebhookEvent", stripeWebhookEventSchema);
