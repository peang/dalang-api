import { RuntimeKind } from "./agent.ts";
import { DomainError } from "./errors.ts";
import type { AgentRepository, Clock, Ids, RunRepository } from "./ports.ts";
import { buildSystemPrompt } from "./prompt.ts";
import { ClaimRequest, NewRun, RUN_GRACE_MS, RunFilter, RunOutcome, type Run, type RunSpec } from "./run.ts";
import { parse } from "./validate.ts";

/** The task queue: Dalang decides what runs and how many at once; runners only execute. */
export class RunService {
  private readonly runs: RunRepository;
  private readonly agents: AgentRepository;
  private readonly clock: Clock;
  private readonly ids: Ids;

  constructor(deps: { runs: RunRepository; agents: AgentRepository; clock: Clock; ids: Ids }) {
    this.runs = deps.runs;
    this.agents = deps.agents;
    this.clock = deps.clock;
    this.ids = deps.ids;
  }

  async create(input: unknown): Promise<Run> {
    const data = parse(NewRun, input);
    if (!(await this.agents.get(data.agentId))) throw new DomainError("invalid", `Agent "${data.agentId}" gak ada`);
    const run: Run = {
      id: this.ids.newId(),
      agentId: data.agentId,
      prompt: data.prompt,
      status: "queued",
      timeoutMs: data.timeoutMinutes * 60_000,
      runnerId: null,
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
    };
    await this.runs.insert(run);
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
    return this.get(id);
  }

  /** Called by a runner. Returns the next task for its runtime, or null when there is nothing it may start. */
  async claim(input: unknown): Promise<{ run: Run; spec: RunSpec } | null> {
    const req = parse(ClaimRequest, input);
    const runtime = parse(RuntimeKind, req.runtime);
    const run = await this.runs.claimNext({ runtime, runnerId: req.runnerId, now: this.clock.now(), graceMs: RUN_GRACE_MS });
    if (!run) return null;
    const agent = await this.agents.get(run.agentId);
    if (!agent) throw new DomainError("not_found", `Agent "${run.agentId}" gak ada`);
    const spec: RunSpec = {
      runId: run.id,
      runtime: agent.runtime,
      agent: { id: agent.id, name: agent.name, role: agent.role, profile: agent.profile, provider: agent.provider, model: agent.model },
      systemPrompt: buildSystemPrompt(agent),
      prompt: run.prompt,
      timeoutMs: run.timeoutMs,
    };
    return { run, spec };
  }

  /** Called by the runner that claimed the run. */
  async complete(id: string, runnerId: string, input: unknown): Promise<Run> {
    const outcome = parse(RunOutcome, input);
    if (!(await this.runs.finish({ id, runnerId, outcome, now: this.clock.now() }))) {
      throw new DomainError("conflict", `Run "${id}" bukan lagi jalan di runner ini`);
    }
    return this.get(id);
  }
}
