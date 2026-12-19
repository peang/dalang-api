// Cloudflare Workers entry: picks the Cloudflare adapters and hands them to the shared app.
import { d1Db } from "../adapters/cloudflare/d1.ts";
import { DalangHub, hubConnect, hubPort } from "../adapters/cloudflare/hub-do.ts";
import { SqlAgentRepository } from "../adapters/sql/agents.ts";
import { SqlApprovalRepository } from "../adapters/sql/approvals.ts";
import { SqlBridgeRepository } from "../adapters/sql/bridges.ts";
import { SqlConversationRepository } from "../adapters/sql/conversations.ts";
import { SqlProjectRepository } from "../adapters/sql/projects.ts";
import { SqlRunRepository } from "../adapters/sql/runs.ts";
import { SqlTaskRepository } from "../adapters/sql/tasks.ts";
import { loadConfig } from "../core/config.ts";
import { randomIds, systemClock } from "../core/ports.ts";
import { BRIDGE_CONNECT_PATH } from "../http/app.ts";
import { createApp } from "../http/app.ts";

export { DalangHub };

export interface Env {
  DB: D1Database;
  HUB: DurableObjectNamespace<DalangHub>;
  DALANG_API_TOKEN: string;
  DALANG_BRIDGE_PUBLIC_KEY?: string;
}

let cached: { env: Env; app: ReturnType<typeof createApp> } | undefined;

export default {
  fetch(req: Request, env: Env, ctx: ExecutionContext) {
    // The socket upgrade is platform-specific, so it never goes through Hono.
    if (new URL(req.url).pathname === BRIDGE_CONNECT_PATH) return hubConnect(env.HUB, req);
    if (cached?.env !== env) {
      const db = d1Db(env.DB);
      cached = {
        env,
        app: createApp({
          config: loadConfig({ ...env }),
          agents: new SqlAgentRepository(db),
          runs: new SqlRunRepository(db),
          conversations: new SqlConversationRepository(db),
          projects: new SqlProjectRepository(db),
          tasks: new SqlTaskRepository(db),
          approvals: new SqlApprovalRepository(db),
          bridges: new SqlBridgeRepository(db),
          clock: systemClock,
          ids: randomIds,
          hub: hubPort(env.HUB),
        }),
      };
    }
    return cached.app.fetch(req, env, ctx);
  },
} satisfies ExportedHandler<Env>;
