import { generateKeyPairSync } from "node:crypto";
import { join } from "node:path";
import { importBridgeKey, signBridge } from "../src/core/auth/bridge-signature.ts";
import { migrate, openSqlite, sqliteDb } from "../src/adapters/node/sqlite.ts";
import { SqlAgentRepository } from "../src/adapters/sql/agents.ts";
import { SqlBridgeRepository } from "../src/adapters/sql/bridges.ts";
import { SqlRunRepository } from "../src/adapters/sql/runs.ts";
import type { Config } from "../src/core/config.ts";
import { createApp } from "../src/http/app.ts";

export const ADMIN = "a".repeat(40);
// A real Ed25519 pair, same format as production (raw 32-byte public / seed, base64).
const pair = generateKeyPairSync("ed25519");
export const BRIDGE_PUBLIC_KEY = pair.publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64");
export const BRIDGE_PRIVATE_KEY = pair.privateKey.export({ format: "der", type: "pkcs8" }).subarray(-32).toString("base64");
const bridgeKey = importBridgeKey(BRIDGE_PRIVATE_KEY);
export const bridgeAuth = async (nowMs: number) => signBridge(await bridgeKey, Math.floor(nowMs / 1000));

/** The real app on an in-memory node:sqlite, with a settable clock and sequential ids. */
export function testApp(config: Partial<Config> = {}) {
  const db = openSqlite(":memory:");
  migrate(db, join(import.meta.dirname, "../migrations"));
  const sql = sqliteDb(db);
  const clock = { t: 1_766_000_000_000, now() { return this.t; } };
  let n = 0;
  let notified = 0;
  const app = createApp({
    config: { DALANG_API_TOKEN: ADMIN, DALANG_BRIDGE_PUBLIC_KEY: BRIDGE_PUBLIC_KEY, ...config },
    agents: new SqlAgentRepository(sql),
    runs: new SqlRunRepository(sql),
    bridges: new SqlBridgeRepository(sql),
    clock,
    ids: { newId: () => `run-${++n}` },
    notifier: { notify: async () => void notified++ },
  });
  const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    app.request(path, {
      method,
      headers: { authorization: `Bearer ${ADMIN}`, ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
  const asBridge = async (method: string, path: string, body?: unknown, bridgeId = "mac-mini") =>
    call(method, path, body, { authorization: await bridgeAuth(clock.now()), "x-bridge-id": bridgeId });
  return { app, db, clock, call, asBridge, notified: () => notified };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const json = (r: Response): Promise<any> => r.json();
