import type { BridgeRepository } from "../../core/ports.ts";
import type { BridgeState } from "../../core/bridge.ts";
import type { SqlDb } from "./db.ts";

interface Row {
  id: string;
  runtimes: string;
  running: number;
  concurrency: number;
  version: string | null;
  started_at: number;
  last_seen_at: number;
  folders: string;
}

export class SqlBridgeRepository implements BridgeRepository {
  private readonly db: SqlDb;
  constructor(db: SqlDb) {
    this.db = db;
  }

  async save(s: BridgeState): Promise<void> {
    await this.db.run(
      `INSERT INTO bridges (id, runtimes, running, concurrency, version, started_at, last_seen_at, folders) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, COALESCE(?8, '[]'))
       ON CONFLICT (id) DO UPDATE SET runtimes = excluded.runtimes, running = excluded.running, concurrency = excluded.concurrency,
         version = excluded.version, started_at = excluded.started_at, last_seen_at = excluded.last_seen_at,
         folders = COALESCE(?8, folders)`,
      [s.bridgeId, JSON.stringify(s.runtimes), s.running, s.concurrency, s.version, s.startedAt, s.lastSeenAt, s.folders ? JSON.stringify(s.folders) : null],
    );
  }

  async list(): Promise<BridgeState[]> {
    const rows = await this.db.all<Row>(`SELECT id, runtimes, running, concurrency, version, started_at, last_seen_at, folders FROM bridges ORDER BY id`);
    return rows.map((r) => ({
      bridgeId: r.id,
      runtimes: JSON.parse(r.runtimes) as string[],
      running: Number(r.running),
      concurrency: Number(r.concurrency),
      version: r.version,
      startedAt: Number(r.started_at),
      lastSeenAt: Number(r.last_seen_at),
      folders: JSON.parse(r.folders) as string[],
    }));
  }
}
