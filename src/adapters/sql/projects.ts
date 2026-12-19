import { approvalSettings, type ApprovalSettings } from "../../core/approval.ts";
import { DomainError } from "../../core/errors.ts";
import type { ProjectRepository } from "../../core/ports.ts";
import type { Priority, Project, ProjectFilter } from "../../core/project.ts";
import { isForeignKeyViolation, isUniqueViolation, type SqlDb, type SqlValue } from "./db.ts";

interface Row {
  id: string;
  name: string;
  goal: string;
  pm_agent_id: string;
  rules: string;
  folders: string;
  read_folders: string;
  approvals: string;
  status: string;
  priority: number;
  created_at: number;
  updated_at: number;
}

const COLUMNS = "id, name, goal, pm_agent_id, rules, folders, read_folders, status, priority, created_at, updated_at";

// Stored as a number so the queue can sort on it.
const PRIORITIES: Priority[] = ["high", "normal", "low"];
export const priorityRank = (p: Priority) => PRIORITIES.indexOf(p);
export const priorityOf = (rank: number): Priority => PRIORITIES[Number(rank)]!;

const toProject = (r: Row): Project => ({
  id: r.id,
  name: r.name,
  goal: r.goal,
  pmAgentId: r.pm_agent_id,
  rules: r.rules,
  folders: JSON.parse(r.folders) as string[],
  readFolders: JSON.parse(r.read_folders) as string[],
  status: r.status as Project["status"],
  priority: priorityOf(r.priority),
  approvals: approvalSettings(JSON.parse(r.approvals) as Partial<ApprovalSettings>),
  createdAt: Number(r.created_at),
  updatedAt: Number(r.updated_at),
});

const values = (p: Project): SqlValue[] => [
  p.id, p.name, p.goal, p.pmAgentId, p.rules, JSON.stringify(p.folders), JSON.stringify(p.readFolders), p.status, priorityRank(p.priority), p.createdAt, p.updatedAt,
];

export class SqlProjectRepository implements ProjectRepository {
  private readonly db: SqlDb;
  constructor(db: SqlDb) {
    this.db = db;
  }

  async list(filter: ProjectFilter): Promise<Project[]> {
    const where = filter.status ? "WHERE status = ?" : "";
    return (await this.db.all<Row>(`SELECT ${COLUMNS}, approvals FROM projects ${where} ORDER BY priority, name`, filter.status ? [filter.status] : [])).map(toProject);
  }

  async get(id: string): Promise<Project | null> {
    const [row] = await this.db.all<Row>(`SELECT ${COLUMNS}, approvals FROM projects WHERE id = ?`, [id]);
    return row ? toProject(row) : null;
  }

  async insert(project: Project): Promise<void> {
    try {
      await this.db.run(`INSERT INTO projects (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, values(project));
    } catch (err) {
      if (isUniqueViolation(err)) throw new DomainError("conflict", `Project "${project.id}" udah ada`);
      throw err;
    }
  }

  async update(project: Project): Promise<boolean> {
    const [id, ...rest] = values(project);
    const { changes } = await this.db.run(
      `UPDATE projects SET name = ?, goal = ?, pm_agent_id = ?, rules = ?, folders = ?, read_folders = ?, status = ?, priority = ?,
         created_at = ?, updated_at = ? WHERE id = ?`,
      [...rest, id!],
    );
    return changes > 0;
  }

  async setApprovals(id: string, set: Partial<ApprovalSettings>, now: number): Promise<boolean> {
    return (await this.db.run(`UPDATE projects SET approvals = json_patch(approvals, ?), updated_at = ? WHERE id = ?`, [JSON.stringify(set), now, id])).changes > 0;
  }

  async remove(id: string): Promise<boolean> {
    try {
      return (await this.db.run(`DELETE FROM projects WHERE id = ?`, [id])).changes > 0;
    } catch (err) {
      if (isForeignKeyViolation(err)) throw new DomainError("conflict", `Project "${id}" udah punya tugas. Ubah statusnya aja, jangan dihapus`);
      throw err;
    }
  }
}
