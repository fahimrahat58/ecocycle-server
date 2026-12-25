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

process.env.STRIPE_SECRET_KEY ||= "sk_test_ecocycle_profile";
process.env.STRIPE_WEBHOOK_SECRET ||= "whsec_ecocycle_profile";
process.env.STRIPE_CURRENCY ||= "USD";
process.env.CLIENT_URL ||= "http://localhost:3000";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const publicJwk = await exportJWK(publicKey);
const keyId = `profile-test-${randomUUID()}`;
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

const testDbName = `ecocycle_profile_${randomUUID().replaceAll("-", "").slice(0, 8)}`;
await mongoose.connect(requireEnv("MONGODB_URI"), { dbName: testDbName });
const apiServer = app.listen(0, "127.0.0.1");
await once(apiServer, "listening");
const address = apiServer.address();
if (!address || typeof address === "string") throw new Error("Unable to start API server");
const baseUrl = `http://127.0.0.1:${address.port}`;

const cloudinaryConfigured = Boolean(
  process.env.CLOUDINARY_CLOUD_NAME?.trim() &&
    process.env.CLOUDINARY_API_KEY?.trim() &&
    process.env.CLOUDINARY_API_SECRET?.trim(),
);

// Intercept Cloudinary destroy calls triggered by profile-image cleanup; all
// other requests (including our own API calls) go through to the real fetch.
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

after(async () => {
  globalThis.fetch = realFetch;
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
const admin = await models.User.create({ name: "Ada Admin", email: `ada-${suffix}@example.com`, emailVerified: true, role: "ADMIN" });
const otherAdmin = await models.User.create({ name: "Other Admin", email: `other-admin-${suffix}@example.com`, emailVerified: true, role: "ADMIN" });
const operator = await models.User.create({ name: "Owen Operator", email: `owen-${suffix}@example.com`, emailVerified: true, role: "OPERATOR" });
const otherOperator = await models.User.create({ name: "Other Operator", email: `other-operator-${suffix}@example.com`, emailVerified: true, role: "OPERATOR" });
const customer = await models.User.create({ name: "Cora Customer", email: `cora-${suffix}@example.com`, emailVerified: true, role: "CUSTOMER" });

const adminToken = await signToken(admin._id, admin.email, "ADMIN");
const otherAdminToken = await signToken(otherAdmin._id, otherAdmin.email, "ADMIN");
const operatorToken = await signToken(operator._id, operator.email, "OPERATOR");
const otherOperatorToken = await signToken(otherOperator._id, otherOperator.email, "OPERATOR");
const customerToken = await signToken(customer._id, customer.email, "CUSTOMER");

const makeUpload = (ownerId: Types.ObjectId, kind: "admin" | "operator", label: string, mimeType: "image/jpeg" | "image/png", extra: Record<string, unknown> = {}) => {
  const ext = mimeType === "image/png" ? "png" : "jpg";
  const publicId = `${kind}-${label}-${suffix}`;
  return models.Upload.create({
    owner: ownerId,
    publicId,
    secureUrl: `https://res.cloudinary.com/demo/image/upload/${publicId}.${ext}`,
    originalName: `${label}.${ext}`,
    mimeType,
    bytes: 100,
    folder: `ecocycle/${kind}`,
    ...extra,
  });
};

test("admin profile: reads and updates own profile, rejects protected fields, and blocks other roles", async () => {
  const read = await api<any>("GET", "/api/admin/profile", adminToken);
  assert.equal(read.status, 200);
  const profile = dataOf(read.body);
  assert.equal(profile.id, String(admin._id));
  assert.equal(profile.email, admin.email);
  assert.equal(profile.role, "ADMIN");

  const updated = await api<any>("PATCH", "/api/admin/profile", adminToken, { name: "Ada Updated" });
  assert.equal(updated.status, 200);
  const updatedProfile = dataOf(updated.body);
  assert.equal(updatedProfile.name, "Ada Updated");
  assert.equal(updatedProfile.email, admin.email);
  assert.equal(updatedProfile.role, "ADMIN");

  const otherBefore = await models.User.findById(otherAdmin._id).lean();
  for (const body of [
    { role: "OPERATOR" },
    { email: "hacked@example.com" },
    { phoneNumber: "+15550001111" },
    { id: String(otherAdmin._id), name: "Hacked Admin" },
    {},
  ]) {
    const res = await api<any>("PATCH", "/api/admin/profile", adminToken, body);
    assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(body)}`);
  }

  const adminAfter = await models.User.findById(admin._id).lean();
  assert.equal(adminAfter?.name, "Ada Updated");
  assert.equal(adminAfter?.email, admin.email);
  assert.equal(adminAfter?.role, "ADMIN");
  const otherAfter = await models.User.findById(otherAdmin._id).lean();
  assert.equal(otherAfter?.name, otherBefore?.name);
  assert.equal(otherAfter?.email, otherBefore?.email);

  // Role-guarded routes: other roles and anonymous callers cannot read or update.
  assert.equal((await api("GET", "/api/admin/profile", operatorToken)).status, 403);
  assert.equal((await api("GET", "/api/admin/profile", customerToken)).status, 403);
  assert.equal((await api("GET", "/api/admin/profile")).status, 401);
  assert.equal((await api("PATCH", "/api/admin/profile", operatorToken, { name: "Nope Nope" })).status, 403);
  assert.equal((await api("GET", "/api/operator/profile", adminToken)).status, 403);
  assert.equal((await api("GET", "/api/customer/profile", adminToken)).status, 403);
  assert.equal((await api("PATCH", "/api/customer/profile", adminToken, { name: "Cross Route" })).status, 403);

  // Another admin only ever sees/updates their own record.
  const otherRead = await api<any>("GET", "/api/admin/profile", otherAdminToken);
  assert.equal(otherRead.status, 200);
  assert.equal(dataOf(otherRead.body).id, String(otherAdmin._id));
  const otherUpdate = await api<any>("PATCH", "/api/admin/profile", otherAdminToken, { id: String(admin._id), name: "Other Admin Updated" });
  assert.equal(otherUpdate.status, 400);
  const adminFinal = await models.User.findById(admin._id).lean();
  assert.equal(adminFinal?.name, "Ada Updated");
});

test("operator profile: updates name and phone, rejects protected fields, and enforces image ownership", async () => {
  const read = await api<any>("GET", "/api/operator/profile", operatorToken);
  assert.equal(read.status, 200);
  const profile = dataOf(read.body);
  assert.equal(profile.id, String(operator._id));
  assert.equal(profile.role, "OPERATOR");
  assert.equal(profile.email, operator.email);

  const updated = await api<any>("PATCH", "/api/operator/profile", operatorToken, { name: "Owen Updated", phoneNumber: "+15557654321" });
  assert.equal(updated.status, 200);
  const updatedProfile = dataOf(updated.body);
  assert.equal(updatedProfile.name, "Owen Updated");
  assert.equal(updatedProfile.phoneNumber, "+15557654321");
  assert.equal(updatedProfile.role, "OPERATOR");
  assert.equal(updatedProfile.email, operator.email);

  for (const body of [
    { role: "ADMIN" },
    { email: "changed@example.com" },
    { name: "x" },
    { phoneNumber: "not-a-phone" },
    { image: "https://example.com/not-uploaded.png" },
    {},
  ]) {
    const res = await api<any>("PATCH", "/api/operator/profile", operatorToken, body);
    assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(body)}`);
  }

  // An upload owned by another user cannot be used as this operator's image.
  const adminUpload = await makeUpload(admin._id, "admin", "owned", "image/png");
  const notOwned = await api<any>("PATCH", "/api/operator/profile", operatorToken, { image: adminUpload.secureUrl });
  assert.equal(notOwned.status, 400);

  const operatorUpload = await makeUpload(operator._id, "operator", "avatar", "image/png");
  const withImage = await api<any>("PATCH", "/api/operator/profile", operatorToken, { image: operatorUpload.secureUrl });
  assert.equal(withImage.status, 200);
  assert.equal(dataOf(withImage.body).image, operatorUpload.secureUrl);

  // Operators cannot act on another operator's profile: identity always comes from the token.
  const otherRead = await api<any>("GET", "/api/operator/profile", otherOperatorToken);
  assert.equal(otherRead.status, 200);
  assert.equal(dataOf(otherRead.body).id, String(otherOperator._id));
  const otherCross = await api<any>("PATCH", "/api/operator/profile", otherOperatorToken, { id: String(operator._id), name: "Cross Operator" });
  assert.equal(otherCross.status, 400);
  const operatorAfter = await models.User.findById(operator._id).lean();
  assert.equal(operatorAfter?.name, "Owen Updated");
  assert.equal(operatorAfter?.image, operatorUpload.secureUrl);
  assert.equal((await api("GET", "/api/operator/profile", customerToken)).status, 403);
  assert.equal((await api("GET", "/api/operator/profile")).status, 401);
});

test("replacing or removing a profile image cleans up the previous upload without touching request attachments", async () => {
  const upload1 = await makeUpload(admin._id, "admin", "img1", "image/jpeg");
  const upload2 = await makeUpload(admin._id, "admin", "img2", "image/png");

  const first = await api<any>("PATCH", "/api/admin/profile", adminToken, { image: upload1.secureUrl });
  assert.equal(first.status, 200);
  assert.equal(dataOf(first.body).image, upload1.secureUrl);
  assert.ok(await models.Upload.findById(upload1._id).lean());

  const second = await api<any>("PATCH", "/api/admin/profile", adminToken, { image: upload2.secureUrl });
  assert.equal(second.status, 200);
  assert.equal(dataOf(second.body).image, upload2.secureUrl);
  assert.equal(await models.Upload.findById(upload1._id).lean(), null);
  assert.ok(await models.Upload.findById(upload2._id).lean());
  if (cloudinaryConfigured) {
    assert.ok(
      destroyCalls.some(
        (call) =>
          call.publicId === `${upload1.folder}/${upload1.publicId}` &&
          call.url.endsWith("/image/destroy"),
      ),
      "expected Cloudinary destroy for the replaced image",
    );
  }

  // Uploads attached to a collection request are never removed by profile cleanup.
  const requestUpload = await makeUpload(admin._id, "admin", "request", "image/png", {
    relatedRequest: new mongoose.Types.ObjectId(),
  });
  const attached = await api<any>("PATCH", "/api/admin/profile", adminToken, { image: requestUpload.secureUrl });
  assert.equal(attached.status, 200);
  const cleared = await api<any>("PATCH", "/api/admin/profile", adminToken, { image: null });
  assert.equal(cleared.status, 200);
  assert.equal(dataOf(cleared.body).image, null);
  assert.ok(await models.Upload.findById(requestUpload._id).lean());

  // Removing the current unattached profile image deletes its upload record.
  const removable = await makeUpload(admin._id, "admin", "removable", "image/png");
  const setRemovable = await api<any>("PATCH", "/api/admin/profile", adminToken, { image: removable.secureUrl });
  assert.equal(setRemovable.status, 200);
  const removed = await api<any>("PATCH", "/api/admin/profile", adminToken, { image: null });
  assert.equal(removed.status, 200);
  assert.equal(dataOf(removed.body).image, null);
  assert.equal(await models.Upload.findById(removable._id).lean(), null);
});
