import { join } from "node:path";
import { migrate, openSqlite, sqliteDb } from "../../src/adapters/node/sqlite.ts";
import { SqlAgentRepository } from "../../src/adapters/sql/agents.ts";
import { agentRepositoryContract } from "./agent-repository.ts";

agentRepositoryContract("node:sqlite", async () => {
  const db = openSqlite(":memory:");
  migrate(db, join(import.meta.dirname, "../../migrations"));
  return new SqlAgentRepository(sqliteDb(db));
});
