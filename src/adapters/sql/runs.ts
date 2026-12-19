import type { RuntimeKind } from "../../core/agent.ts";
import type { RunRepository } from "../../core/ports.ts";
import type { Run, RunFilter, RunOutcome, Tokens } from "../../core/run.ts";
import { DomainError } from "../../core/errors.ts";
import { isUniqueViolation, type SqlDb, type SqlValue } from "./db.ts";

interface Row {
  id: string;
  agent_id: string;
  prompt: string;
  status: string;
  timeout_ms: number;
  bridge_id: string | null;
  model: string | null;
  output: string | null;
  error: string | null;
  session_id: string | null;
  tokens: string | null;
  cost_usd: number | null;
  created_at: number;
  started_at: number | null;
  expires_at: number | null;
  finished_at: number | null;
  conversation_id: string | null;
  stop_requested_at: number | null;
  task_id: string | null;
}

const COLUMNS =
  "id, agent_id, prompt, status, timeout_ms, bridge_id, model, output, error, session_id, tokens, cost_usd, created_at, started_at, expires_at, finished_at, " +
  "conversation_id, stop_requested_at, task_id";

export const runInsert = `INSERT INTO runs (${COLUMNS}) SELECT ${COLUMNS.split(",").map(() => "?").join(", ")}`;
export const runValues = (run: Run): SqlValue[] => [
  run.id, run.agentId, run.prompt, run.status, run.timeoutMs, run.bridgeId, run.model, run.output, run.error,
  run.sessionId, run.tokens ? JSON.stringify(run.tokens) : null, run.costUsd, run.createdAt, run.startedAt,
  run.expiresAt, run.finishedAt, run.source.type === "conversation" ? run.source.id : null, run.stopRequestedAt,
  run.source.type === "task" ? run.source.id : null,
];

const num = (v: number | null) => (v === null ? null : Number(v));

const toRun = (r: Row): Run => ({
  id: r.id,
  agentId: r.agent_id,
  prompt: r.prompt,
  status: r.status as Run["status"],
  timeoutMs: Number(r.timeout_ms),
  bridgeId: r.bridge_id,
  model: r.model,
  output: r.output,
  error: r.error,
  sessionId: r.session_id,
  tokens: r.tokens ? (JSON.parse(r.tokens) as Tokens) : null,
  costUsd: num(r.cost_usd),
  createdAt: Number(r.created_at),
  startedAt: num(r.started_at),
  expiresAt: num(r.expires_at),
  finishedAt: num(r.finished_at),
  source: r.task_id ? { type: "task", id: r.task_id } : r.conversation_id ? { type: "conversation", id: r.conversation_id } : { type: "api", id: null },
  stopRequestedAt: num(r.stop_requested_at),
});

export class SqlRunRepository implements RunRepository {
  private readonly db: SqlDb;
  constructor(db: SqlDb) {
    this.db = db;
  }

  async insert(run: Run): Promise<void> {
    try {
      await this.db.run(runInsert, runValues(run));
    } catch (err) {
      if (isUniqueViolation(err) && run.source.type === "conversation") throw new DomainError("conflict", "Pesan sebelumnya masih diproses");
      throw err;
    }
  }

  async get(id: string): Promise<Run | null> {
    const [row] = await this.db.all<Row>(`SELECT ${COLUMNS} FROM runs WHERE id = ?`, [id]);
    return row ? toRun(row) : null;
  }

  async list(filter: RunFilter): Promise<Run[]> {
    const where: string[] = [];
    const params: SqlValue[] = [];
    if (filter.status) (where.push("status = ?"), params.push(filter.status));
    if (filter.agentId) (where.push("agent_id = ?"), params.push(filter.agentId));
    if (filter.conversationId) (where.push("conversation_id = ?"), params.push(filter.conversationId));
    if (filter.taskId) (where.push("task_id = ?"), params.push(filter.taskId));
    const sql = `SELECT ${COLUMNS} FROM runs ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC, id DESC LIMIT ?`;
    return (await this.db.all<Row>(sql, [...params, filter.limit])).map(toRun);
  }

  async claimNext({ runtime, bridgeId, tasks, busyProfiles, now, graceMs }: { runtime: RuntimeKind; bridgeId: string; tasks: boolean; busyProfiles: string[]; now: number; graceMs: number }): Promise<Run | null> {
    await this.db.run(
      `UPDATE runs SET status = 'failed', error = 'Bridge gak ngabarin sampai batas waktu', finished_at = ?
       WHERE status = 'running' AND expires_at < ?`,
      [now, now],
    );
    // One statement, so the slot check and the claim cannot interleave with another bridge's claim.
    const [row] = await this.db.all<Row>(
      `UPDATE runs
         SET status = 'running', bridge_id = ?, started_at = ?, expires_at = ? + timeout_ms + ?,
             model = (SELECT a.model FROM agents a WHERE a.id = runs.agent_id)
       WHERE status = 'queued' AND id = (
         SELECT r.id FROM runs r JOIN agents a ON a.id = r.agent_id
           LEFT JOIN tasks t ON t.id = r.task_id
           LEFT JOIN projects p ON p.id = t.project_id
          WHERE r.status = 'queued' AND a.runtime = ? AND a.status = 'active'
            AND (SELECT COUNT(*) FROM runs x WHERE x.agent_id = r.agent_id AND x.status = 'running') < a.max_parallel
            -- A task keeps its folders until it stops, so two tasks never mix in one. "a" also covers "a/b".
            AND (t.id IS NULL OR (? = 1 AND p.status = 'active'
                  AND a.profile NOT IN (SELECT value FROM json_each(?)) AND NOT EXISTS (
                  SELECT 1 FROM tasks x, json_each(x.folders) theirs, json_each(t.folders) mine
                   WHERE x.id <> t.id
                     AND (x.status = 'working' OR EXISTS (SELECT 1 FROM runs y WHERE y.task_id = x.id AND y.status = 'running'))
                     AND (theirs.value = mine.value
                       OR substr(theirs.value, 1, length(mine.value) + 1) = mine.value || '/'
                       OR substr(mine.value, 1, length(theirs.value) + 1) = theirs.value || '/'))))
          ORDER BY COALESCE(p.priority, 1), COALESCE(t.priority, 1), r.created_at, r.id
          LIMIT 1)
       RETURNING ${COLUMNS}`,
      [bridgeId, now, now, graceMs, runtime, tasks ? 1 : 0, JSON.stringify(busyProfiles)],
    );
    return row ? toRun(row) : null;
  }

  async finish({ id, bridgeId, outcome, now }: { id: string; bridgeId: string; outcome: RunOutcome; now: number }): Promise<boolean> {
    const { changes } = await this.db.run(
      // A run the user asked to stop ends as cancelled, not failed, unless it finished fine anyway.
      `UPDATE runs SET status = CASE WHEN ? = 1 THEN 'succeeded' WHEN stop_requested_at IS NOT NULL THEN 'cancelled' ELSE 'failed' END,
              output = ?, error = ?, session_id = ?, tokens = ?, cost_usd = ?, finished_at = ?
       WHERE id = ? AND bridge_id = ? AND status = 'running'`,
      [
        outcome.ok ? 1 : 0, outcome.output, outcome.error, outcome.sessionId,
        JSON.stringify(outcome.tokens), outcome.costUsd, now, id, bridgeId,
      ],
    );
    return changes > 0;
  }

  async requestStop(id: string, now: number): Promise<boolean> {
    const { changes } = await this.db.run(
      `UPDATE runs SET stop_requested_at = COALESCE(stop_requested_at, ?) WHERE id = ? AND status = 'running'`,
      [now, id],
    );
    return changes > 0;
  }

  async conversationBusy(conversationId: string): Promise<boolean> {
    const rows = await this.db.all(
      `SELECT 1 AS x FROM runs WHERE conversation_id = ? AND status IN ('queued', 'running') LIMIT 1`,
      [conversationId],
    );
    return rows.length > 0;
  }

  async cancelQueued(id: string, now: number): Promise<boolean> {
    const { changes } = await this.db.run(`UPDATE runs SET status = 'cancelled', finished_at = ? WHERE id = ? AND status = 'queued'`, [now, id]);
    return changes > 0;
  }
}
