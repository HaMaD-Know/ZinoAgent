import type { Category } from '@/types';
import type { ModelOption } from '@/services/ai-router/models';
import { providers } from '@/services/provider-manager';
import { imageAdapter, threeDAdapter, videoAdapter } from '@/providers/registry';
import { localModels } from '@/services/local-models';
import { local3DOptions, localImageOptions, localVideoOptions, type Local3DOptions, type LocalImageOptions, type LocalVideoOptions } from '@/services/local-models/options';
import { offlineImageModel } from '@/services/generation';

/** Options the selected model REALLY supports — the studios only render these. */
export async function imageOptionsFor(o: ModelOption | null): Promise<LocalImageOptions> {
  if (!o) return { seed: false, negativePrompt: false, maxCount: 1, modes: ['text'] };
  if (o.source === 'online') {
    const p = await providers.require(o.ref.providerId);
    return imageAdapter(p.kind).imageOptions(o.ref.modelId);
  }
  return localImageOptions(await localModels.get(o.ref.modelId));
}

export async function threeDOptionsFor(o: ModelOption | null): Promise<Local3DOptions> {
  if (!o) return { modes: ['text', 'image'], polycount: null, textureResolutions: [], pbr: false, formats: ['glb'] };
  if (o.source === 'offline') return local3DOptions(await localModels.get(o.ref.modelId), (await offlineImageModel())?.name ?? null);
  const p = await providers.require(o.ref.providerId);
  return threeDAdapter(p.kind).threeDOptions(o.ref.modelId);
}

export async function videoOptionsFor(o: ModelOption | null): Promise<LocalVideoOptions> {
  if (!o) return { modes: ['text', 'image'], durations: [], resolutions: [], aspectRatios: [], fps: null, negativePrompt: false };
  if (o.source === 'offline') return localVideoOptions(await localModels.get(o.ref.modelId));
  const p = await providers.require(o.ref.providerId);
  return videoAdapter(p.kind).videoOptions(o.ref.modelId);
}

export const STUDIO_CHAT_ID: Record<Exclude<Category, 'chat'>, string> = { image: 'studio-image', threeD: 'studio-3d', video: 'studio-video' };
