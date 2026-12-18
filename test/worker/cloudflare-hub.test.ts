// The Cloudflare entry for real, in local workerd (wrangler): Worker + D1 + the DalangHub Durable Object + a ws
// socket signed like dalang-bridge. Proves the Cloudflare adapters, not just the Node ones.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { unstable_startWorker } from "wrangler";
import WebSocket from "ws";
import { ADMIN, BRIDGE_PUBLIC_KEY, bridgeAuth } from "../helpers.ts";

const root = join(import.meta.dirname, "../..");
let dir: string;
let worker: Awaited<ReturnType<typeof unstable_startWorker>>;
let base: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "dalang-wrk-"));
  execFileSync(process.execPath, [join(root, "node_modules/wrangler/bin/wrangler.js"), "d1", "migrations", "apply", "dalang", "--local", "--persist-to", dir], {
    cwd: root,
    stdio: "ignore",
    env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" },
  });
  worker = await unstable_startWorker({
    config: join(root, "wrangler.jsonc"),
    dev: { persist: dir, server: { hostname: "127.0.0.1", port: 0 }, inspector: false, logLevel: "none" },
    bindings: {
      DALANG_API_TOKEN: { type: "plain_text", value: ADMIN },
      DALANG_BRIDGE_PUBLIC_KEY: { type: "plain_text", value: BRIDGE_PUBLIC_KEY },
    },
  });
  base = (await worker.url).host;
}, 120_000);

afterAll(async () => {
  await worker?.dispose();
  rmSync(dir, { recursive: true, force: true });
});

const api = (method: string, path: string, body?: unknown) =>
  fetch(`http://${base}${path}`, {
    method,
    headers: { authorization: `Bearer ${ADMIN}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

describe("Cloudflare entry (local workerd)", () => {
  it("serves the API from D1", async () => {
    expect((await api("GET", "/health")).status).toBe(200);
    expect((await api("POST", "/v1/agents", { id: "seno", name: "Seno", role: "fe", profile: "seno", provider: "anthropic", model: "m" })).status).toBe(201);
  });

  it("refuses an unsigned socket", async () => {
    const ws = new WebSocket(`ws://${base}/v1/bridge/connect`);
    const status = await new Promise<number>((r) => ws.once("unexpected-response", (_q, res) => r(res.statusCode ?? 0)));
    expect(status).toBe(401);
  });

  it("holds a signed bridge in the Durable Object and pushes work when a run is queued", async () => {
    const ws = new WebSocket(`ws://${base}/v1/bridge/connect`, { headers: { authorization: await bridgeAuth(Date.now()) } });
    const got: string[] = [];
    ws.on("message", (d) => got.push(d.toString()));
    await new Promise((r, j) => (ws.once("open", r), ws.once("error", j)));
    const until = async (pred: (m: string) => boolean) => {
      for (let i = 0; i < 100 && !got.some(pred); i++) await new Promise((r) => setTimeout(r, 50));
      expect(got.some(pred), JSON.stringify(got)).toBe(true);
    };

    ws.send(JSON.stringify({ t: "hello", bridgeId: "mac-mini", runtimes: ["hermes"], concurrency: 2, version: null, startedAt: Date.now() }));
    await until((m) => m.includes("welcome"));
    ws.send("ping");
    await until((m) => m === "pong");

    const { bridges } = (await (await api("GET", "/v1/bridges")).json()) as { bridges: { bridgeId: string; online: boolean }[] };
    expect(bridges).toMatchObject([{ bridgeId: "mac-mini", online: true }]);

    expect((await api("POST", "/v1/runs", { agentId: "seno", prompt: "halo" })).status).toBe(201);
    await until((m) => m.includes('"work"'));
    ws.close();
  });
});
