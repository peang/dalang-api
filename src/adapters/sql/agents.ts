import type { Agent } from "../../core/agent.ts";
import { DomainError } from "../../core/errors.ts";
import type { AgentRepository } from "../../core/ports.ts";
import { isForeignKeyViolation, isUniqueViolation, type SqlDb, type SqlValue } from "./db.ts";

interface Row {
  id: string;
  name: string;
  role: string;
  sop: string;
  runtime: string;
  profile: string;
  provider: string;
  model: string;
  max_parallel: number;
  budget_cents: number | null;
  status: string;
  created_at: number;
  updated_at: number;
}

const COLUMNS = "id, name, role, sop, runtime, profile, provider, model, max_parallel, budget_cents, status, created_at, updated_at";

const toAgent = (r: Row): Agent => ({
  id: r.id,
  name: r.name,
  role: r.role,
  sop: r.sop,
  runtime: r.runtime as Agent["runtime"],
  profile: r.profile,
  provider: r.provider,
  model: r.model,
  maxParallel: Number(r.max_parallel),
  budgetMonthlyUsd: r.budget_cents === null ? null : Number(r.budget_cents) / 100,
  status: r.status as Agent["status"],
  createdAt: Number(r.created_at),
  updatedAt: Number(r.updated_at),
});

const values = (a: Agent): SqlValue[] => [
  a.id, a.name, a.role, a.sop, a.runtime, a.profile, a.provider, a.model, a.maxParallel,
  a.budgetMonthlyUsd === null ? null : Math.round(a.budgetMonthlyUsd * 100),
  a.status, a.createdAt, a.updatedAt,
];

export class SqlAgentRepository implements AgentRepository {
  private readonly db: SqlDb;
  constructor(db: SqlDb) {
    this.db = db;
  }

  async list(): Promise<Agent[]> {
    return (await this.db.all<Row>(`SELECT ${COLUMNS} FROM agents ORDER BY name`)).map(toAgent);
  }

  async get(id: string): Promise<Agent | null> {
    const [row] = await this.db.all<Row>(`SELECT ${COLUMNS} FROM agents WHERE id = ?`, [id]);
    return row ? toAgent(row) : null;
  }

  async insert(agent: Agent): Promise<void> {
    try {
      await this.db.run(`INSERT INTO agents (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, values(agent));
    } catch (err) {
      if (isUniqueViolation(err)) throw new DomainError("conflict", `Agent "${agent.id}" udah ada`);
      throw err;
    }
  }

  async update(agent: Agent): Promise<boolean> {
    const [id, ...rest] = values(agent);
    const { changes } = await this.db.run(
      `UPDATE agents SET name = ?, role = ?, sop = ?, runtime = ?, profile = ?, provider = ?, model = ?,
         max_parallel = ?, budget_cents = ?, status = ?, created_at = ?, updated_at = ? WHERE id = ?`,
      [...rest, id!],
    );
    return changes > 0;
  }

  async remove(id: string): Promise<boolean> {
    try {
      const { changes } = await this.db.run(`DELETE FROM agents WHERE id = ?`, [id]);
      return changes > 0;
    } catch (err) {
      if (isForeignKeyViolation(err)) throw new DomainError("conflict", `Agent "${id}" udah punya riwayat atau jadi PM project. Pause aja, jangan dihapus`);
      throw err;
    }
  }
}
