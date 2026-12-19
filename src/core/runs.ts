import { RuntimeKind } from "./agent.ts";
import { DomainError } from "./errors.ts";
import type { AgentRepository, Clock, ConversationRepository, Hub, Ids, ProjectRepository, RunRepository, TaskRepository } from "./ports.ts";
import { buildSystemPrompt } from "./prompt.ts";
import { ClaimRequest, NewRun, RUN_GRACE_MS, RunFilter, RunOutcome, type Run, type RunSource, type RunSpec, type WorkOrder } from "./run.ts";
import type { TaskFlow } from "./task-flow.ts";
import { parse } from "./validate.ts";

/** The task queue: Dalang decides what runs and how many at once; bridges only execute. */
export class RunService {
  private readonly runs: RunRepository;
  private readonly agents: AgentRepository;
  private readonly clock: Clock;
  private readonly ids: Ids;
  private readonly hub: Hub;
  private readonly conversations: ConversationRepository;
  private readonly tasks: TaskRepository;
  private readonly projects: ProjectRepository;
  private readonly flow: TaskFlow;

  constructor(deps: { runs: RunRepository; agents: AgentRepository; conversations: ConversationRepository; tasks: TaskRepository; projects: ProjectRepository; flow: TaskFlow; clock: Clock; ids: Ids; hub: Hub }) {
    this.runs = deps.runs;
    this.agents = deps.agents;
    this.conversations = deps.conversations;
    this.tasks = deps.tasks;
    this.projects = deps.projects;
    this.flow = deps.flow;
    this.clock = deps.clock;
    this.ids = deps.ids;
    this.hub = deps.hub;
  }

  /** Queues a task. `source` is set by ConversationService for chat messages, never by the client. */
  async create(input: unknown, source: RunSource = { type: "api", id: null }): Promise<Run> {
    const data = parse(NewRun, input);
    if (!(await this.agents.get(data.agentId))) throw new DomainError("invalid", `Agent "${data.agentId}" gak ada`);
    const run: Run = {
      id: this.ids.newId(),
      agentId: data.agentId,
      prompt: data.prompt,
      status: "queued",
      timeoutMs: data.timeoutMinutes * 60_000,
      bridgeId: null,
      model: null,
      output: null,
      error: null,
      sessionId: null,
      tokens: null,
      costUsd: null,
      createdAt: this.clock.now(),
      startedAt: null,
      expiresAt: null,
      finishedAt: null,
      source,
      stopRequestedAt: null,
    };
    await this.runs.insert(run);
    // Best effort: a bridge that misses the push still finds the run on its next poll.
    await this.hub.notify().catch(() => {});
    return run;
  }

  list(query: unknown): Promise<Run[]> {
    return this.runs.list(parse(RunFilter, query));
  }

  async get(id: string): Promise<Run> {
    const run = await this.runs.get(id);
    if (!run) throw new DomainError("not_found", `Run "${id}" gak ada`);
    return run;
  }

  async cancel(id: string): Promise<Run> {
    const run = await this.get(id);
    if (!(await this.runs.cancelQueued(id, this.clock.now()))) {
      throw new DomainError("conflict", `Run statusnya ${run.status}, cuma yang masih antre yang bisa dibatalin`);
    }
    await this.over(id);
    return this.get(id);
  }

  /**
   * Stops a run: a queued one is cancelled here, a running one is handed to its bridge, which interrupts the
   * runtime and then completes the run (failed, "Dihentikan"). The run stays running until the bridge reports.
   */
  async stop(id: string): Promise<Run> {
    const run = await this.get(id);
    if (run.status === "queued" && (await this.runs.cancelQueued(id, this.clock.now()))) {
      await this.over(id);
      return this.get(id);
    }
    if (run.bridgeId && (await this.runs.requestStop(id, this.clock.now()))) {
      await this.hub.stop(id, run.bridgeId);
      return this.get(id);
    }
    throw new DomainError("conflict", `Run statusnya ${run.status}, udah gak jalan`);
  }

  /** Live events of a run as server-sent events. */
  async events(id: string, after: unknown): Promise<ReadableStream<Uint8Array>> {
    await this.get(id);
    const n = Number(after ?? 0);
    return this.hub.stream(id, Number.isInteger(n) && n > 0 ? n : 0);
  }

  /** Called by a bridge. Returns the next task for its runtime, or null when there is nothing it may start. */
  async claim(input: unknown): Promise<{ run: Run; spec: RunSpec } | null> {
    const req = parse(ClaimRequest, input);
    const runtime = parse(RuntimeKind, req.runtime);
    // Every poll passes here, so a task never stays stuck on a run that ended without a report.
    await this.flow.sweep();
    const run = await this.runs.claimNext({ runtime, bridgeId: req.bridgeId, tasks: req.taskSlots > 0, busyProfiles: req.busyProfiles, now: this.clock.now(), graceMs: RUN_GRACE_MS });
    if (!run) return null;
    const conversationId = run.source.type === "conversation" ? run.source.id : null;
    const taskId = run.source.type === "task" ? run.source.id : null;
    if (taskId) await this.tasks.started(taskId, this.clock.now());
    const agent = await this.agents.get(run.agentId);
    if (!agent) throw new DomainError("not_found", `Agent "${run.agentId}" gak ada`);
    const spec: RunSpec = {
      runId: run.id,
      runtime: agent.runtime,
      agent: { id: agent.id, name: agent.name, role: agent.role, profile: agent.profile, provider: agent.provider, model: agent.model },
      systemPrompt: buildSystemPrompt(agent),
      prompt: run.prompt,
      timeoutMs: run.timeoutMs,
      conversationId,
      workOrder: taskId ? await this.workOrder(taskId) : null,
      sessionKey: conversationId ? `dalang-conv-${conversationId}` : `dalang-run-${run.id}`,
    };
    return { run, spec };
  }

  /** The project is read now: a folder taken away from it is gone for tasks that were already there. */
  private async workOrder(taskId: string): Promise<WorkOrder> {
    const task = await this.tasks.get(taskId);
    const project = task && (await this.projects.get(task.projectId));
    if (!project) throw new DomainError("not_found", `Project tugas "${taskId}" gak ada`);
    const left = (names: string[]) => names.filter((f) => project.folders.includes(f) || project.readFolders.includes(f));
    return { taskId, projectId: project.id, folders: left(task.folders), readFolders: left(task.readFolders) };
  }

  /** Called by the bridge that claimed the run. */
  async complete(id: string, bridgeId: string, input: unknown): Promise<Run> {
    const outcome = parse(RunOutcome, input);
    if (!(await this.runs.finish({ id, bridgeId, outcome, now: this.clock.now() }))) {
      throw new DomainError("conflict", `Run "${id}" bukan lagi jalan di bridge ini`);
    }
    const run = await this.get(id);
    if (run.source.type === "conversation") {
      if (outcome.sessionId) await this.conversations.setSession(run.source.id, outcome.sessionId, this.clock.now());
      else await this.conversations.touch(run.source.id, this.clock.now());
    }
    // A slot just freed up, and a task may have a next step: queued runs may start now.
    await this.over(id);
    await this.hub.notify().catch(() => {});
    return run;
  }

  /** The run ended: move its task on and close its live streams. The run itself is already stored, so neither may fail it. */
  private async over(id: string): Promise<void> {
    await this.flow.settle(id).catch((err) => console.error("settle", id, err)); // the next claim sweeps it up
    await this.hub.ended(id).catch(() => {});
  }
}

