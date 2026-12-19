import { DomainError } from "./errors.ts";
import type { ApprovalRepository, Clock, Hub, Ids, ProjectRepository, TaskRepository } from "./ports.ts";
import type { RunService } from "./runs.ts";
import { firstMaxSeq, type TaskFlow } from "./task-flow.ts";
import { NewTask, TaskFilter, TaskPatch, TaskReply, type Task, type TaskStepView } from "./task.ts";
import { parse } from "./validate.ts";

/** What the user does with tasks. How a task moves on by itself is in TaskFlow. */
export class TaskService {
  private readonly tasks: TaskRepository;
  private readonly projects: ProjectRepository;
  private readonly approvals: ApprovalRepository;
  private readonly flow: TaskFlow;
  private readonly runs: RunService;
  private readonly clock: Clock;
  private readonly ids: Ids;
  private readonly hub: Hub;

  constructor(deps: { tasks: TaskRepository; projects: ProjectRepository; approvals: ApprovalRepository; flow: TaskFlow; runs: RunService; clock: Clock; ids: Ids; hub: Hub }) {
    this.tasks = deps.tasks;
    this.projects = deps.projects;
    this.approvals = deps.approvals;
    this.flow = deps.flow;
    this.runs = deps.runs;
    this.clock = deps.clock;
    this.ids = deps.ids;
    this.hub = deps.hub;
  }

  list(query: unknown): Promise<Task[]> {
    return this.tasks.list(parse(TaskFilter, query));
  }

  async get(id: string): Promise<Task> {
    const task = await this.tasks.get(id);
    if (!task) throw new DomainError("not_found", `Tugas "${id}" gak ada`);
    return task;
  }

  async steps(id: string): Promise<TaskStepView[]> {
    await this.get(id);
    return this.flow.steps(id);
  }

  /** Gives a task to the project's PM, who starts right away (or when the project has room). */
  async create(input: unknown): Promise<Task> {
    const { stepTimeoutMinutes, ...data } = parse(NewTask, input);
    const project = await this.projects.get(data.projectId);
    if (!project) throw new DomainError("invalid", `Project "${data.projectId}" gak ada`);
    if (project.status === "done") throw new DomainError("conflict", `Project "${project.name}" udah selesai. Aktifin lagi dulu`);
    const folders = data.folders ?? project.folders;
    const readFolders = (data.readFolders ?? project.readFolders).filter((f) => !folders.includes(f));
    const all = [...project.folders, ...project.readFolders];
    const extra = [...folders, ...readFolders].filter((f) => !all.includes(f));
    if (extra.length) throw new DomainError("invalid", `Folder bukan punya project "${project.name}": ${extra.join(", ")}`);
    const now = this.clock.now();
    const task: Task = {
      ...data, folders, readFolders, id: this.ids.newId(), status: "queued", question: null, result: null, error: null, stepTimeoutMs: stepTimeoutMinutes * 60_000,
      maxSeq: firstMaxSeq(0), createdAt: now, updatedAt: now, finishedAt: null,
    };
    await this.tasks.insert(task, await this.flow.pmTurn(task, []));
    await this.hub.notify().catch(() => {});
    return task;
  }

  async update(id: string, input: unknown): Promise<Task> {
    const patch = parse(TaskPatch, input);
    const task = await this.get(id);
    await this.tasks.edit({ id, title: patch.title ?? task.title, labels: patch.labels ?? task.labels, priority: patch.priority ?? task.priority, now: this.clock.now() });
    return this.get(id);
  }

  /** Answers the PM, or picks up a task that stopped (failed, cancelled, or done but needing more). */
  async reply(id: string, input: unknown): Promise<Task> {
    const { text } = parse(TaskReply, input);
    const task = await this.get(id);
    if (task.status === "queued" || task.status === "working") throw new DomainError("conflict", "Tugasnya lagi dikerjain. Tunggu PM nanya, atau batalin dulu");
    if (await this.approvals.pending(id)) throw new DomainError("conflict", "Ada persetujuan yang belum dijawab. Jawab itu dulu");
    const steps = await this.flow.steps(id);
    const next = await this.flow.pmTurn(task, steps, { userInput: text });
    const ok = await this.tasks.reopen({ id, from: task.status, maxSeq: firstMaxSeq(steps.at(-1)?.seq ?? 0), next, now: this.clock.now() });
    if (!ok) throw new DomainError("conflict", "Tugasnya udah lanjut duluan");
    await this.hub.notify().catch(() => {});
    return this.get(id);
  }

  /** Ends the task now: nothing new starts, and a step that is running is stopped at its bridge. */
  async cancel(id: string): Promise<Task> {
    const task = await this.get(id);
    const ended = await this.tasks.cancel(id, this.clock.now());
    if (!ended) throw new DomainError("conflict", `Tugas statusnya ${task.status}, udah gak jalan`);
    if (ended.runId) {
      const run = await this.runs.get(ended.runId);
      if (run.status === "running") await this.runs.stop(run.id).catch((err) => console.error("stop", run.id, err));
      else await this.hub.ended(run.id).catch(() => {});
    }
    await this.hub.notify().catch(() => {});
    return this.get(id);
  }
}
