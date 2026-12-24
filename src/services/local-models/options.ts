import type { ImageOption, ThreeDOptions, VideoOptions } from '@/providers/types';
import type { LocalModel } from './index';
import { family, type Family } from './roles';
import type { SetInfo } from './sets';

export interface Range {
  min: number;
  max: number;
  default: number;
}
export type LocalImageOptions = ImageOption & { steps?: Range; guidance?: Range };
export type LocalVideoOptions = VideoOptions & { steps?: Range };
export type Local3DOptions = ThreeDOptions & { removeBackground?: boolean; note?: string; steps?: Range };

export const setFamily = (m: LocalModel | null): Family | null => (m?.format === 'gguf-gen' ? family((m.info as unknown as SetInfo).family) : null);

/** What an installed model really supports, for the studios and the chat tools. */
export function localImageOptions(m: LocalModel | null): LocalImageOptions {
  const f = setFamily(m);
  if (f) return { sizes: f.sizes, seed: true, negativePrompt: !!f.negativePrompt, maxCount: 4, modes: f.imageInput ? ['text', 'image'] : ['text'], steps: f.steps, guidance: f.guidance };
  const info = (m?.info ?? {}) as { nativeSize?: number; supportsImageToImage?: boolean };
  const n = info.nativeSize ?? 512;
  return {
    sizes: [{ w: n, h: n }], seed: true, negativePrompt: true, maxCount: 4, modes: info.supportsImageToImage ? ['text', 'image'] : ['text'],
    steps: { min: 10, max: 60, default: 25 }, guidance: { min: 1, max: 15, default: 7.5 },
  };
}

export function localVideoOptions(m: LocalModel | null): LocalVideoOptions {
  const f = setFamily(m);
  if (!f) return { modes: [], durations: [], resolutions: [], aspectRatios: [], fps: null, negativePrompt: false };
  return {
    modes: f.imageInput === 'required' ? ['image'] : f.imageInput ? ['text', 'image'] : ['text'], durations: f.durations ?? [1], aspectRatios: [], fps: null,
    resolutions: f.sizes.map((s) => `${s.w}x${s.h}`), negativePrompt: !!f.negativePrompt, steps: f.steps,
  };
}

/** Text → 3D runs in two steps on the device: make a picture, then turn it into a model. */
export function local3DOptions(m: LocalModel | null, imageModelName: string | null): Local3DOptions {
  const f = setFamily(m);
  if (!f) return { modes: [], polycount: null, textureResolutions: [], pbr: false, formats: ['glb'] };
  return {
    modes: imageModelName ? ['image', 'text'] : ['image'], polycount: null, textureResolutions: f.steps ? [1024, 2048] : [], pbr: false, formats: ['glb'], removeBackground: true, steps: f.steps,
    note: imageModelName
      ? `Text → 3D takes two steps on this iPad: ${imageModelName} makes a picture, then the 3D model is built from it.`
      : 'To use text → 3D on this iPad, also install an on-device image model.',
  };
}

/** TripoSR: surface grid. TRELLIS.2: triangles kept after simplifying. */
export const MESH_RESOLUTION = { low: 128, medium: 192, high: 256, ultra: 320 } as const;
export const MESH_TRIANGLES = { low: 25_000, medium: 60_000, high: 120_000, ultra: 250_000 } as const;

/** Wan-style models make 4k+1 frames. */
export const videoFrames = (seconds: number, fps: number) => Math.max(1, Math.round((seconds * fps) / 4)) * 4 + 1;

export function closestSize(sizes: { w: number; h: number }[], w: number, h: number): { w: number; h: number } {
  const exact = sizes.find((s) => s.w === w && s.h === h);
  if (exact || !sizes.length) return exact ?? { w, h };
  return sizes.reduce((b, s) => (Math.abs(Math.log((s.w / s.h) * (h / w))) < Math.abs(Math.log((b.w / b.h) * (h / w))) - 1e-6 ? s : b));
}
