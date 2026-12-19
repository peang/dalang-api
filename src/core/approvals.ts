import {
  ACTION_LABEL, ActionRequest, ApprovalDecision, ApprovalFilter, ApprovalSettingsPatch, type ActionAnswer, type Approval,
} from "./approval.ts";
import { DomainError } from "./errors.ts";
import type { ApprovalRepository, Clock, Hub, Ids, ProjectRepository, RunRepository, TaskRepository } from "./ports.ts";
import type { Project } from "./project.ts";
import type { TaskFlow } from "./task-flow.ts";
import { parse } from "./validate.ts";

/** Asks the user before a risky action happens. Dalang only answers; the bridge is what holds the action back. */
export class ApprovalService {
  private readonly repo: ApprovalRepository;
  private readonly projects: ProjectRepository;
  private readonly tasks: TaskRepository;
  private readonly runs: RunRepository;
  private readonly flow: TaskFlow;
  private readonly clock: Clock;
  private readonly ids: Ids;
  private readonly hub: Hub;

  constructor(deps: { repo: ApprovalRepository; projects: ProjectRepository; tasks: TaskRepository; runs: RunRepository; flow: TaskFlow; clock: Clock; ids: Ids; hub: Hub }) {
    this.repo = deps.repo;
    this.projects = deps.projects;
    this.tasks = deps.tasks;
    this.runs = deps.runs;
    this.flow = deps.flow;
    this.clock = deps.clock;
    this.ids = deps.ids;
    this.hub = deps.hub;
  }

  list(query: unknown): Promise<Approval[]> {
    return this.repo.list(parse(ApprovalFilter, query));
  }

  async get(id: string): Promise<Approval> {
    const approval = await this.repo.get(id);
    if (!approval) throw new DomainError("not_found", `Persetujuan "${id}" gak ada`);
    return approval;
  }

  /** Called by the bridge that runs `runId`, before it lets the action out. */
  async ask(runId: string, bridgeId: string, input: unknown): Promise<ActionAnswer> {
    const { kind, title, content } = parse(ActionRequest, input);
    const run = await this.runs.get(runId);
    if (!run || run.status !== "running" || run.bridgeId !== bridgeId) throw new DomainError("conflict", `Run "${runId}" bukan lagi jalan di bridge ini`);
    const deny = (message: string): ActionAnswer => ({ decision: "deny", approvalId: null, message });
    if (run.source.type !== "task") return deny(`Aksi "${ACTION_LABEL[kind]}" cuma bisa dari tugas, bukan dari obrolan.`);
    const task = await this.tasks.get(run.source.id);
    if (task?.status !== "working" || run.stopRequestedAt) return deny("Tugasnya udah dihentiin.");
    const project = await this.projects.get(task.projectId);
    if (!project) throw new DomainError("not_found", `Project "${task.projectId}" gak ada`);

    const now = this.clock.now();
    const fingerprint = await sha256(JSON.stringify([kind, title, content]));
    const add = async (status: Approval["status"], usedAt: number | null = null) => {
      const id = this.ids.newId();
      const added = await this.repo.insert({
        id, projectId: project.id, taskId: task.id, runId, agentId: run.agentId, kind, title, content, fingerprint, status,
        decidedBy: null, reason: null, createdAt: now, decidedAt: status === "pending" ? null : now, usedAt,
      });
      return added ? id : null;
    };
    // The setting is read now, so "deny" also stops what was approved before.
    const setting = project.approvals[kind];
    if (setting === "deny") {
      return { decision: "deny", approvalId: await add("rejected"), message: `"${ACTION_LABEL[kind]}" dilarang di project ini. Jangan dicoba lagi dan jangan cari jalan lain.` };
    }
    if (setting === "allow") return { decision: "allow", approvalId: await add("used", now), message: "Boleh." };

    const used = await this.repo.use(task.id, fingerprint, now);
    if (used) return { decision: "allow", approvalId: used, message: "Udah disetujui. Cuma berlaku sekali ini." };
    const approvalId = (await add("pending")) ?? (await this.repo.pending(task.id, fingerprint));
    return {
      decision: "wait",
      approvalId,
      message: "Ditahan, nunggu persetujuan user. Jangan dicoba lagi dan jangan cari jalan lain. Tutup langkah ini sekarang, dan tulis apa yang ditahan.",
    };
  }

  async decide(id: string, by: string, input: unknown): Promise<Approval> {
    const { decision, reason } = parse(ApprovalDecision, input);
    const status = decision === "approve" ? "approved" : "rejected";
    if (!(await this.repo.decide({ id, status, by, reason: reason ?? null, now: this.clock.now() }))) {
      const { status: current } = await this.get(id);
      throw new DomainError("conflict", `Persetujuan ini udah dijawab atau gak berlaku lagi (${current})`);
    }
    const approval = await this.get(id);
    await this.flow.resume(approval.taskId).catch((err) => console.error("resume", approval.taskId, err)); // the next claim sweeps it up
    await this.hub.notify().catch(() => {});
    return approval;
  }

  /** Changes which actions of a project are asked, allowed or denied. */
  async configure(projectId: string, input: unknown): Promise<Project> {
    const patch = parse(ApprovalSettingsPatch, input);
    if (!(await this.projects.setApprovals(projectId, patch, this.clock.now()))) throw new DomainError("not_found", `Project "${projectId}" gak ada`);
    return (await this.projects.get(projectId))!;
  }
}

async function sha256(text: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
