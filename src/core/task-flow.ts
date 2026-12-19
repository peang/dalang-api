import { DomainError } from "./errors.ts";
import type { AgentRepository, ApprovalRepository, Clock, Ids, NextStep, ProjectRepository, RunRepository, TaskRepository, TaskState } from "./ports.ts";
import { pmPrompt, workPrompt } from "./task-prompt.ts";
import { MAX_BAD_TURNS, PM_TIMEOUT_MS, STEPS_PER_INPUT, readDecision, type Task, type TaskStepView } from "./task.ts";

const PM_TITLE = "PM nentuin langkah";

/**
 * Moves a task along: PM turn -> one step of work -> PM turn ... until the PM says done, fail, or asks the user.
 * Every move is one transaction that only goes through while its step is still the running one, so doing it twice
 * (bridge report and sweep at the same time) or crashing halfway changes nothing.
 */
export class TaskFlow {
  private readonly tasks: TaskRepository;
  private readonly projects: ProjectRepository;
  private readonly agents: AgentRepository;
  private readonly runs: RunRepository;
  private readonly approvals: ApprovalRepository;
  private readonly clock: Clock;
  private readonly ids: Ids;

  constructor(deps: { tasks: TaskRepository; projects: ProjectRepository; agents: AgentRepository; runs: RunRepository; approvals: ApprovalRepository; clock: Clock; ids: Ids }) {
    this.tasks = deps.tasks;
    this.projects = deps.projects;
    this.agents = deps.agents;
    this.runs = deps.runs;
    this.approvals = deps.approvals;
    this.clock = deps.clock;
    this.ids = deps.ids;
  }

  /** Every step of a task with its run, oldest first. */
  async steps(taskId: string): Promise<TaskStepView[]> {
    const [steps, runs] = await Promise.all([this.tasks.steps(taskId), this.runs.list({ taskId, limit: 1_000 })]);
    const byId = new Map(runs.map((r) => [r.id, r]));
    return steps.map((s) => ({ ...s, run: byId.get(s.runId) ?? null }));
  }

  /** The first PM turn of a new task, or the turn that starts with the user's answer. */
  async pmTurn(task: Task, steps: TaskStepView[], extra: { userInput?: string; problem?: string } = {}): Promise<NextStep> {
    const project = await this.projects.get(task.projectId);
    if (!project) throw new DomainError("not_found", `Project "${task.projectId}" gak ada`);
    const agents = (await this.agents.list()).filter((a) => a.status === "active");
    const approvals = await this.approvals.list({ taskId: task.id, limit: 20 });
    return this.next(task, steps, {
      kind: "pm",
      agentId: project.pmAgentId,
      title: PM_TITLE,
      uses: [],
      userInput: extra.userInput ?? null,
      prompt: pmPrompt({ project, task, steps, agents, approvals, ...extra }),
      timeoutMs: PM_TIMEOUT_MS,
    });
  }

  /** A run of a task is over: record it and make the next move. Safe to call again for the same run. */
  async settle(runId: string): Promise<void> {
    const step = await this.tasks.stepByRun(runId);
    if (!step || step.status !== "running") return;
    const [task, run] = await Promise.all([this.tasks.get(step.taskId), this.runs.get(runId)]);
    if (!task || !run || run.status === "queued" || run.status === "running") return;

    const ok = run.status === "succeeded";
    const steps = (await this.steps(task.id)).map((s) => (s.id === step.id ? { ...s, status: ok ? ("done" as const) : ("failed" as const) } : s));
    const move = (close: "done" | "failed", state: TaskState, next?: NextStep) =>
      this.tasks.advance({ stepId: step.id, close, state, next: next ?? null, now: this.clock.now() });

    if (run.status === "cancelled") {
      return move("failed", { status: "waiting", question: `Langkah ${step.seq} (${step.title}) lu hentiin. Lanjutnya gimana?` });
    }
    // Something it tried is held back: stop here, so nothing runs (and no container stays) until the user answers.
    if (await this.approvals.pending(task.id)) return move(ok ? "done" : "failed", { status: "waiting", question: null });
    if (step.kind === "work") return move(ok ? "done" : "failed", ...(await this.toPm(task, steps)));

    const read = ok ? readDecision(run.output ?? "") : { ok: false as const, why: run.error ?? "PM gagal jalan" };
    if (!read.ok) return move("failed", ...(await this.retryPm(task, steps, step.seq, ok ? read.why : null, read.why)));

    const d = read.decision;
    if (d.action === "done") return move("done", { status: "done", result: d.summary });
    if (d.action === "fail") return move("done", { status: "failed", error: d.reason });
    if (d.action === "ask") return move("done", { status: "waiting", question: d.question });

    const agent = await this.agents.get(d.agentId);
    const given = steps.filter((s) => s.kind === "work" && d.uses.includes(s.seq));
    const bad =
      agent?.status !== "active" ? `Agent "${d.agentId}" gak ada atau lagi dipause`
      : given.length !== new Set(d.uses).size ? `uses cuma boleh nomor langkah kerja yang udah ada: ${steps.filter((s) => s.kind === "work").map((s) => s.seq).join(", ") || "belum ada, isi []"}`
      : null;
    if (bad) return move("failed", ...(await this.retryPm(task, steps, step.seq, bad, bad)));

    const project = await this.projects.get(task.projectId);
    const approved = await this.approvals.list({ taskId: task.id, status: "approved", limit: 20 });
    return move(
      "done",
      { status: "working" },
      this.next(task, steps, {
        kind: "work",
        agentId: d.agentId,
        title: d.title,
        uses: d.uses,
        userInput: null,
        prompt: workPrompt({ project: project!, task, title: d.title, instructions: d.instructions, given, approved }),
        timeoutMs: task.stepTimeoutMs,
      }),
    );
  }

  /** Goes on with a task once every approval it waited for has an answer. Safe to call at any time. */
  async resume(taskId: string): Promise<void> {
    const task = await this.tasks.get(taskId);
    if (task?.status !== "waiting" || task.question !== null || (await this.approvals.pending(taskId))) return;
    const steps = await this.steps(taskId);
    const next = await this.pmTurn(task, steps);
    await this.tasks.reopen({ id: taskId, from: "waiting", maxSeq: firstMaxSeq(steps.at(-1)?.seq ?? 0), next, now: this.clock.now() });
  }

  /** Picks up tasks nobody moved on: their run expired, or something crashed in between. */
  async sweep(): Promise<void> {
    for (const id of await this.tasks.answered(20)) await this.resume(id).catch((err) => console.error("resume", id, err));
    for (const runId of await this.tasks.unsettled(20)) await this.settle(runId).catch((err) => console.error("settle", runId, err));
  }

  private async toPm(task: Task, steps: TaskStepView[], problem?: string): Promise<[TaskState, NextStep?]> {
    const last = steps.at(-1)?.seq ?? 0;
    if (last >= task.maxSeq) return [{ status: "waiting", question: `Udah ${last} langkah dan belum beres. Mau diterusin?` }];
    return [{ status: "working" }, await this.pmTurn(task, steps, problem ? { problem } : {})];
  }

  private async retryPm(task: Task, steps: TaskStepView[], seq: number, problem: string | null, error: string): Promise<[TaskState, NextStep?]> {
    // Failed PM turns right before this one, this one included. A turn the user started counts from there.
    let bad = 0;
    for (const s of steps.filter((x) => x.seq <= seq).reverse()) {
      if (s.kind !== "pm" || (s.status !== "failed" && s.seq !== seq)) break;
      bad++;
      if (s.userInput) break;
    }
    if (bad >= MAX_BAD_TURNS) return [{ status: "failed", error: `PM gagal ${bad} kali berturut-turut: ${error}` }];
    return this.toPm(task, steps, problem ?? undefined);
  }

  private next(task: Task, steps: TaskStepView[], s: { kind: "pm" | "work"; agentId: string; title: string; uses: number[]; userInput: string | null; prompt: string; timeoutMs: number }): NextStep {
    const now = this.clock.now();
    const runId = this.ids.newId();
    return {
      step: {
        id: this.ids.newId(), taskId: task.id, seq: (steps.at(-1)?.seq ?? 0) + 1, kind: s.kind, agentId: s.agentId, title: s.title,
        uses: s.uses, userInput: s.userInput, runId, status: "running", createdAt: now, finishedAt: null,
      },
      run: {
        id: runId, agentId: s.agentId, prompt: s.prompt, status: "queued", timeoutMs: s.timeoutMs, bridgeId: null, model: null, output: null,
        error: null, sessionId: null, tokens: null, costUsd: null, createdAt: now, startedAt: null, expiresAt: null, finishedAt: null,
        source: { type: "task", id: task.id }, stopRequestedAt: null,
      },
    };
  }
}

export const firstMaxSeq = (lastSeq: number) => lastSeq + STEPS_PER_INPUT;
