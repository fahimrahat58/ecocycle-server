import type { Types } from "mongoose";
import type Stripe from "stripe";
import {
  clientUrl,
  stripe,
  stripeCurrency,
  stripeWebhookSecret,
} from "../../config/stripe.js";
import {
  CollectionRequest,
  Payment,
  StripeWebhookEvent,
  WasteCategory,
  type IPayment,
} from "../../models/index.js";
import { emitNotificationSafely, emitNotificationToAdminsSafely } from "../notifications/notification.service.js";
import { ApiError } from "../../utils/api-error.js";
import { isDuplicateKeyError } from "../../utils/mongo-error.js";
import {
  loadCategorySummaries,
  serializeCollectionRequest,
  type CollectionRequestResponse,
} from "../collection-requests/collectionRequest.service.js";
import type { SetFinalAmountInput } from "./payment.validation.js";

const IN_PROGRESS_PAYMENT_STATUSES = ["PENDING", "PROCESSING"] as const;

const ZERO_DECIMAL_CURRENCIES = new Set([
  "BIF",
  "CLP",
  "DJF",
  "GNF",
  "JPY",
  "KMF",
  "KRW",
  "MGA",
  "PYG",
  "RWF",
  "UGX",
  "VND",
  "VUV",
  "XAF",
  "XOF",
  "XPF",
]);

const THREE_DECIMAL_CURRENCIES = new Set(["BHD", "JOD", "KWD", "OMR", "TND"]);

const SUCCESS_EVENT_TYPES = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
] as const;

const FAILURE_EVENT_TYPES = [
  "checkout.session.expired",
  "checkout.session.async_payment_failed",
] as const;

const HANDLED_EVENT_TYPES: readonly string[] = [
  ...SUCCESS_EVENT_TYPES,
  ...FAILURE_EVENT_TYPES,
];

export interface CheckoutSessionResult {
  collectionRequestId: string;
  paymentId: string;
  checkoutUrl: string;
  amount: number;
  currency: string;
  paymentStatus: string;
}

export interface WebhookResult {
  received: true;
  handled: boolean;
  duplicate: boolean;
}

type StoredPayment = IPayment & { _id: Types.ObjectId };

const currencyFactor = (currency: string): number => {
  if (ZERO_DECIMAL_CURRENCIES.has(currency)) {
    return 1;
  }

  if (THREE_DECIMAL_CURRENCIES.has(currency)) {
    return 1000;
  }

  return 100;
};

export const toStripeMinorUnits = (amount: number, currency: string): number => {
  const factor = currencyFactor(currency);
  const minorUnits = Math.round(amount * factor);

  if (
    !Number.isSafeInteger(minorUnits) ||
    minorUnits <= 0 ||
    Math.abs(amount - minorUnits / factor) > 1e-9
  ) {
    throw new ApiError(
      400,
      "Final amount is not compatible with the configured currency",
    );
  }

  return minorUnits;
};

const buildRedirectUrl = (path: string, includeSessionId = false): string => {
  const url = new URL(clientUrl);
  url.search = "";
  url.hash = "";
  url.pathname = `${url.pathname.replace(/\/$/, "")}${path}`;

  const base = url.toString();
  return includeSessionId
    ? `${base}${base.includes("?") ? "&" : "?"}session_id={CHECKOUT_SESSION_ID}`
    : base;
};

const getPaymentIntentId = (
  session: Stripe.Checkout.Session,
): string | null => {
  if (typeof session.payment_intent === "string") {
    return session.payment_intent;
  }

  if (session.payment_intent && typeof session.payment_intent === "object") {
    return session.payment_intent.id ?? null;
  }

  return null;
};

const getRequestState = async (requestId: Types.ObjectId) => {
  return CollectionRequest.findById(requestId)
    .select("collectionStatus finalAmount paymentStatus")
    .lean();
};

export const setFinalAmount = async (
  requestId: Types.ObjectId,
  input: SetFinalAmountInput,
): Promise<CollectionRequestResponse> => {
  const paidPayment = await Payment.exists({
    collectionRequest: requestId,
    paymentStatus: "SUCCEEDED",
  });

  if (paidPayment) {
    throw new ApiError(409, "Final amount cannot be changed after payment");
  }

  // PENDING is locked too: changing the amount while a Checkout Session is
  // active would make the webhook amount verification fail.
  const updated = await CollectionRequest.findOneAndUpdate(
    {
      _id: requestId,
      collectionStatus: "COLLECTED",
      paymentStatus: { $nin: ["PENDING", "PAID"] },
    },
    { $set: { finalAmount: input.finalAmount } },
    { returnDocument: "after", runValidators: true },
  );

  if (!updated) {
    const existing = await getRequestState(requestId);

    if (!existing) {
      throw new ApiError(404, "Collection request not found");
    }

    if (existing.paymentStatus === "PAID" || paidPayment) {
      throw new ApiError(409, "Final amount cannot be changed after payment");
    }

    if (existing.paymentStatus === "PENDING") {
      throw new ApiError(409, "Final amount is locked while payment is in progress");
    }

    throw new ApiError(
      409,
      `Final amount can only be set after collection (current status: ${existing.collectionStatus})`,
    );
  }

  const categories = await loadCategorySummaries([updated.wasteCategory]);
  return serializeCollectionRequest(updated, categories);
};

export const createCheckoutSession = async (
  customerId: Types.ObjectId,
  requestId: Types.ObjectId,
): Promise<CheckoutSessionResult> => {
  const request = await CollectionRequest.findOne({
    _id: requestId,
    customer: customerId,
  });

  if (!request) {
    throw new ApiError(404, "Collection request not found");
  }

  // Fee confirmation may move a collected request to AWAITING_PAYMENT before
  // checkout starts. Both states represent a collected request with a final fee.
  if (
    request.collectionStatus !== "COLLECTED" &&
    request.collectionStatus !== "AWAITING_PAYMENT"
  ) {
    throw new ApiError(409, "Payment can only start after collection");
  }

  if (
    typeof request.finalAmount !== "number" ||
    !Number.isFinite(request.finalAmount) ||
    request.finalAmount <= 0
  ) {
    throw new ApiError(409, "Admin has not set a valid final amount");
  }

  if (request.paymentStatus === "PAID") {
    throw new ApiError(409, "This request has already been paid");
  }

  if (request.paymentStatus === "PENDING") {
    throw new ApiError(409, "A payment is already in progress");
  }

  const [paidPayment, activePayment] = await Promise.all([
    Payment.exists({
      collectionRequest: requestId,
      paymentStatus: "SUCCEEDED",
    }),
    Payment.findOne({
      collectionRequest: requestId,
      paymentStatus: { $in: [...IN_PROGRESS_PAYMENT_STATUSES] },
    })
      .select("stripeCheckoutSessionId")
      .lean(),
  ]);

  if (paidPayment) {
    throw new ApiError(409, "This request has already been paid");
  }

  if (activePayment) {
    throw new ApiError(409, "A payment is already in progress");
  }

  const unitAmount = toStripeMinorUnits(request.finalAmount, stripeCurrency);
  const category = await WasteCategory.findById(request.wasteCategory)
    .select("name")
    .lean();
  const productName = category?.name
    ? `EcoCycle waste collection - ${category.name}`
    : "EcoCycle waste collection";

  let payment;
  try {
    payment = await Payment.create({
      customer: customerId,
      collectionRequest: requestId,
      amount: request.finalAmount,
      currency: stripeCurrency,
      paymentStatus: "PENDING",
    });
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw new ApiError(409, "A payment is already in progress");
    }

    throw error;
  }

  let sessionId: string | null = null;

  try {
    const session = await stripe.checkout.sessions.create(
      {
        mode: "payment",
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: stripeCurrency,
              unit_amount: unitAmount,
              product_data: { name: productName },
            },
          },
        ],
        client_reference_id: String(request._id),
        metadata: {
          collectionRequestId: String(request._id),
          customerId: String(customerId),
          paymentId: String(payment._id),
        },
        success_url: buildRedirectUrl("/payment/success", true),
        cancel_url: buildRedirectUrl("/payment/cancel"),
        expires_at: Math.floor(Date.now() / 1000) + 3600,
      },
      { idempotencyKey: `ecocycle-checkout-${String(payment._id)}` },
    );

    sessionId = session.id;

    if (!session.url) {
      throw new ApiError(500, "Checkout URL is unavailable");
    }

    const paymentIntentId = getPaymentIntentId(session);
    const updatedPayment = await Payment.findOneAndUpdate(
      { _id: payment._id, paymentStatus: "PENDING" },
      {
        $set: {
          stripeCheckoutSessionId: session.id,
          ...(paymentIntentId ? { stripePaymentIntentId: paymentIntentId } : {}),
        },
      },
      { returnDocument: "after", runValidators: true },
    );

    if (!updatedPayment) {
      throw new ApiError(409, "Payment state changed while starting checkout");
    }

    const lockedRequest = await CollectionRequest.findOneAndUpdate(
      {
        _id: requestId,
        paymentStatus: { $nin: ["PENDING", "PAID"] },
      },
      { $set: { paymentStatus: "PENDING", ...(request.collectionStatus === "COLLECTED" ? { collectionStatus: "AWAITING_PAYMENT" } : {}) } },
      { returnDocument: "after", runValidators: true },
    );

    if (!lockedRequest) {
      throw new ApiError(409, "Payment state changed while starting checkout");
    }

    return {
      collectionRequestId: String(request._id),
      paymentId: String(updatedPayment._id),
      checkoutUrl: session.url,
      amount: updatedPayment.amount,
      currency: updatedPayment.currency,
      paymentStatus: updatedPayment.paymentStatus,
    };
  } catch (error) {
    if (sessionId) {
      await stripe.checkout.sessions.expire(sessionId).catch(() => undefined);
    }

    await Payment.updateOne(
      { _id: payment._id, paymentStatus: "PENDING" },
      { $set: { paymentStatus: "FAILED" } },
    ).catch(() => undefined);
    await CollectionRequest.updateOne(
      { _id: requestId, paymentStatus: "PENDING" },
      { $set: { paymentStatus: "UNPAID", collectionStatus: "AWAITING_PAYMENT" } },
    ).catch(() => undefined);

    throw error;
  }
};

export const verifyStripeWebhookEvent = (
  rawBody: Buffer,
  signature: string,
): Stripe.Event => {
  try {
    return stripe.webhooks.constructEvent(
      rawBody,
      signature,
      stripeWebhookSecret,
    );
  } catch {
    throw new ApiError(400, "Invalid Stripe webhook signature");
  }
};

const claimEvent = async (eventId: string, type: string): Promise<boolean> => {
  try {
    await StripeWebhookEvent.create({
      eventId,
      type,
      status: "PROCESSING",
    });
    return true;
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      return false;
    }

    throw error;
  }
};

const verifySession = (
  session: Stripe.Checkout.Session,
  payment: StoredPayment,
): void => {
  const metadata = session.metadata ?? {};
  const paymentIntentId = getPaymentIntentId(session);

  const matches =
    session.mode === "payment" &&
    session.client_reference_id === String(payment.collectionRequest) &&
    metadata.collectionRequestId === String(payment.collectionRequest) &&
    metadata.customerId === String(payment.customer) &&
    metadata.paymentId === String(payment._id) &&
    session.currency?.toUpperCase() === payment.currency &&
    session.amount_total ===
      toStripeMinorUnits(payment.amount, payment.currency) &&
    (!payment.stripePaymentIntentId ||
      !paymentIntentId ||
      payment.stripePaymentIntentId === paymentIntentId);

  if (!matches) {
    throw new ApiError(400, "Stripe session details do not match the payment");
  }
};

const markPaymentSucceeded = async (
  payment: StoredPayment,
  paymentIntentId: string | null,
): Promise<void> => {
  const updated = await Payment.findOneAndUpdate(
    { _id: payment._id, paymentStatus: { $ne: "SUCCEEDED" } },
    {
      $set: {
        paymentStatus: "SUCCEEDED",
        paidAt: new Date(),
        ...(paymentIntentId ? { stripePaymentIntentId: paymentIntentId } : {}),
      },
    },
    { returnDocument: "after", runValidators: true },
  );

  if (!updated) {
    return;
  }

  await CollectionRequest.findOneAndUpdate(
    { _id: payment.collectionRequest, paymentStatus: { $ne: "PAID" } },
    { $set: { paymentStatus: "PAID", collectionStatus: "PAID" } },
    { returnDocument: "after", runValidators: true },
  );

  // Best-effort notifications after verified webhook-driven payment success.
  // Dedupe keys make webhook retries/replays safe.
  const requestId = String(payment.collectionRequest);
  const paymentId = String(payment._id);
  await emitNotificationSafely({
    userId: payment.customer as Types.ObjectId,
    title: "Payment completed",
    message: `Payment for collection request ${requestId} was completed successfully.`,
    type: "PAYMENT_COMPLETED",
    relatedRequestId: payment.collectionRequest as Types.ObjectId,
    dedupeKey: `payment:${paymentId}:succeeded:customer:${String(payment.customer)}`,
  });
  await emitNotificationToAdminsSafely({
    title: "Payment completed",
    message: `A customer payment for collection request ${requestId} was completed successfully.`,
    type: "PAYMENT_COMPLETED",
    relatedRequestId: payment.collectionRequest as Types.ObjectId,
    dedupeKeyBase: `payment:${paymentId}:succeeded`,
  });
};

const markPaymentNotPaid = async (
  eventType: string,
  payment: StoredPayment,
): Promise<void> => {
  const paymentStatus = eventType === "checkout.session.expired" ? "CANCELLED" : "FAILED";
  const requestPaymentStatus =
    eventType === "checkout.session.expired" ? "CANCELLED" : "FAILED";

  await Payment.findOneAndUpdate(
    { _id: payment._id, paymentStatus: { $ne: "SUCCEEDED" } },
    { $set: { paymentStatus } },
    { returnDocument: "after", runValidators: true },
  );
  await CollectionRequest.findOneAndUpdate(
    { _id: payment.collectionRequest, paymentStatus: { $ne: "PAID" } },
    { $set: { paymentStatus: requestPaymentStatus, ...(requestPaymentStatus === "FAILED" || requestPaymentStatus === "CANCELLED" ? { collectionStatus: "AWAITING_PAYMENT" } : {}) } },
    { returnDocument: "after", runValidators: true },
  );
};

const markPaymentProcessing = async (
  payment: StoredPayment,
): Promise<void> => {
  await Payment.findOneAndUpdate(
    { _id: payment._id, paymentStatus: "PENDING" },
    { $set: { paymentStatus: "PROCESSING" } },
    { returnDocument: "after", runValidators: true },
  );
  await CollectionRequest.updateOne(
    { _id: payment.collectionRequest, paymentStatus: "PENDING" },
    { $set: { paymentStatus: "PENDING" } },
  );
};

const processStripeEvent = async (event: Stripe.Event): Promise<void> => {
  const session = event.data.object as Stripe.Checkout.Session;

  if (!session || session.object !== "checkout.session") {
    throw new ApiError(400, "Unsupported Stripe event payload");
  }

  const payment = await Payment.findOne({
    stripeCheckoutSessionId: session.id,
  });

  if (!payment) {
    throw new ApiError(400, "Unknown Stripe Checkout Session");
  }

  verifySession(session, payment);

  if (
    SUCCESS_EVENT_TYPES.includes(
      event.type as (typeof SUCCESS_EVENT_TYPES)[number],
    )
  ) {
    if (session.status === "complete" && session.payment_status === "paid") {
      await markPaymentSucceeded(payment, getPaymentIntentId(session));
    } else {
      await markPaymentProcessing(payment);
    }

    return;
  }

  if (
    FAILURE_EVENT_TYPES.includes(
      event.type as (typeof FAILURE_EVENT_TYPES)[number],
    )
  ) {
    await markPaymentNotPaid(event.type, payment);
  }
};

export const handleStripeEvent = async (
  event: Stripe.Event,
): Promise<WebhookResult> => {
  if (!HANDLED_EVENT_TYPES.includes(event.type)) {
    return { received: true, handled: false, duplicate: false };
  }

  const claimed = await claimEvent(event.id, event.type);

  if (!claimed) {
    return { received: true, handled: false, duplicate: true };
  }

  try {
    await processStripeEvent(event);
    await StripeWebhookEvent.updateOne(
      { eventId: event.id },
      { $set: { status: "PROCESSED" } },
    );
    return { received: true, handled: true, duplicate: false };
  } catch (error) {
    await StripeWebhookEvent.deleteOne({ eventId: event.id }).catch(
      () => undefined,
    );
    throw error;
  }
};
