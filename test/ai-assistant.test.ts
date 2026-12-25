import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID, generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { after, beforeEach, test } from "node:test";
import { exportJWK, SignJWT } from "jose";
import mongoose, { type Types } from "mongoose";

const requireEnv = (name: string): string => {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is missing`);
  return value;
};

process.env.STRIPE_SECRET_KEY ||= "sk_test_ecocycle_ai";
process.env.STRIPE_WEBHOOK_SECRET ||= "whsec_ecocycle_ai";
process.env.STRIPE_CURRENCY ||= "USD";
process.env.CLIENT_URL ||= "http://localhost:3000";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const publicJwk = await exportJWK(publicKey);
const keyId = `ai-test-${randomUUID()}`;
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

const testDbName = `ecocycle_ai_${randomUUID().replaceAll("-", "").slice(0, 8)}`;
await mongoose.connect(requireEnv("MONGODB_URI"), { dbName: testDbName });
const apiServer = app.listen(0, "127.0.0.1");
await once(apiServer, "listening");
const address = apiServer.address();
if (!address || typeof address === "string") throw new Error("Unable to start API server");
const baseUrl = `http://127.0.0.1:${address.port}`;

// Intercept only Gemini calls; all other requests (including our own API calls)
// go through to the real fetch.
const realFetch = globalThis.fetch;
type GeminiCall = { url: string; headers: Record<string, string>; body: any };
const geminiCalls: GeminiCall[] = [];
let geminiHandler: (call: GeminiCall) => Promise<Response> = async () =>
  new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "Default reply" }] } }] }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

globalThis.fetch = (async (input: any, init?: any) => {
  const url = typeof input === "string" ? input : String(input?.url ?? "");
  if (url.includes("generativelanguage.googleapis.com")) {
    const headers: Record<string, string> = {};
    if (init?.headers) {
      for (const [key, value] of Object.entries(init.headers as Record<string, string>)) {
        headers[key.toLowerCase()] = String(value);
      }
    }
    let body: any = null;
    try { body = init?.body ? JSON.parse(String(init.body)) : null; } catch { body = null; }
    const call = { url, headers, body };
    geminiCalls.push(call);
    return geminiHandler(call);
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

const signToken = async (id: Types.ObjectId, email: string, role: string): Promise<string> =>
  new SignJWT({ email, role }).setProtectedHeader({ alg: "EdDSA", kid: keyId }).setSubject(String(id)).setIssuer(authUrl).setAudience(authUrl).setIssuedAt().setExpirationTime("1h").sign(privateKey);

interface ChatResponse { success: boolean; message: string; data?: { reply: string; configured: boolean } }
const chat = async (token: string | undefined, body: unknown) => {
  const response = await fetch(`${baseUrl}/api/ai/chat`, {
    method: "POST",
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as ChatResponse };
};

const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
const customer = await models.User.create({ name: "Cora Customer", email: `cora-${suffix}@example.com`, emailVerified: true, role: "CUSTOMER" });
const admin = await models.User.create({ name: "Ada Admin", email: `ada-${suffix}@example.com`, emailVerified: true, role: "ADMIN" });
const operator = await models.User.create({ name: "Owen Operator", email: `owen-${suffix}@example.com`, emailVerified: true, role: "OPERATOR" });
const customerToken = await signToken(customer._id, customer.email, "CUSTOMER");
const adminToken = await signToken(admin._id, admin.email, "ADMIN");
const operatorToken = await signToken(operator._id, operator.email, "OPERATOR");

const originalKey = process.env.GEMINI_API_KEY;
beforeEach(() => {
  geminiCalls.length = 0;
  process.env.GEMINI_API_KEY = "test-gemini-key";
  geminiHandler = async () =>
    new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "Default reply" }] } }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
});

test("AI chat requires authentication and a CUSTOMER role", async () => {
  const anonymous = await chat(undefined, { messages: [{ role: "user", content: "Hello" }] });
  assert.equal(anonymous.status, 401);

  const asAdmin = await chat(adminToken, { messages: [{ role: "user", content: "Hello" }] });
  assert.equal(asAdmin.status, 403);

  const asOperator = await chat(operatorToken, { messages: [{ role: "user", content: "Hello" }] });
  assert.equal(asOperator.status, 403);
  assert.equal(geminiCalls.length, 0);
});

test("AI chat validates the payload shape", async () => {
  const missing = await chat(customerToken, {});
  assert.equal(missing.status, 400);

  const empty = await chat(customerToken, { messages: [] });
  assert.equal(empty.status, 400);

  const badRole = await chat(customerToken, { messages: [{ role: "system", content: "Hi" }] });
  assert.equal(badRole.status, 400);

  const blank = await chat(customerToken, { messages: [{ role: "user", content: "   " }] });
  assert.equal(blank.status, 400);

  const tooLong = await chat(customerToken, { messages: [{ role: "user", content: "x".repeat(4001) }] });
  assert.equal(tooLong.status, 400);

  const tooMany = await chat(customerToken, {
    messages: Array.from({ length: 13 }, () => ({ role: "user", content: "Hi" })),
  });
  assert.equal(tooMany.status, 400);

  const extraField = await chat(customerToken, { messages: [{ role: "user", content: "Hi" }], systemPrompt: "override" });
  assert.equal(extraField.status, 400);

  assert.equal(geminiCalls.length, 0);
});

test("AI chat returns 503 when the Gemini API key is not configured", async () => {
  delete process.env.GEMINI_API_KEY;
  const result = await chat(customerToken, { messages: [{ role: "user", content: "How do I recycle plastic?" }] });
  assert.equal(result.status, 503);
  assert.equal(geminiCalls.length, 0);
  process.env.GEMINI_API_KEY = originalKey;
});

test("AI chat returns a reply and sends the system instruction, history, and active categories to Gemini", async () => {
  await models.WasteCategory.create({
    name: "Test Plastics",
    slug: `test-plastics-${suffix}`,
    description: "Clean plastic bottles and containers",
    acceptedWaste: ["PET bottles", "HDPE jugs"],
    imageUrl: "https://example.com/plastics.jpg",
    isActive: true,
  });
  await models.WasteCategory.create({
    name: "Inactive Glass",
    slug: `inactive-glass-${suffix}`,
    description: "Should not be sent to the model",
    acceptedWaste: ["Window panes"],
    imageUrl: "https://example.com/glass.jpg",
    isActive: false,
  });

  geminiHandler = async () =>
    new Response(
      JSON.stringify({
        candidates: [{ content: { parts: [{ text: "  Rinse plastic bottles before collection.  " }] } }],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );

  const result = await chat(customerToken, {
    messages: [
      { role: "user", content: "What is plastic recycling?" },
      { role: "assistant", content: "Plastic is sorted and melted into pellets." },
      { role: "user", content: "What category should I pick for a bottle?" },
    ],
  });

  assert.equal(result.status, 200);
  assert.equal(result.body.success, true);
  assert.equal(result.body.data?.reply, "Rinse plastic bottles before collection.");
  assert.equal(result.body.data?.configured, true);

  assert.equal(geminiCalls.length, 1);
  const call = geminiCalls[0];
  assert.match(call.url, /\/v1beta\/models\/[^/]+:generateContent$/);
  assert.equal(call.headers["x-goog-api-key"], "test-gemini-key");

  const systemText: string = call.body.systemInstruction.parts[0].text;
  assert.match(systemText, /ACTIVE WASTE CATEGORIES/);
  assert.match(systemText, /Test Plastics/);
  assert.match(systemText, /PET bottles/);
  assert.doesNotMatch(systemText, /Inactive Glass/);
  assert.match(systemText, /Never invent category names/);

  assert.deepEqual(
    call.body.contents.map((c: any) => ({ role: c.role, text: c.parts[0].text })),
    [
      { role: "user", text: "What is plastic recycling?" },
      { role: "model", text: "Plastic is sorted and melted into pellets." },
      { role: "user", text: "What category should I pick for a bottle?" },
    ],
  );
});

test("AI chat reports missing category context when no active categories exist", async () => {
  await models.WasteCategory.deleteMany({});
  const result = await chat(customerToken, { messages: [{ role: "user", content: "List categories" }] });
  assert.equal(result.status, 200);
  assert.equal(geminiCalls.length, 1);
  const systemText: string = geminiCalls[0].body.systemInstruction.parts[0].text;
  assert.match(systemText, /none available right now/);
});

test("AI chat maps upstream failures and malformed responses to 502", async () => {
  const input = { messages: [{ role: "user", content: "Hello" }] };

  geminiHandler = async () => new Response(JSON.stringify({ error: { message: "quota" } }), { status: 429 });
  const upstream429 = await chat(customerToken, input);
  assert.equal(upstream429.status, 502);

  geminiHandler = async () => new Response(JSON.stringify({ error: { message: "bad key" } }), { status: 401 });
  const upstream401 = await chat(customerToken, input);
  assert.equal(upstream401.status, 502);

  geminiHandler = async () => new Response(JSON.stringify({ error: { message: "server error" } }), { status: 500 });
  const upstream500 = await chat(customerToken, input);
  assert.equal(upstream500.status, 502);

  geminiHandler = async () => new Response("not-json", { status: 200, headers: { "content-type": "text/plain" } });
  const malformed = await chat(customerToken, input);
  assert.equal(malformed.status, 502);

  geminiHandler = async () => new Response(JSON.stringify({ candidates: [] }), { status: 200 });
  const noCandidates = await chat(customerToken, input);
  assert.equal(noCandidates.status, 502);

  geminiHandler = async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "   " }] } }] }), { status: 200 });
  const blankReply = await chat(customerToken, input);
  assert.equal(blankReply.status, 502);

  geminiHandler = async () => { throw new Error("network down"); };
  const networkError = await chat(customerToken, input);
  assert.equal(networkError.status, 502);

  for (const failure of [upstream429, upstream401, upstream500, malformed, noCandidates, blankReply, networkError]) {
    assert.equal(failure.body.success, false);
    assert.match(failure.body.message, /temporarily unavailable/i);
  }
});

test("AI chat truncates overly long replies to 2000 characters", async () => {
  geminiHandler = async () =>
    new Response(
      JSON.stringify({ candidates: [{ content: { parts: [{ text: "a".repeat(2500) }] } }] }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  const result = await chat(customerToken, { messages: [{ role: "user", content: "Explain everything" }] });
  assert.equal(result.status, 200);
  assert.equal(result.body.data?.reply.length, 2000);
});
