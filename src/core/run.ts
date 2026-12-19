import { z } from "zod";
import type { Agent, RuntimeKind } from "./agent.ts";
import { AgentId } from "./agent.ts";

export const RunStatus = z.enum(["queued", "running", "succeeded", "failed", "cancelled"]);
export type RunStatus = z.infer<typeof RunStatus>;

/** Body of POST /v1/runs. */
export const NewRun = z.object({
  agentId: AgentId,
  prompt: z.string().trim().min(1).max(100_000),
  timeoutMinutes: z.number().int().min(1).max(240).default(30),
});
export type NewRun = z.output<typeof NewRun>;

export const RunFilter = z.object({
  status: RunStatus.optional(),
  agentId: AgentId.optional(),
  conversationId: z.string().max(80).optional(),
  taskId: z.string().max(80).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type RunFilter = z.output<typeof RunFilter>;

export type Tokens = Record<string, number>;

/** Why a run exists: a message in a conversation, one step of a task, or asked directly through the API. Never two of these. */
export type RunSource = { type: "conversation" | "task"; id: string } | { type: "api"; id: null };

export interface Run {
  id: string;
  agentId: string;
  prompt: string;
  status: RunStatus;
  timeoutMs: number;
  bridgeId: string | null;
  model: string | null;
  output: string | null;
  error: string | null;
  sessionId: string | null;
  tokens: Tokens | null;
  costUsd: number | null;
  createdAt: number;
  startedAt: number | null;
  expiresAt: number | null;
  finishedAt: number | null;
  source: RunSource;
  stopRequestedAt: number | null;
}

/**
 * What a task may use while it runs. Names only: the bridge turns them into places on its machine, gives the agent
 * nothing else, and refuses what it does not know.
 */
export interface WorkOrder {
  taskId: string;
  projectId: string;
  /** May change these. */
  folders: string[];
  /** May only read these. */
  readFolders: string[];
}

/** Everything a runtime needs to run one task. Built by Dalang at claim time, so role/SOP/model changes apply to the next run without touching the runtime. */
export interface RunSpec {
  runId: string;
  runtime: RuntimeKind;
  agent: Pick<Agent, "id" | "name" | "role" | "profile" | "provider" | "model">;
  systemPrompt: string;
  prompt: string;
  timeoutMs: number;
  conversationId: string | null;
  /** Set for a step of a task: run it in a workspace of its own, with only this. */
  workOrder: WorkOrder | null;
  /**
   * The runtime session this run belongs to. Same for every message of a conversation, so the runtime keeps the
   * context; a task gets its own. The system prompt (role/SOP) is sent with every run, so a changed SOP applies
   * to the next message of the same session.
   */
  sessionKey: string;
}

/** What the bridge reports back. */
export const RunOutcome = z.object({
  ok: z.boolean(),
  output: z.string().max(1_000_000).default(""),
  error: z.string().max(20_000).nullable().default(null),
  sessionId: z.string().max(200).nullable().default(null),
  tokens: z.record(z.string(), z.number().int().nonnegative()).default({}),
  costUsd: z.number().nonnegative().nullable().default(null),
});
export type RunOutcome = z.output<typeof RunOutcome>;

export const ClaimRequest = z.object({
  runtime: z.string().min(1).max(40),
  bridgeId: z.string().trim().min(1).max(80),
  /** How many more task steps fit in workspaces on that machine. A bridge that does not say cannot make them, and gets none. */
  taskSlots: z.number().int().min(0).max(1000).default(0),
  /** Profiles that cannot start a step of a task right now, e.g. because their one workspace is in use. */
  busyProfiles: z.array(z.string().max(60)).max(1000).default([]),
});

/** Grace on top of the run's own timeout before Dalang gives up on a silent bridge. */
export const RUN_GRACE_MS = 5 * 60_000;
