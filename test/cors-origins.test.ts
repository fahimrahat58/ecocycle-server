import "dotenv/config";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { test } from "node:test";

/**
 * The CORS allowlist is computed when `src/app.ts` is imported, so each mode
 * (production vs development) is exercised in a fresh child process to prove
 * the policy actually changes with the deployment environment.
 */
const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tsxCli = path.join(serverRoot, "node_modules", "tsx", "dist", "cli.mjs");

const probe = (env: Record<string, string | undefined>) => {
  const script = `
    import "dotenv/config";
    const { default: app } = await import("./src/app.ts");
    const server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const port = server.address().port;
    const origins = [
      "https://ecocycle-client-jet.vercel.app",
      "https://ecocycle-client-jet.vercel.app.evil.com",
      "https://ecocycle-client-evil.vercel.app",
      "https://evil.example.com",
      "http://localhost:3000",
      "http://127.0.0.1:3001",
    ];
    const out = {};
    for (const origin of origins) {
      const res = await fetch("http://127.0.0.1:" + port + "/api/health", {
        method: "OPTIONS",
        headers: { origin, "access-control-request-method": "GET" },
      });
      out[origin] = { status: res.status, allowOrigin: res.headers.get("access-control-allow-origin") };
    }
    server.close();
    console.log("PROBE_JSON:" + JSON.stringify(out));
    process.exit(0);
  `;
  const result = spawnSync(process.execPath, [tsxCli, "--input-type=module", "-e", script], {
    cwd: serverRoot,
    env: { ...process.env, ...env },
    encoding: "utf8",
    timeout: 120000,
  });
  const line = (result.stdout || "").split(/\r?\n/).find((l) => l.startsWith("PROBE_JSON:"));
  assert.ok(line, `probe failed: ${result.stderr?.slice(0, 500)}`);
  return JSON.parse(line.slice("PROBE_JSON:".length)) as Record<string, { status: number; allowOrigin: string | null }>;
};

test("production: configured and explicit production origin allowed; localhost and lookalikes denied", () => {
  const result = probe({ VERCEL: "1", VERCEL_ENV: "production" });

  assert.equal(result["https://ecocycle-client-jet.vercel.app"].allowOrigin, "https://ecocycle-client-jet.vercel.app");

  for (const origin of [
    "https://ecocycle-client-jet.vercel.app.evil.com",
    "https://ecocycle-client-evil.vercel.app",
    "https://evil.example.com",
    "http://localhost:3000",
    "http://127.0.0.1:3001",
  ]) {
    assert.equal(result[origin].allowOrigin, null, `${origin} must not be reflected with credentials in production`);
  }
});

test("development: localhost remains available for local tooling", () => {
  const result = probe({ VERCEL: undefined, VERCEL_ENV: undefined });
  assert.equal(result["http://localhost:3000"].allowOrigin, "http://localhost:3000");
  assert.equal(result["http://127.0.0.1:3001"].allowOrigin, "http://127.0.0.1:3001");
  assert.equal(result["https://evil.example.com"].allowOrigin, null);
});
