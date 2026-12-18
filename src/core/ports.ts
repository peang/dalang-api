// Every interface the core needs from the outside world. Named after what the app needs, never after a vendor
// product: no D1, DO, R2 or KV here. Adapters in src/adapters/* implement them.
import type { Agent } from "./agent.ts";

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

export interface Clock {
  now(): number;
}

export const systemClock: Clock = { now: () => Date.now() };
