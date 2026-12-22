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

process.env.STRIPE_SECRET_KEY ||= "sk_test_ecocycle_operator";
process.env.STRIPE_WEBHOOK_SECRET ||= "whsec_ecocycle_operator";
process.env.STRIPE_CURRENCY ||= "USD";
process.env.CLIENT_URL ||= "http://localhost:3000";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const publicJwk = await exportJWK(publicKey);
const keyId = `operator-test-${randomUUID()}`;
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

const testDbName = `ecocycle_operator_${randomUUID().replaceAll("-", "").slice(0, 8)}`;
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

interface Envelope<T> { success: boolean; message: string; data?: T; }
const readJson = async <T,>(r: globalThis.Response): Promise<T> => JSON.parse(await r.text()) as T;
const dataOf = <T,>(b: Envelope<T>): T => { assert.ok(b.data); return b.data; };
const signToken = async (id: Types.ObjectId, email: string, role: string): Promise<string> =>
  new SignJWT({ email, role }).setProtectedHeader({ alg: "EdDSA", kid: keyId }).setSubject(String(id)).setIssuer(authUrl).setAudience(authUrl).setIssuedAt().setExpirationTime("1h").sign(privateKey);
const api = async <T,>(method: string, path: string, token?: string, body?: unknown) => {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, body: await readJson<Envelope<T>>(response) };
};

const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
const customer = await models.User.create({ name: "Olga OperatorCustomer", email: `olga-${suffix}@example.com`, emailVerified: true, role: "CUSTOMER" });
const admin = await models.User.create({ name: "Ada Admin", email: `ada-${suffix}@example.com`, emailVerified: true, role: "ADMIN" });
const operator = await models.User.create({ name: "Owen Operator", email: `owen-${suffix}@example.com`, emailVerified: true, role: "OPERATOR", isActive: true });
const otherOperator = await models.User.create({ name: "Ola OtherOperator", email: `ola-${suffix}@example.com`, emailVerified: true, role: "OPERATOR", isActive: true });
const categoryA = await models.WasteCategory.create({ name: `Paper ${suffix}`, slug: `paper-op-${suffix}`, description: "Paper", acceptedWaste: ["paper"], imageUrl: "https://example.com/a.jpg", pricePerUnit: 10, isActive: true });
const categoryB = await models.WasteCategory.create({ name: `Plastic ${suffix}`, slug: `plastic-op-${suffix}`, description: "Plastic", acceptedWaste: ["plastic"], imageUrl: "https://example.com/b.jpg", pricePerUnit: 4, isActive: true });
const serviceArea = await models.ServiceArea.create({ name: `Area ${suffix}`, normalizedName: `area-op-${suffix}`, description: "Test area", isActive: true });

const customerToken = await signToken(customer._id, customer.email, "CUSTOMER");
const adminToken = await signToken(admin._id, admin.email, "ADMIN");
const operatorToken = await signToken(operator._id, operator.email, "OPERATOR");
const otherOperatorToken = await signToken(otherOperator._id, otherOperator.email, "OPERATOR");

const createPayload = (wasteDetails: string) => ({
  items: [
    { wasteCategory: String(categoryA._id), quantity: 2, unit: "kg" },
    { wasteCategory: String(categoryB._id), quantity: 3, unit: "kg" },
  ],
  serviceArea: String(serviceArea._id),
  wasteDetails,
  pickupAddress: "22 Operator Street, Testville",
  preferredPickupDate: new Date(Date.now() + 86400000).toISOString(),
  preferredPickupTime: "10:00",
});

let requestId = "";
let secondRequestId = "";

test("operator assignment list supports ownership, search, sort, filter, and pagination", async () => {
  const first = await api<any>("POST", "/api/customer/collection-requests", customerToken, createPayload("Searchable operator paperwork"));
  const second = await api<any>("POST", "/api/customer/collection-requests", customerToken, createPayload("Second operator request"));
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  requestId = String(dataOf(first.body).id);
  secondRequestId = String(dataOf(second.body).id);

  for (const id of [requestId, secondRequestId]) {
    const assigned = await api<any>("POST", `/api/admin/collection-requests/${id}/assign`, adminToken, { operatorId: String(operator._id) });
    assert.equal(assigned.status, 200);
    assert.equal(dataOf(assigned.body).collectionStatus, "ASSIGNED");
  }

  const byId = await api<any>("GET", `/api/operator/collection-requests?search=${requestId}`, operatorToken);
  assert.equal(byId.status, 200);
  assert.deepEqual((dataOf(byId.body).assignments as any[]).map((r) => r.id), [requestId]);

  const byText = await api<any>("GET", "/api/operator/collection-requests?search=Searchable", operatorToken);
  assert.equal(byText.status, 200);
  assert.ok((dataOf(byText.body).assignments as any[]).some((r) => r.id === requestId));

  const oldest = await api<any>("GET", "/api/operator/collection-requests?sort=oldest&limit=100", operatorToken);
  assert.equal(oldest.status, 200);
  const ids = (dataOf(oldest.body).assignments as any[]).map((r) => r.id);
  assert.ok(ids.indexOf(requestId) < ids.indexOf(secondRequestId));

  const filtered = await api<any>("GET", "/api/operator/collection-requests?status=ASSIGNED&page=1&limit=1", operatorToken);
  assert.equal(filtered.status, 200);
  assert.equal(dataOf(filtered.body).pagination.limit, 1);

  const otherView = await api<any>("GET", `/api/operator/collection-requests/${requestId}`, otherOperatorToken);
  assert.equal(otherView.status, 404);

  const invalidSort = await api<any>("GET", "/api/operator/collection-requests?sort=sideways", operatorToken);
  assert.equal(invalidSort.status, 400);

  const customerForbidden = await api<any>("GET", "/api/operator/collection-requests", customerToken);
  assert.equal(customerForbidden.status, 403);
});

test("operator schedule and collection operations enforce proof ownership and save real records", async () => {
  const scheduled = await api<any>("POST", `/api/operator/collection-requests/${requestId}/schedule`, operatorToken, {
    confirmedPickupDate: new Date(Date.now() + 86400000).toISOString(),
    confirmedPickupTime: "12:30",
  });
  assert.equal(scheduled.status, 200);
  assert.equal(dataOf(scheduled.body).collectionStatus, "SCHEDULED");

  const scheduleNotification = await models.Notification.findOne({
    user: customer._id,
    relatedRequest: new mongoose.Types.ObjectId(requestId),
    type: "PICKUP_SCHEDULED",
  }).lean();
  assert.ok(scheduleNotification);
  assert.match((scheduleNotification as any).message, /#[0-9A-F]{8}/);
  assert.ok(!(scheduleNotification as any).message.includes(requestId));

  const foreignUrl = "https://res.cloudinary.com/demo/image/upload/foreign-proof.jpg";
  await models.Upload.create({
    owner: otherOperator._id,
    relatedRequest: new mongoose.Types.ObjectId(requestId),
    publicId: `foreign-${suffix}`,
    secureUrl: foreignUrl,
    originalName: "foreign.jpg",
    mimeType: "image/jpeg",
    bytes: 100,
    folder: "ecocycle",
  });

  const foreignProof = await api<any>("POST", `/api/operator/collection-requests/${requestId}/collected-weights`, operatorToken, {
    items: [
      { wasteCategory: String(categoryA._id), actualCollectedWeight: 2 },
      { wasteCategory: String(categoryB._id), actualCollectedWeight: 3 },
    ],
    collectionProofImageUrl: foreignUrl,
  });
  assert.equal(foreignProof.status, 400);

  const ownUrl = "https://res.cloudinary.com/demo/image/upload/own-proof.jpg";
  await models.Upload.create({
    owner: operator._id,
    relatedRequest: new mongoose.Types.ObjectId(requestId),
    publicId: `own-${suffix}`,
    secureUrl: ownUrl,
    originalName: "own.jpg",
    mimeType: "image/jpeg",
    bytes: 100,
    folder: "ecocycle",
  });

  const collected = await api<any>("POST", `/api/operator/collection-requests/${requestId}/collected-weights`, operatorToken, {
    items: [
      { wasteCategory: String(categoryA._id), actualCollectedWeight: 2, collectionNotes: "Paper weighed" },
      { wasteCategory: String(categoryB._id), actualCollectedWeight: 3, collectionNotes: "Plastic weighed" },
    ],
    actualWasteRecordedAt: new Date().toISOString(),
    collectionProofImageUrl: ownUrl,
  });
  assert.equal(collected.status, 200);
  assert.equal(dataOf(collected.body).collectionStatus, "COLLECTED");
  assert.equal(dataOf(collected.body).collectionProofImageUrl, ownUrl);
});

test("operator fee confirmation uses saved prices, notifies customer, and enables checkout state", async () => {
  await models.WasteCategory.updateOne({ _id: categoryA._id }, { $set: { pricePerUnit: 99 } });

  const calculated = await api<any>("POST", `/api/operator/collection-requests/${requestId}/calculate-fee`, operatorToken, {});
  assert.equal(calculated.status, 200);
  const result = dataOf(calculated.body);
  assert.equal(result.finalAmount, 32);
  assert.equal(result.collectionStatus, "AWAITING_PAYMENT");

  const raw = await models.CollectionRequest.findById(requestId).lean();
  assert.equal((raw as any).feeCalculation.totalAmount, 32);
  const lineA = (raw as any).feeCalculation.lineItems.find((line: any) => String(line.wasteCategory) === String(categoryA._id));
  assert.equal(lineA.pricePerUnit, 10);

  const paymentNotification = await models.Notification.findOne({
    user: customer._id,
    relatedRequest: new mongoose.Types.ObjectId(requestId),
    type: "PAYMENT_PENDING",
  }).lean();
  assert.ok(paymentNotification);
  assert.match((paymentNotification as any).message, /#[0-9A-F]{8}/);
  assert.ok(!(paymentNotification as any).message.includes(requestId));
});

test("operator recycling processing and completion require payment and all categories processed", async () => {
  const unpaidProcess = await api<any>("POST", `/api/operator/collection-requests/${requestId}/process-items`, operatorToken, {
    items: [{ wasteCategory: String(categoryA._id), recyclableQuantity: 2, nonRecyclableQuantity: 0 }],
  });
  assert.equal(unpaidProcess.status, 409);

  const earlyComplete = await api<any>("POST", `/api/operator/collection-requests/${requestId}/complete`, operatorToken, {});
  assert.equal(earlyComplete.status, 409);

  await models.CollectionRequest.updateOne(
    { _id: requestId },
    { $set: { paymentStatus: "PAID", collectionStatus: "PAID" } },
  );

  const processed = await api<any>("POST", `/api/operator/collection-requests/${requestId}/process-items`, operatorToken, {
    items: [
      { wasteCategory: String(categoryA._id), recyclableQuantity: 1.5, nonRecyclableQuantity: 0.5, processingNotes: "Sorted paper" },
      { wasteCategory: String(categoryB._id), recyclableQuantity: 2, nonRecyclableQuantity: 1, recyclingCenterName: "Test center" },
    ],
  });
  assert.equal(processed.status, 200);
  assert.ok((dataOf(processed.body).items as any[]).every((item) => item.processingStatus === "PROCESSED"));

  const completed = await api<any>("POST", `/api/operator/collection-requests/${requestId}/complete`, operatorToken, {});
  assert.equal(completed.status, 200);
  assert.equal(dataOf(completed.body).collectionStatus, "COMPLETED");

  const raw = await models.CollectionRequest.findById(requestId).lean();
  assert.equal((raw as any).collectionStatus, "COMPLETED");

  const completionNotification = await models.Notification.findOne({
    user: customer._id,
    relatedRequest: new mongoose.Types.ObjectId(requestId),
    type: "RECYCLING_COMPLETED",
  }).lean();
  assert.ok(completionNotification);
  assert.match((completionNotification as any).message, /#[0-9A-F]{8}/);
  assert.ok(!(completionNotification as any).message.includes(requestId));

  const otherComplete = await api<any>("POST", `/api/operator/collection-requests/${secondRequestId}/complete`, otherOperatorToken, {});
  assert.equal(otherComplete.status, 404);
});

test("operator analytics reports summary counts from the operator's own records", async () => {
  const analytics = await api<any>("GET", "/api/operator/analytics", operatorToken);
  assert.equal(analytics.status, 200);
  const summary = dataOf(analytics.body).summary;
  assert.equal(summary.totalAssignments, 2);
  assert.equal(summary.completedAssignments, 1);
  assert.equal(summary.newAssignments, 1);
  assert.equal(typeof summary.scheduledAssignments, "number");
  assert.equal(summary.totalCollectedWeight, 5);
});
