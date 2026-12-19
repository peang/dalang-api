// Node entry (Mac mini, VPS, Railway): same app, node:sqlite + @hono/node-server + ws instead of D1 + Workers + DO.
import { mkdirSync } from "node:fs";
import type { Server } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { attachHub, type NodeHub } from "../adapters/node/hub-ws.ts";
import { migrate, openSqlite, sqliteDb } from "../adapters/node/sqlite.ts";
import { SqlAgentRepository } from "../adapters/sql/agents.ts";
import { SqlApprovalRepository } from "../adapters/sql/approvals.ts";
import { SqlBridgeRepository } from "../adapters/sql/bridges.ts";
import { SqlConversationRepository } from "../adapters/sql/conversations.ts";
import { SqlRunEventRepository } from "../adapters/sql/run-events.ts";
import { SqlProjectRepository } from "../adapters/sql/projects.ts";
import { SqlRunRepository } from "../adapters/sql/runs.ts";
import { SqlTaskRepository } from "../adapters/sql/tasks.ts";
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
const runs = new SqlRunRepository(sql);
const core = new HubCore({
  bridges: new BridgeService({ repo: bridges, clock: systemClock }),
  runs,
  events: new SqlRunEventRepository(sql),
  clock: systemClock,
});
let hub: NodeHub | undefined;
const notReady = () => Promise.reject(new Error("hub belum siap"));

const app = createApp({
  config,
  agents: new SqlAgentRepository(sql),
  runs,
  conversations: new SqlConversationRepository(sql),
  projects: new SqlProjectRepository(sql),
  tasks: new SqlTaskRepository(sql),
  approvals: new SqlApprovalRepository(sql),
  bridges,
  clock: systemClock,
  ids: randomIds,
  // The ws server needs the HTTP server, which needs the app: forward to the hub once it exists.
  hub: {
    notify: async () => hub?.notify(),
    stop: async (runId, bridgeId) => hub?.stop(runId, bridgeId),
    ended: async (runId) => hub?.ended(runId),
    stream: (runId, after) => (hub ? hub.stream(runId, after) : notReady()),
  },
});

const server = serve({ fetch: app.fetch, port, hostname: process.env.HOST ?? "127.0.0.1" }, (info) => {
  console.log(`dalang-api listening on http://${info.address}:${info.port}`);
}) as Server;

hub = attachHub(server, {
  path: BRIDGE_CONNECT_PATH,
  core,
  publicKey: config.DALANG_BRIDGE_PUBLIC_KEY,
  clock: systemClock,
});
