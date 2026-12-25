import "dotenv/config";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { after, test } from "node:test";
import { exportJWK, SignJWT } from "jose";
import mongoose, { Types } from "mongoose";

const requireEnv = (name: string): string => {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is missing`);
  return value;
};

process.env.STRIPE_SECRET_KEY ||= "sk_test_ecocycle_upload_security";
process.env.STRIPE_WEBHOOK_SECRET ||= "whsec_ecocycle_upload_security";
process.env.STRIPE_CURRENCY ||= "USD";
process.env.CLIENT_URL ||= "http://localhost:3000";

// Use a syntactically valid test-only Cloudinary configuration. All outbound
// Cloudinary requests are intercepted below so nothing is ever uploaded.
const TEST_CLOUD_NAME = "ecocycletestcloud";
process.env.CLOUDINARY_CLOUD_NAME = TEST_CLOUD_NAME;
process.env.CLOUDINARY_API_KEY = "123456789012345";
process.env.CLOUDINARY_API_SECRET = "test_api_secret_1234567890abcdef";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const publicJwk = await exportJWK(publicKey);
const keyId = `upload-test-${randomUUID()}`;
const jwksServer: Server = createServer((req, res) => {
  if (req.url !== "/api/auth/jwks") {
    res.statusCode = 404;
    res.end();
    return;
  }
  res.setHeader("content-type", "application/json");
  res.end(
    JSON.stringify({
      keys: [{ ...publicJwk, kid: keyId, alg: "EdDSA", use: "sig" }],
    }),
  );
});
await new Promise<void>((resolve, reject) => {
  jwksServer.once("error", reject);
  jwksServer.listen(0, "127.0.0.1", resolve);
});
const jwksAddress = jwksServer.address();
if (!jwksAddress || typeof jwksAddress === "string") {
  throw new Error("Unable to start JWKS server");
}
process.env.BETTER_AUTH_URL = `http://127.0.0.1:${jwksAddress.port}`;
const authUrl = process.env.BETTER_AUTH_URL;

const { default: app } = await import("../src/app.js");
const models = await import("../src/models/index.js");
const { resetRateLimitStore } = await import(
  "../src/middlewares/rateLimit.middleware.js"
);

const testDbName = `ecocycle_uplsec_${randomUUID().replaceAll("-", "").slice(0, 8)}`;
await mongoose.connect(requireEnv("MONGODB_URI"), { dbName: testDbName });
const apiServer = app.listen(0, "127.0.0.1");
await once(apiServer, "listening");
const address = apiServer.address();
if (!address || typeof address === "string") {
  throw new Error("Unable to start API server");
}
const baseUrl = `http://127.0.0.1:${address.port}`;

// Intercept Cloudinary HTTP calls; record upload/destroy attempts.
const realFetch = globalThis.fetch;
const cloudinaryUploads: Array<{ publicId: string; folder: string }> = [];
const cloudinaryDeletes: string[] = [];
globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
  const url =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.toString()
        : String((input as Request)?.url ?? "");
  if (url.includes("api.cloudinary.com")) {
    const body = init?.body as FormData;
    if (url.includes("/destroy")) {
      cloudinaryDeletes.push(String(body.get("public_id")));
      return new Response(JSON.stringify({ result: "ok" }), { status: 200 });
    }
    const folder = String(body.get("folder"));
    const publicId = String(body.get("public_id"));
    cloudinaryUploads.push({ publicId, folder });
    return new Response(
      JSON.stringify({
        secure_url: `https://res.cloudinary.com/${TEST_CLOUD_NAME}/image/upload/v1/${folder}/${publicId}.png`,
      }),
      { status: 200 },
    );
  }
  return realFetch(input as RequestInfo, init);
}) as typeof fetch;

after(async () => {
  globalThis.fetch = realFetch;
  await new Promise<void>((resolve, reject) =>
    apiServer.close((e) => (e ? reject(e) : resolve())),
  );
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await new Promise<void>((resolve, reject) =>
    jwksServer.close((e) => (e ? reject(e) : resolve())),
  );
});

const suffix = randomUUID().replaceAll("-", "").slice(0, 8);
const customer = await models.User.create({
  name: "Upload Customer",
  email: `up-cust-${suffix}@example.com`,
  emailVerified: true,
  role: "CUSTOMER",
});
const otherCustomer = await models.User.create({
  name: "Other Upload Customer",
  email: `up-other-${suffix}@example.com`,
  emailVerified: true,
  role: "CUSTOMER",
});
const operator = await models.User.create({
  name: "Upload Operator",
  email: `up-op-${suffix}@example.com`,
  emailVerified: true,
  role: "OPERATOR",
});
const admin = await models.User.create({
  name: "Upload Admin",
  email: `up-admin-${suffix}@example.com`,
  emailVerified: true,
  role: "ADMIN",
});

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
const operatorToken = await signToken(operator._id, operator.email, "OPERATOR");
const adminToken = await signToken(admin._id, admin.email, "ADMIN");

interface Envelope<T> {
  success: boolean;
  message: string;
  data?: T;
}
const api = async (
  method: string,
  path: string,
  token?: string,
  body?: unknown,
) => {
  const response = await realFetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return {
    status: response.status,
    body: (await response.json()) as Envelope<Record<string, any>>,
  };
};

// Real file signatures padded with harmless trailing bytes.
const PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from("test-png-payload"),
]);
const JPEG_BYTES = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  Buffer.from("test-jpeg-payload"),
]);
const WEBP_BYTES = Buffer.concat([
  Buffer.from("RIFF\x00\x00\x00\x00WEBP", "binary"),
  Buffer.from("payload"),
]);
const PDF_BYTES = Buffer.from("%PDF-1.4\n% test pdf body\n%%EOF\n", "latin1");
const SCRIPT_BYTES = Buffer.from("#!/bin/sh\necho malicious\n", "utf8");
const EXE_BYTES = Buffer.from("MZ\x90\x00\x03\x00\x00\x00", "binary");

const uploadBody = (overrides: Record<string, unknown> = {}) => ({
  fileName: "photo.png",
  mimeType: "image/png",
  contentBase64: PNG_BYTES.toString("base64"),
  ...overrides,
});

test("unauthenticated upload and list requests are rejected with 401", async () => {
  resetRateLimitStore();
  const post = await api("POST", "/api/uploads", undefined, uploadBody());
  assert.equal(post.status, 401);
  const get = await api("GET", "/api/uploads");
  assert.equal(get.status, 401);
});

test("legitimate uploads succeed for customer (PNG/PDF), operator (PDF) and admin (JPEG/WEBP)", async () => {
  resetRateLimitStore();
  const cases: Array<[string, string, string, Buffer, string]> = [
    ["customer PNG", customerToken, "photo.png", PNG_BYTES, "image/png"],
    ["customer PDF", customerToken, "receipt.pdf", PDF_BYTES, "application/pdf"],
    ["operator PDF", operatorToken, "proof.pdf", PDF_BYTES, "application/pdf"],
    ["admin JPEG", adminToken, "category.jpg", JPEG_BYTES, "image/jpeg"],
    ["admin WEBP", adminToken, "banner.webp", WEBP_BYTES, "image/webp"],
  ];
  for (const [, token, fileName, bytes, mimeType] of cases) {
    const res = await api("POST", "/api/uploads", token, uploadBody({ fileName, contentBase64: bytes.toString("base64"), mimeType }));
    assert.equal(res.status, 201, `${fileName} should upload: ${res.body.message}`);
  }
});

test("file extension must match the declared MIME type", async () => {
  resetRateLimitStore();
  for (const bad of [
    uploadBody({ fileName: "payload.exe" }),
    uploadBody({ fileName: "page.html" }),
    uploadBody({ fileName: "archive.php" }),
    uploadBody({ fileName: "script.js" }),
    uploadBody({ fileName: "noextension" }),
    uploadBody({ fileName: "image.jpg", contentBase64: PNG_BYTES.toString("base64") }),
    uploadBody({ fileName: "image.pdf" }),
    uploadBody({ fileName: "report.png", mimeType: "application/pdf", contentBase64: PDF_BYTES.toString("base64") }),
  ]) {
    const before = cloudinaryUploads.length;
    const res = await api("POST", "/api/uploads", customerToken, bad);
    assert.equal(res.status, 400, `${bad.fileName} must be rejected`);
    assert.equal(cloudinaryUploads.length, before, "must not reach Cloudinary");
  }
});

test("actual file content (magic bytes) must match the declared MIME type", async () => {
  resetRateLimitStore();
  const badFiles = [
    uploadBody({ fileName: "evil.png", contentBase64: SCRIPT_BYTES.toString("base64") }),
    uploadBody({ fileName: "evil.jpg", mimeType: "image/jpeg", contentBase64: EXE_BYTES.toString("base64") }),
    uploadBody({ fileName: "evil.webp", mimeType: "image/webp", contentBase64: SCRIPT_BYTES.toString("base64") }),
    uploadBody({ fileName: "evil.pdf", mimeType: "application/pdf", contentBase64: EXE_BYTES.toString("base64") }),
  ];
  for (const bad of badFiles) {
    const before = cloudinaryUploads.length;
    const res = await api("POST", "/api/uploads", customerToken, bad);
    assert.equal(res.status, 400);
    assert.equal(cloudinaryUploads.length, before);
  }
});

test("size limit (5 MiB) and disallowed MIME types are enforced", async () => {
  resetRateLimitStore();
  const tooLarge = Buffer.alloc(5 * 1024 * 1024 + 8);
  PNG_BYTES.copy(tooLarge, 0, 0, PNG_BYTES.length);
  const big = await api("POST", "/api/uploads", customerToken, uploadBody({ contentBase64: tooLarge.toString("base64") }));
  assert.equal(big.status, 400);
  assert.match(JSON.stringify(big.body), /5 MiB|too large/i);

  const badMime = await api("POST", "/api/uploads", customerToken, uploadBody({ fileName: "a.svg", mimeType: "image/svg+xml", contentBase64: PNG_BYTES.toString("base64") }));
  assert.equal(badMime.status, 400);

  const execMime = await api("POST", "/api/uploads", customerToken, uploadBody({ fileName: "a.exe", mimeType: "application/x-msdownload", contentBase64: EXE_BYTES.toString("base64") }));
  assert.equal(execMime.status, 400);

  // Oversized raw HTTP body (> 10 MB express.json limit) returns 413, not 500.
  const hugeRes = await realFetch(`${baseUrl}/api/uploads`, {
    method: "POST",
    headers: { authorization: `Bearer ${customerToken}`, "content-type": "application/json" },
    body: JSON.stringify(uploadBody({ contentBase64: "A".repeat(11 * 1024 * 1024) })),
  });
  assert.equal(hugeRes.status, 413);

  // A large but legitimate image (4.5 MiB, below 5 MiB limit) must succeed and
  // never trigger the regex stack overflow that previously caused a 500.
  const largeValid = Buffer.alloc(4.5 * 1024 * 1024);
  PNG_BYTES.copy(largeValid, 0, 0, PNG_BYTES.length);
  const okRes = await api("POST", "/api/uploads", customerToken, uploadBody({ fileName: "large.png", contentBase64: largeValid.toString("base64") }));
  assert.equal(okRes.status, 201, `4.5 MiB valid PNG must upload: ${okRes.body.message}`);
});

test("path traversal file names and caller-supplied folder/publicId overrides are rejected", async () => {
  resetRateLimitStore();
  for (const name of ["../evil.png", "..\\evil.png", "dir/evil.png", "bad\u0000.png"]) {
    const res = await api("POST", "/api/uploads", customerToken, uploadBody({ fileName: name }));
    assert.equal(res.status, 400, `filename ${JSON.stringify(name)} must be rejected`);
  }
  const override = await api("POST", "/api/uploads", customerToken, uploadBody({ folder: "ecocycle/admin", publicId: "existing-id" }));
  assert.equal(override.status, 400);
});

test("relatedRequestId ownership is enforced (other customer's request hidden with 404)", async () => {
  resetRateLimitStore();
  const reqId = new Types.ObjectId();
  await models.CollectionRequest.collection.insertOne({
    _id: reqId,
    customer: otherCustomer._id,
    assignedOperator: operator._id,
  });
  const before = cloudinaryUploads.length;

  const deniedCustomer = await api("POST", "/api/uploads", customerToken, uploadBody({ relatedRequestId: String(reqId) }));
  assert.equal(deniedCustomer.status, 404);
  assert.equal(cloudinaryUploads.length, before);

  // Assigned operator and admin ARE allowed to attach proof to that request.
  const allowedOperator = await api("POST", "/api/uploads", operatorToken, uploadBody({ relatedRequestId: String(reqId) }));
  assert.equal(allowedOperator.status, 201);
});

test("upload deletion is restricted to the owner or an admin", async () => {
  resetRateLimitStore();
  const created = await api("POST", "/api/uploads", customerToken, uploadBody());
  assert.equal(created.status, 201);
  const upload = created.body.data!.upload as { id: string };
  const record = await models.Upload.findById(upload.id).lean();
  assert.ok(record);
  assert.equal(record.folder, "ecocycle/customer");

  // Another customer cannot delete it.
  const byOther = await api("DELETE", `/api/uploads/${upload.id}`, otherToken);
  assert.equal(byOther.status, 403);
  // Operator cannot delete a customer's upload.
  const byOperator = await api("DELETE", `/api/uploads/${upload.id}`, operatorToken);
  assert.equal(byOperator.status, 403);
  assert.ok(await models.Upload.findById(upload.id).lean());
  // Unauthenticated delete rejected.
  const anon = await api("DELETE", `/api/uploads/${upload.id}`);
  assert.equal(anon.status, 401);
  // Owner deletes their own upload.
  const byOwner = await api("DELETE", `/api/uploads/${upload.id}`, customerToken);
  assert.equal(byOwner.status, 200);
  assert.equal(await models.Upload.findById(upload.id).lean(), null);
});

test("malformed Cloudinary configuration fails closed with 503 and no external call", async () => {  resetRateLimitStore();
  const originalKey = process.env.CLOUDINARY_API_KEY;
  process.env.CLOUDINARY_API_KEY = "not a numeric key / path";
  try {
    const before = cloudinaryUploads.length;
    const res = await api("POST", "/api/uploads", customerToken, uploadBody());
    assert.equal(res.status, 503);
    assert.equal(cloudinaryUploads.length, before);
  } finally {
    process.env.CLOUDINARY_API_KEY = originalKey;
  }
});

test("F-09: private and bearer-authenticated API responses use Cache-Control: private, no-store", async () => {
  const res = await realFetch(`${baseUrl}/api/admin/payments`, {
    headers: { authorization: `Bearer ${adminToken}` },
  });
  assert.equal(res.status, 200);
  const cc = res.headers.get("cache-control") ?? "";
  assert.equal(cc, "private, no-store");

  const listUploadsRes = await realFetch(`${baseUrl}/api/uploads`, {
    headers: { authorization: `Bearer ${customerToken}` },
  });
  assert.equal(listUploadsRes.headers.get("cache-control"), "private, no-store");
});
