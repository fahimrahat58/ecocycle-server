import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import express from "express";
import mongoose from "mongoose";
import { z, ZodError } from "zod";
import { errorHandler } from "../src/middlewares/error.middleware.js";

process.env.CLIENT_URL ||= "http://localhost:3000";

const requireEnv = (name: string): string => {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is missing`);
  return value;
};

const testDbName = `ecocycle_errors_${randomUUID().replaceAll("-", "").slice(0, 8)}`;

const app = express();
app.use(express.json({ limit: "10mb" }));
app.post("/echo", (req, res) => {
  res.status(200).json({ success: true, data: { body: req.body } });
});
app.use(errorHandler);

const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
const address = server.address();
if (!address || typeof address === "string") throw new Error("Unable to start test server");
const baseUrl = `http://127.0.0.1:${address.port}`;

await mongoose.connect(requireEnv("MONGODB_URI"), { dbName: testDbName });

const post = async (body: string | undefined, contentType: string) => {
  const response = await fetch(`${baseUrl}/echo`, {
    method: "POST",
    headers: { "Content-Type": contentType },
    body,
  });
  const parsed = (await response.json()) as {
    success: boolean;
    message?: string;
    details?: unknown;
    data?: { body: unknown };
  };
  return { status: response.status, body: parsed };
};

test.after(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test("malformed JSON returns HTTP 400 with a structured error envelope", async () => {
  const result = await post("{bad json", "application/json");

  assert.equal(result.status, 400);
  assert.equal(result.body.success, false);
  assert.equal(result.body.message, "Malformed JSON in request body");
  assert.equal(result.body.details, undefined);
});

test("malformed JSON response never exposes parser internals or stack traces", async () => {
  const result = await post('{"a":', "application/json");
  const serialized = JSON.stringify(result.body);

  assert.equal(result.status, 400);
  assert.doesNotMatch(serialized, /SyntaxError|Unexpected|position \d|at JSON\.parse|stack/i);
});

test("empty JSON request body is accepted where a handler allows it", async () => {
  const result = await post("", "application/json");

  assert.equal(result.status, 200);
  assert.equal(result.body.success, true);
  assert.deepEqual(result.body.data?.body, {});
});

test("valid JSON body is parsed and forwarded to the handler", async () => {
  const result = await post('{"name":"EcoCycle","items":[1,2,3]}', "application/json");

  assert.equal(result.status, 200);
  assert.equal(result.body.success, true);
  assert.deepEqual(result.body.data?.body, { name: "EcoCycle", items: [1, 2, 3] });
});

test("non-JSON content type is not parsed as JSON and is left untouched", async () => {
  const result = await post("hello world", "text/plain");

  assert.equal(result.status, 200);
  assert.equal(result.body.success, true);
});

test("JSON scalar payloads rejected by express.json strict mode return 400, not 500", async () => {
  for (const payload of ["null", "123", "   "]) {
    const result = await post(payload, "application/json");
    assert.equal(result.status, 400, `payload ${JSON.stringify(payload)} should be 400`);
    assert.equal(result.body.success, false);
    assert.equal(result.body.message, "Malformed JSON in request body");
  }
});

test("existing Zod validation responses are preserved by the central error handler", async () => {
  const validationApp = express();
  validationApp.use(express.json());
  const schema = z.object({ name: z.string().min(2) });
  validationApp.post("/validate", (req, res, next) => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      next(result.error);
      return;
    }
    res.status(200).json({ success: true });
  });
  validationApp.use(errorHandler);

  const validationServer = validationApp.listen(0, "127.0.0.1");
  await once(validationServer, "listening");
  const validationAddress = validationServer.address();
  if (!validationAddress || typeof validationAddress === "string") {
    throw new Error("Unable to start validation server");
  }

  try {
    const response = await fetch(`http://127.0.0.1:${validationAddress.port}/validate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "A" }),
    });
    const body = (await response.json()) as {
      success: boolean;
      message?: string;
      details?: Array<{ path: string; message: string }>;
    };

    assert.equal(response.status, 400);
    assert.equal(body.success, false);
    assert.equal(body.message, "Validation failed");
    assert.equal(body.details?.length, 1);
    assert.equal(body.details?.[0]?.path, "name");
    assert.equal(body.details?.[0]?.message, "Too small: expected string to have >=2 characters");
  } finally {
    await new Promise<void>((resolve, reject) =>
      validationServer.close((error) => (error ? reject(error) : resolve())),
    );
  }
});
