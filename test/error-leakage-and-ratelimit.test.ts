import assert from "node:assert/strict";
import { once } from "node:events";
import { after, test } from "node:test";
import express from "express";
import { z } from "zod";
import { errorHandler } from "../src/middlewares/error.middleware.js";
import {
  createRateLimiter,
  resetRateLimitStore,
} from "../src/middlewares/rateLimit.middleware.js";

const app = express();
app.use(express.json({ limit: "100kb" }));
app.post("/api/echo-validated", (req, res) => {
  z.object({ name: z.string().min(2) }).strict().parse(req.body);
  res.json({ success: true });
});
app.get("/api/boom", (_req, _res) => {
  throw new Error(
    "mongodb://admin:supersecretpassword@cluster0.example.net exploded",
  );
});
app.use("/api", (_req, res) => {
  // Same 404 contract as src/app.ts (no originalUrl echo).
  res.status(404).json({ success: false, message: "Route not found" });
});
app.use(errorHandler);

const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
const addr = server.address();
if (!addr || typeof addr === "string") throw new Error("No server address");
const base = `http://127.0.0.1:${addr.port}`;

after(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((e) => (e ? reject(e) : resolve())),
  );
});

test("404 responses do not echo the requested path, query string, or token-like parameters (F-06)", async () => {
  const res = await fetch(
    `${base}/api/nonexistent-secret-endpoint?token=abc123topsecret&redirect=https://evil.example`,
  );
  const text = await res.text();
  assert.equal(res.status, 404);
  assert.deepEqual(JSON.parse(text), { success: false, message: "Route not found" });
  assert.ok(!text.includes("nonexistent-secret-endpoint"));
  assert.ok(!text.includes("abc123topsecret"));
  assert.ok(!text.includes("evil.example"));
});

test("oversized JSON body returns 413 (not 500) and no internals", async () => {
  const res = await fetch(`${base}/api/echo-validated`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "x".repeat(150 * 1024) }),
  });
  const body = await res.json();
  assert.equal(res.status, 413);
  assert.deepEqual(body, {
    success: false,
    message: "Request body is too large",
  });
});

test("500 responses in production mode never leak error message, stack, or connection strings", async () => {
  const prev = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    const res = await fetch(`${base}/api/boom`);
    const body = await res.json();
    assert.equal(res.status, 500);
    assert.deepEqual(body, {
      success: false,
      message: "Internal server error",
    });
    const text = JSON.stringify(body);
    assert.ok(!text.includes("supersecretpassword"));
    assert.ok(!text.toLowerCase().includes("stack"));
  } finally {
    if (prev === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prev;
  }
});

test("Zod validation errors expose only field path and message (never input values or stack)", async () => {
  const secretValue = "SENSITIVE_INPUT_VALUE_12345";
  const res = await fetch(`${base}/api/echo-validated`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "x", extraField: secretValue }),
  });
  const body = await res.json();
  assert.equal(res.status, 400);
  assert.equal(body.message, "Validation failed");
  const text = JSON.stringify(body);
  assert.ok(
    !text.includes(secretValue),
    "validation response must not echo input values",
  );
  assert.ok(!text.toLowerCase().includes("stack"));
});

test("rate limiter enforces per-user thresholds, emits 429 + Retry-After, and isolates users", () => {
  resetRateLimitStore();
  const limiter = createRateLimiter({
    scope: "unit-test",
    windowMs: 60_000,
    max: 3,
  });
  const makeCtx = (userId: string) => {
    const headers: Record<string, string> = {};
    let status = 0;
    let payload: unknown;
    const res = {
      setHeader(k: string, v: string) {
        headers[k.toLowerCase()] = String(v);
      },
      status(code: number) {
        status = code;
        return res;
      },
      json(body: unknown) {
        payload = body;
        return res;
      },
    };
    let calledNext = false;
    const req = {
      method: "POST",
      user: { id: userId },
      ip: "10.0.0.1",
      socket: {},
    };
    limiter(req as never, res as never, () => {
      calledNext = true;
    });
    return { calledNext, status, headers, payload };
  };

  assert.equal(makeCtx("u1").calledNext, true);
  assert.equal(makeCtx("u1").calledNext, true);
  assert.equal(makeCtx("u1").calledNext, true);
  const blocked = makeCtx("u1");
  assert.equal(blocked.calledNext, false);
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers["retry-after"]) > 0);
  assert.deepEqual(blocked.payload, {
    success: false,
    message: "Too many requests. Please try again later.",
  });
  assert.equal(makeCtx("u2").calledNext, true);
});
