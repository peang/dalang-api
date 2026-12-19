import { join } from "node:path";
import { migrate, openSqlite, sqliteDb } from "../../src/adapters/node/sqlite.ts";
import { SqlAgentRepository } from "../../src/adapters/sql/agents.ts";
import { agentRepositoryContract } from "./agent-repository.ts";
import { runRepositoryContract } from "./run-repository.ts";
import { taskRepositoryContract } from "./task-repository.ts";

const fresh = () => {
  const db = openSqlite(":memory:");
  migrate(db, join(import.meta.dirname, "../../migrations"));
  return sqliteDb(db);
};

agentRepositoryContract("node:sqlite", async () => new SqlAgentRepository(fresh()));
runRepositoryContract("node:sqlite", async () => fresh());
taskRepositoryContract("node:sqlite", async () => fresh());
