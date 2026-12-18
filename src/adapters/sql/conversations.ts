import type { Conversation, ConversationFilter } from "../../core/conversation.ts";
import type { ConversationRepository } from "../../core/ports.ts";
import type { SqlDb, SqlValue } from "./db.ts";

interface Row {
  id: string;
  agent_id: string;
  title: string;
  session_id: string | null;
  prompt_hash: string | null;
  created_at: number;
  updated_at: number;
}

const COLUMNS = "id, agent_id, title, session_id, prompt_hash, created_at, updated_at";

const toConversation = (r: Row): Conversation => ({
  id: r.id,
  agentId: r.agent_id,
  title: r.title,
  sessionId: r.session_id,
  promptHash: r.prompt_hash,
  createdAt: Number(r.created_at),
  updatedAt: Number(r.updated_at),
});

export class SqlConversationRepository implements ConversationRepository {
  private readonly db: SqlDb;
  constructor(db: SqlDb) {
    this.db = db;
  }

  async insert(c: Conversation): Promise<void> {
    await this.db.run(`INSERT INTO conversations (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?)`, [
      c.id, c.agentId, c.title, c.sessionId, c.promptHash, c.createdAt, c.updatedAt,
    ]);
  }

  async get(id: string): Promise<Conversation | null> {
    const [row] = await this.db.all<Row>(`SELECT ${COLUMNS} FROM conversations WHERE id = ?`, [id]);
    return row ? toConversation(row) : null;
  }

  async list(filter: ConversationFilter): Promise<Conversation[]> {
    const params: SqlValue[] = [];
    let where = "";
    if (filter.agentId) (where = "WHERE agent_id = ?"), params.push(filter.agentId);
    const rows = await this.db.all<Row>(`SELECT ${COLUMNS} FROM conversations ${where} ORDER BY updated_at DESC, id DESC LIMIT ?`, [
      ...params,
      filter.limit,
    ]);
    return rows.map(toConversation);
  }

  async setSession(id: string, session: { sessionId: string | null; promptHash: string | null }, now: number): Promise<void> {
    await this.db.run(`UPDATE conversations SET session_id = ?, prompt_hash = ?, updated_at = ? WHERE id = ?`, [
      session.sessionId, session.promptHash, now, id,
    ]);
  }

  async touch(id: string, now: number): Promise<void> {
    await this.db.run(`UPDATE conversations SET updated_at = ? WHERE id = ?`, [now, id]);
  }
}
