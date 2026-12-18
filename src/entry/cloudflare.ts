// Cloudflare Workers entry: picks the Cloudflare adapters and hands them to the shared app.
import { d1Db } from "../adapters/cloudflare/d1.ts";
import { SqlAgentRepository } from "../adapters/sql/agents.ts";
import { SqlRunnerRepository } from "../adapters/sql/runners.ts";
import { SqlRunRepository } from "../adapters/sql/runs.ts";
import { loadConfig } from "../core/config.ts";
import { randomIds, systemClock } from "../core/ports.ts";
import { createApp } from "../http/app.ts";

export interface Env {
  DB: D1Database;
  DALANG_API_TOKEN: string;
  DALANG_RUNNER_TOKEN?: string;
}

let cached: { env: Env; app: ReturnType<typeof createApp> } | undefined;

export default {
  fetch(req: Request, env: Env, ctx: ExecutionContext) {
    if (cached?.env !== env) {
      const db = d1Db(env.DB);
      cached = {
        env,
        app: createApp({ config: loadConfig({ ...env }), agents: new SqlAgentRepository(db), runs: new SqlRunRepository(db), runners: new SqlRunnerRepository(db), clock: systemClock, ids: randomIds }),
      };
    }
    return cached.app.fetch(req, env, ctx);
  },
} satisfies ExportedHandler<Env>;
