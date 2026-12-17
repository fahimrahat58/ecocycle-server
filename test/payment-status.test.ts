import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID, generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { after, test } from "node:test";
import { exportJWK, SignJWT } from "jose";
import mongoose, { type Types } from "mongoose";
import type Stripe from "stripe";
import type {
  CollectionStatus,
  RequestPaymentStatus,
} from "../src/models/index.js";

const requireEnv = (name: string): string => {
  const value = process.env[name]?.trim();

  if (!value) {
    throw new Error(`${name} is missing`);
  }

  return value;
};

process.env.STRIPE_SECRET_KEY ||= "sk_test_ecocycle_payment_status";
process.env.STRIPE_WEBHOOK_SECRET ||= "whsec_ecocycle_payment_status";
process.env.STRIPE_CURRENCY ||= "USD";
process.env.CLIENT_URL ||= "http://localhost:3000";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const publicJwk = await exportJWK(publicKey);
const keyId = `payment-status-test-${randomUUID()}`;
const jwksServer: Server = createServer((req, res) => {
  if (req.url !== "/api/auth/jwks") {
    res.statusCode = 404;
    res.end();
    return;
  }

  res.setHeader("content-type", "application/json");
  res.end(
    JSON.stringify({
      keys: [{ ...publicJwk, kid: keyId, alg: "EdDSA", use: "sig" }],
    }),
  );
});

await new Promise<void>((resolve, reject) => {
  jwksServer.once("error", reject);
  jwksServer.listen(0, "127.0.0.1", resolve);
});

const jwksAddress = jwksServer.address();

if (!jwksAddress || typeof jwksAddress === "string") {
  throw new Error("Unable to start the test JWKS server");
}

const authUrl = `http://127.0.0.1:${jwksAddress.port}`;
process.env.BETTER_AUTH_URL = authUrl;

const { default: app } = await import("../src/app.js");
const models = await import("../src/models/index.js");
const { stripe, stripeCurrency, stripeWebhookSecret } = await import(
  "../src/config/stripe.js"
);
const paymentService = await import(
  "../src/modules/payments/payment.service.js"
);

const testDbName = `ecocycle_ps_${randomUUID().replaceAll("-", "").slice(0, 8)}`;
await mongoose.connect(requireEnv("MONGODB_URI"), { dbName: testDbName });

const apiServer = app.listen(0, "127.0.0.1");
await once(apiServer, "listening");
const apiAddress = apiServer.address();

if (!apiAddress || typeof apiAddress === "string") {
  throw new Error("Unable to start the test API server");
}

const baseUrl = `http://127.0.0.1:${apiAddress.port}`;

const originalCreateCheckoutSession = stripe.checkout.sessions.create;
const checkoutSessions = new Map<string, Stripe.Checkout.Session>();

stripe.checkout.sessions.create = (async (
  params?: Stripe.Checkout.SessionCreateParams,
) => {
  if (!params) {
    throw new Error("Missing checkout session parameters");
  }

  const paymentId = params.metadata?.paymentId;

  if (!paymentId) {
    throw new Error("Missing payment id in checkout metadata");
  }

  const payment = await models.Payment.findById(paymentId).lean();

  if (!payment) {
    throw new Error("Checkout payment was not persisted");
  }

  const sessionId = `cs_test_${randomUUID()}`;
  const checkoutSession = {
    id: sessionId,
    object: "checkout.session",
    mode: "payment",
    client_reference_id: params.client_reference_id,
    metadata: params.metadata,
    currency: payment.currency,
    amount_total: paymentService.toStripeMinorUnits(
      payment.amount,
      payment.currency,
    ),
    payment_intent: `pi_test_${randomUUID()}`,
    status: "open",
    payment_status: "unpaid",
    url: `https://checkout.stripe.com/c/pay/${sessionId}`,
    livemode: false,
  } as unknown as Stripe.Response<Stripe.Checkout.Session>;

  const storedSession = checkoutSession as unknown as Stripe.Checkout.Session;

  if (params.client_reference_id) {
    checkoutSessions.set(params.client_reference_id, storedSession);
  }

  return checkoutSession;
}) as typeof stripe.checkout.sessions.create;

after(async () => {
  stripe.checkout.sessions.create = originalCreateCheckoutSession;

  await new Promise<void>((resolve, reject) => {
    apiServer.close((error) => (error ? reject(error) : resolve()));
  });
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise<void>((resolve, reject) => {
    jwksServer.close((error) => (error ? reject(error) : resolve()));
  });
});

interface ApiEnvelope<T> {
  success: boolean;
  message: string;
  data?: T;
  details?: unknown;
}

interface CustomerRequestPayload {
  id: string;
  paymentStatus: RequestPaymentStatus;
  collectionStatus: string;
  finalAmount: number | null;
}

interface RequestListData {
  collectionRequests: CustomerRequestPayload[];
  pagination: { page: number; total: number };
}

interface CheckoutData {
  collectionRequestId: string;
  paymentId: string;
  checkoutUrl: string;
  paymentStatus: string;
}

interface WebhookData {
  received: true;
  handled: boolean;
  duplicate: boolean;
}

const readJson = async <T,>(response: globalThis.Response): Promise<T> =>
  JSON.parse(await response.text()) as unknown as T;

const dataOf = <T,>(body: ApiEnvelope<T>): T => {
  assert.ok(body.data);
  return body.data;
};

const signToken = async (
  id: Types.ObjectId,
  email: string,
  role = "CUSTOMER",
): Promise<string> =>
  new SignJWT({ email, role })
    .setProtectedHeader({ alg: "EdDSA", kid: keyId })
    .setSubject(String(id))
    .setIssuer(authUrl)
    .setAudience(authUrl)
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(privateKey);

const apiGet = async <T,>(
  path: string,
  token: string,
): Promise<{ status: number; body: ApiEnvelope<T> }> => {
  const response = await fetch(`${baseUrl}${path}`, {
    headers: { authorization: `Bearer ${token}` },
  });

  return {
    status: response.status,
    body: await readJson<ApiEnvelope<T>>(response),
  };
};

const apiPost = async <T,>(
  path: string,
  token: string,
  body: Record<string, unknown> = {},
): Promise<{ status: number; body: ApiEnvelope<T> }> => {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });

  return {
    status: response.status,
    body: await readJson<ApiEnvelope<T>>(response),
  };
};

const seedRequest = async (
  customer: Types.ObjectId,
  categoryId: Types.ObjectId,
  paymentStatus: RequestPaymentStatus,
  collectionStatus: CollectionStatus = "PENDING",
  finalAmount: number | null = null,
): Promise<string> => {
  const request = await models.CollectionRequest.create({
    customer,
    wasteCategory: categoryId,
    wasteDetails: "Mixed recyclable household waste",
    quantity: 2,
    unit: "kg",
    pickupAddress: "123 Test Street, Test City",
    preferredPickupDate: new Date(Date.now() + 86_400_000),
    preferredPickupTime: "09:30",
    collectionStatus,
    finalAmount,
    paymentStatus,
  });

  return String(request._id);
};

const createCustomerCheckout = async (requestId: string): Promise<void> => {
  const checkout = await apiPost<CheckoutData>(
    `/api/customer/collection-requests/${requestId}/pay`,
    customerToken,
  );

  assert.equal(checkout.status, 201);
  assert.equal(checkout.body.success, true);
  assert.match(
    dataOf(checkout.body).checkoutUrl,
    /^https:\/\/checkout\.stripe\.com\//,
  );
};

const postSignedWebhook = async (
  requestId: string,
  type: string,
  sessionStatus: string,
  paymentStatus: string,
): Promise<{ status: number; body: WebhookData }> => {
  const storedSession = checkoutSessions.get(requestId);

  if (!storedSession) {
    throw new Error(`No checkout session was created for ${requestId}`);
  }

  const event = {
    id: `evt_test_${randomUUID()}`,
    object: "event",
    api_version: "2025-08-25.basil",
    created: Math.floor(Date.now() / 1000),
    type,
    data: {
      object: {
        ...storedSession,
        status: sessionStatus,
        payment_status: paymentStatus,
      },
    },
    livemode: false,
    pending_webhooks: 0,
    request: { id: null, idempotency_key: null },
  } as unknown as Stripe.Event;
  const payload = JSON.stringify(event);
  const signature = stripe.webhooks.generateTestHeaderString({
    payload,
    secret: stripeWebhookSecret,
  });
  const response = await fetch(`${baseUrl}/api/webhooks/stripe`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "stripe-signature": signature,
    },
    body: payload,
  });

  return {
    status: response.status,
    body: await readJson<WebhookData>(response),
  };
};

const getRequestDetail = async (
  requestId: string,
  token: string,
): Promise<{ status: number; body: ApiEnvelope<CustomerRequestPayload> }> =>
  apiGet<CustomerRequestPayload>(
    `/api/customer/collection-requests/${requestId}`,
    token,
  );

const uniqueSuffix = randomUUID().replaceAll("-", "").slice(0, 10);

const category = await models.WasteCategory.create({
  name: `Payment status test ${uniqueSuffix}`,
  slug: `payment-status-test-${uniqueSuffix}`,
  description: "Temporary category for payment status tests",
  acceptedWaste: ["paper"],
  imageUrl: "https://example.com/payment-status-test.jpg",
  isActive: true,
});

const customer = await models.User.create({
  name: "Payment status customer",
  email: `customer-${uniqueSuffix}@example.com`,
  emailVerified: true,
  role: "CUSTOMER",
});

const otherCustomer = await models.User.create({
  name: "Other payment status customer",
  email: `other-${uniqueSuffix}@example.com`,
  emailVerified: true,
  role: "CUSTOMER",
});

const customerToken = await signToken(
  customer._id,
  customer.email,
  customer.role,
);
const otherCustomerToken = await signToken(
  otherCustomer._id,
  otherCustomer.email,
  otherCustomer.role,
);

test("customer list and detail expose UNPAID payment status", async () => {
  const requestId = await seedRequest(customer._id, category._id, "UNPAID");

  const list = await apiGet<RequestListData>(
    "/api/customer/collection-requests?limit=100",
    customerToken,
  );
  assert.equal(list.status, 200);
  const listed = dataOf(list.body).collectionRequests.find(
    (request) => request.id === requestId,
  );
  assert.ok(listed);
  assert.equal(listed.paymentStatus, "UNPAID");

  const detail = await getRequestDetail(requestId, customerToken);
  assert.equal(detail.status, 200);
  assert.equal(dataOf(detail.body).paymentStatus, "UNPAID");
});

test("checkout creation makes customer detail report PENDING", async () => {
  const requestId = await seedRequest(
    customer._id,
    category._id,
    "UNPAID",
    "COLLECTED",
    25,
  );

  await createCustomerCheckout(requestId);

  const detail = await getRequestDetail(requestId, customerToken);
  assert.equal(detail.status, 200);
  assert.equal(dataOf(detail.body).paymentStatus, "PENDING");
});

test("verified successful webhook makes customer detail report PAID", async () => {
  const requestId = await seedRequest(
    customer._id,
    category._id,
    "UNPAID",
    "COLLECTED",
    42,
  );
  await createCustomerCheckout(requestId);

  const webhook = await postSignedWebhook(
    requestId,
    "checkout.session.completed",
    "complete",
    "paid",
  );
  assert.equal(webhook.status, 200);
  assert.equal(webhook.body.handled, true);
  assert.equal(webhook.body.duplicate, false);

  const detail = await getRequestDetail(requestId, customerToken);
  assert.equal(detail.status, 200);
  assert.equal(dataOf(detail.body).paymentStatus, "PAID");
});

test("expired and failed checkouts report their existing request statuses", async () => {
  const cases = [
    {
      type: "checkout.session.expired",
      sessionStatus: "expired",
      paymentStatus: "unpaid",
      expected: "CANCELLED",
    },
    {
      type: "checkout.session.async_payment_failed",
      sessionStatus: "complete",
      paymentStatus: "unpaid",
      expected: "FAILED",
    },
  ] as const;

  for (const testCase of cases) {
    const requestId = await seedRequest(
      customer._id,
      category._id,
      "UNPAID",
      "COLLECTED",
      18,
    );
    await createCustomerCheckout(requestId);

    const webhook = await postSignedWebhook(
      requestId,
      testCase.type,
      testCase.sessionStatus,
      testCase.paymentStatus,
    );
    assert.equal(webhook.status, 200);
    assert.equal(webhook.body.handled, true);

    const detail = await getRequestDetail(requestId, customerToken);
    assert.equal(detail.status, 200);
    assert.equal(dataOf(detail.body).paymentStatus, testCase.expected);
  }
});

test("customer cannot access another customer's payment status", async () => {
  const requestId = await seedRequest(customer._id, category._id, "PAID");

  const detail = await getRequestDetail(requestId, otherCustomerToken);
  assert.equal(detail.status, 404);
  assert.equal(detail.body.success, false);
  assert.ok(!JSON.stringify(detail.body).includes("paymentStatus"));

  const list = await apiGet<RequestListData>(
    "/api/customer/collection-requests?limit=100",
    otherCustomerToken,
  );
  assert.equal(list.status, 200);
  assert.ok(
    !dataOf(list.body).collectionRequests.some(
      (request) => request.id === requestId,
    ),
  );
});

test("customer request responses do not expose Stripe identifiers or secrets", async () => {
  const requestId = await seedRequest(
    customer._id,
    category._id,
    "UNPAID",
    "COLLECTED",
    12,
  );
  await createCustomerCheckout(requestId);
  await postSignedWebhook(
    requestId,
    "checkout.session.completed",
    "complete",
    "paid",
  );

  const detail = await getRequestDetail(requestId, customerToken);
  assert.equal(detail.status, 200);
  assert.equal(dataOf(detail.body).paymentStatus, "PAID");

  const serialized = JSON.stringify(dataOf(detail.body));
  const session = checkoutSessions.get(requestId);

  if (!session) {
    throw new Error(`No checkout session was created for ${requestId}`);
  }

  const paymentIntentId =
    typeof session.payment_intent === "string" ? session.payment_intent : "";
  const forbiddenValues = [
    session.id,
    paymentIntentId,
    stripeWebhookSecret,
    requireEnv("STRIPE_SECRET_KEY"),
  ];

  for (const value of forbiddenValues) {
    assert.ok(value.length > 0);
    assert.ok(!serialized.includes(value));
  }

  assert.ok(!serialized.includes("stripeCheckoutSessionId"));
  assert.ok(!serialized.includes("stripePaymentIntentId"));
  assert.ok(!serialized.includes("cs_test_"));
  assert.ok(!serialized.includes("pi_test_"));
});
