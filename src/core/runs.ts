import { RuntimeKind } from "./agent.ts";
import { DomainError } from "./errors.ts";
import type { AgentRepository, Clock, ConversationRepository, Hub, Ids, RunRepository } from "./ports.ts";
import { buildSystemPrompt } from "./prompt.ts";
import { ClaimRequest, NewRun, RUN_GRACE_MS, RunFilter, RunOutcome, type Run, type RunSpec } from "./run.ts";
import { parse } from "./validate.ts";

/** The task queue: Dalang decides what runs and how many at once; bridges only execute. */
export class RunService {
  private readonly runs: RunRepository;
  private readonly agents: AgentRepository;
  private readonly clock: Clock;
  private readonly ids: Ids;
  private readonly hub: Hub;
  private readonly conversations: ConversationRepository;

  constructor(deps: { runs: RunRepository; agents: AgentRepository; conversations: ConversationRepository; clock: Clock; ids: Ids; hub: Hub }) {
    this.runs = deps.runs;
    this.agents = deps.agents;
    this.conversations = deps.conversations;
    this.clock = deps.clock;
    this.ids = deps.ids;
    this.hub = deps.hub;
  }

  /** Queues a task. `conversationId` is set by ConversationService for chat messages, never by the client. */
  async create(input: unknown, conversationId: string | null = null): Promise<Run> {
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
      conversationId,
      promptHash: null,
      resumeSessionId: null,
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
    await this.hub.ended(id).catch(() => {});
    return this.get(id);
  }

  /**
   * Stops a run: a queued one is cancelled here, a running one is handed to its bridge, which interrupts the
   * runtime and then completes the run (failed, "Dihentikan"). The run stays running until the bridge reports.
   */
  async stop(id: string): Promise<Run> {
    const run = await this.get(id);
    if (run.status === "queued" && (await this.runs.cancelQueued(id, this.clock.now()))) {
      await this.hub.ended(id).catch(() => {});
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
    const run = await this.runs.claimNext({ runtime, bridgeId: req.bridgeId, now: this.clock.now(), graceMs: RUN_GRACE_MS });
    if (!run) return null;
    const agent = await this.agents.get(run.agentId);
    if (!agent) throw new DomainError("not_found", `Agent "${run.agentId}" gak ada`);
    const systemPrompt = buildSystemPrompt(agent);
    const promptHash = await sha256(systemPrompt);
    // A chat resumes its runtime session only while the role/SOP is the one that session started with:
    // runtimes freeze the system prompt per session, so a changed SOP needs a fresh session.
    let resumeSessionId: string | null = null;
    if (run.conversationId) {
      const conv = await this.conversations.get(run.conversationId);
      if (conv?.sessionId && conv.promptHash === promptHash) resumeSessionId = conv.sessionId;
    }
    await this.runs.annotate(run.id, { promptHash, resumeSessionId });
    const spec: RunSpec = {
      runId: run.id,
      runtime: agent.runtime,
      agent: { id: agent.id, name: agent.name, role: agent.role, profile: agent.profile, provider: agent.provider, model: agent.model },
      systemPrompt,
      prompt: run.prompt,
      timeoutMs: run.timeoutMs,
      conversationId: run.conversationId,
      resumeSessionId,
    };
    return { run: { ...run, promptHash, resumeSessionId }, spec };
  }

  /** Called by the bridge that claimed the run. */
  async complete(id: string, bridgeId: string, input: unknown): Promise<Run> {
    const outcome = parse(RunOutcome, input);
    if (!(await this.runs.finish({ id, bridgeId, outcome, now: this.clock.now() }))) {
      throw new DomainError("conflict", `Run "${id}" bukan lagi jalan di bridge ini`);
    }
    const run = await this.get(id);
    if (run.conversationId) {
      // Next message resumes this session. A run that got no session keeps the previous one.
      if (outcome.sessionId) await this.conversations.setSession(run.conversationId, { sessionId: outcome.sessionId, promptHash: run.promptHash }, this.clock.now());
      else await this.conversations.touch(run.conversationId, this.clock.now());
    }
    // A slot just freed up: queued runs of the same agent may start now.
    await this.hub.notify().catch(() => {});
    await this.hub.ended(id).catch(() => {});
    return run;
  }
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
