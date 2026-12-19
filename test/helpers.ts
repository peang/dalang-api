import { generateKeyPairSync } from "node:crypto";
import { join } from "node:path";
import { importBridgeKey, signBridge } from "../src/core/auth/bridge-signature.ts";
import { migrate, openSqlite, sqliteDb } from "../src/adapters/node/sqlite.ts";
import { SqlAgentRepository } from "../src/adapters/sql/agents.ts";
import { SqlApprovalRepository } from "../src/adapters/sql/approvals.ts";
import { SqlBridgeRepository } from "../src/adapters/sql/bridges.ts";
import { SqlConversationRepository } from "../src/adapters/sql/conversations.ts";
import { SqlRunEventRepository } from "../src/adapters/sql/run-events.ts";
import { SqlProjectRepository } from "../src/adapters/sql/projects.ts";
import { SqlRunRepository } from "../src/adapters/sql/runs.ts";
import { SqlTaskRepository } from "../src/adapters/sql/tasks.ts";
import { BridgeService } from "../src/core/bridges.ts";
import type { Config } from "../src/core/config.ts";
import { HubCore, localHub, type HubSocket } from "../src/core/hub/hub.ts";
import { createApp } from "../src/http/app.ts";

export const ADMIN = "a".repeat(40);
// A real Ed25519 pair, same format as production (raw 32-byte public / seed, base64).
const pair = generateKeyPairSync("ed25519");
export const BRIDGE_PUBLIC_KEY = pair.publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64");
export const BRIDGE_PRIVATE_KEY = pair.privateKey.export({ format: "der", type: "pkcs8" }).subarray(-32).toString("base64");
const bridgeKey = importBridgeKey(BRIDGE_PRIVATE_KEY);
export const bridgeAuth = async (nowMs: number) => signBridge(await bridgeKey, Math.floor(nowMs / 1000));

/** A socket the hub can talk to without a network: records what the hub sends. */
export function fakeSocket() {
  let tag: ReturnType<HubSocket["getTag"]> = null;
  const sent: string[] = [];
  const socket: HubSocket & { sent: string[] } = {
    sent,
    send: (f) => void sent.push(f),
    close: () => {},
    getTag: () => tag,
    setTag: (t) => void (tag = t),
  };
  return socket;
}

/** The real app on an in-memory node:sqlite, with a settable clock and sequential ids, and the real hub core. */
export function testApp(config: Partial<Config> = {}, opts: { fetch?: (input: string, init?: RequestInit) => Promise<Response> } = {}) {
  const db = openSqlite(":memory:");
  migrate(db, join(import.meta.dirname, "../migrations"));
  const sql = sqliteDb(db);
  const clock = { t: 1_766_000_000_000, now() { return this.t; } };
  let n = 0;
  let notified = 0;
  const runs = new SqlRunRepository(sql);
  const bridges = new SqlBridgeRepository(sql);
  const hubCore = new HubCore({
    bridges: new BridgeService({ repo: bridges, clock }),
    runs,
    events: new SqlRunEventRepository(sql),
    clock,
    keepaliveMs: 50,
  });
  const sockets: HubSocket[] = [];
  const hub = localHub(hubCore, () => sockets);
  const app = createApp({
    config: { DALANG_API_TOKEN: ADMIN, DALANG_BRIDGE_PUBLIC_KEY: BRIDGE_PUBLIC_KEY, ...config },
    agents: new SqlAgentRepository(sql),
    runs,
    conversations: new SqlConversationRepository(sql),
    projects: new SqlProjectRepository(sql),
    tasks: new SqlTaskRepository(sql),
    approvals: new SqlApprovalRepository(sql),
    bridges,
    clock,
    ids: { newId: () => `run-${++n}` },
    hub: { ...hub, notify: async () => void (notified++, await hub.notify()) },
    fetch: opts.fetch,
  });
  /** Connects a fake bridge socket (hello sent). */
  const socketBridge = async (bridgeId = "mac-mini") => {
    const s = fakeSocket();
    sockets.push(s);
    await hubCore.onMessage(s, sockets, JSON.stringify({ t: "hello", bridgeId, runtimes: ["hermes"], concurrency: 4, version: null, startedAt: 1 }));
    return { socket: s, send: (frame: unknown) => hubCore.onMessage(s, sockets, JSON.stringify(frame)) };
  };
  const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    app.request(path, {
      method,
      headers: { authorization: `Bearer ${ADMIN}`, ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
  const asBridge = async (method: string, path: string, body?: unknown, bridgeId = "mac-mini") =>
    call(method, path, body, { authorization: await bridgeAuth(clock.now()), "x-bridge-id": bridgeId });
  return { app, db, clock, call, asBridge, notified: () => notified, hubCore, socketBridge };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const json = (r: Response): Promise<any> => r.json();
