import "dotenv/config";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { after, test } from "node:test";
import express from "express";
import mongoose, { Types } from "mongoose";
import { exportJWK, SignJWT, type KeyLike } from "jose";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const otherKeyPair = generateKeyPairSync("ed25519");
const publicJwk = await exportJWK(publicKey);
const keyId = `auth-test-${randomUUID()}`;

let jwksMode: "ok" | "fail" = "fail";

const jwksServer: Server = createServer((req, res) => {
  if (req.url !== "/api/auth/jwks") {
    res.statusCode = 404;
    res.end();
    return;
  }

  if (jwksMode === "fail") {
    res.statusCode = 503;
    res.end("unavailable");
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
if (!jwksAddress || typeof jwksAddress === "string") {
  throw new Error("Unable to start JWKS server");
}

const authUrl = `http://127.0.0.1:${jwksAddress.port}`;
// Trailing slash on purpose: the middleware must normalize it the same way
// the Better Auth server config does, otherwise issuer/audience never match.
process.env.BETTER_AUTH_URL = `${authUrl}/`;

const { authenticate } = await import("../src/middlewares/auth.middleware.js");
const { authorize } = await import("../src/middlewares/role.middleware.js");
const { User } = await import("../src/models/user.model.js");

// Isolated audit database (same cluster, random name) so the middleware's
// authoritative user lookup can be exercised end-to-end without touching app data.
const testDbName = `ecocycle_authmw_${randomUUID().replaceAll("-", "").slice(0, 8)}`;
await mongoose.connect(process.env.MONGODB_URI!, { dbName: testDbName });

const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
const activeCustomer = await User.create({
  name: "Auth Test Customer",
  email: `auth-customer-${suffix}@example.com`,
  emailVerified: true,
  role: "CUSTOMER",
});
const inactiveOperator = await User.create({
  name: "Auth Test Inactive Operator",
  email: `auth-inactive-${suffix}@example.com`,
  emailVerified: true,
  role: "OPERATOR",
  isActive: false,
});
const activeAdmin = await User.create({
  name: "Auth Test Admin",
  email: `auth-admin-${suffix}@example.com`,
  emailVerified: true,
  role: "ADMIN",
});
const app = express();
app.get("/api/me", authenticate, (req, res) => {
  res.json({ success: true, user: req.user });
});
app.get("/api/admin-check", authenticate, authorize("ADMIN"), (_req, res) => {
  res.json({ success: true });
});

const apiServer = app.listen(0, "127.0.0.1");
await once(apiServer, "listening");
const apiAddress = apiServer.address();
if (!apiAddress || typeof apiAddress === "string") {
  throw new Error("Unable to start API server");
}
const baseUrl = `http://127.0.0.1:${apiAddress.port}`;

after(async () => {
  await new Promise<void>((resolve, reject) => apiServer.close((error) => (error ? reject(error) : resolve())));
  await new Promise<void>((resolve, reject) => jwksServer.close((error) => (error ? reject(error) : resolve())));
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

interface SignOptions {
  sub?: string;
  role?: string;
  issuer?: string;
  audience?: string;
  kid?: string;
  key?: KeyLike;
  issuedAt?: number;
  expiresAt?: number | string;
}

const signToken = async ({
  sub = "user-auth-test",
  role = "CUSTOMER",
  issuer = authUrl,
  audience = authUrl,
  kid = keyId,
  key = privateKey,
  issuedAt,
  expiresAt = "1h",
}: SignOptions = {}): Promise<string> => {
  const jwt = new SignJWT({ email: "auth-test@example.com", role })
    .setProtectedHeader({ alg: "EdDSA", kid })
    .setSubject(sub)
    .setIssuer(issuer)
    .setAudience(audience);

  if (issuedAt !== undefined) jwt.setIssuedAt(issuedAt);
  else jwt.setIssuedAt();

  return jwt.setExpirationTime(expiresAt).sign(key);
};

// Tokens for database-backed users.
const activeCustomerToken = () => signToken({ sub: String(activeCustomer._id), role: "CUSTOMER" });
const activeAdminToken = () => signToken({ sub: String(activeAdmin._id), role: "ADMIN" });
const inactiveOperatorToken = () => signToken({ sub: String(inactiveOperator._id), role: "OPERATOR" });
const deletedUserToken = () => signToken({ sub: deletedUserId, role: "CUSTOMER" });

// Valid signature, but the subject no longer exists in the database.
const deletedUser = await User.create({
  name: "Auth Test Deleted",
  email: `auth-deleted-${suffix}@example.com`,
  emailVerified: true,
  role: "CUSTOMER",
});
const deletedUserId = String(deletedUser._id);
await User.deleteOne({ _id: deletedUser._id });

// Token minted while this user was ADMIN; the account was then demoted
// (simulated by editing the database role so the user document is actually
// persisted as CUSTOMER, exactly as an admin role change would leave it).
const demotedAdmin = await User.create({
  name: "Auth Test Demoted Admin",
  email: `auth-demoted-${suffix}@example.com`,
  emailVerified: true,
  role: "CUSTOMER",
});
await User.collection.updateOne({ _id: demotedAdmin._id }, { $set: { role: "CUSTOMER" } });

const adminRoleChangedToken = () => signToken({ sub: String(demotedAdmin._id), role: "ADMIN" });

const call = async (path: string, token?: string) => {
  const response = await fetch(`${baseUrl}${path}`, {
    headers: token ? { authorization: `Bearer ${token}` } : undefined,
  });
  const body = (await response.json()) as { success: boolean; code?: string; message?: string; user?: { id: string; role: string } };
  return { status: response.status, body };
};

test("JWKS outage returns 503 AUTH_UNAVAILABLE instead of 401", async () => {
  jwksMode = "fail";
  const token = await signToken();
  const response = await call("/api/me", token);
  assert.equal(response.status, 503);
  assert.equal(response.body.code, "AUTH_UNAVAILABLE");
});

test("valid token authenticates after JWKS recovers (trailing-slash env normalized)", async () => {
  jwksMode = "ok";
  const response = await call("/api/me", await activeCustomerToken());
  assert.equal(response.status, 200);
  assert.equal(response.body.user?.id, String(activeCustomer._id));
  assert.equal(response.body.user?.role, "CUSTOMER");
});

test("missing or malformed Authorization header returns 401 AUTH_REQUIRED", async () => {
  const missing = await call("/api/me");
  assert.equal(missing.status, 401);
  assert.equal(missing.body.code, "AUTH_REQUIRED");

  const malformed = await call("/api/me", "not-a-jwt");
  assert.equal(malformed.status, 401);
  assert.equal(malformed.body.code, "TOKEN_INVALID");
});

test("expired token returns 401 TOKEN_EXPIRED", async () => {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const token = await signToken({
    issuedAt: nowSeconds - 120,
    expiresAt: nowSeconds - 60,
  });
  const response = await call("/api/me", token);
  assert.equal(response.status, 401);
  assert.equal(response.body.code, "TOKEN_EXPIRED");
});

test("wrong issuer or audience returns 401 TOKEN_INVALID", async () => {
  const wrongIssuer = await signToken({ issuer: "http://issuer.invalid" });
  const issuerResponse = await call("/api/me", wrongIssuer);
  assert.equal(issuerResponse.status, 401);
  assert.equal(issuerResponse.body.code, "TOKEN_INVALID");

  const wrongAudience = await signToken({ audience: "http://audience.invalid" });
  const audienceResponse = await call("/api/me", wrongAudience);
  assert.equal(audienceResponse.status, 401);
  assert.equal(audienceResponse.body.code, "TOKEN_INVALID");
});

test("bad signature or unknown key returns 401 TOKEN_INVALID", async () => {
  const forged = await signToken({ key: otherKeyPair.privateKey });
  const forgedResponse = await call("/api/me", forged);
  assert.equal(forgedResponse.status, 401);
  assert.equal(forgedResponse.body.code, "TOKEN_INVALID");

  const unknownKid = await signToken({ kid: `unknown-${randomUUID()}` });
  const kidResponse = await call("/api/me", unknownKid);
  assert.equal(kidResponse.status, 401);
  assert.equal(kidResponse.body.code, "TOKEN_INVALID");
});

test("role authorization still returns 403 for the wrong role", async () => {
  const denied = await call("/api/admin-check", await activeCustomerToken());
  assert.equal(denied.status, 403);

  const allowed = await call("/api/admin-check", await activeAdminToken());
  assert.equal(allowed.status, 200);
});

test("deleted user with a previously valid JWT is rejected (401)", async () => {
  const response = await call("/api/me", await deletedUserToken());
  assert.equal(response.status, 401);
  assert.equal(response.body.code, "TOKEN_INVALID");
});

test("non-existent user subject is rejected (401)", async () => {
  const ghost = await signToken({ sub: String(new Types.ObjectId()), role: "ADMIN" });
  const response = await call("/api/me", ghost);
  assert.equal(response.status, 401);
  assert.equal(response.body.code, "TOKEN_INVALID");
});

test("deactivated user is rejected immediately with 403", async () => {
  const response = await call("/api/me", await inactiveOperatorToken());
  assert.equal(response.status, 403);
  assert.equal(response.body.code, "ACCOUNT_DISABLED");
});

test("stale token claiming a revoked ADMIN role cannot use admin privileges", async () => {
  const stale = await adminRoleChangedToken();
  const denied = await call("/api/admin-check", stale);
  assert.equal(denied.status, 403);

  // Remaining privileges follow the current database role (now CUSTOMER).
  const me = await call("/api/me", stale);
  assert.equal(me.status, 200);
  assert.equal(me.body.user?.role, "CUSTOMER");
});

test("database outage during user validation fails closed with 503", async () => {
  const token = await activeCustomerToken();
  await mongoose.disconnect();
  try {
    const response = await call("/api/me", token);
    assert.equal(response.status, 503);
    assert.equal(response.body.code, "AUTH_UNAVAILABLE");
  } finally {
    await mongoose.connect(process.env.MONGODB_URI!, { dbName: testDbName });
  }
});
