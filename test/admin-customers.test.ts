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

process.env.STRIPE_SECRET_KEY ||= "sk_test_ecocycle_customers";
process.env.STRIPE_WEBHOOK_SECRET ||= "whsec_ecocycle_customers";
process.env.STRIPE_CURRENCY ||= "USD";
process.env.CLIENT_URL ||= "http://localhost:3000";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const publicJwk = await exportJWK(publicKey);
const keyId = `customers-test-${randomUUID()}`;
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

const testDbName = `ecocycle_customers_${randomUUID().replaceAll("-", "").slice(0, 8)}`;
await mongoose.connect(requireEnv("MONGODB_URI"), { dbName: testDbName });
// Await Mongoose index creation up front so background autoIndex never races
// fixture inserts or teardown dropDatabase().
await models.Payment.init();
const apiServer = app.listen(0, "127.0.0.1");
await once(apiServer, "listening");
const address = apiServer.address();
if (!address || typeof address === "string") throw new Error("Unable to start API server");
const baseUrl = `http://127.0.0.1:${address.port}`;

after(async () => {
  // Run every cleanup step even if one fails, and surface any failure afterwards
  // so cleanup errors are never silently swallowed.
  const cleanupErrors: unknown[] = [];
  try {
    await new Promise<void>((resolve, reject) => apiServer.close((e) => (e ? reject(e) : resolve())));
  } catch (error) {
    cleanupErrors.push(error);
  }
  try {
    await mongoose.connection.dropDatabase();
  } catch (error) {
    cleanupErrors.push(error);
  }
  try {
    await mongoose.disconnect();
  } catch (error) {
    cleanupErrors.push(error);
  }
  try {
    await new Promise<void>((resolve, reject) => jwksServer.close((e) => (e ? reject(e) : resolve())));
  } catch (error) {
    cleanupErrors.push(error);
  }
  if (cleanupErrors.length > 0) {
    throw cleanupErrors[0];
  }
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
const customerA = await models.User.create({ name: `Aaa Customer ${suffix}`, email: `aaa-${suffix}@example.com`, emailVerified: true, role: "CUSTOMER", phoneNumber: "+8801700000001", isActive: true });
const customerB = await models.User.create({ name: `Bbb Customer ${suffix}`, email: `bbb-${suffix}@example.com`, emailVerified: true, role: "CUSTOMER", phoneNumber: "+8801700000002", isActive: true });
const customerC = await models.User.create({ name: `Ccc Customer ${suffix}`, email: `ccc-${suffix}@example.com`, emailVerified: true, role: "CUSTOMER", phoneNumber: "+8801700000003", isActive: false });
// Ensure distinct createdAt values so sort assertions are deterministic.
const base = Date.now();
await models.User.collection.updateOne({ _id: customerA._id }, { $set: { createdAt: new Date(base - 3 * 60_000) } });
await models.User.collection.updateOne({ _id: customerB._id }, { $set: { createdAt: new Date(base - 2 * 60_000) } });
await models.User.collection.updateOne({ _id: customerC._id }, { $set: { createdAt: new Date(base - 1 * 60_000) } });

const adminToken = await signToken(admin._id, admin.email, "ADMIN");
const operatorToken = await signToken(operator._id, operator.email, "OPERATOR");
const customerToken = await signToken(customerA._id, customerA.email, "CUSTOMER");

// Request + payment records for stats assertions.
const reqFields = {
  wasteCategory: new mongoose.Types.ObjectId(), quantity: 2, unit: "kg" as const,
  wasteDetails: "Test waste details", preferredPickupDate: new Date(Date.now() + 86_400_000), preferredPickupTime: "10:00",
};
const reqA1 = await models.CollectionRequest.create({
  ...reqFields, customer: customerA._id, pickupAddress: "1 Test Road", collectionStatus: "COMPLETED",
});
await models.CollectionRequest.create({
  ...reqFields, customer: customerA._id, pickupAddress: "2 Test Road", collectionStatus: "REQUESTED",
});
const reqBApproved = await models.CollectionRequest.create({
  ...reqFields, customer: customerB._id, pickupAddress: "3 Test Road", collectionStatus: "APPROVED",
});
await models.Payment.create({
  collectionRequest: reqA1._id, customer: customerA._id, amount: 12.5, currency: "USD", paymentStatus: "SUCCEEDED", paidAt: new Date(),
});
await models.Payment.create({
  collectionRequest: reqA1._id, customer: customerA._id, amount: 99, currency: "USD", paymentStatus: "FAILED",
});
// Payments for the payments-sort assertions live on customerB's requests so
// every request has at most one payment covered by the production
// "one active payment per request" unique index (which stays enabled).
const payRequest = await models.CollectionRequest.create({
  ...reqFields, customer: customerB._id, pickupAddress: "4 Test Road", collectionStatus: "AWAITING_PAYMENT",
});

test("admin customers endpoints require ADMIN role", async () => {
  assert.equal((await api("GET", "/api/admin/customers")).status, 401);
  assert.equal((await api("GET", "/api/admin/customers", customerToken)).status, 403);
  assert.equal((await api("GET", "/api/admin/customers", operatorToken)).status, 403);
  assert.equal((await api("GET", `/api/admin/customers/${customerA._id}`, operatorToken)).status, 403);
});

test("admin customers list returns only customers with stats and supports search, status, sort, and pagination", async () => {
  // Default (no status param) shows active accounts only.
  const all = await api<any>("GET", `/api/admin/customers?search=${encodeURIComponent(suffix)}&limit=10`, adminToken);
  assert.equal(all.status, 200);
  const names = all.body.data.customers.map((c: any) => c.name);
  assert.equal(all.body.data.pagination.total, 2);
  assert.ok(names.every((n: string) => n.includes(suffix)));
  assert.ok(!names.includes(admin.name));
  assert.ok(!names.includes(operator.name));

  // newest first (default): B (more recent) -> A
  assert.deepEqual(names, [`Bbb Customer ${suffix}`, `Aaa Customer ${suffix}`]);

  const allStatuses = await api<any>("GET", `/api/admin/customers?search=${encodeURIComponent(suffix)}&status=all&sort=newest`, adminToken);
  assert.equal(allStatuses.body.data.pagination.total, 3);
  assert.deepEqual(allStatuses.body.data.customers.map((c: any) => c.name), [`Ccc Customer ${suffix}`, `Bbb Customer ${suffix}`, `Aaa Customer ${suffix}`]);

  const oldest = await api<any>("GET", `/api/admin/customers?search=${encodeURIComponent(suffix)}&status=all&sort=oldest`, adminToken);
  assert.deepEqual(oldest.body.data.customers.map((c: any) => c.name), [`Aaa Customer ${suffix}`, `Bbb Customer ${suffix}`, `Ccc Customer ${suffix}`]);

  const nameAsc = await api<any>("GET", `/api/admin/customers?search=${encodeURIComponent(suffix)}&status=all&sort=name_asc`, adminToken);
  assert.deepEqual(nameAsc.body.data.customers.map((c: any) => c.name), [`Aaa Customer ${suffix}`, `Bbb Customer ${suffix}`, `Ccc Customer ${suffix}`]);

  const nameDesc = await api<any>("GET", `/api/admin/customers?search=${encodeURIComponent(suffix)}&status=all&sort=name_desc`, adminToken);
  assert.deepEqual(nameDesc.body.data.customers.map((c: any) => c.name), [`Ccc Customer ${suffix}`, `Bbb Customer ${suffix}`, `Aaa Customer ${suffix}`]);

  // status filters
  const active = await api<any>("GET", `/api/admin/customers?search=${encodeURIComponent(suffix)}&status=active`, adminToken);
  assert.equal(active.body.data.pagination.total, 2);
  assert.deepEqual(active.body.data.customers.map((c: any) => c.name).sort(), [`Aaa Customer ${suffix}`, `Bbb Customer ${suffix}`].sort());

  const inactive = await api<any>("GET", `/api/admin/customers?search=${encodeURIComponent(suffix)}&status=inactive`, adminToken);
  assert.equal(inactive.body.data.pagination.total, 1);
  assert.equal(inactive.body.data.customers[0].name, `Ccc Customer ${suffix}`);
  assert.equal(inactive.body.data.customers[0].isActive, false);

  // search by email and phone (active-only default: C is inactive so widen with status=all)
  const byEmail = await api<any>("GET", `/api/admin/customers?search=${encodeURIComponent(`bbb-${suffix}`)}`, adminToken);
  assert.equal(byEmail.body.data.pagination.total, 1);
  assert.equal(byEmail.body.data.customers[0].email, `bbb-${suffix}@example.com`);

  const byPhone = await api<any>("GET", `/api/admin/customers?search=${encodeURIComponent("+8801700000003")}&status=all`, adminToken);
  assert.equal(byPhone.body.data.pagination.total, 1);
  assert.equal(byPhone.body.data.customers[0].name, `Ccc Customer ${suffix}`);

  // stats
  const statsA = all.body.data.customers.find((c: any) => c.id === String(customerA._id)).stats;
  assert.equal(statsA.totalRequests, 2);
  assert.equal(statsA.completedRequests, 1);
  assert.equal(statsA.totalPaid, 12.5);

  // requests_desc sort: A has 2 requests, B has 2 (approved + payment-sort fixture), C has 0.
  const byRequests = await api<any>("GET", `/api/admin/customers?search=${encodeURIComponent(suffix)}&status=all&sort=requests_desc`, adminToken);
  const byRequestIds = byRequests.body.data.customers.map((c: any) => c.id);
  assert.equal(byRequestIds[2], String(customerC._id));
  assert.deepEqual(byRequestIds.slice(0, 2).sort(), [String(customerA._id), String(customerB._id)].sort());
  assert.equal(byRequests.body.data.customers[2].stats.totalRequests, 0);
  const counts = byRequests.body.data.customers.map((c: any) => c.stats.totalRequests);
  assert.deepEqual(counts, [2, 2, 0]);

  // requests_asc sort reverses the order across the full result set.
  const byRequestsAsc = await api<any>("GET", `/api/admin/customers?search=${encodeURIComponent(suffix)}&status=all&sort=requests_asc`, adminToken);
  assert.equal(byRequestsAsc.body.data.customers[0].id, String(customerC._id));

  // request-volume sort is applied before pagination (page 1 of limit 1 has the top customer).
  const topPage = await api<any>("GET", `/api/admin/customers?search=${encodeURIComponent(suffix)}&status=all&sort=requests_desc&page=1&limit=1`, adminToken);
  assert.equal(topPage.body.data.customers.length, 1);
  assert.equal(topPage.body.data.customers[0].stats.totalRequests, 2);

  // pagination
  const page1 = await api<any>("GET", `/api/admin/customers?search=${encodeURIComponent(suffix)}&status=all&sort=name_asc&page=1&limit=2`, adminToken);
  assert.equal(page1.body.data.customers.length, 2);
  assert.equal(page1.body.data.pagination.totalPages, 2);
  assert.equal(page1.body.data.pagination.total, 3);
  assert.equal(page1.body.data.pagination.hasNext, true);
  const page2 = await api<any>("GET", `/api/admin/customers?search=${encodeURIComponent(suffix)}&status=all&sort=name_asc&page=2&limit=2`, adminToken);
  assert.equal(page2.body.data.customers.length, 1);
  assert.equal(page2.body.data.customers[0].name, `Ccc Customer ${suffix}`);
  assert.equal(page2.body.data.pagination.hasNext, false);

  // empty result
  const none = await api<any>("GET", `/api/admin/customers?search=${encodeURIComponent("no-such-customer-xyz")}`, adminToken);
  assert.equal(none.status, 200);
  assert.equal(none.body.data.customers.length, 0);
  assert.equal(none.body.data.pagination.total, 0);
});

test("admin customers validation rejects invalid query params and ids", async () => {
  assert.equal((await api("GET", "/api/admin/customers?sort=drop_table", adminToken)).status, 400);
  assert.equal((await api("GET", "/api/admin/customers?status=bogus", adminToken)).status, 400);
  assert.equal((await api("GET", "/api/admin/customers?limit=1000", adminToken)).status, 400);
  assert.equal((await api("GET", "/api/admin/customers/not-an-object-id", adminToken)).status, 400);
});

test("admin customers detail returns a single customer and 404 for non-customers or unknown ids", async () => {
  const detail = await api<any>("GET", `/api/admin/customers/${customerA._id}`, adminToken);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.data.name, `Aaa Customer ${suffix}`);
  assert.equal(detail.body.data.stats.totalRequests, 2);

  const adminAsCustomer = await api("GET", `/api/admin/customers/${admin._id}`, adminToken);
  assert.equal(adminAsCustomer.status, 404);

  const unknown = await api("GET", `/api/admin/customers/${new mongoose.Types.ObjectId()}`, adminToken);
  assert.equal(unknown.status, 404);
});

// --- Payments sort ---------------------------------------------------------

const payCustomer = customerB._id;
await models.Payment.deleteMany({ customer: payCustomer });
const mkPayment = (collectionRequestId: Types.ObjectId, amount: number, status: "PENDING" | "SUCCEEDED" | "FAILED", offsetMs: number) =>
  models.Payment.create({
    collectionRequest: collectionRequestId, customer: payCustomer, amount, currency: "USD", paymentStatus: status,
    createdAt: new Date(base + offsetMs),
  });
// SUCCEEDED and FAILED share payRequest (only SUCCEEDED is in the partial unique
// index); PENDING uses the distinct reqBApproved request so no two covered
// payments share a collectionRequest. All creates are explicitly awaited.
await mkPayment(payRequest._id, 30, "SUCCEEDED", -30_000);
await mkPayment(reqBApproved._id, 10, "PENDING", -10_000);
await mkPayment(payRequest._id, 20, "FAILED", -20_000);

test("admin payments list supports sorting and rejects unknown sort values", async () => {
  const baseQuery = `/api/admin/payments?search=${encodeURIComponent(String(payCustomer))}`;
  const newest = await api<any>("GET", baseQuery, adminToken);
  assert.equal(newest.status, 200);
  const ids = newest.body.data.payments.map((p: any) => p.amount);
  assert.equal(newest.body.data.pagination.total, 3);
  assert.deepEqual(ids, [10, 20, 30]);

  const oldest = await api<any>("GET", `${baseQuery}&sort=oldest`, adminToken);
  assert.deepEqual(oldest.body.data.payments.map((p: any) => p.amount), [30, 20, 10]);

  const amountDesc = await api<any>("GET", `${baseQuery}&sort=amount_desc`, adminToken);
  assert.deepEqual(amountDesc.body.data.payments.map((p: any) => p.amount), [30, 20, 10]);

  const amountAsc = await api<any>("GET", `${baseQuery}&sort=amount_asc`, adminToken);
  assert.deepEqual(amountAsc.body.data.payments.map((p: any) => p.amount), [10, 20, 30]);

  const invalid = await api("GET", `${baseQuery}&sort=hack`, adminToken);
  assert.equal(invalid.status, 400);

  // Filter by status still narrows the total.
  const succeeded = await api<any>("GET", `${baseQuery}&paymentStatus=SUCCEEDED&sort=amount_desc`, adminToken);
  assert.equal(succeeded.body.data.pagination.total, 1);
  assert.equal(succeeded.body.data.payments[0].amount, 30);
});

test("admin payments endpoints remain ADMIN-only", async () => {
  assert.equal((await api("GET", "/api/admin/payments", customerToken)).status, 403);
  assert.equal((await api("GET", "/api/admin/payments", operatorToken)).status, 403);
});
