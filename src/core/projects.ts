import { DomainError } from "./errors.ts";
import type { AgentRepository, BridgeNotifier, Clock, ProjectRepository } from "./ports.ts";
import { NewProject, ProjectPatch, type Project } from "./project.ts";
import { parse } from "./validate.ts";

/** Projects: one business goal, one PM. Pausing a project holds its queued tasks; running ones finish. */
export class ProjectService {
  private readonly repo: ProjectRepository;
  private readonly agents: AgentRepository;
  private readonly clock: Clock;
  private readonly notifier: BridgeNotifier;

  constructor(deps: { repo: ProjectRepository; agents: AgentRepository; clock: Clock; notifier: BridgeNotifier }) {
    this.repo = deps.repo;
    this.agents = deps.agents;
    this.clock = deps.clock;
    this.notifier = deps.notifier;
  }

  list(): Promise<Project[]> {
    return this.repo.list();
  }

  async get(id: string): Promise<Project> {
    const p = await this.repo.get(id);
    if (!p) throw new DomainError("not_found", `Project "${id}" gak ada`);
    return p;
  }

  async create(input: unknown): Promise<Project> {
    const data = parse(NewProject, input);
    await this.requireAgent(data.pmAgentId);
    const now = this.clock.now();
    const p: Project = { ...data, createdAt: now, updatedAt: now };
    await this.repo.insert(p);
    return p;
  }

  async update(id: string, input: unknown): Promise<Project> {
    const patch = parse(ProjectPatch, input);
    const current = await this.get(id);
    if (patch.pmAgentId) await this.requireAgent(patch.pmAgentId);
    const next: Project = { ...current, ...patch, id: current.id, createdAt: current.createdAt, updatedAt: this.clock.now() };
    await this.repo.update(next);
    // Tasks queued while the project was not active may start now.
    if (next.status === "active" && current.status !== "active") await this.notifier.notify().catch(() => {});
    return next;
  }

  private async requireAgent(id: string): Promise<void> {
    if (!(await this.agents.get(id))) throw new DomainError("invalid", `Agent "${id}" gak ada`);
  }
}
