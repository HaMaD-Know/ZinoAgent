import type { Category } from '@/types';
import type { ModelOption } from '@/services/ai-router/models';
import { providers } from '@/services/provider-manager';
import { imageAdapter, threeDAdapter, videoAdapter } from '@/providers/registry';
import type { ImageOption, ThreeDOptions, VideoOptions } from '@/providers/types';
import { localModels } from '@/services/local-models';

/** Options the selected model REALLY supports — the studios only render these. */
export async function imageOptionsFor(o: ModelOption | null): Promise<ImageOption & { steps?: boolean }> {
  if (!o) return { seed: false, negativePrompt: false, maxCount: 1, modes: ['text'] };
  if (o.source === 'online') {
    const p = await providers.require(o.ref.providerId);
    return imageAdapter(p.kind).imageOptions(o.ref.modelId);
  }
  const m = await localModels.get(o.ref.modelId);
  const info = (m?.info ?? {}) as { nativeSize?: number; supportsImageToImage?: boolean };
  const n = info.nativeSize ?? 512;
  return { sizes: [{ w: n, h: n }], seed: true, negativePrompt: true, maxCount: 4, modes: info.supportsImageToImage ? ['text', 'image'] : ['text'], steps: true };
}

export async function threeDOptionsFor(o: ModelOption | null): Promise<ThreeDOptions> {
  if (!o || o.source === 'offline') return { modes: ['text', 'image'], polycount: null, textureResolutions: [], pbr: false, formats: ['glb'] };
  const p = await providers.require(o.ref.providerId);
  return threeDAdapter(p.kind).threeDOptions(o.ref.modelId);
}

export async function videoOptionsFor(o: ModelOption | null): Promise<VideoOptions> {
  if (!o || o.source === 'offline') return { modes: ['text', 'image'], durations: [4], resolutions: ['512x512'], aspectRatios: [], fps: null, negativePrompt: false };
  const p = await providers.require(o.ref.providerId);
  return videoAdapter(p.kind).videoOptions(o.ref.modelId);
}

export const STUDIO_CHAT_ID: Record<Exclude<Category, 'chat'>, string> = { image: 'studio-image', threeD: 'studio-3d', video: 'studio-video' };
