import { AppError } from '@/lib/errors';
import type { Tier } from '../tools/types';

/**
 * `zino-plugin.json` — a declarative plugin. It describes HTTP tools; ZinoAgent executes them
 * itself through the native HTTP plugin. Plugin code is never downloaded or executed.
 */
export interface PluginManifest {
  schema: 'zino-plugin/1';
  id: string;
  name: string;
  description?: string;
  version?: string;
  homepage?: string;
  baseUrl: string;
  auth?: {
    type: 'none' | 'bearer' | 'header' | 'query' | 'basic';
    header?: string;
    prefix?: string;
    param?: string;
    basicUser?: string;
    label?: string;
    help?: string;
  };
  headers?: Record<string, string>;
  test?: { method?: 'GET' | 'POST'; path: string };
  tools: PluginToolSpec[];
  commands?: { name: string; help: string; subcommands: Record<string, { tool: string; args?: string[] }> }[];
}

export interface PluginToolSpec {
  name: string;
  description: string;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Path with {param} placeholders, appended to baseUrl. */
  path: string;
  parameters: { type: 'object'; properties: Record<string, unknown>; required?: string[] };
  /** Args sent as query params (default: all remaining args for GET/DELETE). */
  query?: string[];
  /** Args sent in the JSON body (default: all remaining args for POST/PUT/PATCH). */
  body?: string[];
  tier?: Tier;
  /** Keep only these fields from each result object (keeps model context small). */
  pick?: string[];
}

const ID = /^[a-z0-9][a-z0-9-]{1,30}$/;
const TOOL = /^[a-z][a-z0-9_]{1,40}$/;

export function validateManifest(raw: unknown): PluginManifest {
  if (!raw || typeof raw !== 'object') throw new AppError('unsupportedFormat', 'Plugin manifest must be a JSON object.');
  const m = raw as PluginManifest;
  if (m.schema !== 'zino-plugin/1') throw new AppError('unsupportedFormat', 'Manifest "schema" must be "zino-plugin/1".');
  if (!ID.test(m.id ?? '')) throw new AppError('unsupportedFormat', 'Manifest "id" must be lowercase letters, digits or dashes.');
  if (!m.name) throw new AppError('unsupportedFormat', 'Manifest needs a "name".');
  let u: URL;
  try {
    u = new URL(m.baseUrl);
  } catch {
    throw new AppError('unsupportedFormat', 'Manifest "baseUrl" must be a URL.');
  }
  if (u.protocol !== 'https:' && !/^(localhost|127\.0\.0\.1|\d+\.\d+\.\d+\.\d+)$/.test(u.hostname))
    throw new AppError('unsupportedFormat', 'Plugins must use https (http only for local network servers).');
  if (!Array.isArray(m.tools) || !m.tools.length) throw new AppError('unsupportedFormat', 'Manifest needs at least one tool.');
  const names = new Set<string>();
  for (const t of m.tools) {
    if (!TOOL.test(t.name ?? '')) throw new AppError('unsupportedFormat', `Tool name “${t.name}” is invalid (lowercase, digits, underscores).`);
    if (names.has(t.name)) throw new AppError('unsupportedFormat', `Duplicate tool “${t.name}”.`);
    names.add(t.name);
    if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(t.method)) throw new AppError('unsupportedFormat', `Tool ${t.name}: bad method.`);
    if (typeof t.path !== 'string' || !t.path.startsWith('/')) throw new AppError('unsupportedFormat', `Tool ${t.name}: path must start with “/”.`);
    if (!t.parameters || t.parameters.type !== 'object') throw new AppError('unsupportedFormat', `Tool ${t.name}: parameters must be a JSON-schema object.`);
    if (t.tier && !['read', 'reversible', 'confirm'].includes(t.tier)) throw new AppError('unsupportedFormat', `Tool ${t.name}: invalid tier.`);
  }
  const auth = m.auth?.type ?? 'none';
  if (!['none', 'bearer', 'header', 'query', 'basic'].includes(auth)) throw new AppError('unsupportedFormat', 'Unknown auth type.');
  for (const c of m.commands ?? [])
    for (const sc of Object.values(c.subcommands ?? {}))
      if (!names.has(sc.tool)) throw new AppError('unsupportedFormat', `Command ${c.name} refers to unknown tool ${sc.tool}.`);
  return m;
}

/** Default tier: reads run freely, anything that changes remote state asks first. */
export const defaultTier = (t: PluginToolSpec): Tier => t.tier ?? (t.method === 'GET' ? 'read' : 'confirm');

export function buildRequest(m: PluginManifest, t: PluginToolSpec, args: Record<string, unknown>) {
  const used = new Set<string>();
  const path = t.path.replace(/\{(\w+)\}/g, (_, k: string) => {
    used.add(k);
    const v = args[k];
    if (v === undefined || v === null || v === '') throw new AppError('invalidArgument', `Missing “${k}”.`);
    return encodeURIComponent(String(v));
  });
  const rest = Object.entries(args).filter(([k, v]) => !used.has(k) && v !== undefined && v !== null);
  const isBodyMethod = ['POST', 'PUT', 'PATCH'].includes(t.method);
  const queryKeys = t.query ?? (isBodyMethod ? [] : rest.map(([k]) => k));
  const bodyKeys = t.body ?? (isBodyMethod ? rest.map(([k]) => k).filter((k) => !queryKeys.includes(k)) : []);
  const url = new URL(m.baseUrl.replace(/\/$/, '') + path);
  for (const [k, v] of rest) if (queryKeys.includes(k)) url.searchParams.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
  const body = bodyKeys.length ? JSON.stringify(Object.fromEntries(rest.filter(([k]) => bodyKeys.includes(k)))) : undefined;
  return { url: url.toString(), method: t.method, body };
}

export function pickFields(data: unknown, pick?: string[]): unknown {
  if (!pick?.length) return data;
  const one = (o: unknown) => (o && typeof o === 'object' ? Object.fromEntries(pick.filter((k) => k in (o as object)).map((k) => [k, (o as Record<string, unknown>)[k]])) : o);
  return Array.isArray(data) ? data.map(one) : one(data);
}
