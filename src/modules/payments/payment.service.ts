import { isValidObjectId, type Types } from "mongoose";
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
import { formatRequestNumber } from "../../utils/request-display.js";
import { isDuplicateKeyError } from "../../utils/mongo-error.js";
import { nextRequiredStep } from "../collection-requests/workflow.js";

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

const REFUND_EVENT_TYPES = ["charge.refunded"] as const;
const CHARGEBACK_EVENT_TYPES = ["charge.dispute.created"] as const;

const HANDLED_EVENT_TYPES: readonly string[] = [
  ...SUCCESS_EVENT_TYPES,
  ...FAILURE_EVENT_TYPES,
  ...REFUND_EVENT_TYPES,
  ...CHARGEBACK_EVENT_TYPES,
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

export interface ConfirmCheckoutResult {
  collectionRequestId: string;
  paymentId: string;
  paymentStatus: string;
  requestPaymentStatus: string;
  confirmed: boolean;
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

const buildRedirectUrl = (
  path: string,
  options?: { includeSessionId?: boolean; requestId?: string },
): string => {
  const url = new URL(clientUrl);
  url.search = "";
  url.hash = "";
  url.pathname = `${url.pathname.replace(/\/$/, "")}${path}`;
  if (options?.requestId) {
    url.searchParams.set("requestId", options.requestId);
  }

  const base = url.toString();
  if (options?.includeSessionId) {
    // Stripe replaces the placeholder server-side in the redirect URL.
    return `${base}${base.includes("?") ? "&" : "?"}session_id={CHECKOUT_SESSION_ID}`;
  }
  return base;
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

// NOTE: The final amount is never set manually. It is calculated by the backend
// from actual collected weights and saved category price snapshots during step 5
// (recordCollectedWeights), and the legacy /final-amount endpoint now only
// re-derives that same deterministic fee while the request is AWAITING_PAYMENT.

const normalizeEmail = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  if (!email || email.length > 254) return null;
  // Conservative validation; Stripe performs canonical validation.
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return email;
};

export const createCheckoutSession = async (
  customerId: Types.ObjectId,
  requestId: Types.ObjectId,
  customerEmail?: string,
): Promise<CheckoutSessionResult> => {
  const request = await CollectionRequest.findOne({
    _id: requestId,
    customer: customerId,
  });

  if (!request) {
    throw new ApiError(404, "Collection request not found");
  }

  // Step 6: payment can only start when the backend has moved the request to
  // AWAITING_PAYMENT after collection and final-fee calculation.
  if (request.collectionStatus !== "AWAITING_PAYMENT") {
    throw new ApiError(
      409,
      `Payment can only start when the request is AWAITING_PAYMENT (current status: ${request.collectionStatus}). Next required step: ${nextRequiredStep(request.collectionStatus)}.`,
    );
  }

  if (
    typeof request.finalAmount !== "number" ||
    !Number.isFinite(request.finalAmount) ||
    request.finalAmount <= 0
  ) {
    throw new ApiError(409, "A valid final amount has not been calculated yet");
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
  const verifiedCustomerEmail = normalizeEmail(customerEmail);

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
  let requestLocked = false;

  try {
    const session = await stripe.checkout.sessions.create(
      {
        mode: "payment",
        ...(verifiedCustomerEmail ? { customer_email: verifiedCustomerEmail } : {}),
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
        // Propagated to the PaymentIntent and its Charge so refund/dispute
        // webhooks can be matched to our payment record even without a
        // Checkout Session reference.
        payment_intent_data: {
          metadata: {
            collectionRequestId: String(request._id),
            customerId: String(customerId),
            paymentId: String(payment._id),
          },
        },
        success_url: buildRedirectUrl("/payment/success", {
          includeSessionId: true,
          requestId: String(request._id),
        }),
        cancel_url: buildRedirectUrl("/payment/cancel", {
          requestId: String(request._id),
        }),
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
        collectionStatus: "AWAITING_PAYMENT",
        paymentStatus: { $nin: ["PENDING", "PAID"] },
      },
      { $set: { paymentStatus: "PENDING" } },
      { returnDocument: "after", runValidators: true },
    );

    if (!lockedRequest) {
      throw new ApiError(409, "Payment state changed while starting checkout");
    }

    requestLocked = true;

    return {
      collectionRequestId: String(request._id),
      paymentId: String(updatedPayment._id),
      checkoutUrl: session.url,
      amount: updatedPayment.amount,
      currency: updatedPayment.currency,
      paymentStatus: updatedPayment.paymentStatus,
    };
  } catch (error) {
    // A fast Stripe webhook may have already marked this payment SUCCEEDED
    // before the request lock completed. Never expire or roll back a paid
    // session, and never clear a lock owned by another checkout attempt.
    const currentPayment = await Payment.findById(payment._id)
      .select("paymentStatus")
      .lean()
      .catch(() => null);

    if (currentPayment?.paymentStatus === "PENDING") {
      if (sessionId) {
        await stripe.checkout.sessions.expire(sessionId).catch(() => undefined);
      }

      await Payment.updateOne(
        { _id: payment._id, paymentStatus: "PENDING" },
        { $set: { paymentStatus: "FAILED" } },
      ).catch(() => undefined);

      if (requestLocked) {
        await CollectionRequest.updateOne(
          { _id: requestId, paymentStatus: "PENDING" },
          { $set: { paymentStatus: "UNPAID", collectionStatus: "AWAITING_PAYMENT" } },
        ).catch(() => undefined);
      }
    }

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

  // Only a request that is still awaiting payment can transition to PAID. A late
  // or replayed webhook can never regress a later status (e.g. COMPLETED -> PAID).
  await CollectionRequest.findOneAndUpdate(
    {
      _id: payment.collectionRequest,
      paymentStatus: { $ne: "PAID" },
      collectionStatus: { $in: ["AWAITING_PAYMENT", "COLLECTED"] },
    },
    { $set: { paymentStatus: "PAID", collectionStatus: "PAID" } },
    { returnDocument: "after", runValidators: true },
  );

  // Best-effort notifications after verified webhook-driven payment success.
  // Dedupe keys make webhook retries/replays safe.
  const paymentId = String(payment._id);
  const requestLabel = formatRequestNumber(payment.collectionRequest);
  await emitNotificationSafely({
    userId: payment.customer as Types.ObjectId,
    title: "Payment completed",
    message: `Payment for collection request ${requestLabel} was completed successfully.`,
    type: "PAYMENT_COMPLETED",
    relatedRequestId: payment.collectionRequest as Types.ObjectId,
    dedupeKey: `payment:${paymentId}:succeeded:customer:${String(payment.customer)}`,
  });
  await emitNotificationToAdminsSafely({
    title: "Payment completed",
    message: `A customer payment for collection request ${requestLabel} was completed successfully.`,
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
    {
      _id: payment.collectionRequest,
      paymentStatus: { $ne: "PAID" },
      collectionStatus: { $in: ["AWAITING_PAYMENT", "COLLECTED"] },
    },
    { $set: { paymentStatus: requestPaymentStatus, collectionStatus: "AWAITING_PAYMENT" } },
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

const markPaymentRefunded = async (
  payment: StoredPayment,
  reason: "REFUND" | "CHARGEBACK",
): Promise<void> => {
  const updated = await Payment.findOneAndUpdate(
    { _id: payment._id, paymentStatus: "SUCCEEDED" },
    {
      $set: {
        paymentStatus: "REFUNDED",
        refundReason: reason,
        refundedAt: new Date(),
      },
    },
    { returnDocument: "after", runValidators: true },
  );

  if (!updated) return;

  // Revenue aggregations count only SUCCEEDED payments, so flipping the
  // payment status reverses revenue without deleting the transaction record.
  // Do not reopen the request for a new checkout (important for chargebacks);
  // only clear the stale PAID request payment status.
  await CollectionRequest.updateOne(
    { _id: payment.collectionRequest, paymentStatus: "PAID" },
    { $set: { paymentStatus: "UNPAID" } },
  );

  const message =
    reason === "CHARGEBACK"
      ? `A chargeback was recorded for collection request ${String(payment.collectionRequest)}.`
      : `Payment for collection request ${String(payment.collectionRequest)} was refunded.`;
  await emitNotificationSafely({
    userId: payment.customer as Types.ObjectId,
    title: reason === "CHARGEBACK" ? "Payment disputed" : "Payment refunded",
    message,
    type: "PAYMENT_REFUNDED",
    relatedRequestId: payment.collectionRequest as Types.ObjectId,
    dedupeKey: `payment:${String(payment._id)}:${reason.toLowerCase()}:customer:${String(payment.customer)}`,
  });
  await emitNotificationToAdminsSafely({
    title: reason === "CHARGEBACK" ? "Payment disputed" : "Payment refunded",
    message,
    type: "PAYMENT_REFUNDED",
    relatedRequestId: payment.collectionRequest as Types.ObjectId,
    dedupeKeyBase: `payment:${String(payment._id)}:${reason.toLowerCase()}`,
  });
};

const findPaymentForRefundEvent = async (
  paymentIntentId: string | null,
  metadata: Record<string, unknown>,
  currency: string,
): Promise<StoredPayment | null> => {
  const or: Record<string, unknown>[] = [];
  if (paymentIntentId) or.push({ stripePaymentIntentId: paymentIntentId });
  if (typeof metadata.paymentId === "string" && isValidObjectId(metadata.paymentId)) {
    or.push({ _id: metadata.paymentId });
  }
  if (or.length === 0) {
    throw new ApiError(400, "Stripe refund event has no matching payment reference");
  }

  const payment = await Payment.findOne({ $or: or });
  if (!payment) {
    throw new ApiError(400, "Unknown Stripe payment for refund event");
  }

  if (
    payment.currency !== currency.toUpperCase() ||
    (payment.stripePaymentIntentId &&
      paymentIntentId &&
      payment.stripePaymentIntentId !== paymentIntentId) ||
    (typeof metadata.customerId === "string" &&
      metadata.customerId !== String(payment.customer)) ||
    (typeof metadata.collectionRequestId === "string" &&
      metadata.collectionRequestId !== String(payment.collectionRequest))
  ) {
    throw new ApiError(400, "Stripe refund details do not match the payment");
  }

  return payment;
};

const processRefundOrChargebackEvent = async (
  event: Stripe.Event,
): Promise<void> => {
  const isChargeback = CHARGEBACK_EVENT_TYPES.includes(
    event.type as (typeof CHARGEBACK_EVENT_TYPES)[number],
  );
  const object = event.data.object as
    | Stripe.Charge
    | Stripe.Dispute;

  if (!object || (isChargeback ? object.object !== "dispute" : object.object !== "charge")) {
    throw new ApiError(400, "Unsupported Stripe event payload");
  }

  const paymentIntentId =
    typeof object.payment_intent === "string"
      ? object.payment_intent
      : object.payment_intent?.id ?? null;
  const payment = await findPaymentForRefundEvent(
    paymentIntentId,
    (object.metadata ?? {}) as Record<string, unknown>,
    object.currency,
  );

  if (!payment || payment.paymentStatus === "REFUNDED") return;
  if (payment.paymentStatus !== "SUCCEEDED") return;

  const expectedMinorUnits = toStripeMinorUnits(payment.amount, payment.currency);
  const reversedMinorUnits = isChargeback
    ? (object as Stripe.Dispute).amount
    : (object as Stripe.Charge).amount_refunded;
  const isFullReversal =
    typeof reversedMinorUnits === "number" && reversedMinorUnits >= expectedMinorUnits;

  // Partial refunds/disputes are intentionally not marked REFUNDED, because the
  // model has no partial-refund ledger and claiming a full reversal would be false.
  if (!isFullReversal || (!isChargeback && !(object as Stripe.Charge).refunded)) {
    return;
  }

  await markPaymentRefunded(payment, isChargeback ? "CHARGEBACK" : "REFUND");
};

const processStripeEvent = async (event: Stripe.Event): Promise<void> => {
  if (
    REFUND_EVENT_TYPES.includes(event.type as (typeof REFUND_EVENT_TYPES)[number]) ||
    CHARGEBACK_EVENT_TYPES.includes(event.type as (typeof CHARGEBACK_EVENT_TYPES)[number])
  ) {
    await processRefundOrChargebackEvent(event);
    return;
  }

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

/**
 * Server-side confirmation fallback for the success redirect.
 *
 * The session_id from the browser is used ONLY as a lookup key. We retrieve the
 * Checkout Session from Stripe and verify payment server-side before updating
 * any local record. This safely reconciles cases where the webhook is delayed
 * or was not delivered, without trusting the redirect URL as proof of payment.
 */
export const confirmCheckoutSession = async (
  customerId: Types.ObjectId,
  requestId: Types.ObjectId,
  sessionId: string,
): Promise<ConfirmCheckoutResult> => {
  const payment = await Payment.findOne({
    collectionRequest: requestId,
    customer: customerId,
    stripeCheckoutSessionId: sessionId,
  });

  if (!payment) {
    throw new ApiError(404, "Payment session not found for this request");
  }

  // Retrieve the authoritative session state from Stripe (server-side).
  const session = await stripe.checkout.sessions.retrieve(sessionId);
  const paymentIntentId = getPaymentIntentId(session);

  // Verify the Stripe session belongs to this exact local payment/request/customer.
  verifySession(session, payment as StoredPayment);

  if (session.status === "complete" && session.payment_status === "paid") {
    await markPaymentSucceeded(payment as StoredPayment, paymentIntentId);
  } else if (session.status === "expired") {
    await markPaymentNotPaid("checkout.session.expired", payment as StoredPayment);
  } else if (session.payment_status === "unpaid" && (session.status === "open" || session.status === null)) {
    // Checkout not completed yet; keep local state as pending/processing.
    await markPaymentProcessing(payment as StoredPayment);
  } else if (session.status === "complete" && session.payment_status === "unpaid") {
    // Async payment methods can complete checkout before funds are confirmed.
    await markPaymentProcessing(payment as StoredPayment);
  }

  const [freshPayment, freshRequest] = await Promise.all([
    Payment.findById(payment._id).select("paymentStatus collectionRequest").lean(),
    CollectionRequest.findById(requestId).select("paymentStatus").lean(),
  ]);

  const paymentStatus = freshPayment?.paymentStatus ?? payment.paymentStatus;
  const requestPaymentStatus = freshRequest?.paymentStatus ?? "UNPAID";

  return {
    collectionRequestId: String(requestId),
    paymentId: String(payment._id),
    paymentStatus,
    requestPaymentStatus,
    confirmed: paymentStatus === "SUCCEEDED" && requestPaymentStatus === "PAID",
  };
};
