import { RuntimeKind } from "./agent.ts";
import { DomainError } from "./errors.ts";
import type { AgentRepository, Clock, ConversationRepository, Hub, Ids, RunRepository } from "./ports.ts";
import { buildSystemPrompt } from "./prompt.ts";
import { ClaimRequest, NewRun, RUN_GRACE_MS, RunFilter, RunOutcome, type Run, type RunSpec } from "./run.ts";
import { parse } from "./validate.ts";

/** What the project-task layer needs to know about runs. Set by TaskService. */
export interface RunHooks {
  /** For a task run: the project context added to the system prompt, and the task's session key. */
  taskContext(run: Run): Promise<{ system: string; sessionKey: string } | null>;
  started(run: Run): Promise<void>;
  /** The run ended: succeeded, failed, cancelled or expired. */
  finished(run: Run): Promise<void>;
}

/** The task queue: Dalang decides what runs and how many at once; bridges only execute. */
export class RunService {
  private readonly runs: RunRepository;
  private readonly agents: AgentRepository;
  private readonly clock: Clock;
  private readonly ids: Ids;
  private readonly hub: Hub;
  private readonly conversations: ConversationRepository;
  private hooks: RunHooks | null = null;

  constructor(deps: { runs: RunRepository; agents: AgentRepository; conversations: ConversationRepository; clock: Clock; ids: Ids; hub: Hub }) {
    this.runs = deps.runs;
    this.agents = deps.agents;
    this.conversations = deps.conversations;
    this.clock = deps.clock;
    this.ids = deps.ids;
    this.hub = deps.hub;
  }

  setHooks(hooks: RunHooks): void {
    this.hooks = hooks;
  }

  /**
   * Queues a run. `link` ties it to a chat (ConversationService) or a project task (TaskService); a client never
   * sets it.
   */
  async create(input: unknown, link: { conversationId?: string | null; taskId?: string | null } = {}): Promise<Run> {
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
      conversationId: link.conversationId ?? null,
      stopRequestedAt: null,
      taskId: link.taskId ?? null,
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
    return this.afterEnd(id);
  }

  /**
   * Stops a run: a queued one is cancelled here, a running one is handed to its bridge, which interrupts the
   * runtime and then completes the run (failed, "Dihentikan"). The run stays running until the bridge reports.
   */
  async stop(id: string): Promise<Run> {
    const run = await this.get(id);
    if (run.status === "queued" && (await this.runs.cancelQueued(id, this.clock.now()))) return this.afterEnd(id);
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
    for (const expired of await this.runs.expireStale(this.clock.now())) await this.ended(expired);
    const run = await this.runs.claimNext({ runtime, bridgeId: req.bridgeId, now: this.clock.now(), graceMs: RUN_GRACE_MS });
    if (!run) return null;
    if (run.taskId && this.hooks) await this.hooks.started(run);
    const task = run.taskId && this.hooks ? await this.hooks.taskContext(run) : null;
    const agent = await this.agents.get(run.agentId);
    if (!agent) throw new DomainError("not_found", `Agent "${run.agentId}" gak ada`);
    const spec: RunSpec = {
      runId: run.id,
      runtime: agent.runtime,
      agent: { id: agent.id, name: agent.name, role: agent.role, profile: agent.profile, provider: agent.provider, model: agent.model },
      systemPrompt: task ? `${buildSystemPrompt(agent)}\n\n${task.system}` : buildSystemPrompt(agent),
      prompt: run.prompt,
      timeoutMs: run.timeoutMs,
      conversationId: run.conversationId,
      sessionKey: task?.sessionKey ?? (run.conversationId ? `dalang-conv-${run.conversationId}` : `dalang-run-${run.id}`),
    };
    return { run, spec };
  }

  /** Called by the bridge that claimed the run. */
  async complete(id: string, bridgeId: string, input: unknown): Promise<Run> {
    const outcome = parse(RunOutcome, input);
    if (!(await this.runs.finish({ id, bridgeId, outcome, now: this.clock.now() }))) {
      throw new DomainError("conflict", `Run "${id}" bukan lagi jalan di bridge ini`);
    }
    const run = await this.get(id);
    if (run.conversationId) {
      if (outcome.sessionId) await this.conversations.setSession(run.conversationId, outcome.sessionId, this.clock.now());
      else await this.conversations.touch(run.conversationId, this.clock.now());
    }
    await this.ended(run);
    // A slot just freed up: queued runs of the same agent (or project) may start now.
    await this.hub.notify().catch(() => {});
    return this.get(id);
  }

  private async afterEnd(id: string): Promise<Run> {
    await this.ended(await this.get(id));
    return this.get(id);
  }

  private async ended(run: Run): Promise<void> {
    await this.hub.ended(run.id).catch(() => {});
    if (run.taskId && this.hooks) await this.hooks.finished(run);
  }
}

