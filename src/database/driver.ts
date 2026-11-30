import { AppError } from '@/lib/errors';

export type SqlValue = string | number | null | Uint8Array;
export type Row = Record<string, SqlValue>;

export interface SqlStatement {
  sql: string;
  params?: SqlValue[];
}

/** Minimal driver contract implemented by the native SQLite plugin and by sql.js (web/tests). */
export interface SqlDriver {
  readonly kind: 'native' | 'sqljs';
  run(sql: string, params?: SqlValue[]): Promise<{ changes: number }>;
  query<T = Row>(sql: string, params?: SqlValue[]): Promise<T[]>;
  /** Runs statements atomically in a single transaction. */
  transaction(statements: SqlStatement[]): Promise<void>;
  close(): Promise<void>;
}

export function wrapDbError(e: unknown, sql: string): AppError {
  const msg = e instanceof Error ? e.message : String(e);
  return new AppError('database', `Database error: ${msg}`, { detail: sql.slice(0, 200) });
}
