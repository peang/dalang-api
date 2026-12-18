// Runs the contract against a real local D1 (Miniflare, via wrangler's getPlatformProxy). No Cloudflare account needed.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll } from "vitest";
import { getPlatformProxy } from "wrangler";
import { d1Db } from "../../src/adapters/cloudflare/d1.ts";
import { SqlAgentRepository } from "../../src/adapters/sql/agents.ts";
import { agentRepositoryContract } from "./agent-repository.ts";

let proxy: Awaited<ReturnType<typeof getPlatformProxy<{ DB: D1Database }>>>;
const migrations = join(import.meta.dirname, "../../migrations");

beforeAll(async () => {
  proxy = await getPlatformProxy<{ DB: D1Database }>({ persist: false });
}, 60_000);
afterAll(() => proxy?.dispose());

agentRepositoryContract("d1", async () => {
  const db = proxy.env.DB;
  await db.exec("DROP TABLE IF EXISTS agents");
  for (const f of readdirSync(migrations).filter((n) => n.endsWith(".sql")).sort()) {
    // D1's exec() takes one statement per line, so strip comments and fold each statement onto one line.
    const sql = readFileSync(join(migrations, f), "utf8").replace(/--.*$/gm, "").replace(/\s+/g, " ").trim();
    for (const stmt of sql.split(";").map((s) => s.trim()).filter(Boolean)) await db.prepare(stmt).run();
  }
  return new SqlAgentRepository(d1Db(db));
});
