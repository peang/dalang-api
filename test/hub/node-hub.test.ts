// The hub end to end on the Node adapter: real HTTP server, real ws sockets, real Ed25519 signatures.
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { attachHub, type NodeHub } from "../../src/adapters/node/hub-ws.ts";
import { migrate, openSqlite, sqliteDb } from "../../src/adapters/node/sqlite.ts";
import { SqlAgentRepository } from "../../src/adapters/sql/agents.ts";
import { SqlApprovalRepository } from "../../src/adapters/sql/approvals.ts";
import { SqlBridgeRepository } from "../../src/adapters/sql/bridges.ts";
import { SqlConversationRepository } from "../../src/adapters/sql/conversations.ts";
import { SqlRunEventRepository } from "../../src/adapters/sql/run-events.ts";
import { SqlProjectRepository } from "../../src/adapters/sql/projects.ts";
import { SqlRunRepository } from "../../src/adapters/sql/runs.ts";
import { SqlTaskRepository } from "../../src/adapters/sql/tasks.ts";
import { BridgeService } from "../../src/core/bridges.ts";
import { HubCore } from "../../src/core/hub/hub.ts";
import { systemClock } from "../../src/core/ports.ts";
import { BRIDGE_CONNECT_PATH, createApp } from "../../src/http/app.ts";
import { ADMIN, BRIDGE_PUBLIC_KEY, bridgeAuth } from "../helpers.ts";

let cleanup: (() => void)[] = [];
afterEach(() => {
  for (const f of cleanup.reverse()) f();
  cleanup = [];
});

async function start() {
  const db = openSqlite(":memory:");
  migrate(db, join(import.meta.dirname, "../../migrations"));
  const sql = sqliteDb(db);
  const bridges = new SqlBridgeRepository(sql);
  const runs = new SqlRunRepository(sql);
  const core = new HubCore({
    bridges: new BridgeService({ repo: bridges, clock: systemClock }),
    runs,
    events: new SqlRunEventRepository(sql),
    clock: systemClock,
  });
  let hub: NodeHub | undefined;
  const app = createApp({
    config: { DALANG_API_TOKEN: ADMIN, DALANG_BRIDGE_PUBLIC_KEY: BRIDGE_PUBLIC_KEY },
    agents: new SqlAgentRepository(sql),
    runs,
    conversations: new SqlConversationRepository(sql),
    projects: new SqlProjectRepository(sql),
    tasks: new SqlTaskRepository(sql),
    approvals: new SqlApprovalRepository(sql),
    bridges,
    clock: systemClock,
    ids: { newId: () => crypto.randomUUID() },
    hub: {
      notify: async () => hub?.notify(),
      stop: async (r, b) => hub?.stop(r, b),
      ended: async (r) => hub?.ended(r),
      stream: async (r, a) => hub!.stream(r, a),
    },
  });
  const server = await new Promise<Server>((resolve) => {
    const s = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, () => resolve(s as Server)) as Server;
  });
  hub = attachHub(server, {
    path: BRIDGE_CONNECT_PATH,
    core,
    publicKey: BRIDGE_PUBLIC_KEY,
    clock: systemClock,
  });
  cleanup.push(() => hub?.close(), () => server.close());
  const base = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  const api = (method: string, path: string, body?: unknown) =>
    fetch(`http://${base}${path}`, {
      method,
      headers: { authorization: `Bearer ${ADMIN}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return { base, api, hub };
}

/** Opens a socket and collects every message it gets. */
function connect(base: string, auth?: string) {
  const ws = new WebSocket(`ws://${base}${BRIDGE_CONNECT_PATH}`, { headers: auth ? { authorization: auth } : {} });
  const got: string[] = [];
  const waiters: (() => void)[] = [];
  ws.on("message", (d) => {
    got.push(d.toString());
    for (const w of waiters.splice(0)) w();
  });
  cleanup.push(() => ws.terminate());
  const next = async (pred: (m: string) => boolean) => {
    for (let i = 0; i < 50; i++) {
      const hit = got.find(pred);
      if (hit) return hit;
      await new Promise<void>((r) => {
        waiters.push(r);
        setTimeout(r, 100);
      });
    }
    throw new Error(`no matching message; got ${JSON.stringify(got)}`);
  };
  return { ws, got, next };
}

const opened = (ws: WebSocket) =>
  new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("unexpected-response", (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
    ws.once("error", reject);
  });

const hello = (bridgeId = "mac-mini") =>
  JSON.stringify({ t: "hello", bridgeId, runtimes: ["hermes"], concurrency: 4, version: "0.1.0", startedAt: Date.now() });

describe("hub on Node", () => {
  it("refuses a socket without a valid signature", async () => {
    const { base } = await start();
    await expect(opened(connect(base).ws)).rejects.toThrow("HTTP 401");
    await expect(opened(connect(base, "Bridge 1766000000.AAAA").ws)).rejects.toThrow("HTTP 401");
  });

  it("welcomes a signed bridge, shows it online, answers ping and pushes work on a new run", async () => {
    const { base, api } = await start();
    const b = connect(base, await bridgeAuth(Date.now()));
    await opened(b.ws);
    b.ws.send(hello());
    expect(JSON.parse(await b.next((m) => m.includes("welcome")))).toEqual({ t: "welcome", bridgeId: "mac-mini" });

    const { bridges } = (await (await api("GET", "/v1/bridges")).json()) as { bridges: unknown[] };
    expect(bridges[0]).toMatchObject({ bridgeId: "mac-mini", online: true, runtimes: ["hermes"], concurrency: 4 });

    b.ws.send("ping");
    await b.next((m) => m === "pong");

    await api("POST", "/v1/agents", { id: "seno", name: "Seno", role: "fe", profile: "seno", provider: "anthropic", model: "m" });
    expect((await api("POST", "/v1/runs", { agentId: "seno", prompt: "halo" })).status).toBe(201);
    expect(JSON.parse(await b.next((m) => m.includes("work")))).toEqual({ t: "work" });

    b.ws.send(JSON.stringify({ t: "status", running: 3 }));
    await new Promise((r) => setTimeout(r, 100));
    expect(((await (await api("GET", "/v1/bridges")).json()) as { bridges: { running: number }[] }).bridges[0]!.running).toBe(3);
  });

  it("replaces the old socket when the same bridge reconnects", async () => {
    const { base, hub } = await start();
    const first = connect(base, await bridgeAuth(Date.now()));
    await opened(first.ws);
    first.ws.send(hello());
    await first.next((m) => m.includes("welcome"));
    const closed = new Promise<number>((r) => first.ws.once("close", (code) => r(code)));

    const second = connect(base, await bridgeAuth(Date.now()));
    await opened(second.ws);
    second.ws.send(hello());
    await second.next((m) => m.includes("welcome"));
    expect(await closed).toBe(4000);
    await new Promise((r) => setTimeout(r, 50));
    expect(hub.size()).toBe(1);
  });
});
