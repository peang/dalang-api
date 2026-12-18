// Node entry (Mac mini, VPS, Railway): same app, node:sqlite + @hono/node-server instead of D1 + Workers.
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { migrate, openSqlite, sqliteDb } from "../adapters/node/sqlite.ts";
import { SqlAgentRepository } from "../adapters/sql/agents.ts";
import { loadConfig } from "../core/config.ts";
import { systemClock } from "../core/ports.ts";
import { createApp } from "../http/app.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const dbPath = process.env.DALANG_DB_PATH ?? join(root, "data/dalang.sqlite");
const port = Number(process.env.PORT ?? 8787);

if (dbPath !== ":memory:") mkdirSync(dirname(dbPath), { recursive: true });
const db = openSqlite(dbPath);
const applied = migrate(db, join(root, "migrations"));
if (applied.length) console.log(`migrations applied: ${applied.join(", ")}`);

const app = createApp({ config: loadConfig(process.env), agents: new SqlAgentRepository(sqliteDb(db)), clock: systemClock });

serve({ fetch: app.fetch, port, hostname: process.env.HOST ?? "127.0.0.1" }, (info) => {
  console.log(`dalang-api listening on http://${info.address}:${info.port}`);
});
