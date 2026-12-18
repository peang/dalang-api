import { Hono } from "hono";
import { AgentService } from "../core/agents.ts";
import type { Config } from "../core/config.ts";
import type {
  AgentRepository,
  BridgeRepository,
  Clock,
  ConversationRepository,
  Hub,
  Ids,
  RunRepository,
} from "../core/ports.ts";
import { ConversationService } from "../core/conversations.ts";
import { BridgeService } from "../core/bridges.ts";
import { RunService } from "../core/runs.ts";
import { onError } from "./errors.ts";
import { requireToken } from "./middleware/auth.ts";
import { requireBridge } from "./middleware/bridge-auth.ts";
import { agentRoutes } from "./routes/agents.ts";
import { conversationRoutes } from "./routes/conversations.ts";
import { bridgeRoutes, runRoutes } from "./routes/runs.ts";

/** Where dalang-bridge opens its socket. Handled by each platform entry, not by Hono. */
export const BRIDGE_CONNECT_PATH = "/v1/bridge/connect";

export interface AppDeps {
  config: Config;
  agents: AgentRepository;
  runs: RunRepository;
  conversations: ConversationRepository;
  bridges: BridgeRepository;
  clock: Clock;
  ids: Ids;
  hub: Hub;
}

/** The one Hono app. Every entry (Cloudflare, Node) builds it the same way, only with different adapters. */
export function createApp(deps: AppDeps) {
  const agents = new AgentService({ repo: deps.agents, clock: deps.clock });
  const runs = new RunService({
    runs: deps.runs,
    agents: deps.agents,
    conversations: deps.conversations,
    clock: deps.clock,
    ids: deps.ids,
    hub: deps.hub,
  });
  const conversations = new ConversationService({
    repo: deps.conversations,
    agents: deps.agents,
    runs: deps.runs,
    runService: runs,
    clock: deps.clock,
    ids: deps.ids,
  });
  const bridges = new BridgeService({ repo: deps.bridges, clock: deps.clock });

  const app = new Hono();
  app.onError(onError);
  app.notFound((c) => c.json({ error: { code: "not_found", message: "Route gak ada" } }, 404));

  app.get("/health", (c) => c.json({ ok: true, service: "dalang-api" }));

  const v1 = new Hono();
  const admin = new Hono();
  admin.use("*", requireToken(deps.config.DALANG_API_TOKEN));
  admin.route("/agents", agentRoutes(agents));
  admin.route("/runs", runRoutes(runs));
  admin.route("/conversations", conversationRoutes(conversations));
  admin.get("/bridges", async (c) => c.json({ bridges: await bridges.list() }));

  const bridge = new Hono();
  const bridgeKey = deps.config.DALANG_BRIDGE_PUBLIC_KEY;
  if (bridgeKey) {
    bridge.use("*", requireBridge(bridgeKey, deps.clock));
    bridge.route("/", bridgeRoutes(runs, bridges));
  } else {
    bridge.all("*", (c) => c.json({ error: { code: "disabled", message: "DALANG_BRIDGE_PUBLIC_KEY belum diisi" } }, 503));
  }

  v1.route("/bridge", bridge);
  v1.route("/", admin);
  app.route("/v1", v1);

  return app;
}
