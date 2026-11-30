import { ZinoSQLite } from '@/native';
import type { Row, SqlDriver, SqlStatement, SqlValue } from './driver';
import { wrapDbError } from './driver';

/** Driver backed by SQLitePlugin.swift (system libsqlite3, WAL, app-private Library directory). */
export class NativeSqliteDriver implements SqlDriver {
  readonly kind = 'native' as const;
  static async open(name = 'zinoagent.sqlite'): Promise<NativeSqliteDriver> {
    await ZinoSQLite.open({ name });
    return new NativeSqliteDriver();
  }
  async run(sql: string, params: SqlValue[] = []) {
    try {
      return await ZinoSQLite.run({ sql, params });
    } catch (e) {
      throw wrapDbError(e, sql);
    }
  }
  async query<T = Row>(sql: string, params: SqlValue[] = []): Promise<T[]> {
    try {
      return (await ZinoSQLite.query({ sql, params })).rows as T[];
    } catch (e) {
      throw wrapDbError(e, sql);
    }
  }
  async transaction(statements: SqlStatement[]) {
    try {
      await ZinoSQLite.transaction({ statements });
    } catch (e) {
      throw wrapDbError(e, statements[0]?.sql ?? '');
    }
  }
  async close() {
    await ZinoSQLite.close();
  }
}
