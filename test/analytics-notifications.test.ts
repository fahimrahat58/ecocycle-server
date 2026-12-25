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

process.env.STRIPE_SECRET_KEY ||= "sk_test_ecocycle_analytics";
process.env.STRIPE_WEBHOOK_SECRET ||= "whsec_ecocycle_analytics";
process.env.STRIPE_CURRENCY ||= "USD";
process.env.CLIENT_URL ||= "http://localhost:3000";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const publicJwk = await exportJWK(publicKey);
const keyId = `analytics-test-${randomUUID()}`;
const jwksServer: Server = createServer((req, res) => {
  if (req.url !== "/api/auth/jwks") { res.statusCode = 404; res.end(); return; }
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ keys: [{ ...publicJwk, kid: keyId, alg: "EdDSA", use: "sig" }] }));
});
await new Promise<void>((resolve, reject) => { jwksServer.once("error", reject); jwksServer.listen(0, "127.0.0.1", resolve); });
const jwksAddress = jwksServer.address();
if (!jwksAddress || typeof jwksAddress === "string") throw new Error("Unable to start JWKS server");
process.env.BETTER_AUTH_URL = `http://127.0.0.1:${jwksAddress.port}`;
const authUrl = process.env.BETTER_AUTH_URL;

const { default: app } = await import("../src/app.js");
const models = await import("../src/models/index.js");

const testDbName = `ecocycle_analytics_${randomUUID().replaceAll("-", "").slice(0, 8)}`;
await mongoose.connect(requireEnv("MONGODB_URI"), { dbName: testDbName });
const apiServer = app.listen(0, "127.0.0.1");
await once(apiServer, "listening");
const address = apiServer.address();
if (!address || typeof address === "string") throw new Error("Unable to start API server");
const baseUrl = `http://127.0.0.1:${address.port}`;

after(async () => {
  await new Promise<void>((resolve, reject) => apiServer.close((e) => (e ? reject(e) : resolve())));
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise<void>((resolve, reject) => jwksServer.close((e) => (e ? reject(e) : resolve())));
});

const signToken = async (id: Types.ObjectId, email: string, role: string): Promise<string> =>
  new SignJWT({ email, role }).setProtectedHeader({ alg: "EdDSA", kid: keyId }).setSubject(String(id)).setIssuer(authUrl).setAudience(authUrl).setIssuedAt().setExpirationTime("1h").sign(privateKey);

interface Envelope<T> { success: boolean; message: string; data?: T }
const api = async <T,>(method: string, path: string, token?: string, body?: unknown) => {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, body: (await response.json()) as Envelope<T> };
};

const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
const admin = await models.User.create({ name: "Ada Admin", email: `ada-${suffix}@example.com`, emailVerified: true, role: "ADMIN" });
const operator = await models.User.create({ name: "Owen Operator", email: `owen-${suffix}@example.com`, emailVerified: true, role: "OPERATOR" });
const otherOperator = await models.User.create({ name: "Zed Operator", email: `zed-${suffix}@example.com`, emailVerified: true, role: "OPERATOR" });
const inactiveOperator = await models.User.create({ name: "Ina Operator", email: `ina-${suffix}@example.com`, emailVerified: true, role: "OPERATOR", isActive: false });
const customer = await models.User.create({ name: "Cora Customer", email: `cora-${suffix}@example.com`, emailVerified: true, role: "CUSTOMER" });
const otherCustomer = await models.User.create({ name: "Oscar Customer", email: `oscar-${suffix}@example.com`, emailVerified: true, role: "CUSTOMER" });

const adminToken = await signToken(admin._id, admin.email, "ADMIN");
const operatorToken = await signToken(operator._id, operator.email, "OPERATOR");
const customerToken = await signToken(customer._id, customer.email, "CUSTOMER");
const otherCustomerToken = await signToken(otherCustomer._id, otherCustomer.email, "CUSTOMER");

const plastics = await models.WasteCategory.create({
  name: `Analytics Plastics ${suffix}`, slug: `analytics-plastics-${suffix}`,
  description: "Plastic waste", acceptedWaste: ["Bottles"], imageUrl: "https://example.com/p.jpg", isActive: true,
});
const paper = await models.WasteCategory.create({
  name: `Analytics Paper ${suffix}`, slug: `analytics-paper-${suffix}`,
  description: "Paper waste", acceptedWaste: ["Newspapers"], imageUrl: "https://example.com/paper.jpg", isActive: true,
});
const glass = await models.WasteCategory.create({
  name: `Analytics Glass ${suffix}`, slug: `analytics-glass-${suffix}`,
  description: "Glass waste", acceptedWaste: ["Jars"], imageUrl: "https://example.com/g.jpg", isActive: true,
});

const areaNorth = await models.ServiceArea.create({ name: `North ${suffix}`, normalizedName: `north-${suffix}` });
const areaSouth = await models.ServiceArea.create({ name: `South ${suffix}`, normalizedName: `south-${suffix}` });

const now = new Date();
const currentMonth = now.toISOString().slice(0, 7);
const requestBase = {
  wasteDetails: "Analytics fixture", preferredPickupDate: new Date(now.getTime() + 86_400_000), preferredPickupTime: "09:00",
};

const makeRequest = (data: Record<string, unknown>) =>
  models.CollectionRequest.create({
    ...requestBase, wasteCategory: plastics._id, quantity: 1, unit: "kg", pickupAddress: "Analytics Test Address", collectionStatus: "REQUESTED", ...data,
  });

// Customer 1 (owner) requests:
// R1: COMPLETED, assigned operator, North area, 2 items: plastics 10kg collected (6 recycled, 4 non-recyclable, Center A), paper 5kg collected (5 recycled, 0 non, Center B)
const processedEarly = new Date(now.getTime() - 2_000);
const processedMid = new Date(now.getTime() - 1_000);
const r1 = await makeRequest({
  customer: customer._id, assignedOperator: operator._id, serviceArea: areaNorth._id, collectionStatus: "COMPLETED",
  collectedAt: now, items: [
    { wasteCategory: plastics._id, quantity: 10, unit: "kg", actualCollectedWeight: 10, recyclableQuantity: 6, nonRecyclableQuantity: 4, processingStatus: "PROCESSED", processedAt: processedEarly, recyclingCenterName: "Center A" },
    { wasteCategory: paper._id, quantity: 5, unit: "kg", actualCollectedWeight: 5, recyclableQuantity: 5, nonRecyclableQuantity: 0, processingStatus: "PROCESSED", processedAt: processedMid, recyclingCenterName: "Center B" },
  ],
});
// R2: PAID, assigned operator, South area, legacy single category (no items) => 3kg glass collected
const r2 = await makeRequest({
  customer: customer._id, assignedOperator: operator._id, serviceArea: areaSouth._id, wasteCategory: glass._id,
  collectionStatus: "PAID", items: [
    { wasteCategory: glass._id, quantity: 3, unit: "kg", actualCollectedWeight: 3, recyclableQuantity: 2, nonRecyclableQuantity: 1, processingStatus: "PROCESSED", processedAt: now, recyclingCenterName: "Center A" },
  ],
});
  // R3: REQUESTED, unassigned, no area, no collected weight
await makeRequest({ customer: customer._id, collectionStatus: "REQUESTED", serviceArea: null });
// Customer 2 request: should not appear in customer 1 analytics, but should in admin/operator.
await makeRequest({
  customer: otherCustomer._id, assignedOperator: operator._id, serviceArea: areaNorth._id, collectionStatus: "SCHEDULED",
  items: [{ wasteCategory: paper._id, quantity: 4, unit: "kg", actualCollectedWeight: 4, recyclableQuantity: 4, nonRecyclableQuantity: 0, processingStatus: "PROCESSED", processedAt: now, recyclingCenterName: "Center C" }],
});
// A request assigned to a different operator.
await makeRequest({
  customer: otherCustomer._id, assignedOperator: otherOperator._id, collectionStatus: "COMPLETED",
  items: [{ wasteCategory: plastics._id, quantity: 7, unit: "kg", actualCollectedWeight: 7, recyclableQuantity: 3, nonRecyclableQuantity: 4, processingStatus: "PROCESSED", processedAt: now, recyclingCenterName: "Center A" }],
});

// Payments: customer 1 has SUCCEEDED 40 and FAILED 99; customer 2 has SUCCEEDED 50.
// Fixture payments for different customers share a request, so drop the
// production one-active-payment-per-request unique index for this test DB.
await models.Payment.collection.dropIndex("uniq_active_payment_per_collection_request").catch(() => undefined);
await models.Payment.create({ collectionRequest: r1._id, customer: customer._id, amount: 40, currency: "USD", paymentStatus: "SUCCEEDED", paidAt: now });
await models.Payment.create({ collectionRequest: r2._id, customer: customer._id, amount: 99, currency: "USD", paymentStatus: "FAILED" });
await models.Payment.create({ collectionRequest: r1._id, customer: otherCustomer._id, amount: 50, currency: "USD", paymentStatus: "SUCCEEDED", paidAt: now });

test("analytics endpoints require the matching role", async () => {
  assert.equal((await api("GET", "/api/admin/analytics")).status, 401);
  assert.equal((await api("GET", "/api/admin/analytics", customerToken)).status, 403);
  assert.equal((await api("GET", "/api/customer/analytics", adminToken)).status, 403);
  assert.equal((await api("GET", "/api/operator/analytics", customerToken)).status, 403);
  assert.equal((await api("GET", "/api/customer/analytics", customerToken)).status, 200);
  assert.equal((await api("GET", "/api/operator/analytics", operatorToken)).status, 200);
  assert.equal((await api("GET", "/api/admin/analytics", adminToken)).status, 200);
});

test("admin analytics aggregates real records across all metrics", async () => {
  const res = await api<any>("GET", "/api/admin/analytics", adminToken);
  assert.equal(res.status, 200);
  const data = res.body.data;

  // Total collected = 10 + 5 + 3 + 4 + 7 = 29; recycled = 6 + 5 + 2 + 4 + 3 = 20; non-recyclable = 4 + 0 + 1 + 0 + 4 = 9
  assert.equal(data.summary.totalWasteCollected, 29);
  assert.equal(data.summary.totalRecycledWaste, 20);
  assert.equal(data.summary.totalNonRecyclableWaste, 9);

  // Verified revenue only (SUCCEEDED): 40 + 50 = 90; FAILED excluded.
  assert.equal(data.summary.totalRevenue, 90);
  const currentRevenue = data.monthlyRevenue.find((m: any) => m.month === currentMonth);
  assert.ok(currentRevenue, "current month present in monthlyRevenue");
  assert.equal(currentRevenue.amount, 90);
  assert.equal(data.monthlyRevenue.length, 6);

  const currentWaste = data.monthlyWasteCollected.find((m: any) => m.month === currentMonth);
  assert.ok(currentWaste);
  assert.equal(currentWaste.amount, 29);
  assert.equal(data.monthlyWasteCollected.length, 6);

  // Status distribution
  const statusMap = new Map(data.statusBreakdown.map((s: any) => [s.status, s.count]));
  assert.equal(statusMap.get("COMPLETED"), 2);
  assert.equal(statusMap.get("PAID"), 1);
  assert.equal(statusMap.get("REQUESTED"), 1);
  assert.equal(statusMap.get("SCHEDULED"), 1);

  // Category breakdown: plastics 10+7=17, paper 5+4=9, glass 3
  const catById = new Map(data.categoryBreakdown.map((c: any) => [c.categoryId, c]));
  const plasticRow: any = catById.get(String(plastics._id));
  const paperRow: any = catById.get(String(paper._id));
  const glassRow: any = catById.get(String(glass._id));
  assert.equal(plasticRow.collectedWeight, 17);
  assert.equal(plasticRow.categoryName, `Analytics Plastics ${suffix}`);
  assert.equal(paperRow.collectedWeight, 9);
  assert.equal(glassRow.collectedWeight, 3);

  // Area-wise collection statistics
  const areaByName = new Map(data.areaBreakdown.map((a: any) => [a.areaName, a]));
  const north: any = areaByName.get(`North ${suffix}`);
  const south: any = areaByName.get(`South ${suffix}`);
  // North: R1 (10 + 5) + otherCustomer's scheduled request (4) = 19 over 2 requests.
  assert.equal(north.collectedWeight, 19);
  assert.equal(north.requestCount, 2);
  assert.equal(south.collectedWeight, 3);
  assert.equal(south.requestCount, 1);
  assert.ok(areaByName.has("Unassigned area"));

  // Recycling center performance
  const centerByName = new Map(data.recyclingCenterPerformance.map((c: any) => [c.centerName, c]));
  const centerA: any = centerByName.get("Center A");
  assert.equal(centerA.processedItems, 3);
  assert.equal(centerA.recycledQuantity, 6 + 2 + 3);
  assert.equal(centerA.nonRecyclableQuantity, 4 + 1 + 4);
  assert.equal(centerA.totalProcessedQuantity, 20);
  assert.ok(centerA.lastProcessedAt);
  const centerB: any = centerByName.get("Center B");
  assert.equal(centerB.processedItems, 1);
  assert.equal(centerB.totalProcessedQuantity, 5);
});

test("customer analytics are scoped to the customer's own records only", async () => {
  const res = await api<any>("GET", "/api/customer/analytics", customerToken);
  assert.equal(res.status, 200);
  const data = res.body.data;

  // Own requests: R1 (10+5) + R2 (3) + R3 (0) = 18 collected; recycled 6+5+2=13; non-recyclable 4+0+1=5
  assert.equal(data.summary.totalRequests, 3);
  assert.equal(data.summary.completedRequests, 1);
  assert.equal(data.summary.pendingRequests, 1);
  assert.equal(data.summary.totalWasteCollected, 18);
  assert.equal(data.summary.totalRecycled, 13);
  assert.equal(data.summary.totalNonRecyclable, 5);
  // Own verified payments only: 40 (FAILED 99 excluded)
  assert.equal(data.summary.totalPaid, 40);
  const currentRevenue = data.monthlyRevenue.find((m: any) => m.month === currentMonth);
  assert.equal(currentRevenue.amount, 40);

  // Other customer's 4kg paper / 50 payment must not leak in.
  const catById = new Map(data.categoryBreakdown.map((c: any) => [c.categoryId, c]));
  assert.equal((catById.get(String(paper._id)) as any).recycledQuantity, 5);
  const areaNames = data.areaBreakdown.map((a: any) => a.areaName);
  assert.ok(areaNames.includes(`North ${suffix}`));
  assert.ok(areaNames.includes(`South ${suffix}`));
  const centerNames = data.recyclingCenterPerformance.map((c: any) => c.centerName);
  assert.ok(centerNames.includes("Center A"));
  assert.ok(centerNames.includes("Center B"));
  assert.ok(!centerNames.includes("Center C"));
});

test("operator analytics are scoped to assigned requests only", async () => {
  const res = await api<any>("GET", "/api/operator/analytics", operatorToken);
  assert.equal(res.status, 200);
  const data = res.body.data;
  // Assigned: R1 (15), R2 (3), otherCustomer scheduled (4) = 22 collected; recycled 6+5+2+4=17; non 4+0+1+0=5
  assert.equal(data.summary.totalAssignments, 3);
  assert.equal(data.summary.scheduledAssignments, 1);
  assert.equal(data.summary.completedAssignments, 1);
  assert.equal(data.summary.paidAssignments, 1);
  assert.equal(data.summary.totalCollectedWeight, 22);
  const currentWaste = data.monthlyWasteCollected.find((m: any) => m.month === currentMonth);
  assert.equal(currentWaste.amount, 22);
  const centerNames = data.recyclingCenterPerformance.map((c: any) => c.centerName);
  assert.ok(centerNames.includes("Center A"));
  assert.ok(centerNames.includes("Center C"));
  // The 7kg request assigned to otherOperator must not appear.
  assert.ok(!centerNames.includes("Center D"));
});

test("admin analytics handle an empty database without errors", async () => {
  const freshCustomer = await models.User.create({ name: "Empty Customer", email: `empty-${suffix}@example.com`, emailVerified: true, role: "CUSTOMER" });
  const freshToken = await signToken(freshCustomer._id, freshCustomer.email, "CUSTOMER");
  const res = await api<any>("GET", "/api/customer/analytics", freshToken);
  assert.equal(res.status, 200);
  assert.equal(res.body.data.summary.totalRequests, 0);
  assert.equal(res.body.data.summary.totalWasteCollected, 0);
  assert.equal(res.body.data.summary.totalPaid, 0);
  assert.deepEqual(res.body.data.areaBreakdown, []);
  assert.deepEqual(res.body.data.recyclingCenterPerformance, []);
  assert.equal(res.body.data.monthlyWasteCollected.length, 6);
  assert.equal(res.body.data.monthlyRevenue.length, 6);
});

// --- Notifications ---------------------------------------------------------

test("notifications: list, unread count, mark read, mark all, and ownership isolation", async () => {
  // Start from a clean notification collection so counts are deterministic.
  await models.Notification.deleteMany({});
  await models.Notification.create({
    user: customer._id, title: "Own A", message: "Message A", type: "REQUEST_CREATED", isRead: false,
  });
  await models.Notification.create({
    user: customer._id, title: "Own B", message: "Message B", type: "PAYMENT_COMPLETED", isRead: false,
  });
  await models.Notification.create({
    user: customer._id, title: "Own C", message: "Message C", type: "PAYMENT_COMPLETED", isRead: true, readAt: new Date(),
  });
  const otherNotification = await models.Notification.create({
    user: otherCustomer._id, title: "Other", message: "Other message", type: "REQUEST_CREATED", isRead: false,
  });

  const count = await api<any>("GET", "/api/notifications/unread-count", customerToken);
  assert.equal(count.status, 200);
  assert.equal(count.body.data.unreadCount, 2);

  const otherCount = await api<any>("GET", "/api/notifications/unread-count", otherCustomerToken);
  assert.equal(otherCount.body.data.unreadCount, 1);

  const list = await api<any>("GET", "/api/notifications?limit=10", customerToken);
  assert.equal(list.status, 200);
  assert.equal(list.body.data.pagination.total, 3);
  assert.equal(list.body.data.unreadCount, 2);
  assert.ok(list.body.data.notifications.every((n: any) => n.title.startsWith("Own")));

  const unreadOnly = await api<any>("GET", "/api/notifications?unreadOnly=true", customerToken);
  assert.equal(unreadOnly.body.data.pagination.total, 2);

  // Cannot mark another user's notification as read.
  const steal = await api("PATCH", `/api/notifications/${otherNotification._id}/read`, customerToken);
  assert.equal(steal.status, 404);
  const stillUnread = await models.Notification.findById(otherNotification._id).lean();
  assert.equal(stillUnread?.isRead, false);

  // Mark own notification read -> unread count drops.
  const target = list.body.data.notifications.find((n: any) => !n.isRead);
  const marked = await api<any>("PATCH", `/api/notifications/${target.id}/read`, customerToken);
  assert.equal(marked.status, 200);
  assert.equal(marked.body.data.isRead, true);
  const afterOne = await api<any>("GET", "/api/notifications/unread-count", customerToken);
  assert.equal(afterOne.body.data.unreadCount, 1);

  // Mark all read only affects own notifications.
  const markAll = await api<any>("PATCH", "/api/notifications/read-all", customerToken);
  assert.equal(markAll.status, 200);
  assert.equal(markAll.body.data.updatedCount, 1);
  const afterAll = await api<any>("GET", "/api/notifications/unread-count", customerToken);
  assert.equal(afterAll.body.data.unreadCount, 0);
  const otherStill = await api<any>("GET", "/api/notifications/unread-count", otherCustomerToken);
  assert.equal(otherStill.body.data.unreadCount, 1);

  // Invalid ids are rejected.
  const badId = await api("PATCH", "/api/notifications/not-an-id/read", customerToken);
  assert.equal(badId.status, 400);

  // Unauthenticated requests are rejected.
  assert.equal((await api("GET", "/api/notifications/unread-count")).status, 401);
});

// --- Operators directory sort/filter ----------------------------------------

test("admin operators directory supports sort and active filters", async () => {
  const q = `/api/admin/operators?search=${encodeURIComponent(suffix)}`;
  const nameAsc = await api<any>("GET", `${q}&sort=name_asc`, adminToken);
  assert.equal(nameAsc.status, 200);
  assert.deepEqual(nameAsc.body.data.operators.map((o: any) => o.name), ["Ina Operator", "Owen Operator", "Zed Operator"]);

  const nameDesc = await api<any>("GET", `${q}&sort=name_desc`, adminToken);
  assert.deepEqual(nameDesc.body.data.operators.map((o: any) => o.name), ["Zed Operator", "Owen Operator", "Ina Operator"]);

  const activeOnly = await api<any>("GET", `${q}&active=true&sort=name_asc`, adminToken);
  assert.deepEqual(activeOnly.body.data.operators.map((o: any) => o.name), ["Owen Operator", "Zed Operator"]);

  const inactiveOnly = await api<any>("GET", `${q}&active=false&sort=name_asc`, adminToken);
  assert.deepEqual(inactiveOnly.body.data.operators.map((o: any) => o.name), ["Ina Operator"]);

  const invalidSort = await api("GET", `${q}&sort=random`, adminToken);
  assert.equal(invalidSort.status, 400);
});

// --- Customer payments / recycling results sort -----------------------------

test("customer payments and recycling results support date sorting", async () => {
  const newest = await api<any>("GET", "/api/customer/payments?sort=newest", customerToken);
  assert.equal(newest.status, 200);
  assert.equal(newest.body.data.payments.length, 2);
  assert.equal(newest.body.data.payments[0].amount, 99);

  const oldest = await api<any>("GET", "/api/customer/payments?sort=oldest", customerToken);
  assert.equal(oldest.status, 200);
  assert.equal(oldest.body.data.payments[0].amount, 40);

  const invalid = await api("GET", "/api/customer/payments?sort=bogus", customerToken);
  assert.equal(invalid.status, 400);

  const resultsNewest = await api<any>("GET", "/api/customer/recycling-results?sort=newest", customerToken);
  assert.equal(resultsNewest.status, 200);
  assert.equal(resultsNewest.body.data.results.length, 3);
  const resultsOldest = await api<any>("GET", "/api/customer/recycling-results?sort=oldest", customerToken);
  assert.equal(resultsOldest.status, 200);
  assert.equal(resultsOldest.body.data.results.length, 3);
  // Fixtures were processed at three distinct timestamps (r2 at `now`,
  // r1/paper at now-1s, r1/plastics at now-2s), so newest and oldest are exact
  // reverses and pagination is applied after sorting.
  const keysNewest = resultsNewest.body.data.results.map((r: any) => `${r.requestId}:${r.categoryId}`);
  const keysOldest = resultsOldest.body.data.results.map((r: any) => `${r.requestId}:${r.categoryId}`);
  assert.deepEqual(keysOldest, [...keysNewest].reverse());
  const newestTimes = resultsNewest.body.data.results.map((r: any) => new Date(r.processedAt).getTime());
  assert.ok(newestTimes[0] >= newestTimes[1] && newestTimes[1] >= newestTimes[2]);

  const paged = await api<any>("GET", "/api/customer/recycling-results?sort=oldest&page=1&limit=1", customerToken);
  assert.equal(paged.body.data.results.length, 1);
  assert.equal(`${paged.body.data.results[0].requestId}:${paged.body.data.results[0].categoryId}`, keysOldest[0]);
  assert.equal(paged.body.data.pagination.total, 3);
  assert.equal(paged.body.data.pagination.totalPages, 3);
});
