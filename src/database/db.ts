import type { SqlDriver } from './driver';
import { MIGRATIONS } from './migrations';
import { log } from '@/lib/log';

let driver: SqlDriver | null = null;

export async function migrate(d: SqlDriver): Promise<number> {
  await d.run('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT, applied_at INTEGER)');
  const rows = await d.query<{ v: number | null }>('SELECT MAX(version) AS v FROM schema_migrations');
  const current = rows[0]?.v ?? 0;
  for (const m of MIGRATIONS) {
    if (m.version <= current) continue;
    await d.transaction([
      ...m.sql.map((sql) => ({ sql })),
      { sql: 'INSERT INTO schema_migrations(version, name, applied_at) VALUES (?,?,?)', params: [m.version, m.name, Date.now()] },
    ]);
    log.info('db', `Applied migration ${m.version} (${m.name})`);
  }
  return MIGRATIONS[MIGRATIONS.length - 1].version;
}

export function setDriver(d: SqlDriver) {
  driver = d;
}

export function db(): SqlDriver {
  if (!driver) throw new Error('Database not initialised');
  return driver;
}

/** Opens the platform database, applies migrations and recovers interrupted state. */
export async function initDatabase(): Promise<SqlDriver> {
  const { isNative } = await import('@/native');
  let d: SqlDriver;
  if (isNative()) {
    const { NativeSqliteDriver } = await import('./native-driver');
    d = await NativeSqliteDriver.open();
  } else {
    const { SqlJsDriver, indexedDbPersistence } = await import('./sqljs-driver');
    const wasmUrl = (await import('sql.js/dist/sql-wasm.wasm?url')).default;
    d = await SqlJsDriver.open({ persistence: indexedDbPersistence(), wasmUrl });
  }
  await migrate(d);
  setDriver(d);
  await recoverAfterRestart(d);
  return d;
}

/** Crash/restart recovery: nothing that was "running" can still be running after a cold start. */
export async function recoverAfterRestart(d: SqlDriver) {
  const t = Date.now();
  await d.run(
    `UPDATE generation_tasks SET status='interrupted', message='Interrupted by app restart', updated_at=?
     WHERE status IN ('queued','running') AND (remote_job_id IS NULL OR remote_job_id = '')`,
    [t],
  );
  await d.run(`UPDATE messages SET status='error', error='Interrupted by app restart' WHERE status='streaming'`);
  await d.run(`UPDATE downloads SET state='paused', updated_at=? WHERE state='downloading'`, [t]);
}

// JSON helpers
export const j = (v: unknown) => JSON.stringify(v ?? null);
export function pj<T>(s: unknown, fallback: T): T {
  if (typeof s !== 'string' || !s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}
