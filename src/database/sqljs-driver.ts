import initSqlJs, { type Database } from 'sql.js';
import type { Row, SqlDriver, SqlStatement, SqlValue } from './driver';
import { wrapDbError } from './driver';

export interface SqlJsPersistence {
  load(): Promise<Uint8Array | null>;
  save(data: Uint8Array): Promise<void>;
}

/** sql.js driver used in the browser preview (persisted to IndexedDB) and in unit tests (in memory). */
export class SqlJsDriver implements SqlDriver {
  readonly kind = 'sqljs' as const;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private constructor(private db: Database, private persistence?: SqlJsPersistence) {}

  static async open(opts: { persistence?: SqlJsPersistence; wasmUrl?: string } = {}): Promise<SqlJsDriver> {
    const SQL = await initSqlJs(opts.wasmUrl ? { locateFile: () => opts.wasmUrl! } : undefined);
    const existing = opts.persistence ? await opts.persistence.load() : null;
    const db = existing ? new SQL.Database(existing) : new SQL.Database();
    db.exec('PRAGMA foreign_keys = ON;');
    return new SqlJsDriver(db, opts.persistence);
  }

  private scheduleSave() {
    if (!this.persistence) return;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.persistence!.save(this.db.export());
    }, 250);
  }

  async run(sql: string, params: SqlValue[] = []) {
    try {
      this.db.run(sql, params as never);
      const changes = this.db.getRowsModified();
      this.scheduleSave();
      return { changes };
    } catch (e) {
      throw wrapDbError(e, sql);
    }
  }

  async query<T = Row>(sql: string, params: SqlValue[] = []): Promise<T[]> {
    let stmt;
    try {
      stmt = this.db.prepare(sql);
      stmt.bind(params as never);
      const out: T[] = [];
      while (stmt.step()) out.push(stmt.getAsObject() as T);
      return out;
    } catch (e) {
      throw wrapDbError(e, sql);
    } finally {
      stmt?.free();
    }
  }

  async transaction(statements: SqlStatement[]) {
    try {
      this.db.exec('BEGIN');
      for (const s of statements) this.db.run(s.sql, (s.params ?? []) as never);
      this.db.exec('COMMIT');
      this.scheduleSave();
    } catch (e) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        /* ignore */
      }
      throw wrapDbError(e, statements[0]?.sql ?? '');
    }
  }

  async close() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      if (this.persistence) await this.persistence.save(this.db.export());
    }
    this.db.close();
  }
}

/** IndexedDB persistence for the web preview. */
export function indexedDbPersistence(name = 'zinoagent-db'): SqlJsPersistence {
  const open = () =>
    new Promise<IDBDatabase>((res, rej) => {
      const r = indexedDB.open(name, 1);
      r.onupgradeneeded = () => r.result.createObjectStore('db');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  return {
    async load() {
      const idb = await open();
      return new Promise((res) => {
        const tx = idb.transaction('db', 'readonly').objectStore('db').get('main');
        tx.onsuccess = () => res((tx.result as Uint8Array) ?? null);
        tx.onerror = () => res(null);
      });
    },
    async save(data) {
      const idb = await open();
      await new Promise<void>((res, rej) => {
        const tx = idb.transaction('db', 'readwrite');
        tx.objectStore('db').put(data, 'main');
        tx.oncomplete = () => res();
        tx.onerror = () => rej(tx.error);
      });
    },
  };
}
