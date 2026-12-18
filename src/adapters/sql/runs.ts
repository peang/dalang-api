import type { RuntimeKind } from "../../core/agent.ts";
import type { RunRepository } from "../../core/ports.ts";
import type { Run, RunFilter, RunOutcome, Tokens } from "../../core/run.ts";
import type { SqlDb, SqlValue } from "./db.ts";

interface Row {
  id: string;
  agent_id: string;
  prompt: string;
  status: string;
  timeout_ms: number;
  runner_id: string | null;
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
}

const COLUMNS =
  "id, agent_id, prompt, status, timeout_ms, runner_id, model, output, error, session_id, tokens, cost_usd, created_at, started_at, expires_at, finished_at";

const num = (v: number | null) => (v === null ? null : Number(v));

const toRun = (r: Row): Run => ({
  id: r.id,
  agentId: r.agent_id,
  prompt: r.prompt,
  status: r.status as Run["status"],
  timeoutMs: Number(r.timeout_ms),
  runnerId: r.runner_id,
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
});

export class SqlRunRepository implements RunRepository {
  private readonly db: SqlDb;
  constructor(db: SqlDb) {
    this.db = db;
  }

  async insert(run: Run): Promise<void> {
    await this.db.run(`INSERT INTO runs (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
      run.id, run.agentId, run.prompt, run.status, run.timeoutMs, run.runnerId, run.model, run.output, run.error,
      run.sessionId, run.tokens ? JSON.stringify(run.tokens) : null, run.costUsd, run.createdAt, run.startedAt,
      run.expiresAt, run.finishedAt,
    ]);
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
    const sql = `SELECT ${COLUMNS} FROM runs ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC, id DESC LIMIT ?`;
    return (await this.db.all<Row>(sql, [...params, filter.limit])).map(toRun);
  }

  async claimNext({ runtime, runnerId, now, graceMs }: { runtime: RuntimeKind; runnerId: string; now: number; graceMs: number }): Promise<Run | null> {
    await this.db.run(
      `UPDATE runs SET status = 'failed', error = 'Runner gak ngabarin sampai batas waktu', finished_at = ?
       WHERE status = 'running' AND expires_at < ?`,
      [now, now],
    );
    // One statement, so the slot check and the claim cannot interleave with another runner's claim.
    const [row] = await this.db.all<Row>(
      `UPDATE runs
         SET status = 'running', runner_id = ?, started_at = ?, expires_at = ? + timeout_ms + ?,
             model = (SELECT a.model FROM agents a WHERE a.id = runs.agent_id)
       WHERE status = 'queued' AND id = (
         SELECT r.id FROM runs r JOIN agents a ON a.id = r.agent_id
          WHERE r.status = 'queued' AND a.runtime = ? AND a.status = 'active'
            AND (SELECT COUNT(*) FROM runs x WHERE x.agent_id = r.agent_id AND x.status = 'running') < a.max_parallel
          ORDER BY r.created_at, r.id
          LIMIT 1)
       RETURNING ${COLUMNS}`,
      [runnerId, now, now, graceMs, runtime],
    );
    return row ? toRun(row) : null;
  }

  async finish({ id, runnerId, outcome, now }: { id: string; runnerId: string; outcome: RunOutcome; now: number }): Promise<boolean> {
    const { changes } = await this.db.run(
      `UPDATE runs SET status = ?, output = ?, error = ?, session_id = ?, tokens = ?, cost_usd = ?, finished_at = ?
       WHERE id = ? AND runner_id = ? AND status = 'running'`,
      [
        outcome.ok ? "succeeded" : "failed", outcome.output, outcome.error, outcome.sessionId,
        JSON.stringify(outcome.tokens), outcome.costUsd, now, id, runnerId,
      ],
    );
    return changes > 0;
  }

  async cancelQueued(id: string, now: number): Promise<boolean> {
    const { changes } = await this.db.run(`UPDATE runs SET status = 'cancelled', finished_at = ? WHERE id = ? AND status = 'queued'`, [now, id]);
    return changes > 0;
  }
}
