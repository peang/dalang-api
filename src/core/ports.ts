// Every interface the core needs from the outside world. Named after what the app needs, never after a vendor
// product: no D1, DO, R2 or KV here. Adapters in src/adapters/* implement them.
import type { Agent, RuntimeKind } from "./agent.ts";
import type { Run, RunFilter, RunOutcome, RunSpec } from "./run.ts";
import type { BridgeState } from "./bridge.ts";
import type { Conversation, ConversationFilter } from "./conversation.ts";
import type { RunEvent, RunEventIn } from "./event.ts";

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
   * never holds a slot forever.
   */
  claimNext(args: { runtime: RuntimeKind; bridgeId: string; now: number; graceMs: number }): Promise<Run | null>;
  /** Finishes a running run claimed by `bridgeId`. Returns false when it is not that bridge's running run. */
  finish(args: { id: string; bridgeId: string; outcome: RunOutcome; now: number }): Promise<boolean>;
  /** queued -> cancelled. Returns false when the run is not queued. */
  cancelQueued(id: string, now: number): Promise<boolean>;
  /** Records what the claim sent: system prompt hash and the session to resume. */
  annotate(id: string, info: { promptHash: string; resumeSessionId: string | null }): Promise<void>;
  /** Marks a running run as asked to stop. Returns false when it is not running. */
  requestStop(id: string, now: number): Promise<boolean>;
  /** True while the conversation has a queued or running message. */
  conversationBusy(conversationId: string): Promise<boolean>;
}

export interface ConversationRepository {
  insert(c: Conversation): Promise<void>;
  get(id: string): Promise<Conversation | null>;
  list(filter: ConversationFilter): Promise<Conversation[]>;
  /** Remembers the runtime session to resume next time, and bumps updated_at. */
  setSession(id: string, session: { sessionId: string | null; promptHash: string | null }, now: number): Promise<void>;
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
