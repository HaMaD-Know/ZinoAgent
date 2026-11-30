import type { ImageAdapter, ImageOption, ProviderConfig, ProviderModelInfo } from '../types';
import { requestJson, transport } from '../transport';
import { baseUrl, bearer } from './common';
import { AppError, httpError } from '@/lib/errors';

const DEFAULT = 'https://api.stability.ai';
const MODELS: ProviderModelInfo[] = [
  { id: 'stable-image-ultra', displayName: 'Stable Image Ultra', capabilities: ['image', 'imageToImage'], effort: { kind: 'none' } },
  { id: 'stable-image-core', displayName: 'Stable Image Core', capabilities: ['image'], effort: { kind: 'none' } },
  { id: 'sd3.5-large', displayName: 'Stable Diffusion 3.5 Large', capabilities: ['image', 'imageToImage'], effort: { kind: 'none' } },
  { id: 'sd3.5-large-turbo', displayName: 'Stable Diffusion 3.5 Large Turbo', capabilities: ['image', 'imageToImage'], effort: { kind: 'none' } },
  { id: 'sd3.5-medium', displayName: 'Stable Diffusion 3.5 Medium', capabilities: ['image', 'imageToImage'], effort: { kind: 'none' } },
];

function endpoint(model: string): string {
  if (model === 'stable-image-ultra') return '/v2beta/stable-image/generate/ultra';
  if (model === 'stable-image-core') return '/v2beta/stable-image/generate/core';
  return '/v2beta/stable-image/generate/sd3';
}

/** Stability AI REST v2beta. The model list is static because the API has no list endpoint. */
export const stabilityAdapter: ImageAdapter = {
  kind: 'stability',
  label: 'Stability AI',
  categories: ['image'],
  defaultBaseUrl: DEFAULT,
  keyHelp: 'Create a key at platform.stability.ai → API keys.',
  docsUrl: 'https://platform.stability.ai/docs/api-reference',

  async testConnection(p: ProviderConfig) {
    const j = await requestJson<{ credits?: number }>({ url: `${baseUrl(p, DEFAULT)}/v1/user/balance`, auth: bearer(p) }, p.name);
    return { ok: true, message: `Connected — ${j.credits ?? '?'} credits remaining.` };
  },
  async listModels(_p, category) {
    return category === 'image' ? MODELS : [];
  },
  imageOptions(model): ImageOption {
    return {
      aspectRatios: ['1:1', '16:9', '21:9', '2:3', '3:2', '4:5', '5:4', '9:16', '9:21'],
      seed: true,
      negativePrompt: true,
      maxCount: 1,
      modes: model === 'stable-image-core' ? ['text'] : ['text', 'image'],
    };
  },
  async generateImage(p, req) {
    const parts = [
      { name: 'prompt', value: req.prompt },
      { name: 'output_format', value: 'png' },
      ...(req.negativePrompt ? [{ name: 'negative_prompt', value: req.negativePrompt }] : []),
      ...(req.seed != null ? [{ name: 'seed', value: String(req.seed) }] : []),
      ...(req.model.startsWith('sd3') ? [{ name: 'model', value: req.model }] : []),
    ];
    if (req.mode !== 'text' && req.inputImage) {
      parts.push({ name: 'mode', value: 'image-to-image' });
      parts.push({ name: 'strength', value: '0.6' });
      (parts as { name: string; base64?: string; filename?: string; contentType?: string }[]).push({
        name: 'image', base64: req.inputImage.base64, filename: 'input.png', contentType: req.inputImage.mime,
      });
    } else parts.push({ name: 'aspect_ratio', value: req.aspectRatio || '1:1' });
    const res = await transport().request({
      url: `${baseUrl(p, DEFAULT)}${endpoint(req.model)}`,
      method: 'POST',
      headers: { Accept: 'application/json' },
      auth: bearer(p),
      multipart: parts,
      timeoutMs: 300_000,
    });
    if (res.status < 200 || res.status >= 300) throw httpError(res.status, res.body, p.name);
    const j = JSON.parse(res.body) as { image?: string; seed?: number; finish_reason?: string };
    if (!j.image) throw new AppError('providerError', `${p.name} returned no image.`);
    if (j.finish_reason === 'CONTENT_FILTERED') throw new AppError('providerError', `${p.name} filtered the output.`);
    return { images: [{ mime: 'image/png', base64: j.image }], seed: j.seed };
  },
};
