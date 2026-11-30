import type { Category, EffortLevel, ModelRef } from '@/types';
import { settingsRepo } from '@/database/repos/settings';

export interface ContextSettings {
  batchMode: 'adaptive' | 'fixed';
  targetBatchSize: number;
  retrieval: 'smart' | 'recent-only';
  /** Always true — originals are never deleted. Kept as a visible, locked setting. */
  preserveOriginals: true;
  verifySummaries: boolean;
  /** Fraction of the usable budget that triggers compaction (0.85–0.90 recommended). */
  compactionThreshold: number;
  /** Per-model overrides of the threshold. Key = modelKey(ref). */
  thresholdOverrides: Record<string, number>;
  /** Recent messages always kept verbatim. */
  keepRecent: number;
  /** Tokens reserved for the reply. */
  reserveForOutput: number;
}

export interface AppSettings {
  theme: 'system' | 'light' | 'dark';
  studioModels: Record<Category, ModelRef | null>;
  effort: {
    global: EffortLevel;
    offline: EffortLevel | null;
    online: EffortLevel | null;
    perStudio: Partial<Record<Category, EffortLevel>>;
    perModel: Record<string, EffortLevel>;
  };
  context: ContextSettings;
  auto: {
    /** Auto may recommend online models but only USE them when this is true AND the provider is approved. */
    allowOnline: boolean;
    approvedProviderIds: string[];
  };
  resources: {
    oneHeavyModel: boolean;
    autoUnloadIdleMinutes: number;
    pauseQueueOnThermal: 'serious' | 'critical' | 'never';
  };
  privacy: {
    confirmFileContentOnline: boolean;
    confirmBrowserContentOnline: boolean;
    confirmAttachmentsOnline: boolean;
  };
  llama: { defaultContext: number; gpu: boolean };
  agent: { systemPrompt: string; maxToolRounds: number; autoTitle: boolean };
}

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'system',
  studioModels: { chat: null, image: null, threeD: null, video: null },
  effort: { global: 'medium', offline: null, online: null, perStudio: {}, perModel: {} },
  context: {
    batchMode: 'adaptive',
    targetBatchSize: 5,
    retrieval: 'smart',
    preserveOriginals: true,
    verifySummaries: true,
    compactionThreshold: 0.88,
    thresholdOverrides: {},
    keepRecent: 6,
    reserveForOutput: 1024,
  },
  auto: { allowOnline: false, approvedProviderIds: [] },
  resources: { oneHeavyModel: true, autoUnloadIdleMinutes: 10, pauseQueueOnThermal: 'serious' },
  privacy: { confirmFileContentOnline: true, confirmBrowserContentOnline: true, confirmAttachmentsOnline: true },
  llama: { defaultContext: 4096, gpu: true },
  agent: {
    systemPrompt:
      'You are ZinoAgent, a capable assistant running on the user’s iPad. Be accurate and concise. Use the available tools when they help; never claim an action happened unless a tool result confirms it.',
    maxToolRounds: 12,
    autoTitle: true,
  },
};

function merge<T>(base: T, over: unknown): T {
  if (!over || typeof over !== 'object' || Array.isArray(over)) return base;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(over as Record<string, unknown>)) {
    const b = (base as Record<string, unknown>)[k];
    out[k] = b && typeof b === 'object' && !Array.isArray(b) && v && typeof v === 'object' && !Array.isArray(v) ? merge(b, v) : v;
  }
  return out as T;
}

export async function loadSettings(): Promise<AppSettings> {
  const s = merge(DEFAULT_SETTINGS, await settingsRepo.get('app', {}));
  s.context.preserveOriginals = true;
  return s;
}
export async function saveSettings(s: AppSettings) {
  await settingsRepo.set('app', { ...s, context: { ...s.context, preserveOriginals: true } });
}

export const modelKey = (r: ModelRef) => `${r.source}:${r.providerId}:${r.modelId}`;
