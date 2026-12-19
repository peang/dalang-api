// Every interface the core needs from the outside world. Named after what the app needs, never after a vendor
// product: no D1, DO, R2 or KV here. Adapters in src/adapters/* implement them.
import type { Agent, RuntimeKind } from "./agent.ts";
import type { Approval, ApprovalFilter, ApprovalSettings } from "./approval.ts";
import type { Run, RunFilter, RunOutcome, RunSpec } from "./run.ts";
import type { BridgeState } from "./bridge.ts";
import type { Conversation, ConversationFilter } from "./conversation.ts";
import type { RunEvent, RunEventIn } from "./event.ts";
import type { Project, ProjectFilter } from "./project.ts";
import type { Task, TaskFilter, TaskStep } from "./task.ts";

export interface AgentRepository {
  list(): Promise<Agent[]>;
  get(id: string): Promise<Agent | null>;
  /** Throws DomainError("conflict") when the id is taken. */
  insert(agent: Agent): Promise<void>;
  /** Returns false when the agent does not exist. */
  update(agent: Agent): Promise<boolean>;
  /** Returns false when the agent does not exist. */
  remove(id: string): Promise<boolean>;
}

export interface RunRepository {
  insert(run: Run): Promise<void>;
  get(id: string): Promise<Run | null>;
  list(filter: RunFilter): Promise<Run[]>;
  /**
   * Atomically moves the oldest queued run of an active agent on `runtime` to running, skipping agents that
   * already run `max_parallel` tasks. Fails running rows whose `expires_at` passed first, so a dead bridge
   * never holds a slot forever. Steps of a task
   * go out only when `tasks` is true, to agents whose profile is not in `busyProfiles`, while their project is active, and once no other task (of any project) is at
   * work in one of their folders; order: project priority, then task priority, then age.
   */
  claimNext(args: { runtime: RuntimeKind; bridgeId: string; tasks: boolean; busyProfiles: string[]; now: number; graceMs: number }): Promise<Run | null>;
  /** Finishes a running run claimed by `bridgeId`. Returns false when it is not that bridge's running run. */
  finish(args: { id: string; bridgeId: string; outcome: RunOutcome; now: number }): Promise<boolean>;
  /** queued -> cancelled. Returns false when the run is not queued. */
  cancelQueued(id: string, now: number): Promise<boolean>;
  /** Marks a running run as asked to stop. Returns false when it is not running. */
  requestStop(id: string, now: number): Promise<boolean>;
  /** True while the conversation has a queued or running message. */
  conversationBusy(conversationId: string): Promise<boolean>;
}

export interface ProjectRepository {
  list(filter: ProjectFilter): Promise<Project[]>;
  get(id: string): Promise<Project | null>;
  /** Throws DomainError("conflict") when the id is taken. */
  insert(project: Project): Promise<void>;
  /** Everything except `approvals`. */
  update(project: Project): Promise<boolean>;
  /** Sets the given kinds, keeps the rest. Returns false when the project does not exist. */
  setApprovals(id: string, set: Partial<ApprovalSettings>, now: number): Promise<boolean>;
  /** Throws DomainError("conflict") when the project has tasks. */
  remove(id: string): Promise<boolean>;
}

/** A step and the run that does it. Always stored together. */
export interface NextStep {
  step: TaskStep;
  run: Run;
}

/** Where a move leaves the task. */
export type TaskState =
  | { status: "working" }
  /** No question: it waits for its pending approvals. */
  | { status: "waiting"; question: string | null }
  | { status: "done"; result: string }
  | { status: "failed"; error: string };

export interface TaskRepository {
  insert(task: Task, first: NextStep): Promise<void>;
  get(id: string): Promise<Task | null>;
  list(filter: TaskFilter): Promise<Task[]>;
  edit(args: Pick<Task, "id" | "title" | "labels" | "priority"> & { now: number }): Promise<void>;
  steps(taskId: string): Promise<TaskStep[]>;
  stepByRun(runId: string): Promise<TaskStep | null>;
  /** Runs that are over while their step is still running. */
  unsettled(limit: number): Promise<string[]>;
  /** Tasks that waited for approvals and have none pending any more. */
  answered(limit: number): Promise<string[]>;
  /** queued -> working, when a bridge picked up one of its runs. */
  started(id: string, now: number): Promise<void>;
  /** All or nothing: closes the step, sets the task's state and adds the next step. Does nothing unless the step is still running. */
  advance(args: { stepId: string; close: "done" | "failed"; state: TaskState; next: NextStep | null; now: number }): Promise<void>;
  /** A task that stopped goes back to queued with a new step. Returns false when it is no longer `from`. */
  reopen(args: { id: string; from: Task["status"]; maxSeq: number; next: NextStep; now: number }): Promise<boolean>;
  /** Cancels the task, its step, its queued run and its open approvals. Returns the run of that step, or null when the task was over already. */
  cancel(id: string, now: number): Promise<{ runId: string | null } | null>;
}

export interface ApprovalRepository {
  /** Returns false when the same action of the same task is pending already. */
  insert(approval: Approval): Promise<boolean>;
  get(id: string): Promise<Approval | null>;
  list(filter: ApprovalFilter): Promise<Approval[]>;
  /** A pending approval of the task, for one action or any. */
  pending(taskId: string, fingerprint?: string): Promise<string | null>;
  /** Atomically turns one approved action into used. Returns its id, or null when there is none. */
  use(taskId: string, fingerprint: string, now: number): Promise<string | null>;
  /** Returns false when it is not pending. */
  decide(args: { id: string; status: "approved" | "rejected"; by: string; reason: string | null; now: number }): Promise<boolean>;
}

export interface ConversationRepository {
  insert(c: Conversation): Promise<void>;
  get(id: string): Promise<Conversation | null>;
  list(filter: ConversationFilter): Promise<Conversation[]>;
  /** Records the runtime's own session id, and bumps updated_at. */
  setSession(id: string, sessionId: string, now: number): Promise<void>;
  touch(id: string, now: number): Promise<void>;
}

export interface RunEventRepository {
  /**
   * Stores events of a run that is running on `bridgeId`; anything else is ignored. Returns the events actually
   * stored (duplicates by seq are dropped), in seq order.
   */
  append(runId: string, bridgeId: string, events: RunEventIn[], now: number): Promise<RunEvent[]>;
  list(runId: string, after: number, limit: number): Promise<RunEvent[]>;
}

/**
 * Runs one task on one runtime (Hermes now; OpenClaw, Codex, Claude Code later). Implemented on the machine the
 * runtime lives on, by the bridge, never inside the API. Same contract for every runtime.
 */
export interface AgentRuntime {
  readonly kind: RuntimeKind;
  run(spec: RunSpec, signal: AbortSignal): Promise<RunOutcome>;
}

export interface BridgeRepository {
  save(state: BridgeState): Promise<void>;
  list(): Promise<BridgeState[]>;
}

/** Wakes connected bridges when there is new work. Cloudflare: the hub Durable Object; Node: the ws server. */
export interface BridgeNotifier {
  notify(): Promise<void>;
}

/** The live side of Dalang, held by the hub (Durable Object on Cloudflare, ws server on Node). */
export interface Hub extends BridgeNotifier {
  /** Asks the bridge running `runId` to stop it. */
  stop(runId: string, bridgeId: string): Promise<void>;
  /** The run is over: close its live streams. */
  ended(runId: string): Promise<void>;
  /** Server-sent events of a run: stored events after `after`, then live ones, then an `end` event. */
  stream(runId: string, after: number): Promise<ReadableStream<Uint8Array>>;
}

export interface Ids {
  newId(): string;
}

export const randomIds: Ids = { newId: () => crypto.randomUUID() };

export interface Clock {
  now(): number;
}

export const systemClock: Clock = { now: () => Date.now() };
