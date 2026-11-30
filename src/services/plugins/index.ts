import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { db, j, pj } from '@/database/db';
import { Keychain, type HttpAuth } from '@/native';
import { transport } from '@/providers/transport';
import { uid, now } from '@/lib/id';
import { events } from '@/lib/events';
import { AppError, extractErrorMessage, toAppError } from '@/lib/errors';
import { log } from '@/lib/log';
import { nativeFetch } from '@/lib/native-fetch';
import { toolRegistry } from '../tools/registry';
import type { Tier, ToolDef } from '../tools/types';
import { buildRequest, defaultTier, pickFields, validateManifest, type PluginManifest } from './manifest';
import { BUILTIN_PLUGINS } from './builtin';
import { terminal } from '../terminal';
import { maskKey } from '../provider-manager';

export interface McpConfig {
  url: string;
  authHeader?: string;
  authPrefix?: string;
}

export interface Plugin {
  id: string;
  kind: 'manifest' | 'mcp';
  name: string;
  description: string;
  manifest: PluginManifest | null;
  mcp: McpConfig | null;
  enabled: boolean;
  keyId: string | null;
  keyHint: string | null;
  status: 'untested' | 'ok' | 'error';
  statusMessage: string | null;
  builtin: boolean;
  tools: { name: string; description: string; tier: Tier; enabled: boolean }[];
}

interface Row {
  id: string; kind: string; name: string; description: string; manifest_json: string; enabled: number; key_id: string | null;
  status: string; status_message: string | null; builtin: number;
}

const clients = new Map<string, Client>();
const toolName = (pluginId: string, t: string) => `${(pluginId.replace(/[^a-z0-9]/g, '_') + '_' + t).slice(0, 60)}`.replace(/^[^a-z]/, 'p');

async function rows(): Promise<Row[]> {
  return db().query<Row>('SELECT * FROM plugins ORDER BY builtin DESC, name COLLATE NOCASE');
}

function authFor(p: Plugin): HttpAuth | undefined {
  if (!p.keyId) return undefined;
  if (p.kind === 'mcp') return { keyId: p.keyId, header: p.mcp?.authHeader ?? 'Authorization', prefix: p.mcp?.authPrefix ?? 'Bearer ' };
  const a = p.manifest?.auth;
  if (!a || a.type === 'none') return undefined;
  if (a.type === 'bearer') return { keyId: p.keyId, header: 'Authorization', prefix: 'Bearer ' };
  if (a.type === 'header') return { keyId: p.keyId, header: a.header ?? 'Authorization', prefix: a.prefix ?? '' };
  if (a.type === 'query') return { keyId: p.keyId, queryParam: a.param ?? 'key' };
  return { keyId: p.keyId, basicUser: a.basicUser ?? '' };
}

async function toPlugin(r: Row): Promise<Plugin> {
  const stored = pj<{ manifest?: PluginManifest; mcp?: McpConfig; keyHint?: string }>(r.manifest_json, {});
  const tools = await db().query<{ name: string; description: string; tier: string; enabled: number }>('SELECT name, description, tier, enabled FROM plugin_tools WHERE plugin_id = ? ORDER BY name', [r.id]);
  return {
    id: r.id, kind: r.kind as Plugin['kind'], name: r.name, description: r.description, manifest: stored.manifest ?? null, mcp: stored.mcp ?? null,
    enabled: !!r.enabled, keyId: r.key_id, keyHint: stored.keyHint ?? null, status: r.status as Plugin['status'], statusMessage: r.status_message,
    builtin: !!r.builtin, tools: tools.map((t) => ({ name: t.name, description: t.description, tier: t.tier as Tier, enabled: !!t.enabled })),
  };
}

async function setStatus(id: string, ok: boolean, msg: string) {
  await db().run('UPDATE plugins SET status = ?, status_message = ?, updated_at = ? WHERE id = ?', [ok ? 'ok' : 'error', msg.slice(0, 300), now(), id]);
  events.emit('plugins:changed', undefined);
}

async function callManifestTool(p: Plugin, spec: PluginManifest['tools'][number], args: Record<string, unknown>): Promise<string> {
  const m = p.manifest!;
  const req = buildRequest(m, spec, args);
  const r = await transport().request({
    url: req.url, method: req.method, body: req.body, auth: authFor(p),
    headers: { Accept: 'application/json', ...(req.body ? { 'Content-Type': 'application/json' } : {}), ...(m.headers ?? {}) },
    timeoutMs: 60_000,
  });
  if (r.status < 200 || r.status >= 300) throw new AppError(r.status === 401 || r.status === 403 ? 'invalidApiKey' : 'providerError', `${p.name}: HTTP ${r.status} ${extractErrorMessage(r.body)}`);
  let out: unknown = r.body;
  try {
    out = pickFields(JSON.parse(r.body), spec.pick);
  } catch {
    /* non-JSON */
  }
  const text = typeof out === 'string' ? out : JSON.stringify(out, null, 1);
  return text.length > 40_000 ? text.slice(0, 40_000) + '\n…(truncated)' : text;
}

async function mcpClient(p: Plugin): Promise<Client> {
  const existing = clients.get(p.id);
  if (existing) return existing;
  if (!p.mcp) throw new AppError('invalidArgument', 'MCP server URL missing.');
  const client = new Client({ name: 'ZinoAgent', version: '3.0.0' });
  const tr = new StreamableHTTPClientTransport(new URL(p.mcp.url), { fetch: nativeFetch(authFor(p)) });
  await client.connect(tr);
  clients.set(p.id, client);
  return client;
}

/** Registers a plugin's tools in the shared ToolRegistry and its commands in the terminal. */
async function activate(p: Plugin) {
  toolRegistry.unregisterOwner(p.id);
  terminal.unregisterOwner(p.id);
  if (!p.enabled) return;
  const defs: ToolDef[] = [];
  if (p.kind === 'manifest' && p.manifest) {
    for (const spec of p.manifest.tools) {
      const row = p.tools.find((t) => t.name === spec.name);
      if (row && !row.enabled) continue;
      const tier = row?.tier ?? defaultTier(spec);
      defs.push({
        name: toolName(p.id, spec.name), title: `${p.name}: ${spec.name}`, description: `[${p.name}] ${spec.description}`,
        parameters: { ...spec.parameters, additionalProperties: false }, source: 'plugin', ownerId: p.id, tier, renderer: 'json',
        available: () => (p.manifest?.auth?.type ?? 'none') === 'none' || !!p.keyId,
        describe: (a) => `${p.name} · ${spec.name}${Object.keys(a).length ? ' ' + JSON.stringify(a).slice(0, 120) : ''}`,
        handler: async (a) => ({ ok: true, content: await callManifestTool(p, spec, a) }),
      });
    }
    for (const c of p.manifest.commands ?? []) {
      terminal.registerCommand(
        c.name,
        c.help,
        async (args) => {
          const [sub, ...rest] = args;
          const sc = c.subcommands[sub];
          if (!sc) return c.help;
          const spec = p.manifest!.tools.find((t) => t.name === sc.tool)!;
          const a: Record<string, unknown> = {};
          (sc.args ?? []).forEach((k, i) => rest[i] !== undefined && (a[k] = rest[i]));
          return callManifestTool(p, spec, a);
        },
        p.id,
      );
    }
  } else if (p.kind === 'mcp') {
    for (const t of p.tools.filter((x) => x.enabled)) {
      const schema = (await db().query<{ schema_json: string }>('SELECT schema_json FROM plugin_tools WHERE plugin_id = ? AND name = ?', [p.id, t.name]))[0];
      defs.push({
        name: toolName(p.id, t.name.toLowerCase().replace(/[^a-z0-9_]/g, '_')), title: `${p.name}: ${t.name}`, description: `[${p.name} MCP] ${t.description}`,
        parameters: pj(schema?.schema_json, { type: 'object', properties: {} }), source: 'mcp', ownerId: p.id, tier: t.tier, renderer: 'json',
        describe: (a) => `${p.name} · ${t.name}${Object.keys(a).length ? ' ' + JSON.stringify(a).slice(0, 120) : ''}`,
        handler: async (a) => {
          const c = await mcpClient(p);
          const r = (await c.callTool({ name: t.name, arguments: a })) as { content?: { type: string; text?: string }[]; isError?: boolean };
          const text = (r.content ?? []).map((x) => (x.type === 'text' ? x.text : `[${x.type} content]`)).join('\n');
          return { ok: !r.isError, content: text.slice(0, 40_000) || '(no output)' };
        },
      });
    }
  }
  toolRegistry.registerAll(defs);
}

export const plugins = {
  async list(): Promise<Plugin[]> {
    return Promise.all((await rows()).map(toPlugin));
  },
  async get(id: string) {
    const r = (await db().query<Row>('SELECT * FROM plugins WHERE id = ?', [id]))[0];
    return r ? toPlugin(r) : null;
  },
  async keyIdFor(id: string): Promise<string | null> {
    return (await this.get(id))?.keyId ?? null;
  },

  /** Seeds built-ins and registers every enabled plugin's tools. */
  async init() {
    for (const m of BUILTIN_PLUGINS) {
      if (!(await this.get(m.id))) await this.installManifest(m, true, false);
    }
    for (const p of await this.list()) await activate(p).catch((e) => log.warn('plugins', `${p.name}: ${toAppError(e).message}`));
  },

  async installManifest(raw: unknown, builtin = false, enabled = true) {
    const m = validateManifest(typeof raw === 'string' ? JSON.parse(raw) : raw);
    const exists = await this.get(m.id);
    if (exists && !builtin) throw new AppError('nameCollision', `A plugin with id “${m.id}” is already installed.`);
    const t = now();
    await db().transaction([
      {
        sql: 'INSERT INTO plugins(id,kind,name,description,manifest_json,enabled,key_id,status,status_message,builtin,created_at,updated_at) VALUES (?,?,?,?,?,?,NULL,?,NULL,?,?,?)',
        params: [m.id, 'manifest', m.name, m.description ?? '', j({ manifest: m }), enabled || builtin ? 1 : 0, 'untested', builtin ? 1 : 0, t, t],
      },
      ...m.tools.map((x) => ({
        sql: 'INSERT INTO plugin_tools(plugin_id,name,description,schema_json,tier,enabled) VALUES (?,?,?,?,?,1)',
        params: [m.id, x.name, x.description, j(x.parameters), defaultTier(x)],
      })),
    ]);
    const p = (await this.get(m.id))!;
    await activate(p);
    events.emit('plugins:changed', undefined);
    return p;
  },

  async installFromUrl(url: string) {
    if (!/^https:\/\//.test(url)) throw new AppError('invalidArgument', 'Use an https:// URL to a zino-plugin.json file.');
    const r = await transport().request({ url, timeoutMs: 30_000 });
    if (r.status !== 200) throw new AppError('network', `Download failed (HTTP ${r.status}).`);
    return this.installManifest(r.body);
  },

  /** Adds a remote MCP server (Streamable HTTP) and discovers its tools. */
  async addMcp(name: string, url: string, token?: string, authHeader?: string) {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      throw new AppError('invalidArgument', 'Enter a valid MCP server URL.');
    }
    if (u.protocol !== 'https:' && !/^(localhost|127\.0\.0\.1|\d+\.\d+\.\d+\.\d+)$/.test(u.hostname)) throw new AppError('invalidArgument', 'MCP servers must use https.');
    const id = `mcp-${uid('').slice(0, 8).toLowerCase()}`;
    const t = now();
    const mcp: McpConfig = { url, authHeader: authHeader || undefined };
    await db().run('INSERT INTO plugins(id,kind,name,description,manifest_json,enabled,key_id,status,status_message,builtin,created_at,updated_at) VALUES (?,?,?,?,?,1,NULL,?,NULL,0,?,?)', [
      id, 'mcp', name || u.hostname, `MCP server at ${u.host}`, j({ mcp }), 'untested', t, t,
    ]);
    if (token) await this.setKey(id, token);
    await this.refreshMcp(id);
    return (await this.get(id))!;
  },

  async refreshMcp(id: string) {
    const p = await this.get(id);
    if (!p || p.kind !== 'mcp') return;
    clients.get(id)?.close().catch(() => undefined);
    clients.delete(id);
    try {
      const c = await mcpClient(p);
      const { tools } = await c.listTools();
      const prev = new Map(p.tools.map((x) => [x.name, x]));
      await db().transaction([
        { sql: 'DELETE FROM plugin_tools WHERE plugin_id = ?', params: [id] },
        ...tools.map((x) => {
          const readOnly = (x.annotations as { readOnlyHint?: boolean } | undefined)?.readOnlyHint;
          return {
            sql: 'INSERT INTO plugin_tools(plugin_id,name,description,schema_json,tier,enabled) VALUES (?,?,?,?,?,?)',
            params: [id, x.name, x.description ?? x.name, j(x.inputSchema ?? { type: 'object', properties: {} }), prev.get(x.name)?.tier ?? (readOnly ? 'read' : 'confirm'), prev.get(x.name)?.enabled === false ? 0 : 1],
          };
        }),
      ]);
      await setStatus(id, true, `${tools.length} tools`);
    } catch (e) {
      await setStatus(id, false, toAppError(e).message);
    }
    await activate((await this.get(id))!);
  },

  async test(id: string) {
    const p = await this.get(id);
    if (!p) return;
    if (p.kind === 'mcp') return this.refreshMcp(id);
    try {
      const test = p.manifest?.test;
      if (!test) {
        await setStatus(id, true, 'No test endpoint; tools registered.');
        return;
      }
      const r = await transport().request({ url: p.manifest!.baseUrl.replace(/\/$/, '') + test.path, method: test.method ?? 'GET', auth: authFor(p), headers: { Accept: 'application/json', ...(p.manifest!.headers ?? {}) } });
      if (r.status >= 200 && r.status < 300) await setStatus(id, true, 'Connected');
      else await setStatus(id, false, `HTTP ${r.status} ${extractErrorMessage(r.body)}`);
    } catch (e) {
      await setStatus(id, false, toAppError(e).message);
    }
  },

  async setKey(id: string, secret: string) {
    const s = secret.trim();
    if (s.length < 6) throw new AppError('invalidArgument', 'That token looks too short.');
    const keyId = `plugin_${id}`;
    await Keychain.set({ id: keyId, secret: s });
    const p = await this.get(id);
    const stored = { manifest: p?.manifest ?? undefined, mcp: p?.mcp ?? undefined, keyHint: maskKey(s) };
    await db().run('UPDATE plugins SET key_id = ?, manifest_json = ?, status = ?, updated_at = ? WHERE id = ?', [keyId, j(stored), 'untested', now(), id]);
    clients.delete(id);
    await activate((await this.get(id))!);
    events.emit('plugins:changed', undefined);
  },
  async removeKey(id: string) {
    await Keychain.delete({ id: `plugin_${id}` }).catch(() => undefined);
    await db().run('UPDATE plugins SET key_id = NULL WHERE id = ?', [id]);
    events.emit('plugins:changed', undefined);
  },
  async setEnabled(id: string, enabled: boolean) {
    await db().run('UPDATE plugins SET enabled = ?, updated_at = ? WHERE id = ?', [enabled ? 1 : 0, now(), id]);
    await activate((await this.get(id))!);
    events.emit('plugins:changed', undefined);
  },
  async setTool(id: string, name: string, patch: { tier?: Tier; enabled?: boolean }) {
    if (patch.tier) await db().run('UPDATE plugin_tools SET tier = ? WHERE plugin_id = ? AND name = ?', [patch.tier, id, name]);
    if (patch.enabled !== undefined) await db().run('UPDATE plugin_tools SET enabled = ? WHERE plugin_id = ? AND name = ?', [patch.enabled ? 1 : 0, id, name]);
    await activate((await this.get(id))!);
    events.emit('plugins:changed', undefined);
  },
  async remove(id: string) {
    const p = await this.get(id);
    if (p?.builtin) throw new AppError('invalidArgument', 'Built-in plugins can be disabled but not removed.');
    toolRegistry.unregisterOwner(id);
    terminal.unregisterOwner(id);
    clients.get(id)?.close().catch(() => undefined);
    clients.delete(id);
    await Keychain.delete({ id: `plugin_${id}` }).catch(() => undefined);
    await db().run('DELETE FROM plugins WHERE id = ?', [id]);
    events.emit('plugins:changed', undefined);
  },
};
