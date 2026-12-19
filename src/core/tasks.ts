import type { Agent } from "./agent.ts";
import { DomainError } from "./errors.ts";
import type { AgentRepository, Clock, Ids, ProjectRepository, RunRepository, TaskRepository } from "./ports.ts";
import type { Project } from "./project.ts";
import type { Run } from "./run.ts";
import type { RunHooks, RunService } from "./runs.ts";
import { extractPlan, isTerminal, NewTask, TaskFilter, TaskPatch, type Plan, type Task } from "./task.ts";
import { parse } from "./validate.ts";

/** Runs per task before Dalang stops it, so a PM that keeps re-planning cannot loop forever. Reset by a retry. */
export const MAX_ROUNDS = 10;
/** Subtasks may be split again, but not deeper than this. */
export const MAX_DEPTH = 3;
const TASK_TIMEOUT_MINUTES = 60;
/** How much of an earlier step's result goes into the next step's prompt. The full text stays in Dalang. */
const RESULT_IN_PROMPT = 6_000;

export interface TaskDetail {
  task: Task;
  dependsOn: Task[];
  children: Task[];
  runs: Run[];
}

/**
 * Project tasks. A task goes to the project's PM unless someone else is named. The PM answers with the result, or
 * splits the task with a ```dalang block (see task.ts); Dalang then queues the subtasks in order, hands each one
 * the results it waits on, and wakes the PM again once they are all settled so it can review, plan more, or close.
 */
export class TaskService implements RunHooks {
  private readonly repo: TaskRepository;
  private readonly projects: ProjectRepository;
  private readonly agents: AgentRepository;
  private readonly runs: RunRepository;
  private readonly runService: RunService;
  private readonly clock: Clock;
  private readonly ids: Ids;

  constructor(deps: {
    repo: TaskRepository;
    projects: ProjectRepository;
    agents: AgentRepository;
    runs: RunRepository;
    runService: RunService;
    clock: Clock;
    ids: Ids;
  }) {
    this.repo = deps.repo;
    this.projects = deps.projects;
    this.agents = deps.agents;
    this.runs = deps.runs;
    this.runService = deps.runService;
    this.clock = deps.clock;
    this.ids = deps.ids;
    deps.runService.setHooks(this);
  }

  // ---- API -------------------------------------------------------------------------------------------------------

  async create(projectId: string, input: unknown): Promise<Task> {
    const project = await this.project(projectId);
    if (project.status === "done") throw new DomainError("conflict", `Project "${project.name}" udah selesai`);
    const data = parse(NewTask, input);
    const assigneeId = data.assigneeId ?? project.pmAgentId;
    await this.agent(assigneeId);
    for (const d of data.dependsOn) {
      const dep = await this.repo.get(d);
      if (!dep || dep.projectId !== project.id) throw new DomainError("invalid", `Tugas "${d}" gak ada di project ini`);
    }
    const task = this.newTask({ projectId: project.id, parentId: null, title: data.title, brief: data.brief, labels: data.labels, assigneeId, createdBy: "irvan" });
    await this.repo.insert(task, data.dependsOn);
    await this.advance(task.id);
    return this.get(task.id);
  }

  list(query: unknown): Promise<Task[]> {
    return this.repo.list(parse(TaskFilter, query));
  }

  async get(id: string): Promise<Task> {
    const t = await this.repo.get(id);
    if (!t) throw new DomainError("not_found", `Tugas "${id}" gak ada`);
    return t;
  }

  async detail(id: string): Promise<TaskDetail> {
    const task = await this.get(id);
    const [dependsOn, children, runs] = await Promise.all([
      this.repo.dependsOn(id),
      this.repo.children(id),
      this.runs.list({ taskId: id, limit: 50 }),
    ]);
    return { task, dependsOn, children, runs };
  }

  /** Edits a task that has not started yet. */
  async update(id: string, input: unknown): Promise<Task> {
    const patch = parse(TaskPatch, input);
    const t = await this.get(id);
    const started = (await this.runs.list({ taskId: id, limit: 200 })).some((r) => r.startedAt !== null);
    if (t.status !== "queued" || started) throw new DomainError("conflict", "Tugas udah mulai dikerjain, gak bisa diubah");
    if (patch.assigneeId) await this.agent(patch.assigneeId);
    const next: Task = { ...t, ...patch, updatedAt: this.clock.now() };
    await this.repo.update(next);
    // A queued run carries the old text and assignee: replace it.
    const active = await this.activeRun(id);
    if (active?.status === "queued" && (await this.runs.cancelQueued(active.id, this.clock.now()))) {
      await this.repo.update({ ...(await this.get(id)), rounds: Math.max(0, next.rounds - 1) });
      await this.advance(id);
    }
    return this.get(id);
  }

  /** Cancels the task and everything under it. A running attempt is stopped. */
  async cancel(id: string): Promise<Task> {
    const t = await this.get(id);
    if (isTerminal(t.status)) throw new DomainError("conflict", "Tugas udah berhenti");
    await this.cancelTree(t, "Dibatalin Irvan");
    await this.settled(await this.get(id));
    return this.get(id);
  }

  /** Tries a failed or cancelled task again, from a fresh round count. */
  async retry(id: string): Promise<Task> {
    const t = await this.get(id);
    if (t.status !== "failed" && t.status !== "cancelled") throw new DomainError("conflict", "Cuma tugas yang gagal atau batal yang bisa diulang");
    const project = await this.project(t.projectId);
    if (project.status === "done") throw new DomainError("conflict", `Project "${project.name}" udah selesai`);
    await this.repo.update({ ...t, status: "queued", error: null, rounds: 0, finishedAt: null, updatedAt: this.clock.now() });
    await this.advance(id);
    return this.get(id);
  }

  // ---- RunHooks --------------------------------------------------------------------------------------------------

  async taskContext(run: Run): Promise<{ system: string; sessionKey: string } | null> {
    const t = run.taskId ? await this.repo.get(run.taskId) : null;
    if (!t) return null;
    const p = await this.project(t.projectId);
    const parts = [`## Project: ${p.name}`];
    if (p.goal) parts.push(`Tujuan: ${p.goal}`);
    if (p.rules) parts.push(`Aturan project:\n${p.rules}`);
    // One session per task: the PM keeps its own reasoning between planning and review rounds.
    return { system: parts.join("\n\n"), sessionKey: `dalang-task-${t.id}` };
  }

  async started(run: Run): Promise<void> {
    const t = run.taskId ? await this.repo.get(run.taskId) : null;
    if (!t || t.status !== "queued") return;
    await this.repo.update({ ...t, status: "running", updatedAt: this.clock.now() });
  }

  async finished(run: Run): Promise<void> {
    const t = run.taskId ? await this.repo.get(run.taskId) : null;
    if (!t || isTerminal(t.status)) return;
    const now = this.clock.now();
    if (run.status === "cancelled") {
      await this.cancelTree(t, "Dihentikan");
      return this.settled(await this.get(t.id));
    }
    if (run.status === "failed") {
      await this.repo.update({ ...t, status: "failed", error: run.error ?? "Gagal", finishedAt: now, updatedAt: now });
      return this.settled(await this.get(t.id));
    }
    // Succeeded. A PM (or whoever holds a task that may still be split) may answer with a plan.
    const { text, plan, error } = extractPlan(run.output ?? "");
    if (await this.mayPlan(t)) {
      if (error) {
        await this.repo.update({ ...t, status: "queued", note: `Blok dalang kamu barusan gak valid: ${error}. Perbaiki bloknya, atau tulis hasil akhir tanpa blok.`, updatedAt: now });
        return this.advance(t.id);
      }
      if (plan) {
        const problem = await this.addSubtasks(t, plan);
        await this.repo.update({ ...(await this.get(t.id)), status: "queued", note: problem, updatedAt: now });
        return this.advance(t.id);
      }
    }
    await this.repo.update({ ...t, status: "done", result: text, error: null, note: null, finishedAt: now, updatedAt: now });
    // Subtasks still waiting (blocked by a failed step) are no longer needed once the PM closes the task.
    for (const c of await this.repo.children(t.id)) if (!isTerminal(c.status)) await this.cancelTree(c, "Tugas induk udah selesai");
    return this.settled(await this.get(t.id));
  }

  // ---- Flow ------------------------------------------------------------------------------------------------------

  /** Queues the next run of a task when it may run now: queued, nothing running, steps done, subtasks settled. */
  private async advance(id: string): Promise<void> {
    const t = await this.repo.get(id);
    if (!t || t.status !== "queued") return;
    if (await this.activeRun(id)) return;
    const deps = await this.repo.dependsOn(id);
    if (deps.some((d) => d.status !== "done")) return; // waiting, or blocked by a failed step
    const children = await this.repo.children(id);
    if (!(await this.allSettled(children))) return;
    if (t.rounds >= MAX_ROUNDS) {
      const now = this.clock.now();
      await this.repo.update({ ...t, status: "failed", error: `Udah ${MAX_ROUNDS} kali jalan, dihentiin biar gak muter terus`, finishedAt: now, updatedAt: now });
      return this.settled(await this.get(id));
    }
    const prompt = await this.prompt(t, deps, children);
    await this.repo.update({ ...t, rounds: t.rounds + 1, note: null, updatedAt: this.clock.now() });
    await this.runService.create({ agentId: t.assigneeId, prompt, timeoutMinutes: TASK_TIMEOUT_MINUTES }, { taskId: t.id });
  }

  /** A task reached done, failed or cancelled: wake the steps waiting on it and its parent. */
  private async settled(t: Task): Promise<void> {
    for (const d of await this.repo.dependents(t.id)) await this.advance(d.id);
    if (t.parentId) await this.advance(t.parentId);
  }

  /** Every subtask is finished, or can never start because a step it waits on failed. */
  private async allSettled(children: Task[]): Promise<boolean> {
    for (const c of children) {
      if (isTerminal(c.status)) continue;
      if (c.status !== "queued" || (await this.activeRun(c.id)) || !(await this.blocked(c))) return false;
    }
    return true;
  }

  private async blocked(t: Task): Promise<boolean> {
    return (await this.repo.dependsOn(t.id)).some((d) => d.status === "failed" || d.status === "cancelled");
  }

  private async cancelTree(t: Task, reason: string): Promise<void> {
    for (const c of await this.repo.children(t.id)) if (!isTerminal(c.status)) await this.cancelTree(c, reason);
    const now = this.clock.now();
    await this.repo.update({ ...(await this.get(t.id)), status: "cancelled", error: reason, finishedAt: now, updatedAt: now });
    const active = await this.activeRun(t.id);
    if (active) await this.runService.stop(active.id).catch(() => {}); // its end finds the task already cancelled
  }

  /** Creates the subtasks of a plan. Returns a note for the PM when part of it was refused, else null. */
  private async addSubtasks(parent: Task, plan: Plan): Promise<string | null> {
    const problems: string[] = [];
    const idByRef = new Map<string, string>();
    for (const s of plan.subtasks) {
      const agent = await this.agents.get(s.assignee);
      if (!agent || agent.status !== "active") problems.push(`"${s.ref}": agent "${s.assignee}" gak ada atau lagi di-pause`);
    }
    if (problems.length) return `Rencana kamu gak dijalanin: ${problems.join("; ")}. Bikin ulang bloknya pakai agent yang aktif.`;
    for (const s of plan.subtasks) idByRef.set(s.ref, this.ids.newId());
    for (const s of plan.subtasks) {
      const task = this.newTask({
        id: idByRef.get(s.ref)!,
        projectId: parent.projectId,
        parentId: parent.id,
        title: s.title,
        brief: s.brief,
        labels: s.labels.length ? s.labels : parent.labels,
        assigneeId: s.assignee,
        createdBy: parent.assigneeId,
      });
      await this.repo.insert(task, s.after.map((r) => idByRef.get(r)!));
    }
    for (const s of plan.subtasks) await this.advance(idByRef.get(s.ref)!);
    return null;
  }

  /** The project's PM may split a task, unless the task is already nested too deep. */
  private async mayPlan(t: Task): Promise<boolean> {
    const p = await this.project(t.projectId);
    return t.assigneeId === p.pmAgentId && (await this.depth(t)) < MAX_DEPTH;
  }

  private async depth(t: Task): Promise<number> {
    let d = 1;
    for (let cur = t; cur.parentId; d++) cur = await this.get(cur.parentId);
    return d;
  }

  private async prompt(t: Task, deps: Task[], children: Task[]): Promise<string> {
    const p = await this.project(t.projectId);
    const parts = [`# Tugas: ${t.title}`];
    if (t.brief) parts.push(t.brief);
    if (t.labels.length) parts.push(`Label: ${t.labels.join(", ")}`);
    if (t.parentId) parts.push(`Ini bagian dari tugas "${(await this.get(t.parentId)).title}".`);
    if (deps.length) parts.push(`## Hasil langkah sebelumnya\n\n${deps.map((d) => section(d)).join("\n\n")}`);
    if (children.length) {
      parts.push(`## Hasil subtugas\n\n${(await Promise.all(children.map(async (c) => section(c, await this.blocked(c))))).join("\n\n")}`);
      parts.push(
        "Cek hasil subtugas di atas. Kalau masih perlu langkah lagi, bikin blok `dalang` baru. " +
          "Kalau udah beres, tulis hasil akhir buat Irvan tanpa blok.",
      );
    }
    if (t.note) parts.push(`## Catatan dari Dalang\n\n${t.note}`);
    if (await this.mayPlan(t)) parts.push(await this.planGuide(p, children.length > 0));
    return parts.join("\n\n");
  }

  private async planGuide(p: Project, reviewing: boolean): Promise<string> {
    const agents = (await this.agents.list()).filter((a: Agent) => a.status === "active");
    const roster = agents.map((a) => `- \`${a.id}\`: ${a.name}, ${a.role}`).join("\n");
    return [
      `## Cara bagi tugas (kamu PM project ${p.name})`,
      reviewing
        ? "Kalau butuh langkah tambahan, tutup jawabanmu dengan satu blok `dalang`."
        : "Kalau tugas ini perlu dikerjain beberapa agent atau beberapa langkah, tutup jawabanmu dengan satu blok `dalang`. Kalau bisa kamu kerjain sendiri, kerjain dan tulis hasilnya tanpa blok.",
      "```dalang\n" +
        '{"subtasks":[\n' +
        '  {"ref":"desain","title":"Rancang API diskon","brief":"...","assignee":"<id agent>","labels":["Aplikasi"]},\n' +
        '  {"ref":"api","title":"Bikin API diskon","brief":"...","assignee":"<id agent>","after":["desain"]}\n' +
        "]}\n```",
      "`after` = ref yang harus selesai dulu. Hasil tiap langkah otomatis dikasih ke langkah berikutnya, dan kamu dibangunin lagi buat ngecek setelah semua selesai.",
      `Agent yang aktif:\n${roster}`,
    ].join("\n\n");
  }

  // ---- Helpers ---------------------------------------------------------------------------------------------------

  private newTask(f: Pick<Task, "projectId" | "parentId" | "title" | "brief" | "labels" | "assigneeId" | "createdBy"> & { id?: string }): Task {
    const now = this.clock.now();
    return {
      id: f.id ?? this.ids.newId(),
      projectId: f.projectId,
      parentId: f.parentId,
      title: f.title,
      brief: f.brief,
      labels: f.labels,
      assigneeId: f.assigneeId,
      status: "queued",
      result: null,
      error: null,
      note: null,
      rounds: 0,
      createdBy: f.createdBy,
      createdAt: now,
      updatedAt: now,
      finishedAt: null,
    };
  }

  private async activeRun(taskId: string): Promise<Run | null> {
    const [latest] = await this.runs.list({ taskId, limit: 1 });
    return latest && (latest.status === "queued" || latest.status === "running") ? latest : null;
  }

  private async project(id: string): Promise<Project> {
    const p = await this.projects.get(id);
    if (!p) throw new DomainError("not_found", `Project "${id}" gak ada`);
    return p;
  }

  private async agent(id: string): Promise<Agent> {
    const a = await this.agents.get(id);
    if (!a) throw new DomainError("invalid", `Agent "${id}" gak ada`);
    return a;
  }
}

function section(t: Task, blocked = false): string {
  const head = `### ${t.title} (${t.assigneeId})`;
  if (t.status === "done") return `${head}\n${clip(t.result ?? "")}`;
  if (blocked) return `${head}\nGak dikerjain: langkah yang dia tunggu gagal atau batal.`;
  return `${head}\nStatus: ${t.status}${t.error ? `. ${t.error}` : ""}`;
}

const clip = (s: string) => (s.length > RESULT_IN_PROMPT ? `${s.slice(0, RESULT_IN_PROMPT)}\n…(dipotong)` : s);
