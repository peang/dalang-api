import type { RunnerRepository } from "../../core/ports.ts";
import type { RunnerState } from "../../core/runner.ts";
import type { SqlDb } from "./db.ts";

interface Row {
  id: string;
  runtimes: string;
  running: number;
  concurrency: number;
  version: string | null;
  started_at: number;
  last_seen_at: number;
}

export class SqlRunnerRepository implements RunnerRepository {
  private readonly db: SqlDb;
  constructor(db: SqlDb) {
    this.db = db;
  }

  async save(s: RunnerState): Promise<void> {
    await this.db.run(
      `INSERT INTO runners (id, runtimes, running, concurrency, version, started_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET runtimes = excluded.runtimes, running = excluded.running, concurrency = excluded.concurrency,
         version = excluded.version, started_at = excluded.started_at, last_seen_at = excluded.last_seen_at`,
      [s.runnerId, JSON.stringify(s.runtimes), s.running, s.concurrency, s.version, s.startedAt, s.lastSeenAt],
    );
  }

  async list(): Promise<RunnerState[]> {
    const rows = await this.db.all<Row>(`SELECT id, runtimes, running, concurrency, version, started_at, last_seen_at FROM runners ORDER BY id`);
    return rows.map((r) => ({
      runnerId: r.id,
      runtimes: JSON.parse(r.runtimes) as string[],
      running: Number(r.running),
      concurrency: Number(r.concurrency),
      version: r.version,
      startedAt: Number(r.started_at),
      lastSeenAt: Number(r.last_seen_at),
    }));
  }
}
