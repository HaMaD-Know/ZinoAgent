import type { JobStatus, ProviderModelInfo, VideoAdapter, VideoOptions } from '../types';
import { requestJson } from '../transport';
import { baseUrl, bearer, dataUrl } from './common';
import { AppError } from '@/lib/errors';

const DEFAULT = 'https://api.dev.runwayml.com/v1';
const HDR = { 'X-Runway-Version': '2024-11-06' };
const MODELS: ProviderModelInfo[] = [
  { id: 'gen4_turbo', displayName: 'Gen-4 Turbo (image→video)', capabilities: ['imageToVideo'], effort: { kind: 'none' } },
  { id: 'gen3a_turbo', displayName: 'Gen-3 Alpha Turbo (image→video)', capabilities: ['imageToVideo'], effort: { kind: 'none' } },
  { id: 'veo3', displayName: 'Veo 3 via Runway', capabilities: ['textToVideo', 'imageToVideo'], effort: { kind: 'none' } },
];

export const runwayAdapter: VideoAdapter = {
  kind: 'runway',
  label: 'Runway',
  categories: ['video'],
  defaultBaseUrl: DEFAULT,
  keyHelp: 'Create a key at dev.runwayml.com → API keys.',
  docsUrl: 'https://docs.dev.runwayml.com',
  downloadAuth: () => undefined,

  async testConnection(p) {
    const j = await requestJson<{ creditBalance?: number }>({ url: `${baseUrl(p, DEFAULT)}/organization`, auth: bearer(p), headers: HDR }, p.name);
    return { ok: true, message: `Connected — ${j.creditBalance ?? '?'} credits.` };
  },
  async listModels(_p, category) {
    return category === 'video' ? MODELS : [];
  },
  videoOptions(model): VideoOptions {
    if (model === 'veo3') return { modes: ['text', 'image'], durations: [8], resolutions: ['1280:720', '720:1280'], aspectRatios: [], fps: null, negativePrompt: false };
    return {
      modes: ['image'],
      durations: [5, 10],
      resolutions: model === 'gen4_turbo' ? ['1280:720', '720:1280', '1104:832', '832:1104', '960:960', '1584:672'] : ['1280:768', '768:1280'],
      aspectRatios: [],
      fps: null,
      negativePrompt: false,
    };
  },
  async submitVideo(p, req) {
    const base = baseUrl(p, DEFAULT);
    let path: string;
    const body: Record<string, unknown> = { model: req.model, promptText: req.prompt, ratio: req.resolution, duration: req.durationSeconds };
    if (req.mode === 'image') {
      if (!req.inputImage) throw new AppError('invalidArgument', 'Image-to-video needs an input image.');
      path = '/image_to_video';
      body.promptImage = dataUrl(req.inputImage.mime, req.inputImage.base64);
    } else {
      if (req.model !== 'veo3') throw new AppError('unsupportedFeature', `${req.model} only supports image-to-video.`);
      path = '/text_to_video';
    }
    const j = await requestJson<{ id: string }>({ url: `${base}${path}`, method: 'POST', auth: bearer(p), headers: HDR, body: JSON.stringify(body) }, p.name);
    return { jobId: j.id };
  },
  async pollVideo(p, jobId): Promise<JobStatus> {
    const j = await requestJson<{ status: string; progress?: number; output?: string[]; failure?: string }>(
      { url: `${baseUrl(p, DEFAULT)}/tasks/${encodeURIComponent(jobId)}`, auth: bearer(p), headers: HDR },
      p.name,
    );
    const map: Record<string, JobStatus['state']> = { PENDING: 'queued', THROTTLED: 'queued', RUNNING: 'running', SUCCEEDED: 'succeeded', FAILED: 'failed', CANCELLED: 'failed' };
    const state = map[j.status] ?? 'running';
    return {
      state,
      progress: j.progress ?? (state === 'succeeded' ? 1 : 0),
      error: j.failure,
      outputs: state === 'succeeded' ? (j.output ?? []).map((url, i) => ({ url, mime: 'video/mp4', name: `runway-${i + 1}.mp4` })) : undefined,
    };
  },
};
