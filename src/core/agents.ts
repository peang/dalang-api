import { AgentPatch, NewAgent, type Agent } from "./agent.ts";
import { DomainError } from "./errors.ts";
import type { AgentRepository, Clock } from "./ports.ts";
import { parse } from "./validate.ts";

/** The org chart: who the agents are, what they do, and how much they may run and spend. */
export class AgentService {
  private readonly repo: AgentRepository;
  private readonly clock: Clock;

  constructor(deps: { repo: AgentRepository; clock: Clock }) {
    this.repo = deps.repo;
    this.clock = deps.clock;
  }

  list(): Promise<Agent[]> {
    return this.repo.list();
  }

  async get(id: string): Promise<Agent> {
    const agent = await this.repo.get(id);
    if (!agent) throw new DomainError("not_found", `Agent "${id}" gak ada`);
    return agent;
  }

  async create(input: unknown): Promise<Agent> {
    const data = parse(NewAgent, input);
    const now = this.clock.now();
    const agent: Agent = { ...data, createdAt: now, updatedAt: now };
    await this.repo.insert(agent);
    return agent;
  }

  async update(id: string, input: unknown): Promise<Agent> {
    const patch = parse(AgentPatch, input);
    const current = await this.get(id);
    const next: Agent = { ...current, ...patch, id: current.id, createdAt: current.createdAt, updatedAt: this.clock.now() };
    if (!(await this.repo.update(next))) throw new DomainError("not_found", `Agent "${id}" gak ada`);
    return next;
  }

  async remove(id: string): Promise<void> {
    if (!(await this.repo.remove(id))) throw new DomainError("not_found", `Agent "${id}" gak ada`);
  }
}
