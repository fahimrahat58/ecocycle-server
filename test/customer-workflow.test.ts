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

process.env.STRIPE_SECRET_KEY ||= "sk_test_ecocycle_customer";
process.env.STRIPE_WEBHOOK_SECRET ||= "whsec_ecocycle_customer";
process.env.STRIPE_CURRENCY ||= "USD";
process.env.CLIENT_URL ||= "http://localhost:3000";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const publicJwk = await exportJWK(publicKey);
const keyId = `customer-test-${randomUUID()}`;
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

const testDbName = `ecocycle_customer_${randomUUID().replaceAll("-", "").slice(0, 8)}`;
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
const customer = await models.User.create({ name: "Cora Customer", email: `cora-${suffix}@example.com`, emailVerified: true, role: "CUSTOMER" });
const otherCustomer = await models.User.create({ name: "Other Customer", email: `other-${suffix}@example.com`, emailVerified: true, role: "CUSTOMER" });
const admin = await models.User.create({ name: "Ada Admin", email: `ada-${suffix}@example.com`, emailVerified: true, role: "ADMIN" });
const categoryA = await models.WasteCategory.create({ name: `Paper ${suffix}`, slug: `paper-${suffix}`, description: "Paper", acceptedWaste: ["paper"], imageUrl: "https://example.com/a.jpg", pricePerUnit: 2.5, isActive: true });
const categoryB = await models.WasteCategory.create({ name: `Plastic ${suffix}`, slug: `plastic-${suffix}`, description: "Plastic", acceptedWaste: ["plastic"], imageUrl: "https://example.com/b.jpg", pricePerUnit: 4, isActive: true });
const inactiveCategory = await models.WasteCategory.create({ name: `Inactive ${suffix}`, slug: `inactive-${suffix}`, description: "Inactive", acceptedWaste: ["paper"], imageUrl: "https://example.com/c.jpg", pricePerUnit: 100, isActive: false });
const serviceArea = await models.ServiceArea.create({ name: `Area ${suffix}`, normalizedName: `area-${suffix}`, description: "Test area", isActive: true });
const customerToken = await signToken(customer._id, customer.email, "CUSTOMER");
const otherToken = await signToken(otherCustomer._id, otherCustomer.email, "CUSTOMER");
const adminToken = await signToken(admin._id, admin.email, "ADMIN");

const createPayload = (overrides: Record<string, unknown> = {}) => ({
  items: [
    { wasteCategory: String(categoryA._id), quantity: 2, unit: "kg" },
    { wasteCategory: String(categoryB._id), quantity: 3, unit: "kg" },
  ],
  serviceArea: String(serviceArea._id),
  wasteDetails: "Mixed recyclables for customer workflow test",
  pickupAddress: "101 Customer Street, Testville",
  preferredPickupDate: new Date(Date.now() + 86400000).toISOString(),
  preferredPickupTime: "10:00",
  ...overrides,
});

test("customer request creation saves a server-calculated estimate and price snapshots", async () => {
  const res = await api<any>("POST", "/api/customer/collection-requests", customerToken, createPayload());
  assert.equal(res.status, 201);
  const request = dataOf(res.body);
  assert.equal(request.estimatedAmount, 17);
  assert.equal(request.items.length, 2);
  const itemA = request.items.find((i: any) => i.wasteCategory?.id === String(categoryA._id));
  const itemB = request.items.find((i: any) => i.wasteCategory?.id === String(categoryB._id));
  assert.equal(itemA.estimatedPricePerUnit, 2.5);
  assert.equal(itemA.estimatedLineTotal, 5);
  assert.equal(itemB.estimatedPricePerUnit, 4);
  assert.equal(itemB.estimatedLineTotal, 12);

  const raw = await models.CollectionRequest.findById(request.id).lean();
  assert.equal((raw as any).items[0].estimatedPricePerUnit, 2.5);
});

test("customer request creation rejects inactive categories and client prices", async () => {
  const inactive = await api<any>("POST", "/api/customer/collection-requests", customerToken, createPayload({ items: [{ wasteCategory: String(inactiveCategory._id), quantity: 1, unit: "kg" }] }));
  assert.equal(inactive.status, 400);
  const extraPrice = await api<any>("POST", "/api/customer/collection-requests", customerToken, createPayload({ estimatedAmount: 1, items: [{ wasteCategory: String(categoryA._id), quantity: 1, unit: "kg", pricePerUnit: 1 }] }));
  assert.equal(extraPrice.status, 400);
});

test("customer history supports search, sort, filter, pagination, and ownership", async () => {
  const first = await api<any>("POST", "/api/customer/collection-requests", customerToken, createPayload({ wasteDetails: "Searchable customer paperwork" }));
  const second = await api<any>("POST", "/api/customer/collection-requests", customerToken, createPayload({ wasteDetails: "Second customer request" }));
  const firstId = String(dataOf(first.body).id);
  const secondId = String(dataOf(second.body).id);
  assert.notEqual(firstId, secondId);

  const byId = await api<any>("GET", `/api/customer/collection-requests?search=${firstId}`, customerToken);
  assert.equal(byId.status, 200);
  assert.deepEqual((dataOf(byId.body).collectionRequests as any[]).map((r) => r.id), [firstId]);

  const byText = await api<any>("GET", "/api/customer/collection-requests?search=Searchable", customerToken);
  assert.equal(byText.status, 200);
  assert.ok((dataOf(byText.body).collectionRequests as any[]).some((r) => r.id === firstId));

  const oldest = await api<any>("GET", "/api/customer/collection-requests?sort=oldest&limit=100", customerToken);
  assert.equal(oldest.status, 200);
  const ids = (dataOf(oldest.body).collectionRequests as any[]).map((r) => r.id);
  assert.ok(ids.indexOf(firstId) < ids.indexOf(secondId));

  const filtered = await api<any>("GET", "/api/customer/collection-requests?status=PENDING&page=1&limit=1", customerToken);
  assert.equal(filtered.status, 200);
  assert.equal(dataOf(filtered.body).pagination.limit, 1);
  assert.ok((dataOf(filtered.body).collectionRequests as any[]).every((r) => r.collectionStatus === "PENDING"));

  const otherView = await api<any>("GET", `/api/customer/collection-requests/${firstId}`, otherToken);
  assert.equal(otherView.status, 404);
  const invalidSort = await api<any>("GET", "/api/customer/collection-requests?sort=sideways", customerToken);
  assert.equal(invalidSort.status, 400);
  const adminForbidden = await api<any>("GET", "/api/customer/collection-requests", adminToken);
  assert.equal(adminForbidden.status, 403);
});

test("customer profile update only mutates safe fields and validates image ownership", async () => {
  const updated = await api<any>("PATCH", "/api/customer/profile", customerToken, { name: "Cora Updated", phoneNumber: "+15551234567" });
  assert.equal(updated.status, 200);
  const profile = dataOf(updated.body);
  assert.equal(profile.name, "Cora Updated");
  assert.equal(profile.phoneNumber, "+15551234567");
  assert.equal(profile.email, customer.email);
  assert.equal(profile.role, "CUSTOMER");

  const protectedField = await api<any>("PATCH", "/api/customer/profile", customerToken, { role: "ADMIN" });
  assert.equal(protectedField.status, 400);
  const badImage = await api<any>("PATCH", "/api/customer/profile", customerToken, { image: "https://example.com/not-uploaded.jpg" });
  assert.equal(badImage.status, 400);

  const upload = await models.Upload.create({ owner: customer._id, publicId: `profile-${suffix}`, secureUrl: `https://res.cloudinary.com/demo/image/upload/profile-${suffix}.jpg`, originalName: "profile.jpg", mimeType: "image/jpeg", bytes: 100, folder: "ecocycle" });
  const withImage = await api<any>("PATCH", "/api/customer/profile", customerToken, { image: upload.secureUrl });
  assert.equal(withImage.status, 200);
  assert.equal(dataOf(withImage.body).image, upload.secureUrl);
});

test("customer can cancel only REQUESTED/APPROVED (plus legacy PENDING) requests", async () => {
  // Strict workflow: REQUESTED -> CANCELLED and APPROVED -> CANCELLED only.
  // PENDING is the legacy alias of REQUESTED; SCHEDULED/ASSIGNED are not cancellable.
  const allowedStatuses = ["PENDING", "REQUESTED", "APPROVED"] as const;
  for (const status of allowedStatuses) {
    const created = await models.CollectionRequest.create({
      customer: customer._id,
      wasteCategory: categoryA._id,
      wasteDetails: `Cancel test ${status}`,
      quantity: 1,
      unit: "kg",
      pickupAddress: "7 Cancel Avenue",
      preferredPickupDate: new Date(Date.now() + 86_400_000),
      preferredPickupTime: "09:00",
      collectionStatus: status,
      paymentStatus: "UNPAID",
    });
    const res = await api<any>("POST", `/api/customer/collection-requests/${String(created._id)}/cancel`, customerToken, {});
    assert.equal(res.status, 200, `expected ${status} to be cancellable`);
    assert.equal(dataOf(res.body).collectionStatus, "CANCELLED");
  }

  const blockedStatuses = ["ASSIGNED", "SCHEDULED", "IN_PROGRESS", "COLLECTED", "AWAITING_PAYMENT", "PAID", "COMPLETED", "CANCELLED", "REJECTED"] as const;
  for (const status of blockedStatuses) {
    const created = await models.CollectionRequest.create({
      customer: customer._id,
      wasteCategory: categoryA._id,
      wasteDetails: `Blocked cancel test ${status}`,
      quantity: 1,
      unit: "kg",
      pickupAddress: "8 Blocked Avenue",
      preferredPickupDate: new Date(Date.now() + 86_400_000),
      preferredPickupTime: "09:00",
      collectionStatus: status,
      paymentStatus: status === "PAID" || status === "COMPLETED" ? "PAID" : "UNPAID",
    });
    const res = await api<any>("POST", `/api/customer/collection-requests/${String(created._id)}/cancel`, customerToken, {});
    assert.equal(res.status, 409, `expected ${status} to block cancellation`);
    const current = await models.CollectionRequest.findById(created._id).lean();
    assert.equal(current?.collectionStatus, status);
  }
});

test("customer payment history exposes safe transaction reference, method, request number, and refund fields without Stripe IDs", async () => {
  const request = await models.CollectionRequest.create({
    customer: customer._id,
    wasteCategory: categoryA._id,
    wasteDetails: "Payment history test",
    quantity: 2,
    unit: "kg",
    pickupAddress: "20 History Street",
    preferredPickupDate: new Date(Date.now() + 86_400_000),
    preferredPickupTime: "10:00",
    collectionStatus: "PAID",
    paymentStatus: "PAID",
    finalAmount: 5,
  });
  await models.Payment.create({
    customer: customer._id,
    collectionRequest: request._id,
    amount: 5,
    currency: "USD",
    paymentStatus: "SUCCEEDED",
    paidAt: new Date(),
    stripeCheckoutSessionId: "cs_test_history_1",
    stripePaymentIntentId: "pi_test_history_1",
  });

  const res = await api<any>("GET", "/api/customer/payments?page=1&limit=10", customerToken);
  assert.equal(res.status, 200);
  const serialized = JSON.stringify(res.body);
  assert.ok(!serialized.includes("stripeCheckoutSessionId"));
  assert.ok(!serialized.includes("stripePaymentIntentId"));
  assert.ok(!serialized.includes("cs_test_history_1"));
  assert.ok(!serialized.includes("pi_test_history_1"));
  const payment = dataOf(res.body).payments.find((p: any) => p.collectionRequest?.id === String(request._id));
  assert.ok(payment);
  assert.equal(payment.collectionRequest.requestNumber, `#${String(request._id).slice(-8).toUpperCase()}`);
  assert.match(payment.transactionId, /^ECO-[A-F0-9]{8}$/);
  assert.equal(payment.paymentMethod, "Stripe Checkout");
  assert.equal(payment.paymentStatus, "SUCCEEDED");
});

test("deleting an upload calls the correct Cloudinary resource destroy endpoint with the folder-prefixed public id", async () => {
  const cloudName = requireEnv("CLOUDINARY_CLOUD_NAME");
  const realFetch = globalThis.fetch;
  const destroyCalls: Array<{ url: string; publicId: string | null }> = [];
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = typeof input === "string" ? input : String(input?.url ?? "");
    if (url.includes("api.cloudinary.com") && url.includes("/destroy")) {
      const body = init?.body as FormData;
      destroyCalls.push({ url, publicId: String(body.get("public_id") ?? "") });
      return new Response(JSON.stringify({ result: "ok" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return realFetch(input, init);
  }) as typeof fetch;

  try {
    for (const [mimeType, expectedResource] of [
      ["image/png", "image"],
      ["application/pdf", "raw"],
    ] as const) {
      const publicId = `upload-delete-${randomUUID()}`;
      const folder = "ecocycle/customer";
      const upload = await models.Upload.create({
        owner: customer._id,
        publicId,
        folder,
        secureUrl: `https://res.cloudinary.com/${cloudName}/${expectedResource}/upload/v1/${folder}/${publicId}.bin`,
        originalName: `test.${mimeType === "application/pdf" ? "pdf" : "png"}`,
        mimeType,
        bytes: 10,
      });
      const res = await api<any>("DELETE", `/api/uploads/${String(upload._id)}`, customerToken);
      assert.equal(res.status, 200);
      assert.equal(
        (await models.Upload.findById(upload._id).lean())?.publicId,
        undefined,
      );
      assert.equal(
        destroyCalls.at(-1)?.url,
        `https://api.cloudinary.com/v1_1/${cloudName}/${expectedResource}/destroy`,
      );
      assert.equal(destroyCalls.at(-1)?.publicId, `${folder}/${publicId}`);
    }
  } finally {
    globalThis.fetch = realFetch;
  }
});
