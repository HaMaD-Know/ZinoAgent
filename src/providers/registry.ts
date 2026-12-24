import type { Category } from '@/types';
import type { AnyAdapter, BaseAdapter, ChatAdapter, ImageAdapter, ProviderKind, ThreeDAdapter, VideoAdapter } from './types';
import { isChatAdapter, isImageAdapter, isThreeDAdapter, isVideoAdapter } from './types';
import { openaiAdapter } from './adapters/openai';
import { anthropicAdapter } from './adapters/anthropic';
import { geminiAdapter } from './adapters/gemini';
import { compatibleAdapter } from './adapters/compatible';
import { stabilityAdapter } from './adapters/stability';
import { meshyAdapter } from './adapters/meshy';
import { tripoAdapter } from './adapters/tripo';
import { runwayAdapter } from './adapters/runway';
import { GROK_BUILD_MODEL, xaiAdapter } from './adapters/xai';
import { AppError } from '@/lib/errors';

export const ADAPTERS: Record<ProviderKind, AnyAdapter> = {
  openai: openaiAdapter,
  anthropic: anthropicAdapter,
  gemini: geminiAdapter,
  'openai-compatible': compatibleAdapter,
  stability: stabilityAdapter,
  meshy: meshyAdapter,
  tripo: tripoAdapter,
  runway: runwayAdapter,
  xai: xaiAdapter,
};

/** Ready-made choices in “Add provider” that reuse an adapter with a preselected model. */
export interface ProviderPreset {
  id: string;
  kind: ProviderKind;
  category: Category;
  label: string;
  model: string;
}
export const PRESETS: ProviderPreset[] = [{ id: 'grok-build', kind: 'xai', category: 'chat', label: 'Grok Build', model: GROK_BUILD_MODEL }];

export function adapter(kind: ProviderKind): BaseAdapter {
  const a = ADAPTERS[kind];
  if (!a) throw new AppError('unsupportedModel', `Unknown provider type “${kind}”.`);
  return a;
}
export const adaptersFor = (c: Category) => Object.values(ADAPTERS).filter((a) => a.categories.includes(c));

export function chatAdapter(kind: ProviderKind): ChatAdapter {
  const a = adapter(kind);
  if (!isChatAdapter(a)) throw new AppError('unsupportedFeature', `${a.label} does not provide chat.`);
  return a;
}
export function imageAdapter(kind: ProviderKind): ImageAdapter {
  const a = adapter(kind);
  if (!isImageAdapter(a)) throw new AppError('unsupportedFeature', `${a.label} does not provide image generation.`);
  return a;
}
export function threeDAdapter(kind: ProviderKind): ThreeDAdapter {
  const a = adapter(kind);
  if (!isThreeDAdapter(a)) throw new AppError('unsupportedFeature', `${a.label} does not provide 3D generation.`);
  return a;
}
export function videoAdapter(kind: ProviderKind): VideoAdapter {
  const a = adapter(kind);
  if (!isVideoAdapter(a)) throw new AppError('unsupportedFeature', `${a.label} does not provide video generation.`);
  return a;
}
