import type { Approval, ApprovalFilter } from "../../core/approval.ts";
import type { ApprovalRepository } from "../../core/ports.ts";
import type { SqlDb, SqlValue } from "./db.ts";

interface Row {
  id: string;
  project_id: string;
  task_id: string;
  run_id: string;
  agent_id: string;
  kind: string;
  title: string;
  content: string;
  fingerprint: string;
  status: string;
  decided_by: string | null;
  reason: string | null;
  created_at: number;
  decided_at: number | null;
  used_at: number | null;
}

const COLUMNS = "id, project_id, task_id, run_id, agent_id, kind, title, content, fingerprint, status, decided_by, reason, created_at, decided_at, used_at";
const num = (v: number | null) => (v === null ? null : Number(v));

const toApproval = (r: Row): Approval => ({
  id: r.id,
  projectId: r.project_id,
  taskId: r.task_id,
  runId: r.run_id,
  agentId: r.agent_id,
  kind: r.kind as Approval["kind"],
  title: r.title,
  content: r.content,
  fingerprint: r.fingerprint,
  status: r.status as Approval["status"],
  decidedBy: r.decided_by,
  reason: r.reason,
  createdAt: Number(r.created_at),
  decidedAt: num(r.decided_at),
  usedAt: num(r.used_at),
});

export class SqlApprovalRepository implements ApprovalRepository {
  private readonly db: SqlDb;
  constructor(db: SqlDb) {
    this.db = db;
  }

  async insert(a: Approval): Promise<boolean> {
    const { changes } = await this.db.run(
      `INSERT INTO approvals (${COLUMNS}) VALUES (${COLUMNS.split(",").map(() => "?").join(", ")})
         ON CONFLICT (task_id, fingerprint) WHERE status = 'pending' DO NOTHING`,
      [
        a.id, a.projectId, a.taskId, a.runId, a.agentId, a.kind, a.title, a.content, a.fingerprint, a.status, a.decidedBy, a.reason,
        a.createdAt, a.decidedAt, a.usedAt,
      ],
    );
    return changes > 0;
  }

  async get(id: string): Promise<Approval | null> {
    const [row] = await this.db.all<Row>(`SELECT ${COLUMNS} FROM approvals WHERE id = ?`, [id]);
    return row ? toApproval(row) : null;
  }

  async list(filter: ApprovalFilter): Promise<Approval[]> {
    const where: string[] = [];
    const params: SqlValue[] = [];
    for (const [column, value] of [["status", filter.status], ["project_id", filter.projectId], ["task_id", filter.taskId]] as const) {
      if (value) where.push(`${column} = ?`), params.push(value);
    }
    const sql = `SELECT ${COLUMNS} FROM approvals ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC, id DESC LIMIT ?`;
    return (await this.db.all<Row>(sql, [...params, filter.limit])).map(toApproval);
  }

  async pending(taskId: string, fingerprint?: string): Promise<string | null> {
    const [row] = await this.db.all<{ id: string }>(
      `SELECT id FROM approvals WHERE task_id = ? AND status = 'pending' ${fingerprint ? "AND fingerprint = ?" : ""} LIMIT 1`,
      fingerprint ? [taskId, fingerprint] : [taskId],
    );
    return row?.id ?? null;
  }

  async use(taskId: string, fingerprint: string, now: number): Promise<string | null> {
    const [row] = await this.db.all<{ id: string }>(
      `UPDATE approvals SET status = 'used', used_at = ?
        WHERE status = 'approved'
          AND id = (SELECT id FROM approvals WHERE task_id = ? AND fingerprint = ? AND status = 'approved' ORDER BY created_at LIMIT 1)
        RETURNING id`,
      [now, taskId, fingerprint],
    );
    return row?.id ?? null;
  }

  async decide(a: { id: string; status: "approved" | "rejected"; by: string; reason: string | null; now: number }): Promise<boolean> {
    const { changes } = await this.db.run(
      `UPDATE approvals SET status = ?, decided_by = ?, reason = ?, decided_at = ? WHERE id = ? AND status = 'pending'`,
      [a.status, a.by, a.reason, a.now, a.id],
    );
    return changes > 0;
  }
}
