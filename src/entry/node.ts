// Node entry (Mac mini, VPS, Railway): same app, node:sqlite + @hono/node-server + ws instead of D1 + Workers + DO.
import { mkdirSync } from "node:fs";
import type { Server } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { attachHub, type NodeHub } from "../adapters/node/hub-ws.ts";
import { migrate, openSqlite, sqliteDb } from "../adapters/node/sqlite.ts";
import { SqlAgentRepository } from "../adapters/sql/agents.ts";
import { SqlBridgeRepository } from "../adapters/sql/bridges.ts";
import { SqlRunRepository } from "../adapters/sql/runs.ts";
import { BridgeService } from "../core/bridges.ts";
import { loadConfig } from "../core/config.ts";
import { HubCore } from "../core/hub/hub.ts";
import { randomIds, systemClock } from "../core/ports.ts";
import { BRIDGE_CONNECT_PATH, createApp } from "../http/app.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const dbPath = process.env.DALANG_DB_PATH ?? join(root, "data/dalang.sqlite");
const port = Number(process.env.PORT ?? 8787);

if (dbPath !== ":memory:") mkdirSync(dirname(dbPath), { recursive: true });
const db = openSqlite(dbPath);
const applied = migrate(db, join(root, "migrations"));
if (applied.length) console.log(`migrations applied: ${applied.join(", ")}`);

const config = loadConfig(process.env);
const sql = sqliteDb(db);
const bridges = new SqlBridgeRepository(sql);
let hub: NodeHub | undefined;

const app = createApp({
  config,
  agents: new SqlAgentRepository(sql),
  runs: new SqlRunRepository(sql),
  bridges,
  clock: systemClock,
  ids: randomIds,
  notifier: { notify: async () => hub?.notify() },
});

const server = serve({ fetch: app.fetch, port, hostname: process.env.HOST ?? "127.0.0.1" }, (info) => {
  console.log(`dalang-api listening on http://${info.address}:${info.port}`);
}) as Server;

hub = attachHub(server, {
  path: BRIDGE_CONNECT_PATH,
  core: new HubCore({ bridges: new BridgeService({ repo: bridges, clock: systemClock }) }),
  publicKey: config.DALANG_BRIDGE_PUBLIC_KEY,
  clock: systemClock,
});
