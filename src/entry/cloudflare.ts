// Cloudflare Workers entry: picks the Cloudflare adapters and hands them to the shared app.
import { d1Db } from "../adapters/cloudflare/d1.ts";
import { SqlAgentRepository } from "../adapters/sql/agents.ts";
import { loadConfig } from "../core/config.ts";
import { systemClock } from "../core/ports.ts";
import { createApp } from "../http/app.ts";

export interface Env {
  DB: D1Database;
  DALANG_API_TOKEN: string;
}

let cached: { env: Env; app: ReturnType<typeof createApp> } | undefined;

export default {
  fetch(req: Request, env: Env, ctx: ExecutionContext) {
    if (cached?.env !== env) {
      cached = { env, app: createApp({ config: loadConfig({ ...env }), agents: new SqlAgentRepository(d1Db(env.DB)), clock: systemClock }) };
    }
    return cached.app.fetch(req, env, ctx);
  },
} satisfies ExportedHandler<Env>;
