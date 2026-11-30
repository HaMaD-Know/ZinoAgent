import type { JobStatus, ProviderModelInfo, ThreeDAdapter, ThreeDOptions } from '../types';
import { requestJson } from '../transport';
import { baseUrl, bearer, dataUrl } from './common';
import { AppError } from '@/lib/errors';

const DEFAULT = 'https://api.meshy.ai';
const MODELS: ProviderModelInfo[] = [
  { id: 'meshy-6', displayName: 'Meshy 6', capabilities: ['textTo3D', 'imageTo3D'], effort: { kind: 'none' } },
  { id: 'meshy-5', displayName: 'Meshy 5', capabilities: ['textTo3D', 'imageTo3D'], effort: { kind: 'none' } },
  { id: 'meshy-4', displayName: 'Meshy 4', capabilities: ['textTo3D', 'imageTo3D'], effort: { kind: 'none' } },
];

/** Job ids are prefixed with the endpoint family so polling knows where to look after a restart. */
const enc = (family: string, id: string) => `${family}:${id}`;
function dec(jobId: string): { family: string; id: string } {
  const i = jobId.indexOf(':');
  return { family: jobId.slice(0, i), id: jobId.slice(i + 1) };
}
const PATHS: Record<string, string> = {
  text: '/openapi/v2/text-to-3d',
  image: '/openapi/v1/image-to-3d',
  retexture: '/openapi/v1/retexture',
};
const POLY: Record<string, number> = { low: 10_000, medium: 30_000, high: 100_000, ultra: 300_000 };

export const meshyAdapter: ThreeDAdapter = {
  kind: 'meshy',
  label: 'Meshy',
  categories: ['threeD'],
  defaultBaseUrl: DEFAULT,
  keyHelp: 'Create a key at meshy.ai → Settings → API.',
  docsUrl: 'https://docs.meshy.ai',
  downloadAuth: () => undefined,

  async testConnection(p) {
    const j = await requestJson<{ balance?: number }>({ url: `${baseUrl(p, DEFAULT)}/openapi/v1/balance`, auth: bearer(p) }, p.name);
    return { ok: true, message: `Connected — balance ${j.balance ?? '?'} credits.` };
  },
  async listModels(_p, category) {
    return category === 'threeD' ? MODELS : [];
  },
  threeDOptions(): ThreeDOptions {
    return { modes: ['text', 'image', 'refine', 'retexture'], polycount: { min: 100, max: 300_000 }, textureResolutions: [], pbr: true, formats: ['glb', 'fbx', 'obj', 'usdz'] };
  },
  async submit3D(p, req) {
    const base = baseUrl(p, DEFAULT);
    const target_polycount = req.targetPolycount ?? POLY[req.geometryQuality];
    let family: string;
    let body: Record<string, unknown>;
    if (req.mode === 'text') {
      family = 'text';
      body = { mode: 'preview', prompt: req.prompt, ai_model: req.model, target_polycount, should_remesh: true };
    } else if (req.mode === 'refine') {
      if (!req.sourceJobId) throw new AppError('invalidArgument', 'Refine needs a previous Meshy text-to-3D preview.');
      const src = dec(req.sourceJobId);
      if (src.family !== 'text') throw new AppError('unsupportedFeature', 'Meshy can only refine text-to-3D previews.');
      family = 'text';
      body = { mode: 'refine', preview_task_id: src.id, enable_pbr: req.pbr, ...(req.prompt ? { texture_prompt: req.prompt } : {}) };
    } else if (req.mode === 'retexture') {
      if (!req.sourceJobId) throw new AppError('invalidArgument', 'Retexture needs a previous Meshy job.');
      family = 'retexture';
      body = { input_task_id: dec(req.sourceJobId).id, text_style_prompt: req.prompt, enable_pbr: req.pbr, ai_model: req.model };
    } else {
      if (!req.inputImage) throw new AppError('invalidArgument', 'Image-to-3D needs an input image.');
      family = 'image';
      body = {
        image_url: dataUrl(req.inputImage.mime, req.inputImage.base64),
        ai_model: req.model,
        should_texture: req.texture,
        enable_pbr: req.pbr,
        target_polycount,
        should_remesh: true,
        ...(req.prompt ? { texture_prompt: req.prompt } : {}),
      };
    }
    const j = await requestJson<{ result: string }>(
      { url: `${base}${PATHS[family]}`, method: 'POST', auth: bearer(p), body: JSON.stringify(body) },
      p.name,
    );
    return { jobId: enc(family, j.result) };
  },
  async poll3D(p, jobId): Promise<JobStatus> {
    const { family, id } = dec(jobId);
    const j = await requestJson<{ status: string; progress?: number; model_urls?: Record<string, string>; task_error?: { message?: string } }>(
      { url: `${baseUrl(p, DEFAULT)}${PATHS[family]}/${encodeURIComponent(id)}`, auth: bearer(p) },
      p.name,
    );
    const map: Record<string, JobStatus['state']> = { PENDING: 'queued', IN_PROGRESS: 'running', SUCCEEDED: 'succeeded', FAILED: 'failed', CANCELED: 'failed', EXPIRED: 'failed' };
    const state = map[j.status] ?? 'running';
    const glb = j.model_urls?.glb;
    return {
      state,
      progress: (j.progress ?? 0) / 100,
      error: j.task_error?.message || (state === 'failed' ? `Job ${j.status.toLowerCase()}` : undefined),
      outputs: state === 'succeeded' && glb ? [{ url: glb, mime: 'model/gltf-binary', name: 'meshy.glb' }] : undefined,
    };
  },
};
