import { Hono } from "hono";
import { AgentService } from "../core/agents.ts";
import type { Config } from "../core/config.ts";
import type { AgentRepository, Clock, Ids, RunnerRepository, RunRepository } from "../core/ports.ts";
import { RunnerService } from "../core/runners.ts";
import { RunService } from "../core/runs.ts";
import { onError } from "./errors.ts";
import { requireToken } from "./middleware/auth.ts";
import { agentRoutes } from "./routes/agents.ts";
import { runnerRoutes, runRoutes } from "./routes/runs.ts";

export interface AppDeps {
  config: Config;
  agents: AgentRepository;
  runs: RunRepository;
  runners: RunnerRepository;
  clock: Clock;
  ids: Ids;
}

/** The one Hono app. Every entry (Cloudflare, Node) builds it the same way, only with different adapters. */
export function createApp(deps: AppDeps) {
  const agents = new AgentService({ repo: deps.agents, clock: deps.clock });
  const runs = new RunService({ runs: deps.runs, agents: deps.agents, clock: deps.clock, ids: deps.ids });
  const runners = new RunnerService({ repo: deps.runners, clock: deps.clock });

  const app = new Hono();
  app.onError(onError);
  app.notFound((c) => c.json({ error: { code: "not_found", message: "Route gak ada" } }, 404));

  app.get("/health", (c) => c.json({ ok: true, service: "dalang-api" }));

  const v1 = new Hono();
  const admin = new Hono();
  admin.use("*", requireToken(deps.config.DALANG_API_TOKEN));
  admin.route("/agents", agentRoutes(agents));
  admin.route("/runs", runRoutes(runs));
  admin.get("/runners", async (c) => c.json({ runners: await runners.list() }));

  const runner = new Hono();
  const runnerToken = deps.config.DALANG_RUNNER_TOKEN;
  if (runnerToken) {
    runner.use("*", requireToken(runnerToken));
    runner.route("/", runnerRoutes(runs, runners));
  } else {
    runner.all("*", (c) => c.json({ error: { code: "disabled", message: "DALANG_RUNNER_TOKEN belum diisi" } }, 503));
  }

  v1.route("/runner", runner);
  v1.route("/", admin);
  app.route("/v1", v1);

  return app;
}
