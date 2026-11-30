import { redact } from './errors';

export interface LogEntry {
  t: number;
  level: 'info' | 'warn' | 'error';
  area: string;
  msg: string;
}
const MAX = 500;
const entries: LogEntry[] = [];

function push(level: LogEntry['level'], area: string, msg: string) {
  const e = { t: Date.now(), level, area, msg: redact(msg) };
  entries.push(e);
  if (entries.length > MAX) entries.shift();
  if (level === 'error') console.error(`[${area}]`, e.msg);
}
export const log = {
  info: (a: string, m: string) => push('info', a, m),
  warn: (a: string, m: string) => push('warn', a, m),
  error: (a: string, m: string) => push('error', a, m),
  entries: () => entries.slice(),
};
