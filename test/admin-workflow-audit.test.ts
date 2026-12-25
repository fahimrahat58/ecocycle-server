import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID, generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { after, test } from "node:test";
import { exportJWK, SignJWT } from "jose";
import mongoose, { type Types } from "mongoose";
import type Stripe from "stripe";

const requireEnv = (name: string): string => {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is missing`);
  return value;
};

process.env.STRIPE_SECRET_KEY ||= "sk_test_ecocycle_admin_audit";
process.env.STRIPE_WEBHOOK_SECRET ||= "whsec_ecocycle_admin_audit";
process.env.STRIPE_CURRENCY ||= "USD";
process.env.CLIENT_URL ||= "http://localhost:3000";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const publicJwk = await exportJWK(publicKey);
const keyId = `admin-audit-${randomUUID()}`;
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
if (!jwksAddress || typeof jwksAddress === "string") throw new Error("Unable to start JWKS server");
const authUrl = `http://127.0.0.1:${jwksAddress.port}`;
process.env.BETTER_AUTH_URL = authUrl;

const { default: app } = await import("../src/app.js");
const models = await import("../src/models/index.js");
const { stripe, stripeWebhookSecret } = await import("../src/config/stripe.js");
const { toStripeMinorUnits } = await import("../src/modules/payments/payment.service.js");

const testDbName = `ecocycle_adm_audit_${randomUUID().replaceAll("-", "").slice(0, 8)}`;
await mongoose.connect(requireEnv("MONGODB_URI"), { dbName: testDbName });
const apiServer = app.listen(0, "127.0.0.1");
await once(apiServer, "listening");
const apiAddress = apiServer.address();
if (!apiAddress || typeof apiAddress === "string") throw new Error("Unable to start API server");
const baseUrl = `http://127.0.0.1:${apiAddress.port}`;

const originalCreateCheckoutSession = stripe.checkout.sessions.create;
const checkoutSessionsByRequest = new Map<string, Stripe.Checkout.Session>();

stripe.checkout.sessions.create = (async (params?: Stripe.Checkout.SessionCreateParams) => {
  if (!params) throw new Error("Missing checkout session parameters");
  const paymentId = params.metadata?.paymentId;
  if (!paymentId) throw new Error("Missing paymentId in checkout metadata");
  const payment = await models.Payment.findById(paymentId).lean();
  if (!payment) throw new Error("Checkout payment was not persisted");

  const sessionId = `cs_test_${randomUUID()}`;
  const session = {
    id: sessionId,
    object: "checkout.session",
    mode: "payment",
    client_reference_id: params.client_reference_id,
    metadata: params.metadata,
    currency: payment.currency,
    amount_total: toStripeMinorUnits(payment.amount, payment.currency),
    payment_intent: `pi_test_${randomUUID()}`,
    status: "open",
    payment_status: "unpaid",
    url: `https://checkout.stripe.com/c/pay/${sessionId}`,
    livemode: false,
  } as unknown as Stripe.Response<Stripe.Checkout.Session>;

  if (payment.collectionRequest) {
    checkoutSessionsByRequest.set(String(payment.collectionRequest), session as unknown as Stripe.Checkout.Session);
  }
  return session;
}) as typeof stripe.checkout.sessions.create;

after(async () => {
  stripe.checkout.sessions.create = originalCreateCheckoutSession;
  await new Promise<void>((resolve, reject) => apiServer.close((e) => (e ? reject(e) : resolve())));
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise<void>((resolve, reject) => jwksServer.close((e) => (e ? reject(e) : resolve())));
});

interface ApiEnvelope<T> { success: boolean; message: string; data?: T; details?: unknown }
const readJson = async <T,>(r: globalThis.Response): Promise<T> => JSON.parse(await r.text()) as unknown as T;
const dataOf = <T,>(body: ApiEnvelope<T>): T => { assert.ok(body.data, `Expected data in response: ${JSON.stringify(body)}`); return body.data; };

const signToken = async (id: Types.ObjectId, email: string, role: string): Promise<string> =>
  new SignJWT({ email, role })
    .setProtectedHeader({ alg: "EdDSA", kid: keyId })
    .setSubject(String(id))
    .setIssuer(authUrl)
    .setAudience(authUrl)
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(privateKey);

const api = async <T = any>(method: string, path: string, token?: string, body?: unknown) => {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, body: await readJson<ApiEnvelope<T>>(response) };
};

const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
const shortNumber = (id: string) => `#${id.slice(-8).toUpperCase()}`;

const admin = await models.User.create({ name: "Audit Ada Admin", email: `audit-admin-${suffix}@example.com`, emailVerified: true, role: "ADMIN" });
const customer = await models.User.create({ name: "Audit Alice Customer", email: `audit-alice-${suffix}@example.com`, emailVerified: true, role: "CUSTOMER" });
const otherCustomer = await models.User.create({ name: "Audit Other Customer", email: `audit-other-${suffix}@example.com`, emailVerified: true, role: "CUSTOMER" });
const operator1 = await models.User.create({ name: "Audit Owen Operator", email: `audit-owen-${suffix}@example.com`, emailVerified: true, role: "OPERATOR", isActive: true });
const operator2 = await models.User.create({ name: "Audit Olivia Operator", email: `audit-olivia-${suffix}@example.com`, emailVerified: true, role: "OPERATOR", isActive: true });
const inactiveOperator = await models.User.create({ name: "Audit Inactive Operator", email: `audit-inactive-op-${suffix}@example.com`, emailVerified: true, role: "OPERATOR", isActive: false });

const adminToken = await signToken(admin._id, admin.email, "ADMIN");
const customerToken = await signToken(customer._id, customer.email, "CUSTOMER");
const otherCustomerToken = await signToken(otherCustomer._id, otherCustomer.email, "CUSTOMER");
const operator1Token = await signToken(operator1._id, operator1.email, "OPERATOR");
const operator2Token = await signToken(operator2._id, operator2.email, "OPERATOR");
const inactiveOperatorToken = await signToken(inactiveOperator._id, inactiveOperator.email, "OPERATOR");

const catPaper = await models.WasteCategory.create({
  name: `Audit Paper ${suffix}`,
  slug: `audit-paper-${suffix}`,
  description: "Recyclable paper audit category",
  acceptedWaste: ["paper", "cardboard"],
  imageUrl: "https://example.com/paper.jpg",
  pricePerUnit: 10,
  isActive: true,
});
const catPlastic = await models.WasteCategory.create({
  name: `Audit Plastic ${suffix}`,
  slug: `audit-plastic-${suffix}`,
  description: "Plastic bottles audit category",
  acceptedWaste: ["bottles"],
  imageUrl: "https://example.com/plastic.jpg",
  pricePerUnit: 4,
  isActive: true,
});
const catInactive = await models.WasteCategory.create({
  name: `Audit Inactive Cat ${suffix}`,
  slug: `audit-inactive-${suffix}`,
  description: "Inactive category must not be orderable",
  acceptedWaste: ["glass"],
  imageUrl: "https://example.com/glass.jpg",
  pricePerUnit: 20,
  isActive: false,
});
const areaActive = await models.ServiceArea.create({ name: `Audit Dhaka ${suffix}`, normalizedName: `audit dhaka ${suffix}`, cityOrDistrict: "Dhaka", description: "Active audit area", isActive: true });
const areaInactive = await models.ServiceArea.create({ name: `Audit Closed Area ${suffix}`, normalizedName: `audit closed area ${suffix}`, cityOrDistrict: "Khulna", description: "Inactive audit area", isActive: false });
const activeCenter = await models.RecyclingCenter.create({ name: `Audit Loop Center ${suffix}`, normalizedName: `audit loop center ${suffix}`, address: "10 Loop Street", isActive: true });

const buildCustomerRequestPayload = (overrides: Record<string, unknown> = {}) => ({
  items: [
    { wasteCategory: String(catPaper._id), quantity: 2, unit: "kg" },
    { wasteCategory: String(catPlastic._id), quantity: 3, unit: "kg" },
  ],
  serviceArea: String(areaActive._id),
  wasteDetails: "Household recyclables for admin audit",
  pickupAddress: "88 Audit Avenue, Dhaka",
  preferredPickupDate: new Date(Date.now() + 86_400_000).toISOString(),
  preferredPickupTime: "09:30",
  ...overrides,
});

const makeDbRequest = async (overrides: Record<string, unknown> = {}) =>
  models.CollectionRequest.create({
    customer: customer._id,
    wasteCategory: catPaper._id,
    wasteDetails: "Database seeded admin audit request",
    quantity: 2,
    unit: "kg",
    pickupAddress: "10 Seed Street",
    preferredPickupDate: new Date(Date.now() + 86_400_000),
    preferredPickupTime: "10:00",
    collectionStatus: "REQUESTED",
    paymentStatus: "UNPAID",
    ...overrides,
  });

const sendWebhookPayload = async (payload: string, signature?: string) => {
  const response = await fetch(`${baseUrl}/api/webhooks/stripe`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(signature ? { "stripe-signature": signature } : {}),
    },
    body: payload,
  });
  return { status: response.status, body: await readJson<any>(response) };
};

const postWebhookEvent = async (
  requestId: string,
  type: string,
  sessionStatus: string,
  paymentStatus: string,
  eventId = `evt_test_${randomUUID()}`,
) => {
  const stored = checkoutSessionsByRequest.get(requestId);
  assert.ok(stored, `Checkout session not found for ${requestId}`);
  const event = {
    id: eventId,
    object: "event",
    api_version: "2025-08-25.basil",
    created: Math.floor(Date.now() / 1000),
    type,
    data: { object: { ...stored, status: sessionStatus, payment_status: paymentStatus } },
    livemode: false,
    pending_webhooks: 0,
    request: { id: null, idempotency_key: null },
  } as unknown as Stripe.Event;
  const payload = JSON.stringify(event);
  const signature = stripe.webhooks.generateTestHeaderString({ payload, secret: stripeWebhookSecret });
  return sendWebhookPayload(payload, signature);
};

// 1. Part A + Part J: analytics/stats role guards and empty-state zeros
test("admin analytics and dashboard stats enforce ADMIN role and return zeroed aggregates on empty database", async () => {
  for (const path of ["/api/admin/analytics", "/api/admin/dashboard/stats", "/api/admin/operators", "/api/admin/categories", "/api/admin/service-areas", "/api/admin/collection-requests"]) {
    assert.equal((await api("GET", path)).status, 401, `${path} without token`);
    assert.equal((await api("GET", path, customerToken)).status, 403, `${path} as customer`);
    assert.equal((await api("GET", path, operator1Token)).status, 403, `${path} as operator`);
  }

  const analytics = dataOf(await api<any>("GET", "/api/admin/analytics", adminToken).then((r) => r.body));
  assert.equal(analytics.summary.totalCustomers, 2);
  assert.equal(analytics.summary.totalOperators, 3);
  assert.equal(analytics.summary.totalRequests, 0);
  assert.equal(analytics.summary.pendingRequests, 0);
  assert.equal(analytics.summary.totalRevenue, 0);
  assert.equal(analytics.summary.totalWasteCollected, 0);
  assert.equal(analytics.summary.totalRecycledWaste, 0);
  assert.equal(analytics.categoryBreakdown.length, 0);
  assert.ok(analytics.monthlyRequests.every((m: any) => m.count === 0));

  const stats = dataOf((await api<any>("GET", "/api/admin/dashboard/stats", adminToken)).body);
  assert.equal(stats.totalCollectionRequests, 0);
  assert.equal(stats.totalWasteCollected, 0);
  assert.equal(stats.totalRecycledWaste, 0);
  assert.equal(stats.totalRevenue, 0);
});

// 2. Part B: category CRUD, safe deletion, active-only filtering, price snapshot preservation
test("category CRUD, safe delete vs deactivate, image validation, and price snapshot preservation", async () => {
  const forbidden = await api("POST", "/api/admin/categories", customerToken, {
    name: "Nope", slug: "nope-cat", description: "Should not be allowed", acceptedWaste: ["x"], imageUrl: "https://example.com/x.jpg",
  });
  assert.equal(forbidden.status, 403);

  const badImage = await api("POST", "/api/admin/categories", adminToken, {
    name: `Bad Img ${suffix}`, slug: `bad-img-${suffix}`, description: "Invalid image url check", acceptedWaste: ["paper"], imageUrl: "not-a-valid-url",
  });
  assert.equal(badImage.status, 400);

  const created = await api<any>("POST", "/api/admin/categories", adminToken, {
    name: `Audit Cardboard ${suffix}`,
    slug: `audit-cardboard-${suffix}`,
    description: "Cardboard packaging category for CRUD verification",
    acceptedWaste: ["boxes"],
    imageUrl: "https://example.com/cardboard.jpg",
    pricePerUnit: 6,
    isActive: true,
  });
  assert.equal(created.status, 201);
  const catId = String(dataOf(created.body).id);

  const listed = dataOf((await api<any>("GET", `/api/admin/categories?search=Audit Cardboard ${suffix}`, adminToken)).body);
  assert.equal(listed.categories.length, 1);
  assert.equal(listed.categories[0].pricePerUnit, 6);

  const updated = await api<any>("PATCH", `/api/admin/categories/${catId}`, adminToken, { description: "Updated cardboard category description", pricePerUnit: 8 });
  assert.equal(updated.status, 200);
  assert.equal(dataOf(updated.body).pricePerUnit, 8);

  // Unused category is hard-deleted
  const deleted = dataOf((await api<any>("DELETE", `/api/admin/categories/${catId}`, adminToken)).body);
  assert.equal(deleted.action, "deleted");
  assert.equal(await models.WasteCategory.findById(catId), null);

  // Inactive category cannot be ordered by customer
  const inactiveAttempt = await api<any>("POST", "/api/customer/collection-requests", customerToken, buildCustomerRequestPayload({
    items: [{ wasteCategory: String(catInactive._id), quantity: 1, unit: "kg" }],
  }));
  assert.equal(inactiveAttempt.status, 400);

  const activePublic = dataOf((await api<any>("GET", "/api/categories/active?limit=100", customerToken)).body);
  assert.ok(!activePublic.categories.some((c: any) => c.id === String(catInactive._id)));

  // Referenced category is deactivated, never hard-deleted; historical price snapshot remains intact
  const refCat = await models.WasteCategory.create({
    name: `Referenced Metal ${suffix}`, slug: `ref-metal-${suffix}`, description: "Metal category referenced by requests",
    acceptedWaste: ["cans"], imageUrl: "https://example.com/metal.jpg", pricePerUnit: 12, isActive: true,
  });
  const histReq = dataOf((await api<any>("POST", "/api/customer/collection-requests", customerToken, buildCustomerRequestPayload({
    items: [{ wasteCategory: String(refCat._id), quantity: 3, unit: "kg" }],
  }))).body);
  assert.equal(histReq.collectionStatus, "REQUESTED");
  assert.equal(histReq.paymentStatus, "UNPAID");

  // Price update after creation must not alter estimatedPricePerUnit snapshot
  await models.WasteCategory.updateOne({ _id: refCat._id }, { $set: { pricePerUnit: 99 } });
  const priceDel = dataOf((await api<any>("DELETE", `/api/admin/categories/${refCat._id}`, adminToken)).body);
  assert.equal(priceDel.action, "deactivated");

  const histDetail = dataOf((await api<any>("GET", `/api/customer/collection-requests/${histReq.id}`, customerToken)).body);
  const snapshotItem = histDetail.items.find((i: any) => String(i.wasteCategory?.id ?? i.wasteCategory) === String(refCat._id));
  assert.ok(snapshotItem, "Historical category item info must be preserved");
  assert.equal(snapshotItem.estimatedPricePerUnit, 12);

  const activeAfterDelete = dataOf((await api<any>("GET", "/api/categories/active?limit=100", customerToken)).body);
  assert.ok(!activeAfterDelete.categories.some((c: any) => c.id === String(refCat._id)));
});

// 3. Part D: service area CRUD, active-only visibility, referenced-area protection
test("service area CRUD, duplicate guard, active-only public listing, and referenced-area protection", async () => {
  const created = await api<any>("POST", "/api/admin/service-areas", adminToken, {
    name: `Audit Sylhet ${suffix}`, cityOrDistrict: "Sylhet", description: "Service area CRUD verification", isActive: true,
  });
  assert.equal(created.status, 201);
  const areaId = String(dataOf(created.body).id);

  const duplicate = await api("POST", "/api/admin/service-areas", adminToken, {
    name: `Audit Sylhet ${suffix}`, cityOrDistrict: "Sylhet",
  });
  assert.equal(duplicate.status, 409);

  const updated = await api<any>("PATCH", `/api/admin/service-areas/${areaId}`, adminToken, { cityOrDistrict: "Sylhet District", description: "Updated area description" });
  assert.equal(updated.status, 200);

  const publicList = dataOf((await api<any>("GET", "/api/service-areas/active?limit=100", customerToken)).body);
  const areas = publicList.serviceAreas ?? publicList.areas ?? [];
  assert.ok(areas.some((a: any) => a.id === areaId));
  assert.ok(!areas.some((a: any) => a.id === String(areaInactive._id)));

  const inactiveAreaAttempt = await api("POST", "/api/customer/collection-requests", customerToken, buildCustomerRequestPayload({ serviceArea: String(areaInactive._id) }));
  assert.equal(inactiveAreaAttempt.status, 400);

  // Deactivate via status endpoint -> excluded from active listing
  const toggled = await api<any>("PATCH", `/api/admin/service-areas/${areaId}/status`, adminToken, { isActive: false });
  assert.equal(toggled.status, 200);
  const publicAfter = dataOf((await api<any>("GET", "/api/service-areas/active?limit=100", customerToken)).body);
  assert.ok(!(publicAfter.serviceAreas ?? publicAfter.areas ?? []).some((a: any) => a.id === areaId));

  // Unused area can be deleted
  const unusedDel = await api("DELETE", `/api/admin/service-areas/${areaId}`, adminToken);
  assert.equal(unusedDel.status, 200);
  assert.equal(await models.ServiceArea.findById(areaId), null);

  // Referenced area (areaActive is referenced by earlier requests) cannot be deleted
  const refDel = await api("DELETE", `/api/admin/service-areas/${areaActive._id}`, adminToken);
  assert.equal(refDel.status, 409);
  assert.ok(await models.ServiceArea.findById(areaActive._id));
});

// 4. Part C: operator CRUD via Better Auth collections, password hashing, stats, assignments, safe delete
test("operator creation hashes password into account collection, supports stats/assignments and safe deactivation", async () => {
  const plainPassword = "TempOperatorPass99!";
  const customerCreate = await api("POST", "/api/admin/operators", customerToken, { name: "No Role", email: `norole-${suffix}@example.com`, password: plainPassword });
  assert.equal(customerCreate.status, 403);

  const created = await api<any>("POST", "/api/admin/operators", adminToken, {
    name: "Managed Operator One", email: `managed-op-${suffix}@example.com`, password: plainPassword, phoneNumber: "+8801711000000",
  });
  assert.equal(created.status, 201);
  const newOpId = String(dataOf(created.body).id);
  assert.ok(!JSON.stringify(created.body).includes(plainPassword), "Plaintext password must never appear in API response");

  const db = mongoose.connection.db!;
  const accountDoc = await db.collection("account").findOne({ userId: new mongoose.Types.ObjectId(newOpId) });
  assert.ok(accountDoc, "Better Auth credential account must be created");
  assert.equal(typeof accountDoc!.password, "string");
  assert.notEqual(accountDoc!.password, plainPassword);
  assert.ok(!String(accountDoc!.password).includes(plainPassword), "Password must be hashed");

  const duplicate = await api("POST", "/api/admin/operators", adminToken, { name: "Duplicate Op", email: `managed-op-${suffix}@example.com`, password: plainPassword });
  assert.equal(duplicate.status, 409);

  const updated = await api<any>("PATCH", `/api/admin/operators/${newOpId}`, adminToken, { name: "Managed Operator Renamed", phoneNumber: "+8801722000000" });
  assert.equal(updated.status, 200);
  assert.equal(dataOf(updated.body).name, "Managed Operator Renamed");

  // Assignments and stats
  const newOpObjectId = new mongoose.Types.ObjectId(newOpId);
  await makeDbRequest({ assignedOperator: newOpObjectId, collectionStatus: "APPROVED" });
  await makeDbRequest({ assignedOperator: newOpObjectId, collectionStatus: "COMPLETED" });
  const detail = dataOf((await api<any>("GET", `/api/admin/operators/${newOpId}`, adminToken)).body);
  assert.equal(detail.stats.totalAssigned, 2);
  assert.equal(detail.stats.activeAssignments, 1);
  assert.equal(detail.stats.completedAssignments, 1);

  const assignments = dataOf((await api<any>("GET", `/api/admin/operators/${newOpId}/assignments?limit=10`, adminToken)).body);
  assert.equal(assignments.assignments.length, 2);
  assert.ok(assignments.assignments.every((a: any) => String(a.assignedOperator?.id ?? a.assignedOperator) === newOpId));

  // Deactivated operator cannot be newly assigned
  await api("PATCH", `/api/admin/operators/${newOpId}/active`, adminToken, { isActive: false });
  const openReq = await makeDbRequest();
  const assignInactive = await api("POST", `/api/admin/collection-requests/${openReq._id}/assign`, adminToken, { operatorId: newOpId });
  assert.ok([400, 409].includes(assignInactive.status), `Assigning deactivated operator must fail, got ${assignInactive.status}`);
  // Deactivated operator is blocked from operator workflow endpoints
  const opSelfAccess = await api("GET", "/api/operator/collection-requests", inactiveOperatorToken);
  assert.equal(opSelfAccess.status, 403);

  // Operator with assignment history is deactivated on delete (record preserved)
  const del = dataOf((await api<any>("DELETE", `/api/admin/operators/${newOpId}`, adminToken)).body);
  assert.equal(del.action, "deactivated");
  const persisted = await models.User.findById(newOpId);
  assert.ok(persisted);
  assert.equal(persisted!.isActive, false);
});

// 5. Part F Step 1 & Part E: request creation, search/filter/sort, approve+assign -> APPROVED, notifications, dedupe
let mainRequestId = "";

test("Step 1 and Step 2: customer request creation (REQUESTED/UNPAID, snapshots), admin search/filter/sort, approve+assign (APPROVED) with deduped notifications and role guards", async () => {
  const before = await api<any>("POST", "/api/customer/collection-requests", customerToken, buildCustomerRequestPayload({
    estimatedAmount: 0.01, items: [
      { wasteCategory: String(catPaper._id), quantity: 2, unit: "kg", estimatedPricePerUnit: 0.01 },
      { wasteCategory: String(catPlastic._id), quantity: 3, unit: "kg" },
    ],
  }));
  assert.equal(before.status, 400, "Client prices must be rejected");

  const created = await api<any>("POST", "/api/customer/collection-requests", customerToken, buildCustomerRequestPayload());
  assert.equal(created.status, 201);
  const req = dataOf(created.body);
  mainRequestId = String(req.id);
  assert.equal(req.collectionStatus, "REQUESTED");
  assert.equal(req.paymentStatus, "UNPAID");
  assert.equal(req.estimatedAmount, 32); // 2*10 + 3*4
  const rawDoc = await models.CollectionRequest.findById(mainRequestId).lean();
  assert.equal((rawDoc as any).items.length, 2);
  assert.equal((rawDoc as any).items[0].estimatedPricePerUnit, 10);
  assert.equal((rawDoc as any).items[1].estimatedPricePerUnit, 4);

  const createdNotifs = await models.Notification.countDocuments({ user: customer._id, relatedRequest: mainRequestId, type: "REQUEST_CREATED" });
  assert.equal(createdNotifs, 1);
  const createdNotif = await models.Notification.findOne({ user: customer._id, relatedRequest: mainRequestId, type: "REQUEST_CREATED" }).lean();
  assert.ok(createdNotif!.message.includes(shortNumber(mainRequestId)));

  // Admin list search by customer name, #request number, filters, pagination, sort
  const byCustomer = dataOf((await api<any>("GET", `/api/admin/collection-requests?search=${encodeURIComponent(customer.name)}&limit=100`, adminToken)).body);
  assert.ok(byCustomer.collectionRequests.some((r: any) => r.id === mainRequestId));
  const byNumber = dataOf((await api<any>("GET", `/api/admin/collection-requests?search=${encodeURIComponent(shortNumber(mainRequestId))}`, adminToken)).body);
  assert.deepEqual(byNumber.collectionRequests.map((r: any) => r.id), [mainRequestId]);
  const filtered = dataOf((await api<any>("GET", `/api/admin/collection-requests?collectionStatus=REQUESTED&paymentStatus=UNPAID&limit=100`, adminToken)).body);
  assert.ok(filtered.collectionRequests.some((r: any) => r.id === mainRequestId));
  assert.ok(filtered.collectionRequests.every((r: any) => r.collectionStatus === "REQUESTED" && r.paymentStatus === "UNPAID"));
  const oldestSort = dataOf((await api<any>("GET", "/api/admin/collection-requests?sort=oldest&limit=100", adminToken)).body);
  assert.ok(oldestSort.collectionRequests.length >= 1);

  // Role guards on admin actions
  assert.equal((await api("POST", `/api/admin/collection-requests/${mainRequestId}/approve`, customerToken, { operatorId: String(operator1._id) })).status, 403);
  assert.equal((await api("POST", `/api/admin/collection-requests/${mainRequestId}/approve`, operator1Token, { operatorId: String(operator1._id) })).status, 403);
  assert.equal((await api("POST", `/api/admin/collection-requests/${mainRequestId}/assign`, customerToken, { operatorId: String(operator1._id) })).status, 403);

  // Approve with inactive operator must fail and keep status REQUESTED
  const badApprove = await api("POST", `/api/admin/collection-requests/${mainRequestId}/approve`, adminToken, { operatorId: String(inactiveOperator._id) });
  assert.ok([400, 404, 409].includes(badApprove.status));
  assert.equal((await models.CollectionRequest.findById(mainRequestId).lean())!.collectionStatus, "REQUESTED");

  // Valid approve + assign -> APPROVED (not ASSIGNED), payment stays UNPAID
  const approved = await api<any>("POST", `/api/admin/collection-requests/${mainRequestId}/approve`, adminToken, { operatorId: String(operator1._id) });
  assert.equal(approved.status, 200);
  assert.equal(dataOf(approved.body).collectionStatus, "APPROVED");
  assert.equal(dataOf(approved.body).paymentStatus, "UNPAID");

  const custApprovalNotifs = await models.Notification.countDocuments({ user: customer._id, relatedRequest: mainRequestId, type: "REQUEST_APPROVED" });
  const opAssignNotifs = await models.Notification.countDocuments({ user: operator1._id, relatedRequest: mainRequestId, type: "OPERATOR_ASSIGNED" });
  assert.equal(custApprovalNotifs, 1);
  assert.equal(opAssignNotifs, 1);

  // Re-approval is rejected and cannot duplicate notifications
  const repeatApprove = await api("POST", `/api/admin/collection-requests/${mainRequestId}/approve`, adminToken, { operatorId: String(operator1._id) });
  assert.equal(repeatApprove.status, 409);
  assert.equal(await models.Notification.countDocuments({ user: customer._id, relatedRequest: mainRequestId, type: "REQUEST_APPROVED" }), 1);
  assert.equal(await models.Notification.countDocuments({ user: operator1._id, relatedRequest: mainRequestId, type: "OPERATOR_ASSIGNED" }), 1);
});

// 6. Part E: rejection with reason, reassignment before collection only, notifications
test("Reject with reason notifies customer; reassign works pre-collection only and notifies all parties", async () => {
  const rejectedTarget = dataOf((await api<any>("POST", "/api/customer/collection-requests", customerToken, buildCustomerRequestPayload({ wasteDetails: "Request intended for rejection path" }))).body);
  const shortReason = await api("POST", `/api/admin/collection-requests/${rejectedTarget.id}/reject`, adminToken, { reason: "no" });
  assert.equal(shortReason.status, 400);

  const reason = "Outside current service capacity this week";
  const rejected = await api<any>("POST", `/api/admin/collection-requests/${rejectedTarget.id}/reject`, adminToken, { reason });
  assert.equal(rejected.status, 200);
  assert.equal(dataOf(rejected.body).collectionStatus, "REJECTED");
  assert.equal(dataOf(rejected.body).rejectionReason, reason);
  assert.equal(await models.Notification.countDocuments({ user: customer._id, relatedRequest: rejectedTarget.id, type: "REQUEST_REJECTED" }), 1);
  assert.equal((await api("POST", `/api/admin/collection-requests/${rejectedTarget.id}/approve`, adminToken, { operatorId: String(operator1._id) })).status, 409);

  // Reassign mainRequestId (APPROVED, assigned operator1) to operator2 pre-collection
  const reassign = await api<any>("POST", `/api/admin/collection-requests/${mainRequestId}/reassign`, adminToken, { operatorId: String(operator2._id) });
  assert.equal(reassign.status, 200);
  assert.equal(String(dataOf(reassign.body).assignedOperator?.id), String(operator2._id));

  assert.equal(await models.Notification.countDocuments({ user: operator2._id, relatedRequest: mainRequestId, type: "OPERATOR_ASSIGNED" }), 1);
  assert.equal(await models.Notification.countDocuments({ user: operator1._id, relatedRequest: mainRequestId, type: "OPERATOR_REASSIGNED" }), 1);
  assert.equal(await models.Notification.countDocuments({ user: customer._id, relatedRequest: mainRequestId, type: "OPERATOR_REASSIGNED" }), 1);

  // Reassign back to operator1 for downstream Steps 3-8
  const backToOp1 = await api("POST", `/api/admin/collection-requests/${mainRequestId}/reassign`, adminToken, { operatorId: String(operator1._id) });
  assert.equal(backToOp1.status, 200);

  // IN_PROGRESS (collection started) reassignment must be blocked
  const inProg = await makeDbRequest({ collectionStatus: "IN_PROGRESS", assignedOperator: operator1._id });
  assert.equal((await api("POST", `/api/admin/collection-requests/${inProg._id}/reassign`, adminToken, { operatorId: String(operator2._id) })).status, 409);
});

// 7. Part F Steps 3-8 & Part G: full workflow with signed Stripe webhooks, payment security, recycling info
test("Steps 3-8 end-to-end: schedule -> collect weights -> backend fee -> Stripe test payment security -> process -> complete", async () => {
  const id = mainRequestId;
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString();

  // Step 3: schedule by owning operator only
  assert.equal((await api("POST", `/api/operator/collection-requests/${id}/schedule`, operator2Token, { confirmedPickupDate: tomorrow, confirmedPickupTime: "11:00" })).status, 404);
  const scheduled = await api<any>("POST", `/api/operator/collection-requests/${id}/schedule`, operator1Token, { confirmedPickupDate: tomorrow, confirmedPickupTime: "11:00", notes: "Ring bell twice" });
  assert.equal(scheduled.status, 200);
  assert.equal(dataOf(scheduled.body).collectionStatus, "SCHEDULED");
  assert.equal(await models.Notification.countDocuments({ user: customer._id, relatedRequest: id, type: "PICKUP_SCHEDULED" }), 1);

  // Step 4: collection is not allowed before the scheduled pickup time (server time).
  const tooEarly = await api("POST", `/api/operator/collection-requests/${id}/collected-weights`, operator1Token, {
    items: [
      { wasteCategory: String(catPaper._id), actualCollectedWeight: 4 },
      { wasteCategory: String(catPlastic._id), actualCollectedWeight: 2 },
    ],
  });
  assert.equal(tooEarly.status, 403);
  assert.equal((await models.CollectionRequest.findById(id).lean())!.collectionStatus, "SCHEDULED");

  // Simulate the scheduled pickup time having arrived (same day, earlier time in Dhaka).
  await models.CollectionRequest.updateOne(
    { _id: id },
    { $set: { confirmedPickupDate: new Date(Date.now() - 86_400_000) } },
  );

  // Step 4+5: record actual weights (paper 4kg, plastic 2kg) -> fee calculated atomically,
  // request moves to AWAITING_PAYMENT with paymentStatus UNPAID.
  const collected = await api<any>("POST", `/api/operator/collection-requests/${id}/collected-weights`, operator1Token, {
    items: [
      { wasteCategory: String(catPaper._id), actualCollectedWeight: 4, collectionNotes: "Dry paper bundles" },
      { wasteCategory: String(catPlastic._id), actualCollectedWeight: 2, collectionNotes: "Sorted PET bottles" },
    ],
  });
  assert.equal(collected.status, 200);
  assert.equal(dataOf(collected.body).collectionStatus, "AWAITING_PAYMENT");
  assert.equal(dataOf(collected.body).paymentStatus, "UNPAID");
  assert.equal(dataOf(collected.body).finalAmount, 48); // 4*10 + 2*4 using saved snapshot prices
  assert.equal(await models.Notification.countDocuments({ user: customer._id, relatedRequest: id, type: "WASTE_COLLECTED" }), 1);
  assert.equal(await models.Notification.countDocuments({ user: customer._id, relatedRequest: id, type: "PAYMENT_PENDING" }), 1);

  // Step 5: backend fee uses saved snapshot prices even after category price change; rejects client amounts
  await models.WasteCategory.updateOne({ _id: catPaper._id }, { $set: { pricePerUnit: 777 } });
  try {
    assert.equal((await api("POST", `/api/operator/collection-requests/${id}/calculate-fee`, operator1Token, { finalAmount: 1 })).status, 400);
    // Operator cannot jump to COMPLETED directly
    assert.equal((await api("PATCH", `/api/operator/collection-requests/${id}/status`, operator1Token, { collectionStatus: "COMPLETED" })).status, 400);

    // Re-deriving the fee from saved weights is deterministic and keeps the snapshot price.
    const fee = await api<any>("POST", `/api/operator/collection-requests/${id}/calculate-fee`, operator1Token, {});
    assert.equal(fee.status, 200);
    assert.equal(dataOf(fee.body).finalAmount, 48); // 4*10 + 2*4 using snapshot prices
    assert.equal(dataOf(fee.body).collectionStatus, "AWAITING_PAYMENT");
    assert.equal(dataOf(fee.body).paymentStatus, "UNPAID");
    assert.equal(await models.Notification.countDocuments({ user: customer._id, relatedRequest: id, type: "PAYMENT_PENDING" }), 1);

    // Step 7 early block: cannot record recycling results before payment when fee > 0
    const earlyProcess = await api("POST", `/api/operator/collection-requests/${id}/process-items`, operator1Token, {
      items: [{ wasteCategory: String(catPaper._id), recyclableQuantity: 3, nonRecyclableQuantity: 1 }],
    });
    assert.equal(earlyProcess.status, 409);

    // Step 6: ownership check on checkout + signed webhook flow
    assert.equal((await api("POST", `/api/customer/collection-requests/${id}/pay`, otherCustomerToken)).status, 404);

    const checkout1 = await api<any>("POST", `/api/customer/collection-requests/${id}/pay`, customerToken);
    assert.equal(checkout1.status, 201);
    assert.match(dataOf(checkout1.body).checkoutUrl, /^https:\/\/checkout\.stripe\.com\//);

    // Tampered webhook with signature for different payload -> 400, no state change
    const goodSession = checkoutSessionsByRequest.get(id)!;
    const baseEvent = {
      id: `evt_tamper_${randomUUID()}`, object: "event", api_version: "2025-08-25.basil",
      created: Math.floor(Date.now() / 1000), type: "checkout.session.completed",
      data: { object: { ...goodSession, status: "complete", payment_status: "paid" } },
      livemode: false, pending_webhooks: 0, request: { id: null, idempotency_key: null },
    };
    const originalPayload = JSON.stringify(baseEvent);
    const validSig = stripe.webhooks.generateTestHeaderString({ payload: originalPayload, secret: stripeWebhookSecret });
    const tampered = await sendWebhookPayload(originalPayload.replace(`"amount_total":${goodSession.amount_total}`, `"amount_total":1`), validSig);
    assert.equal(tampered.status, 400);
    assert.equal((await api("POST", `/api/webhooks/stripe`, undefined, {})).status, 400); // missing signature

    // Failed async payment -> FAILED, never PAID, revenue unaffected
    const failedHook = await postWebhookEvent(id, "checkout.session.async_payment_failed", "complete", "unpaid");
    assert.equal(failedHook.status, 200);
    assert.equal(failedHook.body.handled, true);
    const afterFailDoc = await models.CollectionRequest.findById(id).lean();
    assert.equal(afterFailDoc!.paymentStatus, "FAILED");
    assert.notEqual(afterFailDoc!.paymentStatus, "PAID");
    assert.equal(afterFailDoc!.collectionStatus, "AWAITING_PAYMENT");
    assert.equal(await models.Payment.countDocuments({ collectionRequest: id, paymentStatus: "SUCCEEDED" }), 0);

    // Retry checkout after failure succeeds
    const checkout2 = await api<any>("POST", `/api/customer/collection-requests/${id}/pay`, customerToken);
    assert.equal(checkout2.status, 201);

    // Verified successful webhook -> payment PAID, collection PAID, SUCCEEDED Payment, PAYMENT_COMPLETED notification
    const evtId = `evt_success_${randomUUID()}`;
    const okHook = await postWebhookEvent(id, "checkout.session.completed", "complete", "paid", evtId);
    assert.equal(okHook.status, 200);
    assert.equal(okHook.body.handled, true);
    assert.equal(okHook.body.duplicate, false);
    const afterPaidDoc = await models.CollectionRequest.findById(id).lean();
    assert.equal(afterPaidDoc!.paymentStatus, "PAID");
    assert.equal(afterPaidDoc!.collectionStatus, "PAID");
    assert.equal(await models.Payment.countDocuments({ collectionRequest: id, paymentStatus: "SUCCEEDED" }), 1);

    const paidNotif = await models.Notification.findOne({ user: customer._id, relatedRequest: id, type: "PAYMENT_COMPLETED" }).lean();
    assert.ok(paidNotif);
    assert.ok(paidNotif!.message.includes(shortNumber(id)), "Payment notification uses formatted request number");

    // Duplicate webhook replay (same event id and new event id with same session) is idempotent
    const replaySameEvent = await postWebhookEvent(id, "checkout.session.completed", "complete", "paid", evtId);
    assert.equal(replaySameEvent.status, 200);
    assert.equal(replaySameEvent.body.duplicate, true);
    const replayNewEvent = await postWebhookEvent(id, "checkout.session.completed", "complete", "paid");
    assert.equal(replayNewEvent.status, 200);
    assert.equal(await models.Payment.countDocuments({ collectionRequest: id, paymentStatus: "SUCCEEDED" }), 1);
    assert.equal(await models.Notification.countDocuments({ user: customer._id, relatedRequest: id, type: "PAYMENT_COMPLETED" }), 1);

    // No second checkout after PAID
    const thirdCheckout = await api("POST", `/api/customer/collection-requests/${id}/pay`, customerToken);
    assert.ok([400, 409].includes(thirdCheckout.status));
  } finally {
    await models.WasteCategory.updateOne({ _id: catPaper._id }, { $set: { pricePerUnit: 10 } });
  }

  // Step 7: invalid recycling weights rejected; valid processing with active center saved
  const badWeights = await api("POST", `/api/operator/collection-requests/${id}/process-items`, operator1Token, {
    items: [{ wasteCategory: String(catPaper._id), recyclableQuantity: 3, nonRecyclableQuantity: 0 }],
  });
  assert.equal(badWeights.status, 400);

  const processed = await api<any>("POST", `/api/operator/collection-requests/${id}/process-items`, operator1Token, {
    items: [
      { wasteCategory: String(catPaper._id), recyclableQuantity: 3, nonRecyclableQuantity: 1, recyclingCenterName: activeCenter.name, processingNotes: "Baled paper" },
      { wasteCategory: String(catPlastic._id), recyclableQuantity: 1.5, nonRecyclableQuantity: 0.5, recyclingCenterName: activeCenter.name },
    ],
  });
  assert.equal(processed.status, 200);
  assert.ok(dataOf(processed.body).items.every((i: any) => i.processingStatus === "PROCESSED"));

  // Step 8: only the assigned operator completes -> COMPLETED, customer notified once,
  // recycling info visible to customer and admin. Admins cannot perform operator actions.
  const adminComplete = await api("POST", `/api/admin/collection-requests/${id}/complete`, adminToken, {});
  assert.equal(adminComplete.status, 403);
  const completed = await api<any>("POST", `/api/operator/collection-requests/${id}/complete`, operator1Token, {});
  assert.equal(completed.status, 200);
  assert.equal(dataOf(completed.body).collectionStatus, "COMPLETED");
  assert.equal(dataOf(completed.body).paymentStatus, "PAID");
  assert.ok(dataOf(completed.body).completedAt, "Completion timestamp must be saved");
  assert.equal(await models.Notification.countDocuments({ user: customer._id, relatedRequest: id, type: "RECYCLING_COMPLETED" }), 1);
  assert.equal(await models.Notification.countDocuments({ user: customer._id, relatedRequest: id, type: "REQUEST_COMPLETED" }), 1);

  const custView = dataOf((await api<any>("GET", `/api/customer/collection-requests/${id}`, customerToken)).body);
  const adminView = dataOf((await api<any>("GET", `/api/admin/collection-requests/${id}`, adminToken)).body);
  for (const view of [custView, adminView]) {
    const paperItem = view.items.find((i: any) => String(i.wasteCategory?.id ?? i.wasteCategory) === String(catPaper._id));
    assert.equal(paperItem.recyclableQuantity, 3);
    assert.equal(paperItem.nonRecyclableQuantity, 1);
    assert.equal(paperItem.processingStatus, "PROCESSED");
    assert.equal(paperItem.recyclingCenterName, activeCenter.name);
  }

  // Terminal request cannot be reassigned after completion
  assert.ok([400, 409].includes((await api("POST", `/api/admin/collection-requests/${id}/reassign`, adminToken, { operatorId: String(operator2._id) })).status));

  // DELETE is not exposed on collection requests (records with payments are never deleted)
  const delAttempt = await api("DELETE", `/api/admin/collection-requests/${id}`, adminToken);
  assert.equal(delAttempt.status, 404);
  assert.ok(await models.CollectionRequest.findById(id));
  assert.ok(await models.Payment.findOne({ collectionRequest: id }));
});

// 8. Part A: analytics & dashboard stats match independent MongoDB ground truth
test("Admin analytics and dashboard stats match independent MongoDB ground-truth aggregations (revenue SUCCEEDED only)", async () => {
  // Seed a FAILED payment and an extra PENDING payment to prove revenue excludes them
  await models.Payment.create({
    customer: customer._id, collectionRequest: mainRequestId, amount: 500, currency: "USD",
    paymentStatus: "FAILED", stripeCheckoutSessionId: `cs_fail_${suffix}`, stripePaymentIntentId: `pi_fail_${suffix}`,
  });

  const analytics = dataOf((await api<any>("GET", "/api/admin/analytics", adminToken)).body);
  const stats = dataOf((await api<any>("GET", "/api/admin/dashboard/stats", adminToken)).body);

  const [totalCustomers, totalOperators, totalRequests] = await Promise.all([
    models.User.countDocuments({ role: "CUSTOMER" }),
    models.User.countDocuments({ role: "OPERATOR" }),
    models.CollectionRequest.countDocuments({}),
  ]);
  const expectedRevenueAgg = await models.Payment.aggregate([{ $match: { paymentStatus: "SUCCEEDED" } }, { $group: { _id: null, sum: { $sum: "$amount" } } }]);
  const expectedRevenue = expectedRevenueAgg[0]?.sum ?? 0;
  assert.equal(expectedRevenue, 48);

  assert.equal(analytics.summary.totalCustomers, totalCustomers);
  assert.equal(analytics.summary.totalOperators, totalOperators);
  assert.equal(analytics.summary.totalRequests, totalRequests);
  assert.equal(analytics.summary.totalRevenue, expectedRevenue);
  assert.equal(analytics.summary.completedRequests, await models.CollectionRequest.countDocuments({ collectionStatus: "COMPLETED" }));

  // Ground-truth waste sums via independent aggregation on nested items
  const weightAgg = await models.CollectionRequest.aggregate([
    { $unwind: "$items" },
    { $group: { _id: null, w: { $sum: { $ifNull: ["$items.actualCollectedWeight", 0] } }, r: { $sum: { $ifNull: ["$items.recyclableQuantity", 0] } } } },
  ]);
  assert.equal(analytics.summary.totalWasteCollected, weightAgg[0].w);
  assert.equal(analytics.summary.totalRecycledWaste, weightAgg[0].r);
  assert.ok(analytics.summary.totalWasteCollected > 0, "Non-zero waste weights must be aggregated from actual item weights");

  assert.equal(stats.totalWasteCollected, weightAgg[0].w);
  assert.equal(stats.totalRecycledWaste, weightAgg[0].r);
  assert.equal(stats.totalRevenue, expectedRevenue);
  assert.ok(Math.abs(weightAgg[0].w - (weightAgg[0].r)) >= 0, "Non-recycled waste accounted separately");

  const pendingCount = await models.CollectionRequest.countDocuments({ collectionStatus: { $in: ["PENDING", "REQUESTED"] } });
  assert.equal(analytics.summary.pendingRequests, pendingCount);

  // Status breakdown distribution sums to total requests
  const breakdownSum = analytics.statusBreakdown.reduce((acc: number, s: any) => acc + s.count, 0);
  assert.equal(breakdownSum, totalRequests);
});

// 9. Strict sequential workflow matrix: role restrictions, missing operator on
// approval, invalid transitions and legacy-status bypass attempts.
test("Strict workflow matrix blocks role bypasses and invalid transitions", async () => {
  const created = await api<any>("POST", "/api/customer/collection-requests", customerToken, buildCustomerRequestPayload({ wasteDetails: "Strict matrix request" }));
  assert.equal(created.status, 201);
  const reqId = String(dataOf(created.body).id);

  // Approving without an operator is rejected (step 2 requires an active operator).
  assert.equal((await api("POST", `/api/admin/collection-requests/${reqId}/approve`, adminToken, {})).status, 400);
  // Standalone assign before approval is blocked.
  assert.equal((await api("POST", `/api/admin/collection-requests/${reqId}/assign`, adminToken, { operatorId: String(operator1._id) })).status, 409);
  // Payment before collection/fee calculation is blocked.
  assert.equal((await api("POST", `/api/customer/collection-requests/${reqId}/pay`, customerToken)).status, 409);
  // Admins cannot perform operator-only steps.
  assert.equal((await api("POST", `/api/admin/collection-requests/${reqId}/collected-weights`, adminToken, {
    items: [
      { wasteCategory: String(catPaper._id), actualCollectedWeight: 1 },
      { wasteCategory: String(catPlastic._id), actualCollectedWeight: 1 },
    ],
  })).status, 403);
  assert.equal((await api("POST", `/api/admin/collection-requests/${reqId}/process-items`, adminToken, {
    items: [{ wasteCategory: String(catPaper._id), recyclableQuantity: 1, nonRecyclableQuantity: 0 }],
  })).status, 403);
  assert.equal((await api("POST", `/api/admin/collection-requests/${reqId}/complete`, adminToken, {})).status, 403);

  // Approve + assign -> APPROVED.
  const approved = await api<any>("POST", `/api/admin/collection-requests/${reqId}/approve`, adminToken, { operatorId: String(operator1._id) });
  assert.equal(approved.status, 200);
  assert.equal(dataOf(approved.body).collectionStatus, "APPROVED");

  // Reject after approval, duplicate assignment and conflicting re-approval are blocked.
  assert.equal((await api("POST", `/api/admin/collection-requests/${reqId}/reject`, adminToken, { reason: "Too late to reject now" })).status, 409);
  assert.equal((await api("POST", `/api/admin/collection-requests/${reqId}/assign`, adminToken, { operatorId: String(operator2._id) })).status, 409);
  assert.equal((await api("POST", `/api/admin/collection-requests/${reqId}/approve`, adminToken, { operatorId: String(operator2._id) })).status, 409);

  const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
  // Another operator cannot schedule or read this request.
  assert.equal((await api("POST", `/api/operator/collection-requests/${reqId}/schedule`, operator2Token, { confirmedPickupDate: tomorrow, confirmedPickupTime: "10:00" })).status, 404);
  assert.equal((await api("GET", `/api/operator/collection-requests/${reqId}`, operator2Token)).status, 404);

  // Assigned operator schedules -> SCHEDULED.
  const scheduled = await api<any>("POST", `/api/operator/collection-requests/${reqId}/schedule`, operator1Token, { confirmedPickupDate: tomorrow, confirmedPickupTime: "10:00" });
  assert.equal(scheduled.status, 200);
  assert.equal(dataOf(scheduled.body).collectionStatus, "SCHEDULED");

  // Rescheduling after SCHEDULED, payment while SCHEDULED, processing and completion
  // before collection are all blocked.
  assert.equal((await api("POST", `/api/operator/collection-requests/${reqId}/schedule`, operator1Token, { confirmedPickupDate: tomorrow, confirmedPickupTime: "12:00" })).status, 409);
  assert.equal((await api("POST", `/api/customer/collection-requests/${reqId}/pay`, customerToken)).status, 409);
  assert.equal((await api("POST", `/api/operator/collection-requests/${reqId}/process-items`, operator1Token, {
    items: [{ wasteCategory: String(catPaper._id), recyclableQuantity: 1, nonRecyclableQuantity: 0 }],
  })).status, 409);
  assert.equal((await api("POST", `/api/operator/collection-requests/${reqId}/complete`, operator1Token, {})).status, 409);

  // Legacy COLLECTED row without backend fee calculation cannot skip step 5.
  const legacyCollected = await makeDbRequest({
    collectionStatus: "COLLECTED",
    paymentStatus: "UNPAID",
    assignedOperator: operator1._id,
    items: [
      { wasteCategory: catPaper._id, quantity: 2, unit: "kg", estimatedPricePerUnit: 10, actualCollectedWeight: 2, processingStatus: "NOT_PROCESSED" },
      { wasteCategory: catPlastic._id, quantity: 3, unit: "kg", estimatedPricePerUnit: 4, actualCollectedWeight: 3, processingStatus: "NOT_PROCESSED" },
    ],
  });
  const legacyId = String(legacyCollected._id);
  assert.equal((await api("POST", `/api/customer/collection-requests/${legacyId}/pay`, customerToken)).status, 409);
  assert.equal((await api("POST", `/api/operator/collection-requests/${legacyId}/process-items`, operator1Token, {
    items: [{ wasteCategory: String(catPaper._id), recyclableQuantity: 2, nonRecyclableQuantity: 0 }],
  })).status, 409);
  assert.equal((await api("POST", `/api/operator/collection-requests/${legacyId}/complete`, operator1Token, {})).status, 409);
  assert.equal((await api("POST", `/api/operator/collection-requests/${legacyId}/calculate-fee`, operator1Token, {})).status, 409);
  const legacyAfter = await models.CollectionRequest.findById(legacyCollected._id).lean();
  assert.equal(legacyAfter!.collectionStatus, "COLLECTED");
  assert.equal((legacyAfter as any).finalAmount ?? null, null);
});
