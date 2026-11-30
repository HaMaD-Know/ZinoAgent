import { db, j, pj } from '../db';

export const settingsRepo = {
  async get<T>(key: string, fallback: T): Promise<T> {
    const r = await db().query<{ value: string }>('SELECT value FROM settings WHERE key = ?', [key]);
    return r[0] ? pj<T>(r[0].value, fallback) : fallback;
  },
  async set(key: string, value: unknown) {
    await db().run('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, j(value)]);
  },
  async all(): Promise<Record<string, unknown>> {
    const r = await db().query<{ key: string; value: string }>('SELECT key, value FROM settings');
    return Object.fromEntries(r.map((x) => [x.key, pj(x.value, null)]));
  },
};
