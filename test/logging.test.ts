import "dotenv/config";
import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import express from "express";
import { errorHandler } from "../src/middlewares/error.middleware.js";
import {
  createRequestLogger,
  isProductionLogging,
  type LogSink,
} from "../src/middlewares/requestLogger.middleware.js";
import {
  redactLogValue,
  redactSensitiveText,
} from "../src/utils/logRedaction.js";

interface CapturedLogs {
  sink: LogSink;
  info: string[];
  errors: string[];
}

const captureSink = (): CapturedLogs => {
  const info: string[] = [];
  const errors: string[] = [];
  return {
    info,
    errors,
    sink: {
      log: (line) => info.push(line),
      error: (line) => errors.push(line),
    },
  };
};

const SENSITIVE_QUERY = "token=supersecret123&email=alice@example.com";
const SENSITIVE_ERROR =
  "mongodb://admin:pw123@cluster0.example.net/ecocycle " +
  "Authorization: Bearer abc.def.ghi " +
  "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature " +
  "sk_test_fake1234567890 user@example.com";

const startApp = async (
  env: NodeJS.ProcessEnv,
  logs: CapturedLogs,
): Promise<{
  url: string;
  close: () => Promise<void>;
}> => {
  const app = express();
  app.set("trust proxy", 1);
  app.use(createRequestLogger(env, logs.sink));
  app.get("/api/items/:id", (req, res) => {
    if (req.query.fail === "1") {
      throw new Error(SENSITIVE_ERROR);
    }
    res.status(200).json({ ok: true });
  });
  app.use(errorHandler);

  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
};

test("B-09: development logging keeps morgan dev output without query or credentials", async () => {
  const devEnv = { NODE_ENV: "development" };
  assert.equal(isProductionLogging(devEnv), false);

  const logs = captureSink();
  const app = await startApp(devEnv, logs);
  const id = "507f1f77bcf86cd799439011";
  let requestId = "";

  try {
    const response = await fetch(
      `${app.url}/api/items/${id}?${SENSITIVE_QUERY}`,
      {
        headers: {
          Authorization: "Bearer secret-token-value",
          Cookie: "ecocycle.session=secret-cookie-value",
        },
      },
    );
    assert.equal(response.status, 200);
    requestId = response.headers.get("x-request-id") ?? "";

    assert.match(requestId, /^[A-Za-z0-9._-]{1,64}$/);
    assert.equal(logs.info.length, 1);
    assert.match(logs.info[0], /GET \/api\/items\/:id 200/);
    assert.match(logs.info[0], /ms/);
    assert.equal(logs.info[0].includes(id), false);
    assert.equal(logs.info[0].includes("supersecret123"), false);
    assert.equal(logs.info[0].includes("alice@example.com"), false);
    assert.equal(logs.info[0].includes("secret-token-value"), false);
    assert.equal(logs.info[0].includes("secret-cookie-value"), false);
    assert.equal(logs.errors.length, 0);
  } finally {
    await app.close();
  }
});

test("B-09: production logging emits redacted structured JSON only", async () => {
  const prodEnv = { NODE_ENV: "production", VERCEL: "1" };
  assert.equal(isProductionLogging(prodEnv), true);
  assert.equal(isProductionLogging({ NODE_ENV: "development" }), false);

  const logs = captureSink();
  const app = await startApp(prodEnv, logs);
  const id = "507f1f77bcf86cd799439011";
  let requestId = "";

  try {
    const response = await fetch(
      `${app.url}/api/items/${id}?${SENSITIVE_QUERY}`,
      {
        headers: {
          Authorization: "Bearer secret-token-value",
          Cookie: "ecocycle.session=secret-cookie-value",
          "X-Forwarded-For": "203.0.113.42",
        },
      },
    );
    assert.equal(response.status, 200);
    requestId = response.headers.get("x-request-id") ?? "";

    assert.equal(logs.info.length, 1);
    assert.equal(logs.errors.length, 0);
    const line = logs.info[0];
    assert.equal(line.includes("\n"), false);
    const entry = JSON.parse(line) as Record<string, unknown>;
    assert.equal(entry.level, "info");
    assert.equal(entry.method, "GET");
    assert.equal(entry.path, "/api/items/:id");
    assert.equal(entry.status, 200);
    assert.equal(entry.requestId, requestId);
    assert.equal(typeof entry.durationMs, "number");
    assert.equal("timestamp" in entry, true);

    for (const forbidden of [
      "supersecret123",
      "alice@example.com",
      "secret-token-value",
      "secret-cookie-value",
      "203.0.113.42",
      id,
      "Authorization",
      "Cookie",
    ]) {
      assert.equal(line.includes(forbidden), false, `must not log ${forbidden}`);
    }
  } finally {
    await app.close();
  }
});

test("B-09: production 5xx errors are not suppressed", async () => {
  const originalNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  const logs = captureSink();
  const app = await startApp({ NODE_ENV: "production", VERCEL: "1" }, logs);

  try {
    const response = await fetch(`${app.url}/api/items/123?fail=1`);
    assert.equal(response.status, 500);
    assert.equal(
      ((await response.json()) as { message: string }).message,
      "Internal server error",
    );

    assert.equal(logs.info.length, 0);
    assert.equal(logs.errors.length, 1, "5xx diagnostics must be emitted on stderr");
    const entry = JSON.parse(logs.errors[0]) as Record<string, unknown>;
    assert.equal(entry.level, "error");
    assert.equal(entry.status, 500);
    assert.equal(entry.path, "/api/items/:id");
  } finally {
    await app.close();
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
  }
});

test("B-09: redaction helpers preserve dev diagnostics and scrub production values", () => {
  const error = new Error(SENSITIVE_ERROR);
  const devValue = redactLogValue(error, false);
  assert.equal(devValue, error);

  const prodValue = String(redactLogValue(error, true));
  assert.match(prodValue, /^Error: /);
  for (const forbidden of [
    "pw123",
    "sk_test_fake1234567890",
    "user@example.com",
    "abc.def.ghi",
    "eyJhbGciOiJIUzI1NiJ9",
  ]) {
    assert.equal(prodValue.includes(forbidden), false, `must not log ${forbidden}`);
  }

  const redacted = redactSensitiveText(
    "Cookie: sid=abc123; Authorization: Bearer xyz.token; secret=shh",
  );
  assert.equal(redacted.includes("abc123"), false);
  assert.equal(redacted.includes("xyz.token"), false);
  assert.match(redacted, /Cookie=\[redacted\]/);
  assert.match(redacted, /Authorization=\[redacted\]/);
  assert.match(redacted, /secret=\[redacted\]/);
});
