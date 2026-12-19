import type { NextStep, TaskRepository, TaskState } from "../../core/ports.ts";
import type { Task, TaskFilter, TaskStep } from "../../core/task.ts";
import type { SqlDb, SqlValue } from "./db.ts";
import { priorityOf, priorityRank } from "./projects.ts";
import { runInsert, runValues } from "./runs.ts";

interface Row {
  id: string;
  project_id: string;
  title: string;
  description: string;
  labels: string;
  folders: string;
  read_folders: string;
  priority: number;
  status: string;
  question: string | null;
  result: string | null;
  error: string | null;
  step_timeout_ms: number;
  max_seq: number;
  created_at: number;
  updated_at: number;
  finished_at: number | null;
}

interface StepRow {
  id: string;
  task_id: string;
  seq: number;
  kind: string;
  agent_id: string;
  title: string;
  uses: string;
  user_input: string | null;
  run_id: string;
  status: string;
  created_at: number;
  finished_at: number | null;
}

const COLUMNS = "id, project_id, title, description, labels, folders, read_folders, priority, status, question, result, error, step_timeout_ms, max_seq, created_at, updated_at, finished_at";
const STEP_COLUMNS = "id, task_id, seq, kind, agent_id, title, uses, user_input, run_id, status, created_at, finished_at";
const marks = (columns: string) => columns.split(",").map(() => "?").join(", ");

const num = (v: number | null) => (v === null ? null : Number(v));

const toTask = (r: Row): Task => ({
  id: r.id,
  projectId: r.project_id,
  title: r.title,
  description: r.description,
  labels: JSON.parse(r.labels) as string[],
  folders: JSON.parse(r.folders) as string[],
  readFolders: JSON.parse(r.read_folders) as string[],
  priority: priorityOf(r.priority),
  status: r.status as Task["status"],
  question: r.question,
  result: r.result,
  error: r.error,
  stepTimeoutMs: Number(r.step_timeout_ms),
  maxSeq: Number(r.max_seq),
  createdAt: Number(r.created_at),
  updatedAt: Number(r.updated_at),
  finishedAt: num(r.finished_at),
});

const toStep = (r: StepRow): TaskStep => ({
  id: r.id,
  taskId: r.task_id,
  seq: Number(r.seq),
  kind: r.kind as TaskStep["kind"],
  agentId: r.agent_id,
  title: r.title,
  uses: JSON.parse(r.uses) as number[],
  userInput: r.user_input,
  runId: r.run_id,
  status: r.status as TaskStep["status"],
  createdAt: Number(r.created_at),
  finishedAt: num(r.finished_at),
});

type Statement = [string, SqlValue[]];

/** Inserts the step only when its run made it in: the run's own insert carries the condition of the whole move. */
const insertStep = ({ step: s, run }: NextStep): Statement => [
  `INSERT INTO task_steps (${STEP_COLUMNS}) SELECT ${marks(STEP_COLUMNS)} WHERE EXISTS (SELECT 1 FROM runs WHERE id = ?)`,
  [s.id, s.taskId, s.seq, s.kind, s.agentId, s.title, JSON.stringify(s.uses), s.userInput, s.runId, s.status, s.createdAt, s.finishedAt, run.id],
];

export class SqlTaskRepository implements TaskRepository {
  private readonly db: SqlDb;
  constructor(db: SqlDb) {
    this.db = db;
  }

  async insert(t: Task, first: NextStep): Promise<void> {
    await this.db.batch([
      [
        `INSERT INTO tasks (${COLUMNS}) VALUES (${marks(COLUMNS)})`,
        [
          t.id, t.projectId, t.title, t.description, JSON.stringify(t.labels), JSON.stringify(t.folders), JSON.stringify(t.readFolders), priorityRank(t.priority), t.status, t.question, t.result, t.error,
          t.stepTimeoutMs, t.maxSeq, t.createdAt, t.updatedAt, t.finishedAt,
        ],
      ],
      [runInsert, runValues(first.run)],
      insertStep(first),
    ]);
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
    if (filter.label) (where.push("EXISTS (SELECT 1 FROM json_each(tasks.labels) WHERE value = ?)"), params.push(filter.label));
    const sql = `SELECT ${COLUMNS} FROM tasks ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC, id DESC LIMIT ?`;
    return (await this.db.all<Row>(sql, [...params, filter.limit])).map(toTask);
  }

  async edit(a: Pick<Task, "id" | "title" | "labels" | "priority"> & { now: number }): Promise<void> {
    await this.db.run(`UPDATE tasks SET title = ?, labels = ?, priority = ?, updated_at = ? WHERE id = ?`, [
      a.title, JSON.stringify(a.labels), priorityRank(a.priority), a.now, a.id,
    ]);
  }

  async steps(taskId: string): Promise<TaskStep[]> {
    return (await this.db.all<StepRow>(`SELECT ${STEP_COLUMNS} FROM task_steps WHERE task_id = ? ORDER BY seq`, [taskId])).map(toStep);
  }

  async stepByRun(runId: string): Promise<TaskStep | null> {
    const [row] = await this.db.all<StepRow>(`SELECT ${STEP_COLUMNS} FROM task_steps WHERE run_id = ?`, [runId]);
    return row ? toStep(row) : null;
  }

  async unsettled(limit: number): Promise<string[]> {
    const rows = await this.db.all<{ run_id: string }>(
      `SELECT s.run_id FROM task_steps s JOIN runs r ON r.id = s.run_id
        WHERE s.status = 'running' AND r.status IN ('succeeded', 'failed', 'cancelled') ORDER BY s.created_at LIMIT ?`,
      [limit],
    );
    return rows.map((r) => r.run_id);
  }

  async answered(limit: number): Promise<string[]> {
    const rows = await this.db.all<{ id: string }>(
      `SELECT id FROM tasks WHERE status = 'waiting' AND question IS NULL
          AND NOT EXISTS (SELECT 1 FROM approvals a WHERE a.task_id = tasks.id AND a.status = 'pending') ORDER BY updated_at LIMIT ?`,
      [limit],
    );
    return rows.map((r) => r.id);
  }

  async started(id: string, now: number): Promise<void> {
    await this.db.run(`UPDATE tasks SET status = 'working', updated_at = ? WHERE id = ? AND status = 'queued'`, [now, id]);
  }

  async advance({ stepId, close, state, next, now }: { stepId: string; close: "done" | "failed"; state: TaskState; next: NextStep | null; now: number }): Promise<void> {
    const open = `EXISTS (SELECT 1 FROM task_steps WHERE id = ? AND status = 'running')`;
    const over = state.status === "done" || state.status === "failed";
    const batch: Statement[] = [
      [
        `UPDATE tasks SET status = ?, question = ?, result = ?, error = ?, updated_at = ?, finished_at = ?
          WHERE id = (SELECT task_id FROM task_steps WHERE id = ? AND status = 'running')`,
        [
          state.status,
          state.status === "waiting" ? state.question : null,
          state.status === "done" ? state.result : null,
          state.status === "failed" ? state.error : null,
          now, over ? now : null, stepId,
        ],
      ],
    ];
    // An approval is for this task's work: what was not used when the task ends is void.
    if (over) {
      batch.push([
        `UPDATE approvals SET status = 'cancelled' WHERE status IN ('pending', 'approved')
            AND task_id = (SELECT task_id FROM task_steps WHERE id = ? AND status = 'running')`,
        [stepId],
      ]);
    }
    if (next) batch.push([`${runInsert} WHERE ${open}`, [...runValues(next.run), stepId]]);
    // Closing the old step ends the condition, and must come before the new one: a task has one running step.
    batch.push([`UPDATE task_steps SET status = ?, finished_at = ? WHERE id = ? AND status = 'running'`, [close, now, stepId]]);
    if (next) batch.push(insertStep(next));
    await this.db.batch(batch);
  }

  async reopen({ id, from, maxSeq, next, now }: { id: string; from: Task["status"]; maxSeq: number; next: NextStep; now: number }): Promise<boolean> {
    const [, updated] = await this.db.batch([
      [`${runInsert} WHERE EXISTS (SELECT 1 FROM tasks WHERE id = ? AND status = ?)`, [...runValues(next.run), id, from]],
      [
        `UPDATE tasks SET status = 'queued', question = NULL, result = NULL, error = NULL, finished_at = NULL, max_seq = ?, updated_at = ? WHERE id = ? AND status = ?`,
        [maxSeq, now, id, from],
      ],
      insertStep(next),
    ]);
    return updated!.changes > 0;
  }

  async cancel(id: string, now: number): Promise<{ runId: string | null } | null> {
    const [step] = await this.db.all<{ run_id: string }>(`SELECT run_id FROM task_steps WHERE task_id = ? AND status = 'running'`, [id]);
    const [task] = await this.db.batch([
      [`UPDATE tasks SET status = 'cancelled', question = NULL, updated_at = ?, finished_at = ? WHERE id = ? AND status IN ('queued', 'working', 'waiting')`, [now, now, id]],
      [
        `UPDATE runs SET status = 'cancelled', finished_at = ? WHERE status = 'queued' AND task_id = ?
            AND EXISTS (SELECT 1 FROM tasks WHERE id = ? AND status = 'cancelled')`,
        [now, id, id],
      ],
      [
        `UPDATE task_steps SET status = 'cancelled', finished_at = ? WHERE status = 'running' AND task_id = ?
            AND EXISTS (SELECT 1 FROM tasks WHERE id = ? AND status = 'cancelled')`,
        [now, id, id],
      ],
      [
        `UPDATE approvals SET status = 'cancelled' WHERE status IN ('pending', 'approved') AND task_id = ?
            AND EXISTS (SELECT 1 FROM tasks WHERE id = ? AND status = 'cancelled')`,
        [id, id],
      ],
    ]);
    return task!.changes > 0 ? { runId: step?.run_id ?? null } : null;
  }
}
