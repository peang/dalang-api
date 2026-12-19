import { Hono } from "hono";
import { cors } from "hono/cors";
import { LoginService } from "../core/auth/login.ts";
import type { Fetch } from "../core/auth/google.ts";
import { loginConfig, missingLogin } from "../core/config.ts";
import { AgentService } from "../core/agents.ts";
import type { Config } from "../core/config.ts";
import type {
  AgentRepository,
  ApprovalRepository,
  BridgeRepository,
  Clock,
  ConversationRepository,
  Hub,
  Ids,
  ProjectRepository,
  RunRepository,
  TaskRepository,
} from "../core/ports.ts";
import { ConversationService } from "../core/conversations.ts";
import { ApprovalService } from "../core/approvals.ts";
import { BridgeService } from "../core/bridges.ts";
import { ProjectService } from "../core/projects.ts";
import { RunService } from "../core/runs.ts";
import { TaskFlow } from "../core/task-flow.ts";
import { TaskService } from "../core/tasks.ts";
import { onError } from "./errors.ts";
import { requireAdmin, type AdminEnv } from "./middleware/auth.ts";
import { authRoutes } from "./routes/auth.ts";
import { requireBridge } from "./middleware/bridge-auth.ts";
import { agentRoutes } from "./routes/agents.ts";
import { approvalRoutes, approvalSettingRoutes } from "./routes/approvals.ts";
import { conversationRoutes } from "./routes/conversations.ts";
import { projectRoutes } from "./routes/projects.ts";
import { bridgeRoutes, runRoutes } from "./routes/runs.ts";
import { taskRoutes } from "./routes/tasks.ts";

/** Where dalang-bridge opens its socket. Handled by each platform entry, not by Hono. */
export const BRIDGE_CONNECT_PATH = "/v1/bridge/connect";

export interface AppDeps {
  config: Config;
  agents: AgentRepository;
  runs: RunRepository;
  conversations: ConversationRepository;
  projects: ProjectRepository;
  tasks: TaskRepository;
  approvals: ApprovalRepository;
  bridges: BridgeRepository;
  clock: Clock;
  ids: Ids;
  hub: Hub;
  /** Outbound HTTP (Google login). Defaults to the platform fetch. */
  fetch?: Fetch;
}

/** The one Hono app. Every entry (Cloudflare, Node) builds it the same way, only with different adapters. */
export function createApp(deps: AppDeps) {
  const agents = new AgentService({ repo: deps.agents, clock: deps.clock });
  const flow = new TaskFlow({ tasks: deps.tasks, projects: deps.projects, agents: deps.agents, runs: deps.runs, approvals: deps.approvals, clock: deps.clock, ids: deps.ids });
  const runs = new RunService({
    runs: deps.runs,
    agents: deps.agents,
    conversations: deps.conversations,
    tasks: deps.tasks,
    projects: deps.projects,
    flow,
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
  const projects = new ProjectService({ repo: deps.projects, agents: deps.agents, bridges: deps.bridges, clock: deps.clock, hub: deps.hub });
  const tasks = new TaskService({ tasks: deps.tasks, projects: deps.projects, approvals: deps.approvals, flow, runs, clock: deps.clock, ids: deps.ids, hub: deps.hub });
  const approvals = new ApprovalService({
    repo: deps.approvals, projects: deps.projects, tasks: deps.tasks, runs: deps.runs, flow, clock: deps.clock, ids: deps.ids, hub: deps.hub,
  });
  const bridges = new BridgeService({ repo: deps.bridges, clock: deps.clock });

  const loginCfg = loginConfig(deps.config);
  const login = loginCfg ? new LoginService({ cfg: loginCfg, clock: deps.clock, fetch: deps.fetch ?? ((i, init) => fetch(i, init)) }) : null;

  const app = new Hono();
  app.onError(onError);
  if (loginCfg) {
    // dalang-web calls with its cookie; no other site may.
    app.use(
      "/v1/*",
      cors({
        origin: loginCfg.webOrigin,
        credentials: true,
        allowMethods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
        allowHeaders: ["content-type", "last-event-id"],
        maxAge: 600,
      }),
    );
  }
  app.notFound((c) => c.json({ error: { code: "not_found", message: "Route gak ada" } }, 404));

  app.get("/health", (c) => c.json({ ok: true, service: "dalang-api" }));

  const v1 = new Hono();
  const admin = new Hono<AdminEnv>();
  admin.use("*", requireAdmin(deps.config.DALANG_API_TOKEN, login));
  admin.route("/agents", agentRoutes(agents));
  admin.route("/runs", runRoutes(runs));
  admin.route("/conversations", conversationRoutes(conversations));
  admin.route("/projects", projectRoutes(projects));
  admin.route("/projects", approvalSettingRoutes(approvals));
  admin.route("/approvals", approvalRoutes(approvals));
  admin.route("/tasks", taskRoutes(tasks));
  admin.get("/bridges", async (c) => c.json({ bridges: await bridges.list() }));

  const bridge = new Hono();
  const bridgeKey = deps.config.DALANG_BRIDGE_PUBLIC_KEY;
  if (bridgeKey) {
    bridge.use("*", requireBridge(bridgeKey, deps.clock));
    bridge.route("/", bridgeRoutes(runs, bridges, approvals));
  } else {
    bridge.all("*", (c) => c.json({ error: { code: "disabled", message: "DALANG_BRIDGE_PUBLIC_KEY belum diisi" } }, 503));
  }

  if (login) v1.route("/auth", authRoutes(login));
  else {
    const missing = missingLogin(deps.config);
    v1.all("/auth/*", (c) => c.json({ error: { code: "disabled", message: `Login Google belum disetel, yang kurang: ${missing.join(", ")}` } }, 503));
  }
  v1.route("/bridge", bridge);
  v1.route("/", admin);
  app.route("/v1", v1);

  return app;
}
