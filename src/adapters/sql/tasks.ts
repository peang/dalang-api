import type { TaskRepository } from "../../core/ports.ts";
import type { Task, TaskFilter } from "../../core/task.ts";
import type { SqlDb, SqlValue } from "./db.ts";

interface Row {
  id: string;
  project_id: string;
  parent_id: string | null;
  title: string;
  brief: string;
  labels: string;
  assignee_id: string;
  status: string;
  result: string | null;
  error: string | null;
  note: string | null;
  rounds: number;
  created_by: string;
  created_at: number;
  updated_at: number;
  finished_at: number | null;
}

const COLUMNS =
  "id, project_id, parent_id, title, brief, labels, assignee_id, status, result, error, note, rounds, created_by, created_at, updated_at, finished_at";
const T_COLUMNS = COLUMNS.split(", ").map((c) => `t.${c}`).join(", ");

const toTask = (r: Row): Task => ({
  id: r.id,
  projectId: r.project_id,
  parentId: r.parent_id,
  title: r.title,
  brief: r.brief,
  labels: JSON.parse(r.labels) as string[],
  assigneeId: r.assignee_id,
  status: r.status as Task["status"],
  result: r.result,
  error: r.error,
  note: r.note,
  rounds: Number(r.rounds),
  createdBy: r.created_by,
  createdAt: Number(r.created_at),
  updatedAt: Number(r.updated_at),
  finishedAt: r.finished_at === null ? null : Number(r.finished_at),
});

export class SqlTaskRepository implements TaskRepository {
  private readonly db: SqlDb;
  constructor(db: SqlDb) {
    this.db = db;
  }

  async insert(t: Task, dependsOn: string[]): Promise<void> {
    await this.db.run(`INSERT INTO tasks (${COLUMNS}) VALUES (${COLUMNS.split(", ").map(() => "?").join(", ")})`, [
      t.id, t.projectId, t.parentId, t.title, t.brief, JSON.stringify(t.labels), t.assigneeId, t.status, t.result,
      t.error, t.note, t.rounds, t.createdBy, t.createdAt, t.updatedAt, t.finishedAt,
    ]);
    for (const d of dependsOn) await this.db.run(`INSERT OR IGNORE INTO task_deps (task_id, depends_on) VALUES (?, ?)`, [t.id, d]);
  }

  async get(id: string): Promise<Task | null> {
    const [row] = await this.db.all<Row>(`SELECT ${COLUMNS} FROM tasks WHERE id = ?`, [id]);
    return row ? toTask(row) : null;
  }

  async list(filter: TaskFilter): Promise<Task[]> {
    const where: string[] = [];
    const params: SqlValue[] = [];
    if (filter.projectId) (where.push("project_id = ?"), params.push(filter.projectId));
    if (filter.status) (where.push("status = ?"), params.push(filter.status));
    if (filter.parentId === "none") where.push("parent_id IS NULL");
    else if (filter.parentId) (where.push("parent_id = ?"), params.push(filter.parentId));
    const sql = `SELECT ${COLUMNS} FROM tasks ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC, id DESC LIMIT ?`;
    return (await this.db.all<Row>(sql, [...params, filter.limit])).map(toTask);
  }

  async update(t: Task): Promise<void> {
    await this.db.run(
      `UPDATE tasks SET title = ?, brief = ?, labels = ?, assignee_id = ?, status = ?, result = ?, error = ?, note = ?, rounds = ?,
              updated_at = ?, finished_at = ?
       WHERE id = ?`,
      [t.title, t.brief, JSON.stringify(t.labels), t.assigneeId, t.status, t.result, t.error, t.note, t.rounds, t.updatedAt, t.finishedAt, t.id],
    );
  }

  async dependsOn(id: string): Promise<Task[]> {
    const rows = await this.db.all<Row>(
      `SELECT ${T_COLUMNS} FROM task_deps d JOIN tasks t ON t.id = d.depends_on WHERE d.task_id = ? ORDER BY t.created_at, t.id`,
      [id],
    );
    return rows.map(toTask);
  }

  async dependents(id: string): Promise<Task[]> {
    const rows = await this.db.all<Row>(
      `SELECT ${T_COLUMNS} FROM task_deps d JOIN tasks t ON t.id = d.task_id WHERE d.depends_on = ? ORDER BY t.created_at, t.id`,
      [id],
    );
    return rows.map(toTask);
  }

  async children(id: string): Promise<Task[]> {
    const rows = await this.db.all<Row>(`SELECT ${COLUMNS} FROM tasks WHERE parent_id = ? ORDER BY created_at, id`, [id]);
    return rows.map(toTask);
  }
}
