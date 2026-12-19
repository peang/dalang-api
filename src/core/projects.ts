import { approvalSettings } from "./approval.ts";
import { DomainError } from "./errors.ts";
import type { AgentRepository, BridgeRepository, Clock, Hub, ProjectRepository } from "./ports.ts";
import { NewProject, ProjectFilter, ProjectPatch, type Project } from "./project.ts";
import { parse } from "./validate.ts";

/** Projects: one business goal, one PM, the rules and folders its agents work with. */
export class ProjectService {
  private readonly repo: ProjectRepository;
  private readonly agents: AgentRepository;
  private readonly bridges: BridgeRepository;
  private readonly clock: Clock;
  private readonly hub: Hub;

  constructor(deps: { repo: ProjectRepository; agents: AgentRepository; bridges: BridgeRepository; clock: Clock; hub: Hub }) {
    this.repo = deps.repo;
    this.agents = deps.agents;
    this.bridges = deps.bridges;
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
    await this.needFolders([...data.folders, ...data.readFolders]);
    onePerFolder(data);
    const now = this.clock.now();
    const project: Project = { ...data, approvals: approvalSettings(), createdAt: now, updatedAt: now };
    await this.repo.insert(project);
    return project;
  }

  async update(id: string, input: unknown): Promise<Project> {
    const patch = parse(ProjectPatch, input);
    const current = await this.get(id);
    if (patch.pmAgentId) await this.needAgent(patch.pmAgentId);
    const had = [...current.folders, ...current.readFolders];
    await this.needFolders([...(patch.folders ?? []), ...(patch.readFolders ?? [])].filter((f) => !had.includes(f)));
    const next: Project = { ...current, ...patch, id: current.id, updatedAt: this.clock.now() };
    onePerFolder(next);
    if (!(await this.repo.update(next))) throw new DomainError("not_found", `Project "${id}" gak ada`);
    // Resuming a project may let its queued tasks start.
    await this.hub.notify().catch(() => {});
    return next;
  }

  async remove(id: string): Promise<void> {
    if (!(await this.repo.remove(id))) throw new DomainError("not_found", `Project "${id}" gak ada`);
  }

  /** Only folders a bridge offers can be picked, so a typo shows up here and not in the middle of a task. */
  private async needFolders(names: string[]) {
    if (!names.length) return;
    const known = new Set((await this.bridges.list()).flatMap((b) => b.folders ?? []));
    const unknown = names.filter((n) => !known.has(n));
    if (unknown.length) throw new DomainError("invalid", `Folder gak ada di daftar dari bridge: ${unknown.join(", ")}`);
  }

  private async needAgent(id: string) {
    if (!(await this.agents.get(id))) throw new DomainError("invalid", `Agent "${id}" gak ada`);
  }
}

function onePerFolder({ folders, readFolders }: Pick<Project, "folders" | "readFolders">) {
  const both = folders.filter((f) => readFolders.includes(f));
  if (both.length) throw new DomainError("invalid", `Pilih ubah atau baca, jangan dua-duanya: ${both.join(", ")}`);
}
