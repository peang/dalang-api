import type { SqlDb, SqlValue } from "../sql/db.ts";

/** Cloudflare D1 as a SqlDb. The only file that knows D1 exists. */
export function d1Db(db: D1Database): SqlDb {
  return {
    async all<T>(sql: string, params: SqlValue[] = []) {
      const { results } = await db.prepare(sql).bind(...params).all<T>();
      return results;
    },
    async run(sql: string, params: SqlValue[] = []) {
      const { meta } = await db.prepare(sql).bind(...params).run();
      return { changes: meta.changes ?? 0 };
    },
  };
}
