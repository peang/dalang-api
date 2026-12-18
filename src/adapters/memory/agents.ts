import type { Agent } from "../../core/agent.ts";
import { DomainError } from "../../core/errors.ts";
import type { AgentRepository } from "../../core/ports.ts";

/** For tests and local experiments. Same contract as the SQL repository (see test/contract). */
export class MemoryAgentRepository implements AgentRepository {
  private readonly rows = new Map<string, Agent>();

  async list() {
    return [...this.rows.values()].sort((a, b) => a.name.localeCompare(b.name)).map((a) => ({ ...a }));
  }
  async get(id: string) {
    const a = this.rows.get(id);
    return a ? { ...a } : null;
  }
  async insert(agent: Agent) {
    if (this.rows.has(agent.id)) throw new DomainError("conflict", `Agent "${agent.id}" udah ada`);
    this.rows.set(agent.id, { ...agent });
  }
  async update(agent: Agent) {
    if (!this.rows.has(agent.id)) return false;
    this.rows.set(agent.id, { ...agent });
    return true;
  }
  async remove(id: string) {
    return this.rows.delete(id);
  }
}
