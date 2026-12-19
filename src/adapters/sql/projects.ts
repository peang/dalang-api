import { DomainError } from "../../core/errors.ts";
import type { ProjectRepository } from "../../core/ports.ts";
import type { Project } from "../../core/project.ts";
import { isUniqueViolation, type SqlDb } from "./db.ts";

interface Row {
  id: string;
  name: string;
  goal: string;
  rules: string;
  pm_agent_id: string;
  status: string;
  priority: string;
  budget_monthly_usd: number | null;
  created_at: number;
  updated_at: number;
}

const COLUMNS = "id, name, goal, rules, pm_agent_id, status, priority, budget_monthly_usd, created_at, updated_at";

const toProject = (r: Row): Project => ({
  id: r.id,
  name: r.name,
  goal: r.goal,
  rules: r.rules,
  pmAgentId: r.pm_agent_id,
  status: r.status as Project["status"],
  priority: r.priority as Project["priority"],
  budgetMonthlyUsd: r.budget_monthly_usd === null ? null : Number(r.budget_monthly_usd),
  createdAt: Number(r.created_at),
  updatedAt: Number(r.updated_at),
});

export class SqlProjectRepository implements ProjectRepository {
  private readonly db: SqlDb;
  constructor(db: SqlDb) {
    this.db = db;
  }

  async insert(p: Project): Promise<void> {
    try {
      await this.db.run(`INSERT INTO projects (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
        p.id, p.name, p.goal, p.rules, p.pmAgentId, p.status, p.priority, p.budgetMonthlyUsd, p.createdAt, p.updatedAt,
      ]);
    } catch (err) {
      if (isUniqueViolation(err)) throw new DomainError("conflict", `Project "${p.id}" udah ada`);
      throw err;
    }
  }

  async get(id: string): Promise<Project | null> {
    const [row] = await this.db.all<Row>(`SELECT ${COLUMNS} FROM projects WHERE id = ?`, [id]);
    return row ? toProject(row) : null;
  }

  async list(): Promise<Project[]> {
    const rows = await this.db.all<Row>(
      `SELECT ${COLUMNS} FROM projects
        ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'idea' THEN 1 WHEN 'paused' THEN 2 ELSE 3 END,
                 CASE priority WHEN 'high' THEN 0 WHEN 'low' THEN 2 ELSE 1 END, name`,
    );
    return rows.map(toProject);
  }

  async update(p: Project): Promise<void> {
    await this.db.run(
      `UPDATE projects SET name = ?, goal = ?, rules = ?, pm_agent_id = ?, status = ?, priority = ?, budget_monthly_usd = ?, updated_at = ?
       WHERE id = ?`,
      [p.name, p.goal, p.rules, p.pmAgentId, p.status, p.priority, p.budgetMonthlyUsd, p.updatedAt, p.id],
    );
  }
}
