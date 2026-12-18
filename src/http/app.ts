import { Hono } from "hono";
import { AgentService } from "../core/agents.ts";
import type { Config } from "../core/config.ts";
import type { AgentRepository, Clock } from "../core/ports.ts";
import { onError } from "./errors.ts";
import { requireToken } from "./middleware/auth.ts";
import { agentRoutes } from "./routes/agents.ts";

export interface AppDeps {
  config: Config;
  agents: AgentRepository;
  clock: Clock;
}

/** The one Hono app. Every entry (Cloudflare, Node) builds it the same way, only with different adapters. */
export function createApp(deps: AppDeps) {
  const agents = new AgentService({ repo: deps.agents, clock: deps.clock });

  const app = new Hono();
  app.onError(onError);
  app.notFound((c) => c.json({ error: { code: "not_found", message: "Route gak ada" } }, 404));

  app.get("/health", (c) => c.json({ ok: true, service: "dalang-api" }));

  const v1 = new Hono();
  v1.use("*", requireToken(deps.config.DALANG_API_TOKEN));
  v1.route("/agents", agentRoutes(agents));
  app.route("/v1", v1);

  return app;
}
