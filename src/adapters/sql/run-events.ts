import type { RunEvent, RunEventIn } from "../../core/event.ts";
import type { RunEventRepository } from "../../core/ports.ts";
import type { SqlDb } from "./db.ts";

interface Row {
  run_id: string;
  seq: number;
  type: string;
  data: string;
  at: number;
}

const toEvent = (r: Row): RunEvent => ({
  runId: r.run_id,
  seq: Number(r.seq),
  type: r.type as RunEvent["type"],
  data: JSON.parse(r.data) as Record<string, unknown>,
  at: Number(r.at),
});

export class SqlRunEventRepository implements RunEventRepository {
  private readonly db: SqlDb;
  constructor(db: SqlDb) {
    this.db = db;
  }

  async append(runId: string, bridgeId: string, events: RunEventIn[], now: number): Promise<RunEvent[]> {
    const stored: RunEvent[] = [];
    for (const e of [...events].sort((a, b) => a.seq - b.seq)) {
      // Only the bridge that runs it, only while it runs; a seq already stored is ignored.
      const { changes } = await this.db.run(
        `INSERT OR IGNORE INTO run_events (run_id, seq, type, data, at)
         SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM runs WHERE id = ? AND bridge_id = ? AND status = 'running')`,
        [runId, e.seq, e.type, JSON.stringify(e.data), now, runId, bridgeId],
      );
      if (changes > 0) stored.push({ runId, at: now, ...e });
    }
    return stored;
  }

  async list(runId: string, after: number, limit: number): Promise<RunEvent[]> {
    const rows = await this.db.all<Row>(
      `SELECT run_id, seq, type, data, at FROM run_events WHERE run_id = ? AND seq > ? ORDER BY seq LIMIT ?`,
      [runId, after, limit],
    );
    return rows.map(toEvent);
  }
}
