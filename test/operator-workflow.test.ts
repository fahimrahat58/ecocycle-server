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
  additionalNotes: `Customer note: ${wasteDetails}`,
});

let requestId = "";
let secondRequestId = "";
const activeCenterName = `Green Loop Center ${suffix}`;
const recyclingCenter = await models.RecyclingCenter.create({
  name: activeCenterName,
  normalizedName: `green loop center ${suffix}`,
  address: "1 Loop Road",
  isActive: true,
});
  const inactiveCenter = await models.RecyclingCenter.create({
    name: `Closed Center ${suffix}`,
    normalizedName: `closed center ${suffix}`,
    isActive: false,
  });

test("operator assignment list supports ownership, search, sort, filter, and pagination", async () => {
  const first = await api<any>("POST", "/api/customer/collection-requests", customerToken, createPayload("Searchable operator paperwork"));
  const second = await api<any>("POST", "/api/customer/collection-requests", customerToken, createPayload("Second operator request"));
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  requestId = String(dataOf(first.body).id);
  secondRequestId = String(dataOf(second.body).id);

  for (const id of [requestId, secondRequestId]) {
    // Step 2: approval requires assigning an active operator -> APPROVED.
    const approved = await api<any>("POST", `/api/admin/collection-requests/${id}/approve`, adminToken, { operatorId: String(operator._id) });
    assert.equal(approved.status, 200);
    assert.equal(dataOf(approved.body).collectionStatus, "APPROVED");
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

  const filtered = await api<any>("GET", "/api/operator/collection-requests?status=APPROVED&page=1&limit=1", operatorToken);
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

  // Collection before the scheduled time is rejected by the server-authoritative check.
  const earlyCollect = await api<any>("POST", `/api/operator/collection-requests/${requestId}/collected-weights`, operatorToken, {
    items: [
      { wasteCategory: String(categoryA._id), actualCollectedWeight: 2 },
      { wasteCategory: String(categoryB._id), actualCollectedWeight: 3 },
    ],
  });
  assert.equal(earlyCollect.status, 403);
  assert.equal((await models.CollectionRequest.findById(requestId).lean())!.collectionStatus, "SCHEDULED");

  // Simulate the scheduled pickup time having arrived.
  await models.CollectionRequest.updateOne(
    { _id: requestId },
    { $set: { confirmedPickupDate: new Date(Date.now() - 86_400_000) } },
  );

  const collected = await api<any>("POST", `/api/operator/collection-requests/${requestId}/collected-weights`, operatorToken, {
    items: [
      { wasteCategory: String(categoryA._id), actualCollectedWeight: 2, collectionNotes: "Paper weighed" },
      { wasteCategory: String(categoryB._id), actualCollectedWeight: 3, collectionNotes: "Plastic weighed" },
    ],
    actualWasteRecordedAt: new Date().toISOString(),
    collectionProofImageUrl: ownUrl,
  });
  assert.equal(collected.status, 200);
  // Steps 4+5 happen atomically: collected weights -> backend fee -> AWAITING_PAYMENT.
  assert.equal(dataOf(collected.body).collectionStatus, "AWAITING_PAYMENT");
  assert.equal(dataOf(collected.body).paymentStatus, "UNPAID");
  assert.equal(dataOf(collected.body).finalAmount, 32); // 2*10 + 3*4 using saved snapshots
  assert.equal(dataOf(collected.body).collectionProofImageUrl, ownUrl);
  assert.equal(dataOf(collected.body).feeCalculation?.basis, "ACTUAL_COLLECTED_WEIGHT");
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
  // Collection already emitted PAYMENT_PENDING once; recalculation must not duplicate it.
  assert.equal(
    await models.Notification.countDocuments({
      user: customer._id,
      relatedRequest: new mongoose.Types.ObjectId(requestId),
      type: "PAYMENT_PENDING",
    }),
    1,
  );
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
      { wasteCategory: String(categoryB._id), recyclableQuantity: 2, nonRecyclableQuantity: 1, recyclingCenterName: activeCenterName },
    ],
  });
  assert.equal(processed.status, 200);
  assert.ok((dataOf(processed.body).items as any[]).every((item) => item.processingStatus === "PROCESSED"));

  const completed = await api<any>("POST", `/api/operator/collection-requests/${requestId}/complete`, operatorToken, {});
  assert.equal(completed.status, 200);
  assert.equal(dataOf(completed.body).collectionStatus, "COMPLETED");
  assert.ok(dataOf(completed.body).completedAt, "Completion timestamp must be saved");
  assert.equal(
    await models.Notification.countDocuments({
      user: customer._id,
      relatedRequest: new mongoose.Types.ObjectId(requestId),
      type: "REQUEST_COMPLETED",
    }),
    1,
  );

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
  assert.equal(summary.awaitingPaymentAssignments, 0);
  assert.equal(summary.paidAssignments, 0);
  assert.equal(summary.totalCollectedWeight, 5);
});

test("operator cannot mutate another operator's assignment through any operator endpoint", async () => {
  // secondRequestId is owned by `operator` and still in a mutable APPROVED state.
  const foreignSchedule = await api<any>("POST", `/api/operator/collection-requests/${secondRequestId}/schedule`, otherOperatorToken, {
    confirmedPickupDate: new Date(Date.now() + 86400000).toISOString(),
    confirmedPickupTime: "09:00",
  });
  assert.equal(foreignSchedule.status, 404);

  const foreignStatus = await api<any>("PATCH", `/api/operator/collection-requests/${secondRequestId}/status`, otherOperatorToken, {
    collectionStatus: "IN_PROGRESS",
  });
  assert.equal(foreignStatus.status, 404);

  const foreignWeights = await api<any>("POST", `/api/operator/collection-requests/${secondRequestId}/collected-weights`, otherOperatorToken, {
    items: [{ wasteCategory: String(categoryA._id), actualCollectedWeight: 2 }],
  });
  assert.equal(foreignWeights.status, 404);

  const foreignFee = await api<any>("POST", `/api/operator/collection-requests/${secondRequestId}/calculate-fee`, otherOperatorToken, {});
  assert.equal(foreignFee.status, 404);

  const foreignProcess = await api<any>("POST", `/api/operator/collection-requests/${secondRequestId}/process-items`, otherOperatorToken, {
    items: [{ wasteCategory: String(categoryA._id), recyclableQuantity: 2, nonRecyclableQuantity: 0 }],
  });
  assert.equal(foreignProcess.status, 404);

  const foreignComplete = await api<any>("POST", `/api/operator/collection-requests/${secondRequestId}/complete`, otherOperatorToken, {});
  assert.equal(foreignComplete.status, 404);

  const foreignDetail = await api<any>("GET", `/api/operator/collection-requests/${secondRequestId}`, otherOperatorToken);
  assert.equal(foreignDetail.status, 404);

  // The other operator's list never includes the foreign request.
  const otherList = await api<any>("GET", "/api/operator/collection-requests?limit=100", otherOperatorToken);
  assert.equal(otherList.status, 200);
  assert.ok(!(dataOf(otherList.body).assignments as any[]).some((r) => r.id === secondRequestId));

  // Original state is untouched.
  const raw = await models.CollectionRequest.findById(secondRequestId).lean();
  assert.equal((raw as any).collectionStatus, "APPROVED");
  assert.equal((raw as any).finalAmount ?? null, null);
  assert.equal((raw as any).confirmedPickupTime ?? null, null);
});

test("operator endpoints reject unit-price and final-amount manipulation and arbitrary status jumps", async () => {
  const priceTamper = await api<any>("POST", `/api/operator/collection-requests/${secondRequestId}/calculate-fee`, operatorToken, {
    finalAmount: 0,
    totalAmount: 1,
    pricePerUnit: 0,
  });
  // Strict schemas reject any extra fields outright...
  assert.equal(priceTamper.status, 400);
  // ...and even a clean call cannot succeed before collection/weights exist.
  const prematureFee = await api<any>("POST", `/api/operator/collection-requests/${secondRequestId}/calculate-fee`, operatorToken, {});
  assert.equal(prematureFee.status, 409);

  const rawAfter = await models.CollectionRequest.findById(secondRequestId).lean();
  assert.equal((rawAfter as any).finalAmount ?? null, null);
  assert.equal((rawAfter as any).feeCalculation ?? null, null);

  // Operators can never set PAID / COMPLETED / AWAITING_PAYMENT directly.
  for (const forbidden of ["PAID", "COMPLETED", "AWAITING_PAYMENT", "CANCELLED", "REJECTED", "APPROVED"]) {
    const res = await api<any>("PATCH", `/api/operator/collection-requests/${secondRequestId}/status`, operatorToken, {
      collectionStatus: forbidden,
    });
    assert.equal(res.status, 400, `status ${forbidden} must be rejected`);
  }

  const statusTamper = await api<any>("PATCH", `/api/operator/collection-requests/${secondRequestId}/status`, operatorToken, {
    collectionStatus: "IN_PROGRESS",
    finalAmount: 0,
    paymentStatus: "PAID",
  });
  assert.equal(statusTamper.status, 400);

  // SCHEDULED must go through the schedule endpoint with a date and time slot.
  const scheduleViaStatus = await api<any>("PATCH", `/api/operator/collection-requests/${secondRequestId}/status`, operatorToken, {
    collectionStatus: "SCHEDULED",
  });
  assert.equal(scheduleViaStatus.status, 400);

  const invalidSchedule = await api<any>("POST", `/api/operator/collection-requests/${secondRequestId}/schedule`, operatorToken, {
    confirmedPickupDate: "not-a-date",
    confirmedPickupTime: "99:99",
  });
  assert.equal(invalidSchedule.status, 400);

  const completeWithPayload = await api<any>("POST", `/api/operator/collection-requests/${secondRequestId}/complete`, operatorToken, {
    finalAmount: 0,
  });
  assert.equal(completeWithPayload.status, 400);

  // Customers and admins keep their existing access; customers cannot use operator routes.
  const customerOperatorRoute = await api<any>("GET", `/api/operator/collection-requests/${secondRequestId}`, customerToken);
  assert.equal(customerOperatorRoute.status, 403);
  const adminDetail = await api<any>("GET", `/api/admin/collection-requests/${secondRequestId}`, adminToken);
  assert.equal(adminDetail.status, 200);
  const customerDetail = await api<any>("GET", `/api/customer/collection-requests/${secondRequestId}`, customerToken);
  assert.equal(customerDetail.status, 200);
});

test("operator collection, recycling, and completion enforce weights, active centers, and payment guards", async () => {
  // Schedule the second request (owned by `operator`).
  const scheduled = await api<any>("POST", `/api/operator/collection-requests/${secondRequestId}/schedule`, operatorToken, {
    confirmedPickupDate: new Date(Date.now() + 86400000).toISOString(),
    confirmedPickupTime: "14:00",
    notes: "Call on arrival",
  });
  assert.equal(scheduled.status, 200);
  const scheduledData = dataOf(scheduled.body);
  assert.equal(scheduledData.collectionStatus, "SCHEDULED");
  // The customer's original additional notes are never overwritten by schedule notes.
  const rawScheduled = await models.CollectionRequest.findById(secondRequestId).lean();
  assert.match(String((rawScheduled as any).additionalNotes), /Customer note: Second operator request/);
  assert.equal((rawScheduled as any).scheduleNotes, "Call on arrival");

  // Simulate the scheduled pickup time having arrived so collection validation can run.
  await models.CollectionRequest.updateOne(
    { _id: secondRequestId },
    { $set: { confirmedPickupDate: new Date(Date.now() - 86_400_000) } },
  );

  // Partial weights must not mark the request as collected.
  const partial = await api<any>("POST", `/api/operator/collection-requests/${secondRequestId}/collected-weights`, operatorToken, {
    items: [{ wasteCategory: String(categoryA._id), actualCollectedWeight: 2 }],
  });
  assert.equal(partial.status, 400);

  // Negative / zero weights are rejected by validation.
  const negative = await api<any>("POST", `/api/operator/collection-requests/${secondRequestId}/collected-weights`, operatorToken, {
    items: [
      { wasteCategory: String(categoryA._id), actualCollectedWeight: -1 },
      { wasteCategory: String(categoryB._id), actualCollectedWeight: 3 },
    ],
  });
  assert.equal(negative.status, 400);

  // Unknown category is rejected.
  const unknownCategory = await api<any>("POST", `/api/operator/collection-requests/${secondRequestId}/collected-weights`, operatorToken, {
    items: [
      { wasteCategory: String(categoryA._id), actualCollectedWeight: 2 },
      { wasteCategory: new mongoose.Types.ObjectId().toString(), actualCollectedWeight: 3 },
    ],
  });
  assert.equal(unknownCategory.status, 400);

  // Weight submission without proof still works; proof remains optional.
  // Collection validates every category and calculates the final fee atomically.
  const collected = await api<any>("POST", `/api/operator/collection-requests/${secondRequestId}/collected-weights`, operatorToken, {
    items: [
      { wasteCategory: String(categoryA._id), actualCollectedWeight: 2 },
      { wasteCategory: String(categoryB._id), actualCollectedWeight: 3 },
    ],
  });
  assert.equal(collected.status, 200);
  assert.equal(dataOf(collected.body).collectionStatus, "AWAITING_PAYMENT");
  assert.equal(dataOf(collected.body).paymentStatus, "UNPAID");
  assert.equal(dataOf(collected.body).finalAmount, 32);

  // The legacy status endpoint can never mark a request COLLECTED (no bypassing weights/fee).
  const collectedViaStatus = await api<any>("PATCH", `/api/operator/collection-requests/${secondRequestId}/status`, operatorToken, {
    collectionStatus: "COLLECTED",
  });
  assert.equal(collectedViaStatus.status, 409);
  assert.equal((await models.CollectionRequest.findById(secondRequestId).lean())!.collectionStatus, "AWAITING_PAYMENT");

  // Fee recalculation: 2kg * 10 + 3kg * 4 (saved snapshot prices even though categoryA is now 99).
  const calculated = await api<any>("POST", `/api/operator/collection-requests/${secondRequestId}/calculate-fee`, operatorToken, {});
  assert.equal(calculated.status, 200);
  assert.equal(dataOf(calculated.body).finalAmount, 32);
  assert.equal(dataOf(calculated.body).collectionStatus, "AWAITING_PAYMENT");

  // Processing before payment is blocked.
  const unpaidProcess = await api<any>("POST", `/api/operator/collection-requests/${secondRequestId}/process-items`, operatorToken, {
    items: [{ wasteCategory: String(categoryA._id), recyclableQuantity: 2, nonRecyclableQuantity: 0 }],
  });
  assert.equal(unpaidProcess.status, 409);

  await models.CollectionRequest.updateOne(
    { _id: secondRequestId },
    { $set: { paymentStatus: "PAID", collectionStatus: "PAID" } },
  );

  // Recyclable + non-recyclable must equal the actual collected weight.
  const unbalanced = await api<any>("POST", `/api/operator/collection-requests/${secondRequestId}/process-items`, operatorToken, {
    items: [{ wasteCategory: String(categoryA._id), recyclableQuantity: 1, nonRecyclableQuantity: 0.5 }],
  });
  assert.equal(unbalanced.status, 400);

  // Inactive recycling center is rejected.
  const inactive = await api<any>("POST", `/api/operator/collection-requests/${secondRequestId}/process-items`, operatorToken, {
    items: [{ wasteCategory: String(categoryA._id), recyclableQuantity: 2, nonRecyclableQuantity: 0, recyclingCenterName: `Closed Center ${suffix}` }],
  });
  assert.equal(inactive.status, 400);

  // Unknown recycling center is rejected.
  const unknownCenter = await api<any>("POST", `/api/operator/collection-requests/${secondRequestId}/process-items`, operatorToken, {
    items: [{ wasteCategory: String(categoryA._id), recyclableQuantity: 2, nonRecyclableQuantity: 0, recyclingCenterName: "Nowhere Recycling" }],
  });
  assert.equal(unknownCenter.status, 400);

  // Processing only one category still blocks completion.
  const firstCategory = await api<any>("POST", `/api/operator/collection-requests/${secondRequestId}/process-items`, operatorToken, {
    items: [{ wasteCategory: String(categoryA._id), recyclableQuantity: 2, nonRecyclableQuantity: 0, recyclingCenterName: `  ${activeCenterName.toUpperCase()}  ` }],
  });
  assert.equal(firstCategory.status, 200);
  const firstItem = (dataOf(firstCategory.body).items as any[]).find(
    (it) => String(it.wasteCategory?.id ?? it.wasteCategory) === String(categoryA._id),
  );
  // Canonical active center name is stored regardless of input casing/spacing.
  assert.equal(firstItem.recyclingCenterName, activeCenterName);

  const partialComplete = await api<any>("POST", `/api/operator/collection-requests/${secondRequestId}/complete`, operatorToken, {});
  assert.equal(partialComplete.status, 409);

  // The already-processed category cannot be processed again.
  const reprocess = await api<any>("POST", `/api/operator/collection-requests/${secondRequestId}/process-items`, operatorToken, {
    items: [{ wasteCategory: String(categoryA._id), recyclableQuantity: 1, nonRecyclableQuantity: 1 }],
  });
  assert.equal(reprocess.status, 409);

  const secondCategory = await api<any>("POST", `/api/operator/collection-requests/${secondRequestId}/process-items`, operatorToken, {
    items: [{ wasteCategory: String(categoryB._id), recyclableQuantity: 2, nonRecyclableQuantity: 1, processingNotes: "Baled plastic" }],
  });
  assert.equal(secondCategory.status, 200);

  const completed = await api<any>("POST", `/api/operator/collection-requests/${secondRequestId}/complete`, operatorToken, {});
  assert.equal(completed.status, 200);
  assert.equal(dataOf(completed.body).collectionStatus, "COMPLETED");

  // Analytics reflect the operator's updated statuses only.
  const analytics = await api<any>("GET", "/api/operator/analytics", operatorToken);
  const summary = dataOf(analytics.body).summary;
  assert.equal(summary.totalAssignments, 2);
  assert.equal(summary.completedAssignments, 2);
  assert.equal(summary.collectedAssignments, 0);
  assert.equal(summary.totalCollectedWeight, 10);

  const otherAnalytics = await api<any>("GET", "/api/operator/analytics", otherOperatorToken);
  assert.equal(otherAnalytics.status, 200);
  assert.equal(dataOf(otherAnalytics.body).summary.totalAssignments, 0);
});

test("recycling centers can be managed by admins and only active centers are publicly selectable", async () => {
  const publicList = await api<any>("GET", "/api/recycling-centers/active?limit=100");
  assert.equal(publicList.status, 200);
  const publicNames = (dataOf(publicList.body).recyclingCenters as any[]).map((c) => c.name);
  assert.ok(publicNames.includes(activeCenterName));
  assert.ok(!publicNames.includes(`Closed Center ${suffix}`));

  const created = await api<any>("POST", "/api/admin/recycling-centers", adminToken, {
    name: `  New Center ${suffix}  `,
    address: "5 Recycle Way",
    isActive: true,
  });
  assert.equal(created.status, 201);
  const createdId = String(dataOf(created.body).id);
  assert.equal(dataOf(created.body).name, `New Center ${suffix}`);

  // Duplicate names (case/space-insensitive) are rejected.
  const duplicate = await api<any>("POST", "/api/admin/recycling-centers", adminToken, {
    name: `new  center ${suffix}`,
  });
  assert.equal(duplicate.status, 409);

  // Customers and operators cannot manage recycling centers.
  const customerCreate = await api<any>("POST", "/api/admin/recycling-centers", customerToken, { name: `Nope ${suffix}` });
  assert.equal(customerCreate.status, 403);
  const operatorCreate = await api<any>("POST", "/api/admin/recycling-centers", operatorToken, { name: `Nope ${suffix}` });
  assert.equal(operatorCreate.status, 403);
  const operatorList = await api<any>("GET", "/api/admin/recycling-centers", operatorToken);
  assert.equal(operatorList.status, 403);

  // Deactivated centers disappear from the public (selectable) list.
  const deactivated = await api<any>("PATCH", `/api/admin/recycling-centers/${createdId}/status`, adminToken, { isActive: false });
  assert.equal(deactivated.status, 200);
  assert.equal(dataOf(deactivated.body).isActive, false);
  const publicAfter = await api<any>("GET", "/api/recycling-centers/active?limit=100");
  assert.ok(!(dataOf(publicAfter.body).recyclingCenters as any[]).some((c) => c.id === createdId));

  // The inactive center cannot be assigned during processing.
  const raw = await models.CollectionRequest.findById(requestId).lean();
  assert.ok(raw);
  await models.CollectionRequest.updateOne({ _id: requestId }, { $set: { collectionStatus: "PAID", paymentStatus: "PAID" } });

  // A center referenced by processed items cannot be deleted (activeCenterName is in use).
  const blockedDelete = await api<any>("DELETE", `/api/admin/recycling-centers/${String(recyclingCenter._id)}`, adminToken);
  assert.equal(blockedDelete.status, 409);

  // An unused center can be deleted.
  const removed = await api<any>("DELETE", `/api/admin/recycling-centers/${createdId}`, adminToken);
  assert.equal(removed.status, 200);

  // Inactive (existing) center row still exists in the admin list.
  const adminList = await api<any>("GET", `/api/admin/recycling-centers?status=inactive&limit=100`, adminToken);
  assert.equal(adminList.status, 200);
  assert.ok((dataOf(adminList.body).recyclingCenters as any[]).some((c) => c.id === String(inactiveCenter._id)));

  const invalidStatus = await api<any>("PATCH", `/api/admin/recycling-centers/${String(inactiveCenter._id)}/status`, adminToken, { isActive: "maybe" });
  assert.equal(invalidStatus.status, 400);
});

test("deactivated operator accounts are blocked from operator workflow endpoints and customers retain access", async () => {
  const inactiveOperator = await models.User.create({
    name: "Ivan Inactive",
    email: `ivan-${suffix}@example.com`,
    emailVerified: true,
    role: "OPERATOR",
    isActive: false,
  });
  const inactiveToken = await signToken(inactiveOperator._id, inactiveOperator.email, "OPERATOR");

  const list = await api<any>("GET", "/api/operator/collection-requests", inactiveToken);
  assert.equal(list.status, 403);

  const analytics = await api<any>("GET", "/api/operator/analytics", inactiveToken);
  assert.equal(analytics.status, 403);

  const detail = await api<any>("GET", `/api/operator/collection-requests/${requestId}`, inactiveToken);
  assert.ok([403, 404].includes(detail.status));

  const weights = await api<any>("POST", `/api/operator/collection-requests/${secondRequestId}/collected-weights`, inactiveToken, {
    items: [{ wasteCategory: String(categoryA._id), actualCollectedWeight: 2 }],
  });
  assert.ok([403, 404].includes(weights.status));

  const complete = await api<any>("POST", `/api/operator/collection-requests/${secondRequestId}/complete`, inactiveToken, {});
  assert.ok([403, 404].includes(complete.status));

  // Authentication is still required on operator endpoints.
  const anonymous = await api<any>("GET", "/api/operator/collection-requests");
  assert.equal(anonymous.status, 401);

  // Customer can still view their own requests and the final fee is visible to them.
  const customerView = await api<any>("GET", `/api/customer/collection-requests/${requestId}`, customerToken);
  assert.equal(customerView.status, 200);
  assert.equal(dataOf(customerView.body).finalAmount, 32);
});
