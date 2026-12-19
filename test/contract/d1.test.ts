// Runs the contract against a real local D1 (Miniflare, via wrangler's getPlatformProxy). No Cloudflare account needed.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll } from "vitest";
import { getPlatformProxy } from "wrangler";
import { d1Db } from "../../src/adapters/cloudflare/d1.ts";
import { SqlAgentRepository } from "../../src/adapters/sql/agents.ts";
import { agentRepositoryContract } from "./agent-repository.ts";
import { runRepositoryContract } from "./run-repository.ts";
import { taskRepositoryContract } from "./task-repository.ts";

let proxy: Awaited<ReturnType<typeof getPlatformProxy<{ DB: D1Database }>>>;
const migrations = join(import.meta.dirname, "../../migrations");

beforeAll(async () => {
  proxy = await getPlatformProxy<{ DB: D1Database }>({ persist: false });
}, 60_000);
afterAll(() => proxy?.dispose());

async function freshDb(): Promise<D1Database> {
  const db = proxy.env.DB;
  for (const t of ["approvals", "run_events", "bridges", "task_steps", "runs", "conversations", "tasks", "projects"]) await db.prepare(`DROP TABLE IF EXISTS ${t}`).run();
  await db.prepare("DROP TABLE IF EXISTS agents").run();
  for (const f of readdirSync(migrations).filter((n) => n.endsWith(".sql")).sort()) {
    // D1's exec() takes one statement per line, so strip comments and fold each statement onto one line.
    const sql = readFileSync(join(migrations, f), "utf8").replace(/--.*$/gm, "").replace(/\s+/g, " ").trim();
    for (const stmt of sql.split(";").map((s) => s.trim()).filter(Boolean)) await db.prepare(stmt).run();
  }
  return db;
}

agentRepositoryContract("d1", async () => new SqlAgentRepository(d1Db(await freshDb())));
runRepositoryContract("d1", async () => d1Db(await freshDb()));
taskRepositoryContract("d1", async () => d1Db(await freshDb()));
