import type { Capability, Category, Compatibility, EffortLevel, ModelRef } from '@/types';
import type { EffortSupport, ProviderConfig } from '@/providers/types';
import { providers } from '../provider-manager';
import { localModels, type LocalModel } from '../local-models';
import { localImageOptions, localVideoOptions } from '../local-models/options';
import { useResources } from '../resources';
import { settingsNow, useApp } from '@/state/app';
import { modelKey, type AppSettings } from '../settings';
import { AppError } from '@/lib/errors';
import { autoEffort, type ConcreteEffort } from '@/providers/effort';

export interface ModelOption {
  ref: ModelRef;
  source: 'offline' | 'online';
  providerName: string;
  providerKind: string;
  modelName: string;
  capabilities: Capability[];
  compatibility?: Compatibility;
  /** ready = usable now; load = local model must be loaded first; error = provider broken. */
  status: 'ready' | 'load' | 'error' | 'unavailable';
  statusText?: string;
  contextLength?: number;
  maxOutput?: number;
  ramBytes?: number;
  paid: boolean;
  effort: EffortSupport;
  isDefault: boolean;
}

const LOCAL_CAPS: Record<Category, Capability[]> = {
  chat: ['chat', 'toolCalling'],
  image: ['image', 'imageToImage'],
  threeD: ['textTo3D', 'imageTo3D'],
  video: ['textToVideo', 'imageToVideo'],
};

/** Text → 3D works through an on-device image model, so a picture-to-3D model offers both. */
function setCaps(m: LocalModel): Capability[] {
  if (m.category === 'threeD') return ['imageTo3D', 'textTo3D'];
  if (m.category === 'video') return localVideoOptions(m).modes.map((x) => (x === 'image' ? 'imageToVideo' : 'textToVideo'));
  return localImageOptions(m).modes.includes('image') ? ['image', 'imageToImage'] : ['image'];
}

function localOption(m: LocalModel, category: Category): ModelOption {
  const loaded = useResources.getState().loaded.some((l) => l.modelId === m.id);
  const set = m.format === 'gguf-gen';
  const caps = set ? setCaps(m) : [...LOCAL_CAPS[category]];
  if (!set && category === 'image' && !(m.info as { supportsImageToImage?: boolean }).supportsImageToImage) caps.splice(caps.indexOf('imageToImage'), 1);
  if (category === 'chat' && /qwen3|deepseek|gpt-oss|phi-4-mini-reasoning/i.test(String(m.info.architecture ?? '') + m.name)) caps.push('reasoning');
  return {
    ref: { source: 'offline', providerId: 'local', modelId: m.id },
    source: 'offline',
    providerName: 'On device',
    providerKind: category === 'chat' ? 'llama' : set ? 'gguf' : category === 'image' ? 'coreml' : 'package',
    modelName: m.name,
    capabilities: caps,
    compatibility: m.compatibility,
    status: m.compatibility.status === 'unsupported' ? 'unavailable' : loaded || set || category === 'threeD' || category === 'video' ? 'ready' : 'load',
    statusText: m.compatibility.status === 'unsupported' ? m.compatibility.reasons[0] : loaded ? 'Loaded' : set ? 'Loads when used' : 'Not loaded',
    contextLength: category === 'chat' ? m.config.contextLength : undefined,
    ramBytes: m.compatibility.estimatedRamBytes,
    paid: false,
    effort: category === 'chat' ? { kind: 'local' } : { kind: 'none' },
    isDefault: false,
  };
}

function categoryCap(c: Category): Capability {
  return c === 'chat' ? 'chat' : c === 'image' ? 'image' : c === 'threeD' ? 'textTo3D' : 'textToVideo';
}

/** Every selectable model for a studio: installed local models + models of configured providers. */
export async function modelOptions(category: Category): Promise<ModelOption[]> {
  const out: ModelOption[] = [];
  for (const m of await localModels.list(category)) out.push(localOption(m, category));
  const provs = (await providers.list(category)).filter((p) => p.enabled);
  const all = await providers.models();
  for (const p of provs) {
    const models = all.filter((m) => m.providerId === p.id);
    for (const m of models) {
      const caps = m.capabilities;
      if (!caps.includes(categoryCap(category)) && !(category === 'threeD' && caps.includes('imageTo3D')) && !(category === 'video' && caps.includes('imageToVideo'))) continue;
      out.push({
        ref: { source: 'online', providerId: p.id, modelId: m.id },
        source: 'online',
        providerName: p.name,
        providerKind: p.kind,
        modelName: m.displayName,
        capabilities: caps,
        status: p.status === 'error' ? 'error' : p.activeKeyId || p.kind === 'openai-compatible' ? 'ready' : 'error',
        statusText: p.status === 'error' ? p.statusMessage ?? 'Connection error' : !p.activeKeyId && p.kind !== 'openai-compatible' ? 'No API key' : undefined,
        contextLength: m.contextLength,
        maxOutput: m.maxOutput,
        paid: p.paid,
        effort: m.effort,
        isDefault: p.defaultModel === m.id,
      });
    }
  }
  return out;
}

export async function findOption(category: Category, ref: ModelRef): Promise<ModelOption | null> {
  const match = (list: ModelOption[]) => list.find((o) => o.ref.source === ref.source && o.ref.providerId === ref.providerId && o.ref.modelId === ref.modelId) ?? null;
  const found = match(await modelOptions(category));
  if (found || ref.source !== 'online') return found;
  // The provider's model list may not have been fetched yet — fetch once, then retry.
  try {
    await providers.refreshModels(ref.providerId);
  } catch {
    return null;
  }
  return match(await modelOptions(category));
}

export interface AutoChoice {
  option: ModelOption | null;
  /** Set when the best available option is an online model the user has not approved for Auto. */
  needsPermission?: ModelOption;
  reason: string;
}

/**
 * Auto mode. Prefers on-device models (loaded first, then compatible). It may only pick an
 * online model when the user enabled “Auto may use online models” AND approved that provider;
 * otherwise it returns `needsPermission` so the UI can ask. It never switches silently.
 */
export async function chooseAuto(category: Category, task: { prompt: string; needs?: Capability[] }): Promise<AutoChoice> {
  const s = settingsNow();
  const online = useApp.getState().online;
  const opts = await modelOptions(category);
  const needs = task.needs ?? [];
  const fits = (o: ModelOption) => needs.every((c) => o.capabilities.includes(c));
  const offline = opts.filter((o) => o.source === 'offline' && o.status !== 'unavailable' && fits(o));
  const complex = autoEffort(task.prompt, 0) === 'high';
  const rank = (o: ModelOption) =>
    (o.status === 'ready' ? 100 : 0) + (o.compatibility?.status === 'compatible' ? 20 : o.compatibility?.status === 'limited' ? 10 : 0) - (o.ramBytes ?? 0) / 1e9;
  offline.sort((a, b) => rank(b) - rank(a));
  const onlineOpts = online ? opts.filter((o) => o.source === 'online' && o.status === 'ready' && fits(o)) : [];
  onlineOpts.sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || (b.contextLength ?? 0) - (a.contextLength ?? 0));
  const approved = onlineOpts.filter((o) => s.auto.allowOnline && s.auto.approvedProviderIds.includes(o.ref.providerId));

  if (offline.length && !(complex && approved.length)) return { option: offline[0], reason: `On-device: ${offline[0].modelName}` };
  if (approved.length) return { option: approved[0], reason: `Approved online provider: ${approved[0].providerName}` };
  if (offline.length) return { option: offline[0], reason: `On-device: ${offline[0].modelName}` };
  if (onlineOpts.length) return { option: null, needsPermission: onlineOpts[0], reason: 'No usable on-device model; an online model needs your permission.' };
  return { option: null, reason: online ? 'No compatible model is installed or configured.' : 'Offline and no on-device model is installed.' };
}

export function resolveEffortSetting(s: AppSettings, category: Category, ref: ModelRef | null, override?: EffortLevel): EffortLevel {
  if (override) return override;
  if (ref && s.effort.perModel[modelKey(ref)]) return s.effort.perModel[modelKey(ref)];
  if (s.effort.perStudio[category]) return s.effort.perStudio[category]!;
  if (ref?.source === 'offline' && s.effort.offline) return s.effort.offline;
  if (ref?.source === 'online' && s.effort.online) return s.effort.online;
  return s.effort.global;
}

export function concreteEffort(e: EffortLevel, prompt: string, toolCount: number): ConcreteEffort {
  return e === 'auto' ? autoEffort(prompt, toolCount) : e;
}

export interface OfflineEffortConfig {
  maxTokens: number;
  temperature: number;
  topP: number;
  topK: number;
  retrievalDepth: number;
  verificationPasses: number;
  thinking: boolean;
}

/** What effort really changes for on-device inference. */
export function offlineEffort(e: ConcreteEffort): OfflineEffortConfig {
  return {
    minimal: { maxTokens: 256, temperature: 0.3, topP: 0.9, topK: 30, retrievalDepth: 0, verificationPasses: 0, thinking: false },
    low: { maxTokens: 512, temperature: 0.5, topP: 0.9, topK: 40, retrievalDepth: 1, verificationPasses: 1, thinking: false },
    medium: { maxTokens: 1024, temperature: 0.6, topP: 0.92, topK: 40, retrievalDepth: 2, verificationPasses: 1, thinking: false },
    high: { maxTokens: 2048, temperature: 0.6, topP: 0.95, topK: 50, retrievalDepth: 3, verificationPasses: 2, thinking: true },
    maximum: { maxTokens: 4096, temperature: 0.6, topP: 0.95, topK: 60, retrievalDepth: 4, verificationPasses: 2, thinking: true },
  }[e];
}

export const retrievalDepthOnline = (e: ConcreteEffort) => ({ minimal: 0, low: 1, medium: 2, high: 3, maximum: 4 })[e];

export function requireProvider(p: ProviderConfig | null): ProviderConfig {
  if (!p) throw new AppError('notFound', 'Provider not found.');
  return p;
}
