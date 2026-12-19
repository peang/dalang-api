// The smallest async SQL surface both D1 and node:sqlite can give. Repositories are written once against it.
export type SqlValue = string | number | null;

export interface SqlDb {
  all<T = Record<string, SqlValue>>(sql: string, params?: SqlValue[]): Promise<T[]>;
  run(sql: string, params?: SqlValue[]): Promise<{ changes: number }>;
  /** Runs the statements in order in one transaction: all of them or none. */
  batch(statements: [sql: string, params: SqlValue[]][]): Promise<{ changes: number }[]>;
}

/** True when the driver error is a UNIQUE / PRIMARY KEY violation (same text on D1 and node:sqlite). */
export const isUniqueViolation = (err: unknown): boolean =>
  err instanceof Error && /UNIQUE constraint failed|SQLITE_CONSTRAINT_PRIMARYKEY/.test(`${err.message} ${(err as { cause?: Error }).cause?.message ?? ""}`);

/** True when the driver error is a FOREIGN KEY violation. */
export const isForeignKeyViolation = (err: unknown): boolean =>
  err instanceof Error && /FOREIGN KEY constraint failed/.test(`${err.message} ${(err as { cause?: Error }).cause?.message ?? ""}`);
