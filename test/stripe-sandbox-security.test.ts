import "dotenv/config";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { after, test } from "node:test";
import { exportJWK, SignJWT } from "jose";
import mongoose, { Types } from "mongoose";
import type Stripe from "stripe";

// Explicit test-only credentials — NEVER use live credentials or call Stripe.
process.env.STRIPE_SECRET_KEY = "sk_test_ecocycle_sandbox_only_key";
process.env.STRIPE_WEBHOOK_SECRET = "whsec_ecocycle_sandbox_test_secret_123";
process.env.STRIPE_CURRENCY = "USD";
process.env.CLIENT_URL = "https://ecocycle-client-jet.vercel.app";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const publicJwk = await exportJWK(publicKey);
const keyId = `sbx-test-${randomUUID()}`;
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
if (!jwksAddress || typeof jwksAddress === "string") throw new Error("No JWKS address");
process.env.BETTER_AUTH_URL = `http://127.0.0.1:${jwksAddress.port}`;
const authUrl = process.env.BETTER_AUTH_URL;

const { default: app } = await import("../src/app.js");
const models = await import("../src/models/index.js");
const { stripe, stripeWebhookSecret } = await import("../src/config/stripe.js");
const { toStripeMinorUnits } = await import("../src/modules/payments/payment.service.js");
const { resetRateLimitStore } = await import("../src/middlewares/rateLimit.middleware.js");

assert.equal(stripeWebhookSecret, "whsec_ecocycle_sandbox_test_secret_123");

const testDbName = `ecocycle_sbx_${randomUUID().replaceAll("-", "").slice(0, 8)}`;
await mongoose.connect(process.env.MONGODB_URI!, { dbName: testDbName });
const apiServer = app.listen(0, "127.0.0.1");
await once(apiServer, "listening");
const addr = apiServer.address();
if (!addr || typeof addr === "string") throw new Error("No API address");
const baseUrl = `http://127.0.0.1:${addr.port}`;

// In-memory stub for Stripe Checkout API (zero external Stripe calls).
const createdSessions: Stripe.Checkout.SessionCreateParams[] = [];
const sessionStore = new Map<string, Stripe.Checkout.Session>();
const originalCreate = stripe.checkout.sessions.create;
const originalRetrieve = stripe.checkout.sessions.retrieve;
const originalExpire = stripe.checkout.sessions.expire;

stripe.checkout.sessions.create = (async (params: Stripe.Checkout.SessionCreateParams) => {
  createdSessions.push(params);
  const sessionId = `cs_test_${randomUUID().replaceAll("-", "")}`;
  const session = {
    id: sessionId,
    object: "checkout.session",
    mode: "payment",
    livemode: false,
    client_reference_id: params.client_reference_id ?? null,
    metadata: params.metadata ?? {},
    currency: (params.line_items?.[0] as { price_data?: { currency?: string } })?.price_data?.currency?.toLowerCase() ?? "usd",
    amount_total: (params.line_items?.[0] as { price_data?: { unit_amount?: number } })?.price_data?.unit_amount ?? 0,
    payment_intent: `pi_test_${randomUUID().replaceAll("-", "")}`,
    status: "open",
    payment_status: "unpaid",
    url: `https://checkout.stripe.com/c/pay/${sessionId}`,
  } as unknown as Stripe.Checkout.Session;
  sessionStore.set(sessionId, session);
  return session;
}) as typeof stripe.checkout.sessions.create;

stripe.checkout.sessions.retrieve = (async (sessionId: string) => {
  const s = sessionStore.get(sessionId);
  if (!s) throw new Error("No such checkout session");
  return s;
}) as typeof stripe.checkout.sessions.retrieve;

stripe.checkout.sessions.expire = (async (sessionId: string) => {
  const s = sessionStore.get(sessionId);
  if (s) s.status = "expired";
  return s as Stripe.Checkout.Session;
}) as typeof stripe.checkout.sessions.expire;

after(async () => {
  stripe.checkout.sessions.create = originalCreate;
  stripe.checkout.sessions.retrieve = originalRetrieve;
  stripe.checkout.sessions.expire = originalExpire;
  await new Promise<void>((resolve, reject) => apiServer.close((e) => (e ? reject(e) : resolve())));
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise<void>((resolve, reject) => jwksServer.close((e) => (e ? reject(e) : resolve())));
});

const suffix = randomUUID().replaceAll("-", "").slice(0, 8);
const customer = await models.User.create({ name: "SBX Customer", email: `sbx-c-${suffix}@example.com`, emailVerified: true, role: "CUSTOMER" });
const otherCustomer = await models.User.create({ name: "SBX Other", email: `sbx-o-${suffix}@example.com`, emailVerified: true, role: "CUSTOMER" });
const admin = await models.User.create({ name: "SBX Admin", email: `sbx-a-${suffix}@example.com`, emailVerified: true, role: "ADMIN" });
const operator = await models.User.create({ name: "SBX Op", email: `sbx-p-${suffix}@example.com`, emailVerified: true, role: "OPERATOR" });
const category = await models.WasteCategory.create({ name: `Paper SBX ${suffix}`, slug: `paper-sbx-${suffix}`, description: "Paper", acceptedWaste: ["paper"], imageUrl: "https://example.com/p.jpg", pricePerUnit: 10, isActive: true });

const signToken = (id: Types.ObjectId, email: string, role: string) =>
  new SignJWT({ email, role })
    .setProtectedHeader({ alg: "EdDSA", kid: keyId })
    .setSubject(String(id))
    .setIssuer(authUrl)
    .setAudience(authUrl)
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(privateKey);
const customerToken = await signToken(customer._id, customer.email, "CUSTOMER");
const otherToken = await signToken(otherCustomer._id, otherCustomer.email, "CUSTOMER");
const adminToken = await signToken(admin._id, admin.email, "ADMIN");
const operatorToken = await signToken(operator._id, operator.email, "OPERATOR");

const api = async (method: string, path: string, token?: string, body?: unknown) => {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as { success: boolean; message: string; data?: Record<string, any> } };
};

const makeRequest = async (overrides: Record<string, unknown> = {}): Promise<Types.ObjectId> => {
  const id = new Types.ObjectId();
  await models.CollectionRequest.collection.insertOne({
    _id: id,
    customer: customer._id,
    assignedOperator: operator._id,
    wasteCategory: category._id,
    items: [{ wasteCategory: category._id, categoryName: category.name, quantity: 4, unit: "kg", actualCollectedWeight: 4, estimatedPricePerUnit: 10, processingStatus: "NOT_PROCESSED" }],
    quantity: 4,
    unit: "kg",
    wasteDetails: "Sandbox security test fixture",
    pickupAddress: "1 Test Street",
    collectionStatus: "AWAITING_PAYMENT",
    paymentStatus: "UNPAID",
    estimatedAmount: 40,
    finalAmount: 40,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  });
  return id;
};

const buildCompletedEvent = (session: Stripe.Checkout.Session, id = `evt_${randomUUID()}`): string =>
  JSON.stringify({
    id,
    object: "event",
    api_version: "2025-08-25.basil",
    created: Math.floor(Date.now() / 1000),
    type: "checkout.session.completed",
    livemode: false,
    pending_webhooks: 0,
    request: { id: null, idempotency_key: null },
    data: { object: { ...session, status: "complete", payment_status: "paid" } },
  });

const postSignedWebhook = (payload: string, secret = stripeWebhookSecret, overrideSig?: string) => {
  const sig = overrideSig ?? stripe.webhooks.generateTestHeaderString({ payload, secret });
  return fetch(`${baseUrl}/api/webhooks/stripe`, {
    method: "POST",
    headers: { "content-type": "application/json", "stripe-signature": sig },
    body: payload,
  });
};

test("config enforces Stripe TEST MODE: sk_live_ and restricted live keys fail closed at startup", () => {
  const runConfig = (env: Record<string, string | undefined>) => {
    try {
      execFileSync(process.execPath, ["--import", "tsx", "-e", "import('./src/config/stripe.ts').then(()=>process.stdout.write('LOADED_OK'))"], {
        cwd: process.cwd(),
        env: { ...process.env, ...env },
        stdio: ["ignore", "pipe", "pipe"],
        encoding: "utf8",
      });
      return { ok: true, out: "" };
    } catch (error) {
      const e = error as { stderr?: string };
      return { ok: false, out: String(e.stderr ?? "") };
    }
  };

  const live = runConfig({ STRIPE_SECRET_KEY: "sk_live_FAKE_NOT_REAL_1234567890" });
  assert.equal(live.ok, false, "sk_live_ key must be rejected");
  assert.match(live.out, /TEST MODE secret key/);
  assert.ok(!live.out.includes("sk_live_FAKE_NOT_REAL"), "key value must not be printed in error");

  const rkLive = runConfig({ STRIPE_SECRET_KEY: "rk_live_FAKE_NOT_REAL_1234567890" });
  assert.equal(rkLive.ok, false, "rk_live_ restricted key must be rejected");

  const missingWhsec = runConfig({ STRIPE_SECRET_KEY: "sk_test_FAKE_123", STRIPE_WEBHOOK_SECRET: undefined });
  assert.equal(missingWhsec.ok, false);

  const testMode = runConfig({ STRIPE_SECRET_KEY: "sk_test_FAKE_123", STRIPE_WEBHOOK_SECRET: "whsec_fake_test" });
  assert.equal(testMode.ok, true);
});

test("webhook endpoint rejects missing, invalid, wrong-secret, and tampered-body signatures", async () => {
  const reqId = await makeRequest();
  const createRes = await api("POST", `/api/customer/collection-requests/${reqId}/pay`, customerToken);
  assert.equal(createRes.status, 201);
  const sessionId = String(createdSessions.at(-1)!.client_reference_id ? [...sessionStore.values()].pop()!.id : "");
  const session = sessionStore.get(sessionId)!;
  const payload = buildCompletedEvent(session);

  // Missing header
  const noHeader = await fetch(`${baseUrl}/api/webhooks/stripe`, { method: "POST", headers: { "content-type": "application/json" }, body: payload });
  assert.equal(noHeader.status, 400);

  // Wrong secret
  assert.equal((await postSignedWebhook(payload, "whsec_attacker_wrong_secret")).status, 400);
  // Garbage signature
  assert.equal((await postSignedWebhook(payload, stripeWebhookSecret, "t=123,v1=deadbeef")).status, 400);

  // Signature computed over a different payload -> tampered body rejected.
  const sigForOther = stripe.webhooks.generateTestHeaderString({ payload: payload + " ", secret: stripeWebhookSecret });
  assert.equal((await postSignedWebhook(payload, stripeWebhookSecret, sigForOther)).status, 400);

  // Verify payment was NOT marked SUCCEEDED by any forged call.
  const payment = await models.Payment.findOne({ collectionRequest: reqId }).lean();
  assert.equal(payment!.paymentStatus, "PENDING");
});

test("payment starts only after collection (AWAITING_PAYMENT), with ownership and strict body validation", async () => {
  resetRateLimitStore();
  const requestedId = await makeRequest({ collectionStatus: "REQUESTED" });
  assert.equal((await api("POST", `/api/customer/collection-requests/${requestedId}/pay`, customerToken)).status, 409);

  const awaitingId = await makeRequest();
  // Another customer cannot start checkout for this request (404 hides existence).
  assert.equal((await api("POST", `/api/customer/collection-requests/${awaitingId}/pay`, otherToken)).status, 404);
  // Admin/operator roles cannot use customer checkout endpoint.
  assert.equal((await api("POST", `/api/customer/collection-requests/${awaitingId}/pay`, adminToken)).status, 403);
  assert.equal((await api("POST", `/api/customer/collection-requests/${awaitingId}/pay`, operatorToken)).status, 403);
  // Unauthenticated rejected.
  assert.equal((await api("POST", `/api/customer/collection-requests/${awaitingId}/pay`)).status, 401);

  // Client-supplied amount / currency / metadata keys are rejected by strict schema.
  const beforeCount = await models.Payment.countDocuments({ collectionRequest: awaitingId });
  const inject = await api("POST", `/api/customer/collection-requests/${awaitingId}/pay`, customerToken, { amount: 1, finalAmount: 0.01 });
  assert.equal(inject.status, 400);
  assert.equal(await models.Payment.countDocuments({ collectionRequest: awaitingId }), beforeCount);

  // Non-admin cannot use admin final-amount or admin payment list endpoints.
  assert.equal((await api("PATCH", `/api/admin/collection-requests/${awaitingId}/final-amount`, customerToken, {})).status, 403);
  assert.equal((await api("GET", "/api/admin/payments", customerToken)).status, 403);
});

test("admin final-amount cannot override server-calculated fee; client manipulation is ignored", async () => {
  const reqId = await makeRequest();
  // Snapshot price 10 * actual 4 kg = 40 USD, not client 0.01.
  const res = await api("PATCH", `/api/admin/collection-requests/${reqId}/final-amount`, adminToken, { finalAmount: 0.01 });
  assert.equal(res.status, 200);
  assert.equal(res.body.data!.finalAmount, 40);
  // Strict Zod rejects negative/zero client amounts outright.
  const neg = await api("PATCH", `/api/admin/collection-requests/${reqId}/final-amount`, adminToken, { finalAmount: -5 });
  assert.equal(neg.status, 400);
});

test("checkout session uses server finalAmount (minor units), metadata ownership, and deduplicated webhooks never regress status", async () => {
  const reqId = await makeRequest({ finalAmount: 42.5 });
  const res = await api("POST", `/api/customer/collection-requests/${reqId}/pay`, customerToken);
  assert.equal(res.status, 201);
  const params = createdSessions.at(-1)!;
  assert.equal(params.mode, "payment");
  const unitAmount = (params.line_items![0] as { price_data: { unit_amount: number; currency: string } }).price_data.unit_amount;
  assert.equal(unitAmount, toStripeMinorUnits(42.5, "USD")); // 4250 cents
  assert.equal(params.client_reference_id, String(reqId));
  assert.equal(params.metadata!.customerId, String(customer._id));
  assert.equal(params.metadata!.collectionRequestId, String(reqId));
  assert.ok(params.metadata!.paymentId);
  assert.match(String(params.success_url), /^https:\/\/ecocycle-client-jet\.vercel\.app\/payment\/success/);
  assert.match(String(params.cancel_url), /^https:\/\/ecocycle-client-jet\.vercel\.app\/payment\/cancel/);

  const sessionId = [...sessionStore.entries()].at(-1)![0];
  const session = sessionStore.get(sessionId)!;

  // Session metadata/amount mismatch is rejected even with a valid signature.
  const forgedSession = { ...session, amount_total: 1, status: "complete", payment_status: "paid" } as Stripe.Checkout.Session;
  const forgedRes = await postSignedWebhook(buildCompletedEvent(forgedSession));
  assert.equal(forgedRes.status, 400);

  // Legitimate webhook marks SUCCEEDED and request PAID.
  const validEvent = buildCompletedEvent(session);
  const okRes = await postSignedWebhook(validEvent);
  assert.equal(okRes.status, 200);
  const okJson = await okRes.json();
  assert.equal(okJson.handled, true);
  assert.equal(okJson.duplicate, false);

  const paidDoc = await models.Payment.findOne({ collectionRequest: reqId }).lean();
  assert.equal(paidDoc!.paymentStatus, "SUCCEEDED");
  const paidReq = await models.CollectionRequest.findById(reqId).lean();
  assert.equal((paidReq as { paymentStatus: string }).paymentStatus, "PAID");
  assert.equal((paidReq as { collectionStatus: string }).collectionStatus, "PAID");

  // Duplicate event id (replay) is acknowledged without reprocessing.
  const replayRes = await postSignedWebhook(validEvent);
  assert.equal(replayRes.status, 200);
  assert.equal((await replayRes.json()).duplicate, true);

  // Late duplicate/new webhook after request reaches COMPLETED must NOT regress COMPLETED -> PAID.
  await models.CollectionRequest.updateOne({ _id: reqId }, { $set: { collectionStatus: "COMPLETED" } });
  await models.Payment.updateOne({ collectionRequest: reqId }, { $set: { paymentStatus: "PENDING" } });
  const lateRes = await postSignedWebhook(buildCompletedEvent(session));
  assert.equal(lateRes.status, 200);
  const afterLate = await models.CollectionRequest.findById(reqId).lean();
  assert.equal((afterLate as { collectionStatus: string }).collectionStatus, "COMPLETED");
});

test("confirm-payment requires ownership and verifies session details against Stripe (never trusts browser redirect alone)", async () => {
  const reqId = await makeRequest({ finalAmount: 25 });
  const res = await api("POST", `/api/customer/collection-requests/${reqId}/pay`, customerToken);
  assert.equal(res.status, 201);
  const session = [...sessionStore.values()].at(-1)!;

  // Another customer with the exact sessionId cannot confirm someone else's payment.
  const byOther = await api("POST", `/api/customer/collection-requests/${reqId}/confirm-payment`, otherToken, { sessionId: session.id });
  assert.equal(byOther.status, 404);

  // Confirming a still-open/unpaid session does NOT mark it PAID.
  const unpaidConfirm = await api("POST", `/api/customer/collection-requests/${reqId}/confirm-payment`, customerToken, { sessionId: session.id });
  assert.equal(unpaidConfirm.status, 200);
  assert.equal(unpaidConfirm.body.data!.confirmed, false);

  // Tampered Stripe session amount on server-side retrieve is rejected and local state stays unpaid.
  const originalAmount = session.amount_total;
  session.amount_total = 1;
  const tamperedConfirm = await api("POST", `/api/customer/collection-requests/${reqId}/confirm-payment`, customerToken, { sessionId: session.id });
  assert.equal(tamperedConfirm.status, 400);
  session.amount_total = originalAmount;
  const payment = await models.Payment.findOne({ collectionRequest: reqId }).lean();
  assert.notEqual(payment!.paymentStatus, "SUCCEEDED");
});
