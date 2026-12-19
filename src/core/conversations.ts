import { DomainError } from "./errors.ts";
import { ConversationFilter, NewConversation, NewMessage, type Conversation } from "./conversation.ts";
import type { AgentRepository, Clock, ConversationRepository, Ids, RunRepository } from "./ports.ts";
import type { Run } from "./run.ts";
import type { RunService } from "./runs.ts";
import { parse } from "./validate.ts";

/** Chat with one agent. Each message is a run on the normal queue; the runtime session carries the context. */
export class ConversationService {
  private readonly repo: ConversationRepository;
  private readonly agents: AgentRepository;
  private readonly runs: RunRepository;
  private readonly runService: RunService;
  private readonly clock: Clock;
  private readonly ids: Ids;

  constructor(deps: { repo: ConversationRepository; agents: AgentRepository; runs: RunRepository; runService: RunService; clock: Clock; ids: Ids }) {
    this.repo = deps.repo;
    this.agents = deps.agents;
    this.runs = deps.runs;
    this.runService = deps.runService;
    this.clock = deps.clock;
    this.ids = deps.ids;
  }

  async create(input: unknown): Promise<Conversation> {
    const data = parse(NewConversation, input);
    if (!(await this.agents.get(data.agentId))) throw new DomainError("invalid", `Agent "${data.agentId}" gak ada`);
    const now = this.clock.now();
    const c: Conversation = {
      id: this.ids.newId(),
      agentId: data.agentId,
      title: data.title ?? "Obrolan baru",
      sessionId: null,
      createdAt: now,
      updatedAt: now,
    };
    await this.repo.insert(c);
    return c;
  }

  list(query: unknown): Promise<Conversation[]> {
    return this.repo.list(parse(ConversationFilter, query));
  }

  async get(id: string): Promise<Conversation> {
    const c = await this.repo.get(id);
    if (!c) throw new DomainError("not_found", `Obrolan "${id}" gak ada`);
    return c;
  }

  /** Messages, oldest first: each run is one user message (prompt) and the agent's answer (output). */
  async messages(id: string): Promise<Run[]> {
    await this.get(id);
    const runs = await this.runs.list({ conversationId: id, limit: 200 });
    return runs.reverse();
  }

  /** Sends a message. One at a time per conversation, so the session never gets two turns at once. */
  async send(id: string, input: unknown): Promise<Run> {
    const c = await this.get(id);
    const msg = parse(NewMessage, input);
    if (await this.runs.conversationBusy(id)) throw new DomainError("conflict", "Pesan sebelumnya masih diproses");
    const run = await this.runService.create({ agentId: c.agentId, prompt: msg.text, timeoutMinutes: msg.timeoutMinutes }, { type: "conversation", id });
    await this.repo.touch(id, this.clock.now());
    return run;
  }
}
