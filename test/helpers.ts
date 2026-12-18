import { join } from "node:path";
import { migrate, openSqlite, sqliteDb } from "../src/adapters/node/sqlite.ts";
import { SqlAgentRepository } from "../src/adapters/sql/agents.ts";
import { SqlRunnerRepository } from "../src/adapters/sql/runners.ts";
import { SqlRunRepository } from "../src/adapters/sql/runs.ts";
import type { Config } from "../src/core/config.ts";
import { createApp } from "../src/http/app.ts";

export const ADMIN = "a".repeat(40);
export const RUNNER = "r".repeat(40);

/** The real app on an in-memory node:sqlite, with a settable clock and sequential ids. */
export function testApp(config: Partial<Config> = {}) {
  const db = openSqlite(":memory:");
  migrate(db, join(import.meta.dirname, "../migrations"));
  const sql = sqliteDb(db);
  const clock = { t: 1_000, now() { return this.t; } };
  let n = 0;
  const app = createApp({
    config: { DALANG_API_TOKEN: ADMIN, DALANG_RUNNER_TOKEN: RUNNER, ...config },
    agents: new SqlAgentRepository(sql),
    runs: new SqlRunRepository(sql),
    runners: new SqlRunnerRepository(sql),
    clock,
    ids: { newId: () => `run-${++n}` },
  });
  const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    app.request(path, {
      method,
      headers: { authorization: `Bearer ${ADMIN}`, ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
  const asRunner = (method: string, path: string, body?: unknown, runnerId = "mac-mini") =>
    call(method, path, body, { authorization: `Bearer ${RUNNER}`, "x-runner-id": runnerId });
  return { app, db, clock, call, asRunner };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const json = (r: Response): Promise<any> => r.json();
