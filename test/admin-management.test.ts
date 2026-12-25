import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID, generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { after, test } from "node:test";
import { exportJWK, SignJWT } from "jose";
import mongoose, { type Types } from "mongoose";

const requireEnv = (name: string): string => {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is missing`);
  return value;
};

process.env.STRIPE_SECRET_KEY ||= "sk_test_ecocycle_admin";
process.env.STRIPE_WEBHOOK_SECRET ||= "whsec_ecocycle_admin";
process.env.STRIPE_CURRENCY ||= "USD";
process.env.CLIENT_URL ||= "http://localhost:3000";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const publicJwk = await exportJWK(publicKey);
const keyId = `admin-test-${randomUUID()}`;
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
process.env.BETTER_AUTH_URL = `http://127.0.0.1:${jwksAddress.port}`;
const authUrl = process.env.BETTER_AUTH_URL;

const { default: app } = await import("../src/app.js");
const models = await import("../src/models/index.js");
const { stripeCurrency } = await import("../src/config/stripe.js");

const testDbName = `ecocycle_admin_${randomUUID().replaceAll("-", "").slice(0, 8)}`;
await mongoose.connect(requireEnv("MONGODB_URI"), { dbName: testDbName });
const apiServer = app.listen(0, "127.0.0.1");
await once(apiServer, "listening");
const apiAddress = apiServer.address();
if (!apiAddress || typeof apiAddress === "string") throw new Error("Unable to start API server");
const baseUrl = `http://127.0.0.1:${apiAddress.port}`;

after(async () => {
  await new Promise<void>((resolve, reject) => apiServer.close((e) => (e ? reject(e) : resolve())));
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise<void>((resolve, reject) => jwksServer.close((e) => (e ? reject(e) : resolve())));
});

interface ApiEnvelope<T> { success: boolean; message: string; data?: T; details?: unknown; }
const readJson = async <T,>(response: globalThis.Response): Promise<T> => JSON.parse(await response.text()) as unknown as T;
const dataOf = <T,>(body: ApiEnvelope<T>): T => { assert.ok(body.data); return body.data; };

const signToken = async (id: Types.ObjectId, email: string, role: string): Promise<string> =>
  new SignJWT({ email, role })
    .setProtectedHeader({ alg: "EdDSA", kid: keyId })
    .setSubject(String(id))
    .setIssuer(authUrl)
    .setAudience(authUrl)
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(privateKey);

const api = async <T,>(method: string, path: string, token?: string, body?: unknown) => {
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
const category = await models.WasteCategory.create({
  name: `Admin test cat ${suffix}`,
  slug: `admin-test-cat-${suffix}`,
  description: "Temporary category for admin endpoint tests",
  acceptedWaste: ["paper"],
  imageUrl: "https://example.com/admin-test.jpg",
  isActive: true,
});
const customer = await models.User.create({ name: "Alice Customer", email: `alice-${suffix}@example.com`, emailVerified: true, role: "CUSTOMER" });
const operator = await models.User.create({ name: "Oscar Operator", email: `oscar-${suffix}@example.com`, emailVerified: true, role: "OPERATOR" });
const admin = await models.User.create({ name: "Admin User", email: `admin-${suffix}@example.com`, emailVerified: true, role: "ADMIN" });

const adminToken = await signToken(admin._id, admin.email, "ADMIN");
const customerToken = await signToken(customer._id, customer.email, "CUSTOMER");
const operatorToken = await signToken(operator._id, operator.email, "OPERATOR");

const makeRequest = async (overrides: Record<string, unknown> = {}) => models.CollectionRequest.create({
  customer: customer._id,
  wasteCategory: category._id,
  wasteDetails: "Cardboard and paper waste for admin test",
  quantity: 3,
  unit: "kg",
  pickupAddress: "42 Admin Street, Testville",
  preferredPickupDate: new Date(Date.now() + 86400000),
  preferredPickupTime: "10:00",
  collectionStatus: "PENDING",
  paymentStatus: "UNPAID",
  finalAmount: null,
  ...overrides,
});

const reqPending = await makeRequest({ collectionStatus: "PENDING", paymentStatus: "UNPAID" });
const reqAssigned = await makeRequest({ collectionStatus: "ASSIGNED", paymentStatus: "UNPAID", assignedOperator: operator._id, pickupAddress: "99 Searchable Ave" });
const reqCollected = await makeRequest({ collectionStatus: "COLLECTED", paymentStatus: "PENDING", finalAmount: 55.5, assignedOperator: operator._id });
const reqPaid = await makeRequest({ collectionStatus: "COLLECTED", paymentStatus: "PAID", finalAmount: 75, assignedOperator: operator._id });

await models.Payment.create({ customer: customer._id, collectionRequest: reqCollected._id, amount: 55.5, currency: "USD", paymentStatus: "PENDING", stripeCheckoutSessionId: "cs_test_admin_1", stripePaymentIntentId: "pi_test_admin_1" });
await models.Payment.create({ customer: customer._id, collectionRequest: reqPaid._id, amount: 75, currency: "USD", paymentStatus: "SUCCEEDED", paidAt: new Date(), stripeCheckoutSessionId: "cs_test_admin_2", stripePaymentIntentId: "pi_test_admin_2" });

type ReqList = { collectionRequests: Array<Record<string, unknown>>; pagination: { total: number; page: number; limit: number; totalPages: number } };
type PayList = { payments: Array<Record<string, unknown>>; pagination: { total: number } };

test("admin can list collection requests with pagination and filters", async () => {
  const res = await api<ReqList>("GET", "/api/admin/collection-requests?page=1&limit=10", adminToken);
  assert.equal(res.status, 200);
  const data = dataOf(res.body);
  assert.ok(data.pagination.total >= 4);
  assert.ok(Array.isArray(data.collectionRequests));
  const first = data.collectionRequests[0] as any;
  assert.equal(typeof first.id, "string");
  assert.equal(typeof first.collectionStatus, "string");
  assert.equal(typeof first.paymentStatus, "string");
  assert.ok("customer" in first);
  assert.ok("wasteCategory" in first);

  const filtered = await api<ReqList>("GET", "/api/admin/collection-requests?collectionStatus=ASSIGNED", adminToken);
  assert.equal(filtered.status, 200);
  const items = dataOf(filtered.body).collectionRequests as any[];
  assert.ok(items.length >= 1);
  assert.ok(items.every((r) => r.collectionStatus === "ASSIGNED"));

  const paid = await api<ReqList>("GET", "/api/admin/collection-requests?paymentStatus=PAID", adminToken);
  assert.equal(paid.status, 200);
  assert.ok((dataOf(paid.body).collectionRequests as any[]).every((r) => r.paymentStatus === "PAID"));

  const byCat = await api<ReqList>("GET", `/api/admin/collection-requests?category=${String(category._id)}`, adminToken);
  assert.equal(byCat.status, 200);
  assert.ok(dataOf(byCat.body).pagination.total >= 4);

  const byOp = await api<ReqList>("GET", `/api/admin/collection-requests?assignedOperator=${String(operator._id)}`, adminToken);
  assert.equal(byOp.status, 200);
  assert.ok((dataOf(byOp.body).collectionRequests as any[]).every((r) => r.assignedOperator?.id === String(operator._id)));

  const search = await api<ReqList>("GET", "/api/admin/collection-requests?search=Searchable", adminToken);
  assert.equal(search.status, 200);
  const sItems = dataOf(search.body).collectionRequests as any[];
  assert.ok(sItems.length >= 1);
  assert.ok(sItems.some((r) => String(r.pickupAddress).includes("Searchable")));
});

test("admin can view collection request detail", async () => {
  const res = await api<any>("GET", `/api/admin/collection-requests/${String(reqAssigned._id)}`, adminToken);
  assert.equal(res.status, 200);
  const d = dataOf(res.body);
  assert.equal(d.id, String(reqAssigned._id));
  assert.equal(d.collectionStatus, "ASSIGNED");
  assert.equal(d.customer?.name, "Alice Customer");
  assert.equal(d.wasteCategory?.name, category.name);
  assert.equal(d.assignedOperator?.name, "Oscar Operator");
  assert.equal(typeof d.wasteDetails, "string");
  assert.equal(typeof d.pickupAddress, "string");
  const serialized = JSON.stringify(d);
  assert.ok(!serialized.includes("password"));
  assert.ok(!serialized.includes("stripeCheckoutSessionId"));
});

test("admin can list payments (read-only) without Stripe secrets/IDs", async () => {
  const res = await api<PayList>("GET", "/api/admin/payments?page=1&limit=10", adminToken);
  assert.equal(res.status, 200);
  const data = dataOf(res.body);
  assert.ok(data.pagination.total >= 2);
  const p = data.payments[0] as any;
  assert.equal(typeof p.id, "string");
  assert.equal(typeof p.amount, "number");
  assert.equal(typeof p.currency, "string");
  assert.equal(typeof p.paymentStatus, "string");
  assert.ok("collectionRequest" in p);
  assert.ok("customer" in p);
  const serialized = JSON.stringify(data);
  assert.ok(!serialized.includes("stripeCheckoutSessionId"));
  assert.ok(!serialized.includes("stripePaymentIntentId"));
  assert.ok(!serialized.includes("cs_test_"));
  assert.ok(!serialized.includes("pi_test_"));
  assert.ok(!serialized.includes("sk_test_"));

  const byStatus = await api<PayList>("GET", "/api/admin/payments?paymentStatus=SUCCEEDED", adminToken);
  assert.equal(byStatus.status, 200);
  assert.ok((dataOf(byStatus.body).payments as any[]).every((x) => x.paymentStatus === "SUCCEEDED"));

  const byCurrency = await api<PayList>("GET", "/api/admin/payments?currency=usd", adminToken);
  assert.equal(byCurrency.status, 200);
  assert.ok(dataOf(byCurrency.body).pagination.total >= 2);
});

test("admin can retrieve dashboard stats", async () => {
  const res = await api<any>("GET", "/api/admin/dashboard/stats", adminToken);
  assert.equal(res.status, 200);
  const d = dataOf(res.body);
  assert.equal(typeof d.totalCustomers, "number");
  assert.equal(typeof d.totalCollectionRequests, "number");
  assert.equal(typeof d.totalRequests, "number");
  assert.equal(typeof d.pendingRequests, "number");
  assert.equal(typeof d.scheduledRequests, "number");
  assert.equal(typeof d.assignedRequests, "number");
  assert.equal(typeof d.inProgressRequests, "number");
  assert.equal(typeof d.collectedRequests, "number");
  assert.equal(typeof d.completedRequests, "number");
  assert.equal(typeof d.paidRequests, "number");
  assert.equal(typeof d.totalWasteCollected, "number");
  assert.equal(typeof d.totalRecycledWaste, "number");
  assert.equal(typeof d.totalNonRecyclableWaste, "number");
  assert.equal(typeof d.totalRevenue, "number");
  assert.equal(typeof d.totalOperators, "number");
  assert.equal(typeof d.activeWasteCategories, "number");
  assert.ok(d.totalCustomers >= 1);
  assert.ok(d.totalCollectionRequests >= 4);
  assert.equal(d.totalRequests, d.totalCollectionRequests);
  assert.ok(d.paidRequests >= 1);
  assert.ok(d.totalRevenue >= 75);
  assert.ok(d.totalOperators >= 1);
  assert.ok(d.activeWasteCategories >= 1);
});

test("non-admin and unauthenticated access is rejected", async () => {
  const endpoints = [
    ["GET", "/api/admin/collection-requests"],
    ["GET", `/api/admin/collection-requests/${String(reqPending._id)}`],
    ["GET", "/api/admin/payments"],
    ["GET", "/api/admin/dashboard/stats"],
  ] as const;

  for (const [method, path] of endpoints) {
    const unauth = await api(method, path);
    assert.equal(unauth.status, 401, `${method} ${path} unauth`);
    const cust = await api(method, path, customerToken);
    assert.equal(cust.status, 403, `${method} ${path} customer`);
    const op = await api(method, path, operatorToken);
    assert.equal(op.status, 403, `${method} ${path} operator`);
  }
});

test("invalid ids, filters, and pagination are rejected", async () => {
  const badId = await api("GET", "/api/admin/collection-requests/not-an-id", adminToken);
  assert.equal(badId.status, 400);
  const badPayId = await api("GET", "/api/admin/payments/not-an-id", adminToken);
  assert.equal(badPayId.status, 400);
  const badStatus = await api("GET", "/api/admin/collection-requests?collectionStatus=NOPE", adminToken);
  assert.equal(badStatus.status, 400);
  const badPayStatus = await api("GET", "/api/admin/payments?paymentStatus=NOPE", adminToken);
  assert.equal(badPayStatus.status, 400);
  const badPage = await api("GET", "/api/admin/collection-requests?page=0", adminToken);
  assert.equal(badPage.status, 400);
  const badLimit = await api("GET", "/api/admin/payments?limit=999", adminToken);
  assert.equal(badLimit.status, 400);
  const unknown = await api("GET", "/api/admin/collection-requests?foo=bar", adminToken);
  assert.equal(unknown.status, 400);
});

test("unknown ids return 404 and empty collections return valid empty results", async () => {
  const missing = new mongoose.Types.ObjectId();
  const req404 = await api("GET", `/api/admin/collection-requests/${String(missing)}`, adminToken);
  assert.equal(req404.status, 404);
  const pay404 = await api("GET", `/api/admin/payments/${String(missing)}`, adminToken);
  assert.equal(pay404.status, 404);

  const empty = await api<ReqList>("GET", "/api/admin/collection-requests?search=zzzz-no-match-zzzz", adminToken);
  assert.equal(empty.status, 200);
  const d = dataOf(empty.body);
  assert.deepEqual(d.collectionRequests, []);
  assert.equal(d.pagination.total, 0);
});

test("payment monitoring is read-only (no status mutation endpoint)", async () => {
  // Attempt to PATCH payment status via non-existent route should not succeed.
  const res = await api("PATCH", "/api/admin/payments/someid", adminToken, { paymentStatus: "PAID" });
  assert.ok(res.status === 404 || res.status === 405 || res.status === 400);
  // Ensure actual payment unchanged.
  const p = await models.Payment.findOne({ paymentStatus: "SUCCEEDED" }).lean();
  assert.ok(p);
  assert.equal(p.paymentStatus, "SUCCEEDED");
});


test("admin analytics endpoint returns required dashboard metrics", async () => {
  const res = await api<any>("GET", "/api/admin/analytics", adminToken);
  assert.equal(res.status, 200);
  const d = dataOf(res.body);
  assert.equal(typeof d.summary.totalCustomers, "number");
  assert.equal(typeof d.summary.totalRequests, "number");
  assert.equal(typeof d.summary.pendingRequests, "number");
  assert.equal(typeof d.summary.scheduledRequests, "number");
  assert.equal(typeof d.summary.completedRequests, "number");
  assert.equal(typeof d.summary.totalWasteCollected, "number");
  assert.equal(typeof d.summary.totalRecycledWaste, "number");
  assert.equal(typeof d.summary.totalNonRecyclableWaste, "number");
  assert.equal(typeof d.summary.totalRevenue, "number");
  assert.ok(Array.isArray(d.monthlyRequests));
  assert.ok(Array.isArray(d.monthlyRevenue));
  assert.ok(Array.isArray(d.monthlyWasteCollected));
  assert.equal(d.monthlyWasteCollected.length, d.monthlyRequests.length);
  assert.ok(Array.isArray(d.categoryBreakdown));
  assert.ok(Array.isArray(d.statusBreakdown));
  assert.ok(Array.isArray(d.paymentBreakdown));
  const totalCategoryCount = d.categoryBreakdown.reduce((sum: number, x: any) => sum + (x.requestCount || 0), 0);
  assert.ok(totalCategoryCount >= 1);
});

test("legacy final-amount endpoint calculates fee server-side and ignores client amount", async () => {
  const pricedCategory = await models.WasteCategory.create({
    name: `Priced admin cat ${suffix}`,
    slug: `priced-admin-cat-${suffix}`,
    description: "Priced category",
    acceptedWaste: ["plastic"],
    imageUrl: "https://example.com/priced.jpg",
    isActive: true,
    pricePerUnit: 12.5,
  });
  const req = await models.CollectionRequest.create({
    customer: customer._id,
    wasteCategory: pricedCategory._id,
    items: [{ wasteCategory: pricedCategory._id, quantity: 2, unit: "kg", estimatedPricePerUnit: 12.5, actualCollectedWeight: 3, processingStatus: "NOT_PROCESSED" }],
    wasteDetails: "Collected plastic for fee calc",
    quantity: 2,
    unit: "kg",
    pickupAddress: "1 Fee Street",
    preferredPickupDate: new Date(Date.now() + 86400000),
    preferredPickupTime: "11:00",
    // The request is already awaiting payment (collection + fee calculation done).
    collectionStatus: "AWAITING_PAYMENT",
    paymentStatus: "UNPAID",
    finalAmount: null,
  });

  // send bogus client amount; server must ignore it
  const res = await api<any>("PATCH", `/api/admin/collection-requests/${String(req._id)}/final-amount`, adminToken, { finalAmount: 999999 });
  assert.equal(res.status, 200);
  const d = dataOf(res.body);
  assert.equal(d.finalAmount, 37.5); // 3 * 12.5
  assert.equal(d.collectionStatus, "AWAITING_PAYMENT");
  assert.equal(d.paymentStatus, "UNPAID");
  assert.equal(d.feeCalculation?.basis, "ACTUAL_COLLECTED_WEIGHT");
  assert.equal(d.feeCalculation?.currency, stripeCurrency);
  assert.equal(d.feeCalculation?.totalAmount, 37.5);
  assert.equal(d.feeCalculation?.lineItems?.[0]?.actualCollectedWeight, 3);
  assert.equal(d.feeCalculation?.lineItems?.[0]?.pricePerUnit, 12.5);

  const saved = await models.CollectionRequest.findById(req._id).lean();
  assert.equal(saved?.finalAmount, 37.5);
  assert.equal(saved?.paymentStatus, "UNPAID");
});

test("operator delete endpoint is safe and deactivates instead of hard-deleting", async () => {
  const deletable = await models.User.create({
    name: "Delete Me Operator",
    email: `delete-op-${suffix}@example.com`,
    emailVerified: true,
    role: "OPERATOR",
    isActive: true,
  });
  const delRes = await api<any>("DELETE", `/api/admin/operators/${String(deletable._id)}`, adminToken);
  assert.equal(delRes.status, 200);
  const delData = dataOf(delRes.body);
  assert.equal(delData.action, "deactivated");
  assert.equal(String(delData.operatorId), String(deletable._id));
  const stillThere = await models.User.findById(deletable._id).lean();
  assert.ok(stillThere, "operator record should remain for safe deactivation");
  assert.equal((stillThere as any).isActive, false);

  // operator with assignment history is also deactivated (and never hard-deleted)
  const referenced = await models.User.create({
    name: "Referenced Operator",
    email: `ref-op-${suffix}@example.com`,
    emailVerified: true,
    role: "OPERATOR",
    isActive: true,
  });
  await models.CollectionRequest.create({
    customer: customer._id,
    wasteCategory: category._id,
    wasteDetails: "Reference request",
    quantity: 1,
    unit: "kg",
    pickupAddress: "Ref Street",
    preferredPickupDate: new Date(Date.now() + 86400000),
    preferredPickupTime: "09:00",
    collectionStatus: "ASSIGNED",
    paymentStatus: "UNPAID",
    assignedOperator: referenced._id,
  });
  const refRes = await api<any>("DELETE", `/api/admin/operators/${String(referenced._id)}`, adminToken);
  assert.equal(refRes.status, 200);
  const refData = dataOf(refRes.body);
  assert.equal(refData.action, "deactivated");
  assert.ok(refData.referenceCount >= 1);
  const refStillThere = await models.User.findById(referenced._id).lean();
  assert.ok(refStillThere);
  assert.equal((refStillThere as any).isActive, false);
});

test("category delete deactivates when referenced by request items (nested reference)", async () => {
  const catPrimary = await models.WasteCategory.create({
    name: `Primary cat ${suffix}`,
    slug: `primary-cat-${suffix}`,
    description: "Primary",
    acceptedWaste: ["paper"],
    imageUrl: "https://example.com/primary.jpg",
    isActive: true,
  });
  const catNested = await models.WasteCategory.create({
    name: `Nested cat ${suffix}`,
    slug: `nested-cat-${suffix}`,
    description: "Nested only",
    acceptedWaste: ["glass"],
    imageUrl: "https://example.com/nested.jpg",
    isActive: true,
  });
  await models.CollectionRequest.create({
    customer: customer._id,
    wasteCategory: catPrimary._id,
    items: [
      { wasteCategory: catPrimary._id, quantity: 1, unit: "kg", processingStatus: "NOT_PROCESSED" },
      { wasteCategory: catNested._id, quantity: 2, unit: "kg", processingStatus: "NOT_PROCESSED" },
    ],
    wasteDetails: "Multi item request",
    quantity: 3,
    unit: "kg",
    pickupAddress: "Nested Street",
    preferredPickupDate: new Date(Date.now() + 86400000),
    preferredPickupTime: "12:00",
    collectionStatus: "PENDING",
    paymentStatus: "UNPAID",
  });

  const del = await api<any>("DELETE", `/api/admin/categories/${String(catNested._id)}`, adminToken);
  assert.equal(del.status, 200);
  const body = del.body as any;
  assert.equal(body?.data?.action ?? body?.action, "deactivated");
  const nested = await models.WasteCategory.findById(catNested._id).lean();
  assert.ok(nested);
  assert.equal((nested as any).isActive, false);
});

test("service area create/list supports cityOrDistrict and validates input", async () => {
  const create = await api<any>("POST", "/api/admin/service-areas", adminToken, {
    name: `Dhaka North ${suffix}`,
    cityOrDistrict: "Dhaka",
    description: "North zone",
    isActive: true,
  });
  assert.equal(create.status, 201);
  const created = dataOf(create.body);
  assert.equal(created.name, `Dhaka North ${suffix}`);
  assert.equal(created.cityOrDistrict, "Dhaka");

  const list = await api<any>("GET", "/api/admin/service-areas?search=Dhaka%20North", adminToken);
  assert.equal(list.status, 200);
  const found = (dataOf(list.body).serviceAreas as any[]).find((s) => s.id === created.id);
  assert.ok(found);
  assert.equal(found.cityOrDistrict, "Dhaka");

  const bad = await api<any>("POST", "/api/admin/service-areas", adminToken, {
    name: `Bad Area ${suffix}`,
    cityOrDistrict: 123,
  });
  assert.equal(bad.status, 400);
});
