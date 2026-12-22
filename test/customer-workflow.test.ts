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
