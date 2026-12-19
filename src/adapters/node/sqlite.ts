import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { SqlDb, SqlValue } from "../sql/db.ts";

/** node:sqlite (file or ":memory:") as a SqlDb. */
export function sqliteDb(db: DatabaseSync): SqlDb {
  return {
    async all<T>(sql: string, params: SqlValue[] = []) {
      return db.prepare(sql).all(...params) as T[];
    },
    async run(sql: string, params: SqlValue[] = []) {
      const { changes } = db.prepare(sql).run(...params);
      return { changes: Number(changes) };
    },
    async batch(statements) {
      // No await inside, so nothing else gets in between.
      db.exec("BEGIN IMMEDIATE");
      try {
        const done = statements.map(([sql, params]) => ({ changes: Number(db.prepare(sql).run(...params).changes) }));
        db.exec("COMMIT");
        return done;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
  };
}

export function openSqlite(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  return db;
}

/**
 * Applies migrations/*.sql in name order, once each. The same files wrangler applies to D1, so both platforms
 * always have the same schema. Tracked in `_migrations` (D1 keeps its own `d1_migrations`).
 */
export function migrate(db: DatabaseSync, dir: string): string[] {
  db.exec("CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)");
  const done = new Set((db.prepare("SELECT name FROM _migrations").all() as { name: string }[]).map((r) => r.name));
  const applied: string[] = [];
  for (const name of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    if (done.has(name)) continue;
    db.exec("BEGIN");
    try {
      db.exec(readFileSync(join(dir, name), "utf8"));
      db.prepare("INSERT INTO _migrations (name, applied_at) VALUES (?, ?)").run(name, Date.now());
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    applied.push(name);
  }
  return applied;
}
