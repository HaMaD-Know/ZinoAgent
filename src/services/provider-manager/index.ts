import { db, j, pj } from '@/database/db';
import { Keychain } from '@/native';
import type { Category, ModelRef } from '@/types';
import type { ProviderConfig, ProviderKind, ProviderModelInfo, TestResult } from '@/providers/types';
import { adapter } from '@/providers/registry';
import { uid, now } from '@/lib/id';
import { events } from '@/lib/events';
import { AppError, toAppError } from '@/lib/errors';
import { log } from '@/lib/log';

interface ProviderRow {
  id: string; kind: string; category: string; name: string; base_url: string | null; enabled: number; paid: number;
  default_model: string | null; active_key_id: string | null; status: string; status_message: string | null;
  last_tested_at: number | null; config_json: string;
}
const toConfig = (r: ProviderRow): ProviderConfig => ({
  id: r.id,
  kind: r.kind as ProviderKind,
  category: r.category as Category,
  name: r.name,
  baseUrl: r.base_url,
  enabled: !!r.enabled,
  paid: !!r.paid,
  defaultModel: r.default_model,
  activeKeyId: r.active_key_id,
  status: r.status as ProviderConfig['status'],
  statusMessage: r.status_message,
  lastTestedAt: r.last_tested_at,
  config: pj(r.config_json, {}),
});

export interface ProviderKey {
  id: string;
  providerId: string;
  label: string;
  hint: string;
  createdAt: number;
}

export interface StoredModel extends ProviderModelInfo {
  providerId: string;
  fetchedAt: number;
}

/** Masked representation shown in UI; the full secret only ever lives in the Keychain. */
export function maskKey(secret: string): string {
  const s = secret.trim();
  if (s.length <= 8) return '••••';
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
}

const customModelIds = (p: ProviderConfig): string[] => (Array.isArray(p.config.customModels) ? (p.config.customModels as string[]) : []);

/** Conservative guess for a typed model id: the basic ability of its category and no effort setting. */
function defaultCustomModel(id: string, category: Category): ProviderModelInfo {
  const capabilities: Record<Category, ProviderModelInfo['capabilities']> = {
    chat: ['chat', 'toolCalling'],
    image: ['image'],
    threeD: ['textTo3D', 'imageTo3D'],
    video: ['textToVideo', 'imageToVideo'],
  };
  return { id, displayName: id, capabilities: capabilities[category], effort: { kind: 'none', note: 'Typed model ID: its settings are not known.' } };
}

export const providers = {
  async list(category?: Category): Promise<ProviderConfig[]> {
    const rows = category
      ? await db().query<ProviderRow>('SELECT * FROM providers WHERE category = ? ORDER BY created_at', [category])
      : await db().query<ProviderRow>('SELECT * FROM providers ORDER BY category, created_at');
    return rows.map(toConfig);
  },
  async get(id: string): Promise<ProviderConfig | null> {
    const r = await db().query<ProviderRow>('SELECT * FROM providers WHERE id = ?', [id]);
    return r[0] ? toConfig(r[0]) : null;
  },
  async require(id: string): Promise<ProviderConfig> {
    const p = await this.get(id);
    if (!p) throw new AppError('notFound', 'This provider was removed. Choose another model.');
    if (!p.enabled) throw new AppError('unsupportedModel', `${p.name} is disabled in Settings → Providers.`);
    return p;
  },
  async create(init: { kind: ProviderKind; category: Category; name?: string; baseUrl?: string | null; paid?: boolean; config?: Record<string, unknown> }) {
    const a = adapter(init.kind);
    if (!a.categories.includes(init.category)) throw new AppError('unsupportedFeature', `${a.label} does not offer ${init.category} generation.`);
    const p: ProviderConfig = {
      id: uid('prov'),
      kind: init.kind,
      category: init.category,
      name: init.name?.trim() || a.label,
      baseUrl: init.baseUrl ?? null,
      enabled: true,
      paid: init.paid ?? init.kind !== 'openai-compatible',
      defaultModel: null,
      activeKeyId: null,
      status: 'untested',
      statusMessage: null,
      lastTestedAt: null,
      config: init.config ?? {},
    };
    await db().run(
      `INSERT INTO providers(id,kind,category,name,base_url,enabled,paid,default_model,active_key_id,status,status_message,last_tested_at,config_json,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [p.id, p.kind, p.category, p.name, p.baseUrl, 1, p.paid ? 1 : 0, null, null, 'untested', null, null, j(p.config), now()],
    );
    events.emit('providers:changed', undefined);
    return p;
  },
  async update(id: string, patch: Partial<Pick<ProviderConfig, 'name' | 'baseUrl' | 'enabled' | 'paid' | 'defaultModel' | 'activeKeyId' | 'config'>>) {
    const cols: [string, unknown][] = [];
    if (patch.name !== undefined) cols.push(['name', patch.name]);
    if (patch.baseUrl !== undefined) cols.push(['base_url', patch.baseUrl]);
    if (patch.enabled !== undefined) cols.push(['enabled', patch.enabled ? 1 : 0]);
    if (patch.paid !== undefined) cols.push(['paid', patch.paid ? 1 : 0]);
    if (patch.defaultModel !== undefined) cols.push(['default_model', patch.defaultModel]);
    if (patch.activeKeyId !== undefined) cols.push(['active_key_id', patch.activeKeyId]);
    if (patch.config !== undefined) cols.push(['config_json', j(patch.config)]);
    if (!cols.length) return;
    await db().run(`UPDATE providers SET ${cols.map(([c]) => `${c} = ?`).join(', ')} WHERE id = ?`, [
      ...(cols.map(([, v]) => v) as (string | number | null)[]),
      id,
    ]);
    events.emit('providers:changed', undefined);
  },
  async remove(id: string) {
    for (const k of await this.keys(id)) await Keychain.delete({ id: k.id }).catch(() => undefined);
    await db().run('DELETE FROM providers WHERE id = ?', [id]);
    events.emit('providers:changed', undefined);
  },

  // ----- keys (secret → Keychain, only label + masked hint → SQLite) -----
  async keys(providerId: string): Promise<ProviderKey[]> {
    const r = await db().query<{ id: string; provider_id: string; label: string; hint: string; created_at: number }>(
      'SELECT * FROM provider_keys WHERE provider_id = ? ORDER BY created_at',
      [providerId],
    );
    return r.map((x) => ({ id: x.id, providerId: x.provider_id, label: x.label, hint: x.hint, createdAt: x.created_at }));
  },
  async addKey(providerId: string, secret: string, label = 'Key'): Promise<ProviderKey> {
    const s = secret.trim();
    if (s.length < 8) throw new AppError('invalidArgument', 'That does not look like an API key.');
    const k: ProviderKey = { id: uid('key'), providerId, label: label.trim() || 'Key', hint: maskKey(s), createdAt: now() };
    await Keychain.set({ id: k.id, secret: s });
    await db().run('INSERT INTO provider_keys(id,provider_id,label,hint,created_at) VALUES (?,?,?,?,?)', [k.id, providerId, k.label, k.hint, k.createdAt]);
    const p = await this.get(providerId);
    if (p && !p.activeKeyId) await this.update(providerId, { activeKeyId: k.id });
    await db().run(`UPDATE providers SET status='untested', status_message=NULL WHERE id = ?`, [providerId]);
    events.emit('providers:changed', undefined);
    return k;
  },
  async replaceKeySecret(keyId: string, secret: string, label?: string) {
    const s = secret.trim();
    if (s.length < 8) throw new AppError('invalidArgument', 'That does not look like an API key.');
    await Keychain.set({ id: keyId, secret: s });
    await db().run('UPDATE provider_keys SET hint = ?, label = COALESCE(?, label) WHERE id = ?', [maskKey(s), label ?? null, keyId]);
    events.emit('providers:changed', undefined);
  },
  async removeKey(keyId: string) {
    const r = await db().query<{ provider_id: string }>('SELECT provider_id FROM provider_keys WHERE id = ?', [keyId]);
    await Keychain.delete({ id: keyId });
    await db().run('DELETE FROM provider_keys WHERE id = ?', [keyId]);
    const pid = r[0]?.provider_id;
    if (pid) {
      const p = await this.get(pid);
      if (p?.activeKeyId === keyId) {
        const rest = await this.keys(pid);
        await this.update(pid, { activeKeyId: rest[0]?.id ?? null });
      }
    }
    events.emit('providers:changed', undefined);
  },
  /** True when the Keychain actually holds the secret (it can disappear in the web preview after reload). */
  async keyPresent(keyId: string): Promise<boolean> {
    return (await Keychain.has({ id: keyId })).exists;
  },

  async test(id: string): Promise<TestResult> {
    const p = await this.get(id);
    if (!p) throw new AppError('notFound', 'Provider not found.');
    let result: TestResult;
    try {
      if (p.activeKeyId && !(await this.keyPresent(p.activeKeyId)))
        throw new AppError('invalidApiKey', 'The stored key is no longer available on this device. Re-enter it.');
      result = await adapter(p.kind).testConnection(p);
    } catch (e) {
      const err = toAppError(e);
      result = { ok: false, message: err.message };
    }
    await db().run('UPDATE providers SET status = ?, status_message = ?, last_tested_at = ? WHERE id = ?', [
      result.ok ? 'ok' : 'error', result.message, now(), id,
    ]);
    events.emit('providers:changed', undefined);
    log.info('providers', `Test ${p.name}: ${result.ok ? 'ok' : 'failed'} — ${result.message}`);
    return result;
  },

  async refreshModels(id: string): Promise<StoredModel[]> {
    const p = await this.require(id);
    const a = adapter(p.kind);
    const listed = await a.listModels(p, p.category);
    // Model ids the user typed stay available even when the provider's list omits them.
    const unlisted = customModelIds(p).filter((c) => !listed.some((m) => m.id === c));
    const models: ProviderModelInfo[] = [
      ...listed,
      ...unlisted.map((c) => ({ ...(a.customModel?.(c, p.category) ?? defaultCustomModel(c, p.category)), info: { custom: true } })),
    ];
    const t = now();
    await db().transaction([
      { sql: 'DELETE FROM provider_models WHERE provider_id = ?', params: [id] },
      ...models.map((m) => ({
        sql: `INSERT INTO provider_models(provider_id,model_id,display_name,capabilities,context_length,max_output,info_json,fetched_at)
              VALUES (?,?,?,?,?,?,?,?)`,
        params: [id, m.id, m.displayName, j(m.capabilities), m.contextLength ?? null, m.maxOutput ?? null, j({ effort: m.effort, info: m.info }), t],
      })),
    ]);
    if (!p.defaultModel && models[0]) await this.update(id, { defaultModel: models[0].id });
    await db().run(`UPDATE providers SET status='ok', status_message=?, last_tested_at=? WHERE id = ?`, [
      `${listed.length} models${unlisted.length ? ` · not in this key’s list: ${unlisted.join(', ')}` : ''}`, t, id,
    ]);
    events.emit('providers:changed', undefined);
    return models.map((m) => ({ ...m, providerId: id, fetchedAt: t }));
  },

  /** Adds a typed model id. It is used as typed; the provider decides whether the key may call it. */
  async addCustomModel(id: string, modelId: string) {
    const m = modelId.trim();
    if (!m || /\s/.test(m)) throw new AppError('invalidArgument', 'Enter a model ID without spaces.');
    const p = await this.require(id);
    await this.update(id, { config: { ...p.config, customModels: [...new Set([...customModelIds(p), m])] } });
    await this.refreshModels(id);
  },
  async removeCustomModel(id: string, modelId: string) {
    const p = await this.require(id);
    await this.update(id, {
      config: { ...p.config, customModels: customModelIds(p).filter((m) => m !== modelId) },
      ...(p.defaultModel === modelId ? { defaultModel: null } : {}),
    });
    await this.refreshModels(id);
  },

  async models(providerId?: string): Promise<StoredModel[]> {
    const rows = await db().query<{
      provider_id: string; model_id: string; display_name: string; capabilities: string; context_length: number | null;
      max_output: number | null; info_json: string; fetched_at: number;
    }>(providerId ? 'SELECT * FROM provider_models WHERE provider_id = ? ORDER BY model_id' : 'SELECT * FROM provider_models ORDER BY model_id', providerId ? [providerId] : []);
    return rows.map((r) => {
      const info = pj<{ effort?: ProviderModelInfo['effort']; info?: Record<string, unknown> }>(r.info_json, {});
      return {
        id: r.model_id,
        providerId: r.provider_id,
        displayName: r.display_name,
        capabilities: pj(r.capabilities, []),
        contextLength: r.context_length ?? undefined,
        maxOutput: r.max_output ?? undefined,
        effort: info.effort ?? { kind: 'none' },
        info: info.info,
        fetchedAt: r.fetched_at,
      };
    });
  },

  async model(ref: ModelRef): Promise<StoredModel | null> {
    const r = (await this.models(ref.providerId)).find((m) => m.id === ref.modelId);
    return r ?? null;
  },
};
