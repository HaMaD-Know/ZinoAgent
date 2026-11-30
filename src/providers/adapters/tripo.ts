import type { JobStatus, ProviderModelInfo, ThreeDAdapter, ThreeDOptions } from '../types';
import { requestJson, transport } from '../transport';
import { baseUrl, bearer } from './common';
import { AppError, httpError } from '@/lib/errors';

const DEFAULT = 'https://api.tripo3d.ai/v2/openapi';
const MODELS: ProviderModelInfo[] = [
  { id: 'v3.0-20250812', displayName: 'Tripo v3.0', capabilities: ['textTo3D', 'imageTo3D'], effort: { kind: 'none' } },
  { id: 'v2.5-20250123', displayName: 'Tripo v2.5', capabilities: ['textTo3D', 'imageTo3D'], effort: { kind: 'none' } },
  { id: 'Turbo-v1.0-20250506', displayName: 'Tripo Turbo', capabilities: ['textTo3D', 'imageTo3D'], effort: { kind: 'none' } },
];
const FACES: Record<string, number | undefined> = { low: 10_000, medium: 50_000, high: 150_000, ultra: undefined };

interface TripoEnvelope<T> {
  code: number;
  message?: string;
  data: T;
}
function unwrap<T>(j: TripoEnvelope<T>, name: string): T {
  if (j.code !== 0) throw new AppError('providerError', `${name}: ${j.message ?? `error code ${j.code}`}`);
  return j.data;
}

export const tripoAdapter: ThreeDAdapter = {
  kind: 'tripo',
  label: 'Tripo3D',
  categories: ['threeD'],
  defaultBaseUrl: DEFAULT,
  keyHelp: 'Create a key at platform.tripo3d.ai → API keys.',
  docsUrl: 'https://platform.tripo3d.ai/docs',
  downloadAuth: () => undefined,

  async testConnection(p) {
    const d = unwrap(await requestJson<TripoEnvelope<{ balance?: number }>>({ url: `${baseUrl(p, DEFAULT)}/user/balance`, auth: bearer(p) }, p.name), p.name);
    return { ok: true, message: `Connected — balance ${d.balance ?? '?'}.` };
  },
  async listModels(_p, category) {
    return category === 'threeD' ? MODELS : [];
  },
  threeDOptions(): ThreeDOptions {
    return { modes: ['text', 'image', 'retexture'], polycount: { min: 1000, max: 500_000 }, textureResolutions: [], pbr: true, formats: ['glb'] };
  },
  async submit3D(p, req) {
    const base = baseUrl(p, DEFAULT);
    const face_limit = req.targetPolycount ?? FACES[req.geometryQuality];
    let body: Record<string, unknown>;
    if (req.mode === 'text') {
      body = { type: 'text_to_model', prompt: req.prompt, model_version: req.model, texture: req.texture, pbr: req.pbr, ...(face_limit ? { face_limit } : {}) };
    } else if (req.mode === 'retexture') {
      if (!req.sourceJobId) throw new AppError('invalidArgument', 'Retexture needs a previous Tripo task.');
      body = { type: 'texture_model', original_model_task_id: req.sourceJobId, texture: true, pbr: req.pbr, ...(req.prompt ? { texture_prompt: { text: req.prompt } } : {}) };
    } else if (req.mode === 'image') {
      if (!req.inputImage) throw new AppError('invalidArgument', 'Image-to-3D needs an input image.');
      const up = await transport().request({
        url: `${base}/upload/sts`,
        method: 'POST',
        auth: bearer(p),
        multipart: [{ name: 'file', base64: req.inputImage.base64, filename: 'input.png', contentType: req.inputImage.mime }],
      });
      if (up.status < 200 || up.status >= 300) throw httpError(up.status, up.body, p.name);
      const tok = unwrap(JSON.parse(up.body) as TripoEnvelope<{ image_token: string }>, p.name).image_token;
      body = {
        type: 'image_to_model',
        file: { type: req.inputImage.mime.includes('jpeg') ? 'jpg' : 'png', file_token: tok },
        model_version: req.model,
        texture: req.texture,
        pbr: req.pbr,
        ...(face_limit ? { face_limit } : {}),
      };
    } else throw new AppError('unsupportedFeature', 'Tripo does not support this mode.');
    const d = unwrap(
      await requestJson<TripoEnvelope<{ task_id: string }>>({ url: `${base}/task`, method: 'POST', auth: bearer(p), body: JSON.stringify(body) }, p.name),
      p.name,
    );
    return { jobId: d.task_id };
  },
  async poll3D(p, jobId): Promise<JobStatus> {
    const d = unwrap(
      await requestJson<TripoEnvelope<{ status: string; progress?: number; output?: Record<string, string> }>>(
        { url: `${baseUrl(p, DEFAULT)}/task/${encodeURIComponent(jobId)}`, auth: bearer(p) },
        p.name,
      ),
      p.name,
    );
    const map: Record<string, JobStatus['state']> = { queued: 'queued', running: 'running', success: 'succeeded', failed: 'failed', cancelled: 'failed', unknown: 'failed', banned: 'failed', expired: 'failed' };
    const state = map[d.status] ?? 'running';
    const url = d.output?.pbr_model ?? d.output?.model ?? d.output?.base_model;
    return {
      state,
      progress: (d.progress ?? 0) / 100,
      error: state === 'failed' ? `Task ${d.status}` : undefined,
      outputs: state === 'succeeded' && url ? [{ url, mime: 'model/gltf-binary', name: 'tripo.glb' }] : undefined,
    };
  },
};
