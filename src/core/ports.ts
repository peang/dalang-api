// Every interface the core needs from the outside world. Named after what the app needs, never after a vendor
// product: no D1, DO, R2 or KV here. Adapters in src/adapters/* implement them.
import type { Agent, RuntimeKind } from "./agent.ts";
import type { Run, RunFilter, RunOutcome, RunSpec } from "./run.ts";
import type { RunnerState } from "./runner.ts";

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
   * already run `max_parallel` tasks. Fails running rows whose `expires_at` passed first, so a dead runner
   * never holds a slot forever.
   */
  claimNext(args: { runtime: RuntimeKind; runnerId: string; now: number; graceMs: number }): Promise<Run | null>;
  /** Finishes a running run claimed by `runnerId`. Returns false when it is not that runner's running run. */
  finish(args: { id: string; runnerId: string; outcome: RunOutcome; now: number }): Promise<boolean>;
  /** queued -> cancelled. Returns false when the run is not queued. */
  cancelQueued(id: string, now: number): Promise<boolean>;
}

/**
 * Runs one task on one runtime (Hermes now; OpenClaw, Codex, Claude Code later). Implemented on the machine the
 * runtime lives on, by the runner, never inside the API. Same contract for every runtime.
 */
export interface AgentRuntime {
  readonly kind: RuntimeKind;
  run(spec: RunSpec, signal: AbortSignal): Promise<RunOutcome>;
}

export interface RunnerRepository {
  save(state: RunnerState): Promise<void>;
  list(): Promise<RunnerState[]>;
}

export interface Ids {
  newId(): string;
}

export const randomIds: Ids = { newId: () => crypto.randomUUID() };

export interface Clock {
  now(): number;
}

export const systemClock: Clock = { now: () => Date.now() };
