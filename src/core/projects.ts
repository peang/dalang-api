import { DomainError } from "./errors.ts";
import type { AgentRepository, Clock, Hub, ProjectRepository } from "./ports.ts";
import { NewProject, ProjectFilter, ProjectPatch, type Project } from "./project.ts";
import { parse } from "./validate.ts";

/** Projects: one business goal, one PM, the rules and folders its agents work with. */
export class ProjectService {
  private readonly repo: ProjectRepository;
  private readonly agents: AgentRepository;
  private readonly clock: Clock;
  private readonly hub: Hub;

  constructor(deps: { repo: ProjectRepository; agents: AgentRepository; clock: Clock; hub: Hub }) {
    this.repo = deps.repo;
    this.agents = deps.agents;
    this.clock = deps.clock;
    this.hub = deps.hub;
  }

  list(query: unknown): Promise<Project[]> {
    return this.repo.list(parse(ProjectFilter, query));
  }

  async get(id: string): Promise<Project> {
    const project = await this.repo.get(id);
    if (!project) throw new DomainError("not_found", `Project "${id}" gak ada`);
    return project;
  }

  async create(input: unknown): Promise<Project> {
    const data = parse(NewProject, input);
    await this.needAgent(data.pmAgentId);
    const now = this.clock.now();
    const project: Project = { ...data, createdAt: now, updatedAt: now };
    await this.repo.insert(project);
    return project;
  }

  async update(id: string, input: unknown): Promise<Project> {
    const patch = parse(ProjectPatch, input);
    const current = await this.get(id);
    if (patch.pmAgentId) await this.needAgent(patch.pmAgentId);
    const next: Project = { ...current, ...patch, id: current.id, updatedAt: this.clock.now() };
    if (!(await this.repo.update(next))) throw new DomainError("not_found", `Project "${id}" gak ada`);
    // Resuming a project, or giving it more room, may let queued tasks start.
    await this.hub.notify().catch(() => {});
    return next;
  }

  async remove(id: string): Promise<void> {
    if (!(await this.repo.remove(id))) throw new DomainError("not_found", `Project "${id}" gak ada`);
  }

  private async needAgent(id: string) {
    if (!(await this.agents.get(id))) throw new DomainError("invalid", `Agent "${id}" gak ada`);
  }
}
