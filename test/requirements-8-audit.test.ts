import "dotenv/config";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { after, beforeEach, test } from "node:test";
import { exportJWK, SignJWT } from "jose";
import mongoose from "mongoose";
import type Stripe from "stripe";

const requireEnv = (name: string): string => {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is missing`);
  return value;
};

process.env.STRIPE_SECRET_KEY = "sk_test_ecocycle_req8_audit";
process.env.STRIPE_WEBHOOK_SECRET = "whsec_ecocycle_req8_audit_secret";
process.env.STRIPE_CURRENCY = "USD";
process.env.CLIENT_URL ||= "http://localhost:3000";

const TEST_CLOUD_NAME = "ecocyclereq8cloud";
process.env.CLOUDINARY_CLOUD_NAME = TEST_CLOUD_NAME;
process.env.CLOUDINARY_API_KEY = "123456789012345";
process.env.CLOUDINARY_API_SECRET = "req8_test_api_secret_1234567890abcdef";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const publicJwk = await exportJWK(publicKey);
const keyId = `req8-test-${randomUUID()}`;
const jwksServer: Server = createServer((req, res) => {
  if (req.url !== "/api/auth/jwks") {
    res.statusCode = 404;
    res.end();
    return;
  }
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ keys: [{ ...publicJwk, kid: keyId, alg: "EdDSA", use: "sig" }] }));
});
await new Promise<void>((resolve, reject) => {
  jwksServer.once("error", reject);
  jwksServer.listen(0, "127.0.0.1", resolve);
});
const jwksAddress = jwksServer.address();
if (!jwksAddress || typeof jwksAddress === "string") {
  throw new Error("Unable to start JWKS server");
}
const authUrl = `http://127.0.0.1:${jwksAddress.port}`;
process.env.BETTER_AUTH_URL = authUrl;

const { default: app } = await import("../src/app.js");
const models = await import("../src/models/index.js");
const { stripe, stripeCurrency, stripeWebhookSecret } = await import("../src/config/stripe.js");
const paymentService = await import("../src/modules/payments/payment.service.js");
const { resetRateLimitStore } = await import("../src/middlewares/rateLimit.middleware.js");

const testDbName = `ecocycle_req8_${randomUUID().replaceAll("-", "").slice(0, 8)}`;
await mongoose.connect(requireEnv("MONGODB_URI"), { dbName: testDbName });
await models.Notification.init();
await models.Payment.init();

// Intercept Cloudinary uploads so nothing external is ever uploaded.
const realFetch = globalThis.fetch;
let cloudinaryUploadCount = 0;
globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
  const url =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.toString()
        : String((input as Request)?.url ?? "");
  if (url.includes("api.cloudinary.com")) {
    cloudinaryUploadCount += 1;
    const body = init?.body as FormData;
    const folder = String(body.get("folder"));
    const publicId = String(body.get("public_id"));
    return new Response(
      JSON.stringify({
        secure_url: `https://res.cloudinary.com/${TEST_CLOUD_NAME}/image/upload/v1/${folder}/${publicId}.png`,
      }),
      { status: 200 },
    );
  }
  return realFetch(input as RequestInfo, init);
}) as typeof fetch;

// In-memory Stripe Checkout stubs (no Stripe network traffic).
const originalSessionsCreate = stripe.checkout.sessions.create;
const originalSessionsRetrieve = stripe.checkout.sessions.retrieve;
const checkoutSessionsById = new Map<string, Stripe.Checkout.Session>();
const checkoutSessionIdByRequestId = new Map<string, string>();

stripe.checkout.sessions.create = (async (params?: Stripe.Checkout.SessionCreateParams) => {
  if (!params?.metadata?.paymentId) throw new Error("Missing payment metadata");
  const payment = await models.Payment.findById(params.metadata.paymentId).lean();
  if (!payment) throw new Error("Checkout payment not persisted");
  const sessionId = `cs_test_${randomUUID().replaceAll("-", "")}`;
  const session = {
    id: sessionId,
    object: "checkout.session",
    mode: "payment",
    client_reference_id: params.client_reference_id,
    metadata: params.metadata,
    currency: payment.currency,
    amount_total: paymentService.toStripeMinorUnits(payment.amount, payment.currency),
    payment_intent: `pi_test_${randomUUID().replaceAll("-", "")}`,
    status: "open",
    payment_status: "unpaid",
    url: `https://checkout.stripe.com/c/pay/${sessionId}`,
    livemode: false,
  } as unknown as Stripe.Checkout.Session;
  checkoutSessionsById.set(sessionId, session);
  if (params.client_reference_id) checkoutSessionIdByRequestId.set(params.client_reference_id, sessionId);
  return session as unknown as Stripe.Response<Stripe.Checkout.Session>;
}) as typeof stripe.checkout.sessions.create;

stripe.checkout.sessions.retrieve = (async (sessionId: string) => {
  const session = checkoutSessionsById.get(sessionId);
  if (!session) throw new Error(`Unknown test session ${sessionId}`);
  return session as unknown as Stripe.Response<Stripe.Checkout.Session>;
}) as typeof stripe.checkout.sessions.retrieve;

const apiServer = app.listen(0, "127.0.0.1");
await once(apiServer, "listening");
const apiAddress = apiServer.address();
if (!apiAddress || typeof apiAddress === "string") throw new Error("Unable to start API server");
const baseUrl = `http://127.0.0.1:${apiAddress.port}`;

after(async () => {
  globalThis.fetch = realFetch;
  stripe.checkout.sessions.create = originalSessionsCreate;
  stripe.checkout.sessions.retrieve = originalSessionsRetrieve;
  try {
    apiServer.closeAllConnections?.();
    await new Promise<void>((resolve) => apiServer.close(() => resolve()));
  } catch {
    // Server already closed.
  }
  try {
    if (mongoose.connection.readyState === 1) {
      await mongoose.connection.dropDatabase();
    }
  } finally {
    await mongoose.disconnect();
  }
  await new Promise<void>((resolve) => jwksServer.close(() => resolve()));
});

beforeEach(() => {
  resetRateLimitStore();
});

const signToken = async (id: mongoose.Types.ObjectId, email: string, role: string): Promise<string> =>
  new SignJWT({ email, role })
    .setProtectedHeader({ alg: "EdDSA", kid: keyId })
    .setSubject(String(id))
    .setIssuer(authUrl)
    .setAudience(authUrl)
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(privateKey);

interface Envelope<T = Record<string, any>> {
  success: boolean;
  message: string;
  data?: T;
}

const api = async <T = Record<string, any>>(
  method: string,
  path: string,
  token?: string,
  body?: unknown,
): Promise<{ status: number; body: Envelope<T> & Record<string, any> }> => {
  const response = await realFetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  return {
    status: response.status,
    body: JSON.parse(text) as Envelope<T> & Record<string, any>,
  };
};

const dataOf = <T = Record<string, any>>(body: Envelope<T>): T => body.data as T;

const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
const admin = await models.User.create({ name: "Req8 Admin", email: `admin-${suffix}@example.com`, emailVerified: true, role: "ADMIN" });
const customer = await models.User.create({ name: "Req8 Customer", email: `cust-${suffix}@example.com`, emailVerified: true, role: "CUSTOMER" });
const otherCustomer = await models.User.create({ name: "Req8 Other", email: `other-${suffix}@example.com`, emailVerified: true, role: "CUSTOMER" });
const operator = await models.User.create({ name: "Req8 Operator", email: `op-${suffix}@example.com`, emailVerified: true, role: "OPERATOR", isActive: true });

const adminToken = await signToken(admin._id, admin.email, "ADMIN");
const customerToken = await signToken(customer._id, customer.email, "CUSTOMER");
const otherCustomerToken = await signToken(otherCustomer._id, otherCustomer.email, "CUSTOMER");
const operatorToken = await signToken(operator._id, operator.email, "OPERATOR");

const categoryA = await models.WasteCategory.create({
  name: `Req8 Paper ${suffix}`, slug: `req8-paper-${suffix}`, description: "Paper for req8 tests",
  acceptedWaste: ["Paper"], imageUrl: "https://example.com/paper.jpg", pricePerUnit: 10, isActive: true,
});
const categoryB = await models.WasteCategory.create({
  name: `Req8 Plastic ${suffix}`, slug: `req8-plastic-${suffix}`, description: "Plastic for req8 tests",
  acceptedWaste: ["Plastic"], imageUrl: "https://example.com/plastic.jpg", pricePerUnit: 5, isActive: true,
});
const serviceArea = await models.ServiceArea.create({ name: `Req8 Area ${suffix}`, normalizedName: `req8-area-${suffix}`, isActive: true });
const activeCenterName = `Req8 Recycling Center ${suffix}`;
await models.RecyclingCenter.create({ name: activeCenterName, normalizedName: activeCenterName.toLowerCase(), address: "9 Loop Road", isActive: true });

const PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from("req8-png-payload"),
]);
const validRequestPayload = (details: string) => ({
  items: [
    { wasteCategory: String(categoryA._id), quantity: 2, unit: "kg" },
    { wasteCategory: String(categoryB._id), quantity: 3, unit: "kg" },
  ],
  serviceArea: String(serviceArea._id),
  wasteDetails: details,
  pickupAddress: "44 Green Street, Dhaka",
  preferredPickupDate: new Date(Date.now() + 86_400_000).toISOString(),
  preferredPickupTime: "10:00",
});

const notificationCount = (userId: mongoose.Types.ObjectId, requestId: string, type: string) =>
  models.Notification.countDocuments({ user: userId, relatedRequest: new mongoose.Types.ObjectId(requestId), type });

test("8.2 API status handling: unauthenticated, forbidden, and unknown routes return proper codes without leaks", async () => {
  assert.equal((await api("GET", "/api/notifications")).status, 401);
  assert.equal((await api("GET", "/api/notifications", customerToken)).status, 200);
  assert.equal((await api("POST", "/api/admin/operators", customerToken, {})).status, 403);

  const missing = await api("GET", `/api/this-route-does-not-exist-${suffix}`, customerToken);
  assert.equal(missing.status, 404);
  const serialized = JSON.stringify(missing.body);
  assert.ok(!serialized.includes("node_modules"), "Error response must not leak stack paths");
  const mongoUri = process.env.MONGODB_URI || "";
  const mongoCredential = mongoUri.split("@")[0]?.split("//")[1];
  if (mongoCredential) assert.ok(!serialized.includes(mongoCredential), "Error response must not leak DB credentials");
});

test("8.5 category creation, pricing, and required category image validation on backend", async () => {
  const validBase = {
    name: `Req8 Metal ${suffix}`,
    slug: `req8-metal-${suffix}`,
    description: "Scrap metal accepted for recycling",
    acceptedWaste: ["Aluminum", "Steel"],
    imageUrl: "https://res.cloudinary.com/demo/image/upload/category-metal.png",
    pricePerUnit: 12.5,
    isActive: true,
  };
  const noImage = { ...validBase } as Record<string, unknown>;
  delete noImage.imageUrl;
  assert.equal((await api("POST", "/api/admin/categories", adminToken, noImage)).status, 400);

  assert.equal((await api("POST", "/api/admin/categories", adminToken, { ...validBase, pricePerUnit: -1 })).status, 400);
  assert.equal((await api("POST", "/api/admin/categories", adminToken, { ...validBase, pricePerUnit: 1_000_001 })).status, 400);
  assert.equal((await api("POST", "/api/admin/categories", adminToken, { ...validBase, description: "short" })).status, 400);
  assert.equal((await api("POST", "/api/admin/categories", customerToken, validBase)).status, 403);

  const created = await api("POST", "/api/admin/categories", adminToken, validBase);
  assert.equal(created.status, 201, created.body.message);
  const categoryId = String((dataOf(created.body).id ?? dataOf(created.body).category?.id));
  assert.ok(categoryId && categoryId !== "undefined");

  // Partial PATCH without imageUrl keeps working; negative price update still rejected.
  const patchOk = await api("PATCH", `/api/admin/categories/${categoryId}`, adminToken, { pricePerUnit: 15 });
  assert.equal(patchOk.status, 200);
  assert.equal((await api("PATCH", `/api/admin/categories/${categoryId}`, adminToken, { pricePerUnit: -3 })).status, 400);
});

test("8.4 upload backend validation, safe failures, Cloudinary URLs, and image optionality", async () => {
  const good = await api<{ upload: { url: string } }>("POST", "/api/uploads", customerToken, {
    fileName: "waste.png",
    mimeType: "image/png",
    contentBase64: PNG_BYTES.toString("base64"),
  });
  assert.equal(good.status, 201, good.body.message);
  assert.match(dataOf(good.body).upload.url, new RegExp(`^https://res\\.cloudinary\\.com/${TEST_CLOUD_NAME}/`));

  const oversized = Buffer.alloc(5 * 1024 * 1024 + 16);
  PNG_BYTES.copy(oversized, 0, 0, PNG_BYTES.length);
  const rejections: Array<Record<string, unknown>> = [
    { fileName: "empty.png", mimeType: "image/png", contentBase64: "" },
    { fileName: "bad.bin", mimeType: "application/octet-stream", contentBase64: PNG_BYTES.toString("base64") },
    { fileName: "fake.png", mimeType: "image/png", contentBase64: Buffer.from("not an image").toString("base64") },
    { fileName: "huge.png", mimeType: "image/png", contentBase64: oversized.toString("base64") },
    { fileName: "vector.svg", mimeType: "image/svg+xml", contentBase64: PNG_BYTES.toString("base64") },
    { fileName: "broken.png", mimeType: "image/png", contentBase64: "!!!not-valid-base64!!!" },
  ];
  for (const bad of rejections) {
    const before = cloudinaryUploadCount;
    const res = await api("POST", "/api/uploads", customerToken, bad);
    assert.equal(res.status, 400, `${bad.fileName} should be rejected with 400, got ${res.status}`);
    assert.equal(cloudinaryUploadCount, before, "Invalid files must never reach Cloudinary");
  }

  // Profile images optional for customer, operator, and admin.
  assert.equal((await api("PATCH", "/api/customer/profile", customerToken, { name: "Req8 Customer Renamed" })).status, 200);
  assert.equal((await api("PATCH", "/api/customer/profile", customerToken, { image: null })).status, 200);
  assert.equal((await api("PATCH", "/api/operator/profile", operatorToken, { name: "Req8 Operator Renamed" })).status, 200);
  assert.equal((await api("PATCH", "/api/admin/profile", adminToken, { name: "Req8 Admin Renamed" })).status, 200);
});

test("8.5 collection request backend validation rejects past times, bad formats, and duplicate/invalid items", async () => {
  const base = validRequestPayload("Mixed cardboard and bottles");
  assert.equal((await api("POST", "/api/customer/collection-requests", customerToken, {
    ...base,
    preferredPickupDate: new Date(Date.now() - 2 * 86_400_000).toISOString(),
  })).status, 400);

  assert.equal((await api("POST", "/api/customer/collection-requests", customerToken, { ...base, preferredPickupTime: "25:99" })).status, 400);
  assert.equal((await api("POST", "/api/customer/collection-requests", customerToken, {
    ...base,
    items: [{ wasteCategory: String(categoryA._id), quantity: 2, unit: "kg" }, { wasteCategory: String(categoryA._id), quantity: 1, unit: "kg" }],
  })).status, 400);
  assert.equal((await api("POST", "/api/customer/collection-requests", customerToken, {
    ...base,
    items: [{ wasteCategory: String(categoryA._id), quantity: 0, unit: "kg" }],
  })).status, 400);
  assert.equal((await api("POST", "/api/customer/collection-requests", customerToken, { ...base, wasteDetails: "abc" })).status, 400);
  assert.equal((await api("POST", "/api/customer/collection-requests", undefined, base)).status, 401);
});

test("8.5 operator creation and payment information backend validation", async () => {
  const goodOp = { name: "Valid Operator", email: `valid-op-${suffix}@example.com`, password: "StrongPass12", phoneNumber: "+8801712345678" };
  for (const bad of [
    { ...goodOp, email: "not-an-email" },
    { ...goodOp, password: "short" },
    { ...goodOp, name: "X" },
    { ...goodOp, phoneNumber: "12" },
  ]) {
    assert.equal((await api("POST", "/api/admin/operators", adminToken, bad)).status, 400);
  }
  const createdOp = await api("POST", "/api/admin/operators", adminToken, { ...goodOp, email: goodOp.email.toUpperCase() });
  assert.equal(createdOp.status, 201, createdOp.body.message);
  assert.ok(!JSON.stringify(createdOp.body).includes(goodOp.password), "Password must never be echoed");

  // Payment validation on a real AWAITING_PAYMENT request happens in the lifecycle test below;
  // here we verify schema-level enforcement (runs before workflow checks).
  const anyId = String(new mongoose.Types.ObjectId());
  assert.equal((await api("POST", `/api/customer/collection-requests/${anyId}/pay`, customerToken, { amount: 1 })).status, 400);
  assert.equal((await api("POST", `/api/customer/collection-requests/${anyId}/confirm-payment`, customerToken, { sessionId: "bad_session" })).status, 400);
  assert.equal((await api("PATCH", `/api/admin/collection-requests/${anyId}/final-amount`, adminToken, { finalAmount: -10 })).status, 400);
  assert.equal((await api("PATCH", `/api/admin/collection-requests/${anyId}/final-amount`, adminToken, { finalAmount: 10.123 })).status, 400);
});

let mainRequestId = "";
let otherCustomerRequestId = "";

test("8.3 notification trigger: new collection request notifies admins and customer, stored unread in MongoDB", async () => {
  // Optional waste image omitted -> must succeed.
  const created = await api("POST", "/api/customer/collection-requests", customerToken, validRequestPayload("Office paper and bottles"));
  assert.equal(created.status, 201, created.body.message);
  mainRequestId = String(dataOf(created.body).id);

  const adminNotification = await models.Notification.findOne({
    user: admin._id,
    relatedRequest: new mongoose.Types.ObjectId(mainRequestId),
    type: "REQUEST_CREATED",
  }).lean();
  assert.ok(adminNotification, "Admin must receive REQUEST_CREATED");
  assert.equal(adminNotification!.isRead, false);
  assert.equal(adminNotification!.readAt, null);

  const customerConfirm = await models.Notification.findOne({
    user: customer._id,
    relatedRequest: new mongoose.Types.ObjectId(mainRequestId),
    type: "REQUEST_CREATED",
  }).lean();
  assert.ok(customerConfirm, "Customer must receive request confirmation");
  assert.equal(customerConfirm!.isRead, false);

  // Create a second customer's request to verify recipient isolation later.
  const otherCreated = await api("POST", "/api/customer/collection-requests", otherCustomerToken, validRequestPayload("Other customer paper"));
  assert.equal(otherCreated.status, 201);
  otherCustomerRequestId = String(dataOf(otherCreated.body).id);
});

test("8.3 notification trigger: request approved and rejected with correct recipients and no duplicates", async () => {
  const approved = await api("POST", `/api/admin/collection-requests/${mainRequestId}/approve`, adminToken, { operatorId: String(operator._id) });
  assert.equal(approved.status, 200, approved.body.message);
  assert.equal(await notificationCount(customer._id, mainRequestId, "REQUEST_APPROVED"), 1);
  assert.equal(await notificationCount(operator._id, mainRequestId, "OPERATOR_ASSIGNED"), 1);

  // Repeating approval must not create duplicate notifications (rejected as transition or deduped).
  await api("POST", `/api/admin/collection-requests/${mainRequestId}/approve`, adminToken, { operatorId: String(operator._id) });
  assert.equal(await notificationCount(customer._id, mainRequestId, "REQUEST_APPROVED"), 1);

  const otherApprove = await api("POST", `/api/admin/collection-requests/${otherCustomerRequestId}/approve`, adminToken, { operatorId: String(operator._id) });
  assert.equal(otherApprove.status, 200);

  // Dedicated request for rejection.
  const rejectTarget = await api("POST", "/api/customer/collection-requests", customerToken, validRequestPayload("Contaminated waste for rejection"));
  assert.equal(rejectTarget.status, 201);
  const rejectId = String(dataOf(rejectTarget.body).id);
  assert.equal((await api("POST", `/api/admin/collection-requests/${rejectId}/reject`, adminToken, { reason: "no" })).status, 400);
  const reason = "Mixed hazardous items not accepted";
  const rejected = await api("POST", `/api/admin/collection-requests/${rejectId}/reject`, adminToken, { reason });
  assert.equal(rejected.status, 200, rejected.body.message);
  const rejectionNotification = await models.Notification.findOne({ user: customer._id, relatedRequest: new mongoose.Types.ObjectId(rejectId), type: "REQUEST_REJECTED" }).lean();
  assert.ok(rejectionNotification);
  assert.ok(rejectionNotification!.message.includes(reason));
  assert.equal(rejectionNotification!.isRead, false);
});

let sessionIdForMainRequest = "";

test("8.3 notification triggers: pickup scheduled, waste collected (proof optional), and payment completed (deduped)", async () => {
  const scheduled = await api("POST", `/api/operator/collection-requests/${mainRequestId}/schedule`, operatorToken, {
    confirmedPickupDate: new Date(Date.now() + 86_400_000).toISOString(),
    confirmedPickupTime: "11:30",
  });
  assert.equal(scheduled.status, 200, scheduled.body.message);
  assert.equal(await notificationCount(customer._id, mainRequestId, "PICKUP_SCHEDULED"), 1);

  // Move scheduled date into the past so collection window check permits recording.
  await models.CollectionRequest.updateOne({ _id: mainRequestId }, { $set: { confirmedPickupDate: new Date(Date.now() - 86_400_000) } });

  // Omit collectionProofImageUrl (optional proof image).
  const collected = await api("POST", `/api/operator/collection-requests/${mainRequestId}/collected-weights`, operatorToken, {
    items: [
      { wasteCategory: String(categoryA._id), actualCollectedWeight: 2 },
      { wasteCategory: String(categoryB._id), actualCollectedWeight: 3 },
    ],
    actualWasteRecordedAt: new Date().toISOString(),
  });
  assert.equal(collected.status, 200, collected.body.message);
  assert.equal(dataOf(collected.body).collectionStatus, "AWAITING_PAYMENT");
  assert.ok((await notificationCount(customer._id, mainRequestId, "WASTE_COLLECTED")) >= 1);

  const checkout = await api("POST", `/api/customer/collection-requests/${mainRequestId}/pay`, customerToken, {});
  assert.equal(checkout.status, 201, checkout.body.message);
  sessionIdForMainRequest = checkoutSessionIdByRequestId.get(mainRequestId) || "";
  assert.ok(sessionIdForMainRequest.startsWith("cs_test_"));

  const postCheckoutCompletedWebhook = async (eventId: string) => {
    const storedSession = checkoutSessionsById.get(sessionIdForMainRequest)!;
    const completedSession = { ...storedSession, status: "complete", payment_status: "paid" };
    checkoutSessionsById.set(sessionIdForMainRequest, completedSession as unknown as Stripe.Checkout.Session);
    const event = {
      id: eventId,
      object: "event",
      api_version: "2025-08-25.basil",
      created: Math.floor(Date.now() / 1000),
      type: "checkout.session.completed",
      data: { object: completedSession },
      livemode: false,
      pending_webhooks: 0,
      request: { id: null, idempotency_key: null },
    } as unknown as Stripe.Event;
    const payload = JSON.stringify(event);
    const signature = stripe.webhooks.generateTestHeaderString({ payload, secret: stripeWebhookSecret });
    return realFetch(`${baseUrl}/api/webhooks/stripe`, {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": signature },
      body: payload,
    });
  };

  const firstEventId = `evt_test_${randomUUID().replaceAll("-", "")}`;
  const firstWebhook = await postCheckoutCompletedWebhook(firstEventId);
  assert.equal(firstWebhook.status, 200);
  const replaySameEvent = await postCheckoutCompletedWebhook(firstEventId);
  assert.equal(replaySameEvent.status, 200);
  const freshEventSameSession = await postCheckoutCompletedWebhook(`evt_test_${randomUUID().replaceAll("-", "")}`);
  assert.equal(freshEventSameSession.status, 200);

  assert.equal(await notificationCount(customer._id, mainRequestId, "PAYMENT_COMPLETED"), 1, "Customer PAYMENT_COMPLETED must be deduplicated");
  assert.equal(await notificationCount(admin._id, mainRequestId, "PAYMENT_COMPLETED"), 1, "Admin PAYMENT_COMPLETED must be deduplicated");
  assert.equal((await api("POST", `/api/customer/collection-requests/${mainRequestId}/confirm-payment`, customerToken, { sessionId: sessionIdForMainRequest })).status, 200);
  assert.equal(await notificationCount(customer._id, mainRequestId, "PAYMENT_COMPLETED"), 1);
});

test("8.5 recycling weight constraints and 8.3 recycling completed notification", async () => {
  const mismatched = await api("POST", `/api/operator/collection-requests/${mainRequestId}/process-items`, operatorToken, {
    items: [
      { wasteCategory: String(categoryA._id), recyclableQuantity: 1.5, nonRecyclableQuantity: 1 },
      { wasteCategory: String(categoryB._id), recyclableQuantity: 3, nonRecyclableQuantity: 0 },
    ],
  });
  assert.ok(mismatched.status === 400 || mismatched.status === 409, `Mismatched weights must be rejected, got ${mismatched.status}`);
  assert.equal(await notificationCount(customer._id, mainRequestId, "RECYCLING_COMPLETED"), 0);

  const zeroSum = await api("POST", `/api/operator/collection-requests/${mainRequestId}/process-items`, operatorToken, {
    items: [
      { wasteCategory: String(categoryA._id), recyclableQuantity: 0, nonRecyclableQuantity: 0 },
    ],
  });
  assert.equal(zeroSum.status, 400);

  const processed = await api("POST", `/api/operator/collection-requests/${mainRequestId}/process-items`, operatorToken, {
    items: [
      { wasteCategory: String(categoryA._id), recyclableQuantity: 1.5, nonRecyclableQuantity: 0.5, recyclingCenterName: activeCenterName },
      { wasteCategory: String(categoryB._id), recyclableQuantity: 3, nonRecyclableQuantity: 0, recyclingCenterName: activeCenterName },
    ],
  });
  assert.equal(processed.status, 200, processed.body.message);
  assert.equal(await notificationCount(customer._id, mainRequestId, "RECYCLING_COMPLETED"), 1);
});

test("8.3 notification APIs: list/unread filter, ownership isolation, mark one, and mark all", async () => {
  const list = await api<{ notifications: Array<{ id: string; type: string; relatedRequest: string | null; isRead: boolean }>; unreadCount: number }>(
    "GET", "/api/notifications?limit=100", customerToken,
  );
  assert.equal(list.status, 200);
  const customerNotifications = dataOf(list.body).notifications;
  assert.ok(customerNotifications.length > 0);
  // None of otherCustomer's request notifications may leak into customer's list.
  const otherRequestNotif = await models.Notification.findOne({
    user: otherCustomer._id,
    relatedRequest: new mongoose.Types.ObjectId(otherCustomerRequestId),
  }).lean();
  assert.ok(otherRequestNotif);
  assert.ok(!customerNotifications.some((n) => String(n.id) === String(otherRequestNotif!._id)));

  // Unread filter and unread-count consistency.
  const unreadOnly = await api<{ notifications: Array<{ isRead: boolean }>; unreadCount: number }>("GET", "/api/notifications?unreadOnly=true&limit=100", customerToken);
  assert.equal(unreadOnly.status, 200);
  assert.ok(dataOf(unreadOnly.body).notifications.every((n) => n.isRead === false));
  const countRes = await api<{ unreadCount: number }>("GET", "/api/notifications/unread-count", customerToken);
  assert.equal(dataOf(countRes.body).unreadCount, dataOf(list.body).unreadCount);

  // Cross-user mark-read must return 404 and leave the notification unread.
  const targetId = String((await models.Notification.findOne({ user: customer._id, isRead: false }).lean())!._id);
  assert.equal((await api("PATCH", `/api/notifications/${targetId}/read`, otherCustomerToken)).status, 404);
  assert.equal((await models.Notification.findById(targetId).lean())!.isRead, false);

  // Owner mark-read succeeds and updates isRead/readAt.
  const markOne = await api<{ isRead: boolean; readAt: string | null }>("PATCH", `/api/notifications/${targetId}/read`, customerToken);
  assert.equal(markOne.status, 200);
  assert.equal(dataOf(markOne.body).isRead, true);
  assert.ok(dataOf(markOne.body).readAt);
  const afterOneCount = dataOf((await api<{ unreadCount: number }>("GET", "/api/notifications/unread-count", customerToken)).body).unreadCount;
  assert.equal(afterOneCount, dataOf(list.body).unreadCount - 1);

  // Mark-all by otherCustomer only marks their own notifications.
  assert.ok(afterOneCount > 0, "Customer should still have unread notifications before mark-all isolation check");
  const markAllOther = await api("PATCH", "/api/notifications/read-all", otherCustomerToken);
  assert.equal(markAllOther.status, 200);
  assert.equal(dataOf(markAllOther.body).updatedCount >= 1, true);
  assert.equal(
    await models.Notification.countDocuments({ user: otherCustomer._id, isRead: false }),
    0,
  );
  assert.equal(dataOf((await api<{ unreadCount: number }>("GET", "/api/notifications/unread-count", customerToken)).body).unreadCount, afterOneCount);

  // Mark-all by customer marks remaining own notifications.
  assert.equal((await api("PATCH", "/api/notifications/read-all", customerToken)).status, 200);
  assert.equal(dataOf((await api<{ unreadCount: number }>("GET", "/api/notifications/unread-count", customerToken)).body).unreadCount, 0);
});
