import { create } from 'zustand';
import { db, j, pj } from '@/database/db';
import { Diffusion, GenModels, GgufGen, type GgufGenResult } from '@/native';
import type { Asset, Category, GenerationTask, ModelRef, TaskStatus } from '@/types';
import { uid, now } from '@/lib/id';
import { events } from '@/lib/events';
import { AppError, toAppError } from '@/lib/errors';
import { log } from '@/lib/log';
import { providers } from '../provider-manager';
import { imageAdapter, threeDAdapter, videoAdapter, adapter } from '@/providers/registry';
import type { ImageRequest, JobStatus, ProviderConfig, ProviderImage, ThreeDRequest, VideoRequest } from '@/providers/types';
import { assets } from '../asset-manager';
import { localModels, physicalMemory, type LocalModel } from '../local-models';
import { modelSets, type SetInfo } from '../local-models/sets';
import { closestSize, localImageOptions, localVideoOptions, MESH_RESOLUTION, MESH_TRIANGLES, setFamily, videoFrames } from '../local-models/options';
import { resourceManager, useResources } from '../resources';
import { sleep } from '@/providers/adapters/common';
import { settingsNow } from '@/state/app';

type GenCategory = Exclude<Category, 'chat'>;

export interface ImageParams {
  prompt: string;
  negativePrompt?: string;
  mode: 'text' | 'image' | 'edit';
  inputAssetId?: string;
  maskAssetId?: string;
  width: number;
  height: number;
  aspectRatio: string;
  quality: 'low' | 'medium' | 'high' | 'auto';
  seed?: number;
  count: number;
  steps?: number;
  guidance?: number;
  strength?: number;
}
export interface ThreeDParams {
  prompt: string;
  mode: 'text' | 'image' | 'refine' | 'retexture';
  inputAssetId?: string;
  sourceAssetId?: string;
  geometryQuality: 'low' | 'medium' | 'high' | 'ultra';
  targetPolycount?: number;
  textureResolution: 512 | 1024 | 2048 | 4096;
  pbr: boolean;
  texture: boolean;
  /** On-device models only: cut the subject out of the picture first. */
  removeBackground?: boolean;
  steps?: number;
}
export interface VideoParams {
  prompt: string;
  negativePrompt?: string;
  mode: 'text' | 'image';
  inputAssetId?: string;
  durationSeconds: number;
  resolution: string;
  aspectRatio: string;
  fps?: number;
  /** On-device models only. */
  steps?: number;
  seed?: number;
}
export type GenParams = ImageParams | ThreeDParams | VideoParams;

interface Row {
  id: string; category: string; model_ref: string; status: string; progress: number; message: string; params_json: string;
  remote_job_id: string | null; result_asset_ids: string; chat_id: string | null; error: string | null; created_at: number; updated_at: number;
}
const toTask = (r: Row): GenerationTask => ({
  id: r.id, category: r.category as GenCategory, modelRef: pj(r.model_ref, { source: 'online', providerId: '', modelId: '' }), status: r.status as TaskStatus,
  progress: r.progress, message: r.message, params: pj(r.params_json, {}), remoteJobId: r.remote_job_id, resultAssetIds: pj(r.result_asset_ids, []),
  chatId: r.chat_id, error: r.error, createdAt: r.created_at, updatedAt: r.updated_at,
});

export const useTasks = create<{ tasks: GenerationTask[] }>(() => ({ tasks: [] }));
const controllers = new Map<string, AbortController>();

async function save(t: GenerationTask) {
  t.updatedAt = now();
  await db().run(
    `INSERT INTO generation_tasks(id,category,model_ref,status,progress,message,params_json,remote_job_id,result_asset_ids,chat_id,error,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status, progress=excluded.progress, message=excluded.message,
     remote_job_id=excluded.remote_job_id, result_asset_ids=excluded.result_asset_ids, error=excluded.error, updated_at=excluded.updated_at`,
    [t.id, t.category, j(t.modelRef), t.status, t.progress, t.message, j(t.params), t.remoteJobId ?? null, j(t.resultAssetIds), t.chatId, t.error ?? null, t.createdAt, t.updatedAt],
  );
  useTasks.setState((s) => {
    const others = s.tasks.filter((x) => x.id !== t.id);
    return { tasks: [{ ...t }, ...others].sort((a, b) => b.createdAt - a.createdAt).slice(0, 200) };
  });
  events.emit('task:update', { ...t });
}

async function inputImage(assetId?: string): Promise<ProviderImage | undefined> {
  if (!assetId) return undefined;
  const a = await assets.get(assetId);
  if (!a) throw new AppError('notFound', 'The input image no longer exists.');
  return { mime: a.mime, base64: await assets.base64(a) };
}

const label: Record<GenCategory, string> = { image: 'Image', threeD: '3D model', video: 'Video' };

/** Share of the whole job each engine stage takes, and what to show for it. */
const STAGES: Record<'image' | 'video' | 'mesh' | 'trellis', Record<string, [number, number, string]>> = {
  mesh: { 'removing background': [0, 0.03, 'Finding the subject'], loading: [0.03, 0.1, 'Loading the 3D model'], 'reading picture': [0.1, 0.15, 'Reading the picture'], shape: [0.15, 0.6, 'Building the shape'], surface: [0.6, 0.92, 'Making the surface'], colour: [0.92, 1, 'Adding colours'] },
  trellis: { 'removing background': [0, 0.01, 'Finding the subject'], 'reading picture': [0.01, 0.04, 'Reading the picture'], structure: [0.04, 0.34, 'Building the rough shape'], shape: [0.34, 0.64, 'Adding shape detail'], 'decoding shape': [0.64, 0.68, 'Making the surface'], colour: [0.68, 0.86, 'Making colours'], 'decoding colour': [0.86, 0.9, 'Making colours'], surface: [0.9, 1, 'Cleaning up the model'] },
  image: { loading: [0, 0.1, 'Loading'], sampling: [0.1, 0.9, 'Step'], vae_decode: [0.9, 1, 'Decoding the picture'], tiling: [0.9, 1, 'Decoding the picture'] },
  video: { loading: [0, 0.05, 'Loading'], sampling: [0.05, 0.85, 'Step'], vae_decode: [0.85, 0.97, 'Decoding the frames'], tiling: [0.85, 0.97, 'Decoding the frames'], saving: [0.97, 1, 'Saving the video'] },
};
export function stageProgress(kind: keyof typeof STAGES, stage: string, done: number, total: number): { value: number | null; text: string } {
  const s = STAGES[kind][stage];
  const share = total > 0 ? Math.min(1, done / total) : 0;
  if (!s) return { value: null, text: `${stage.replace(/_/g, ' ')}…` };
  // Loading happens again before each stage (text encoder, model, VAE), so it must not move the bar.
  const value = stage === 'loading' && (kind === 'image' || kind === 'video') ? null : s[0] + (s[1] - s[0]) * share;
  return { value, text: stage === 'sampling' ? `Step ${done}/${total}` : `${s[2]}…` };
}

/** The image model for text → 3D: the one chosen in Image Studio if it is on the device, else any usable one. Never an online model. */
export async function offlineImageModel(): Promise<LocalModel | null> {
  const ref = settingsNow().studioModels.image;
  const chosen = ref?.source === 'offline' ? await localModels.get(ref.modelId) : null;
  if (chosen && chosen.compatibility.status !== 'unsupported') return chosen;
  return (await localModels.list('image')).find((m) => m.compatibility.status !== 'unsupported') ?? null;
}

/** Local heavy tasks run one at a time; they also wait while the device is hot. */
let localChain: Promise<unknown> = Promise.resolve();
function thermalBlocked(): boolean {
  const st = useResources.getState().snapshot?.thermalState;
  const policy = settingsNow().resources.pauseQueueOnThermal;
  if (policy === 'never' || !st) return false;
  return policy === 'serious' ? st === 'serious' || st === 'critical' : st === 'critical';
}

export interface GenContext {
  chatId?: string | null;
  messageId?: string | null;
}

export const generation = {
  async load() {
    const rows = await db().query<Row>('SELECT * FROM generation_tasks ORDER BY created_at DESC LIMIT 200');
    useTasks.setState({ tasks: rows.map(toTask) });
    // Resume remote polling for jobs that survived a restart.
    for (const t of useTasks.getState().tasks)
      if ((t.status === 'running' || t.status === 'queued') && t.remoteJobId && t.modelRef.source === 'online') void this.resumePolling(t);
  },
  get: (id: string) => useTasks.getState().tasks.find((t) => t.id === id),

  async start(category: GenCategory, modelRef: ModelRef, params: GenParams, ctx: GenContext = {}): Promise<GenerationTask> {
    if (!params.prompt?.trim() && !(params as ImageParams).inputAssetId) throw new AppError('invalidArgument', 'Enter a prompt.');
    const t: GenerationTask = {
      id: uid('task'), category, modelRef, status: 'queued', progress: 0, message: 'Queued', params: params as unknown as Record<string, unknown>,
      remoteJobId: null, resultAssetIds: [], chatId: ctx.chatId ?? null, error: null, createdAt: now(), updatedAt: now(),
    };
    await save(t);
    const ctl = new AbortController();
    controllers.set(t.id, ctl);
    const run = () => this.execute(t, ctl.signal, ctx);
    if (modelRef.source === 'offline') {
      localChain = localChain.then(async () => {
        while (thermalBlocked() && !ctl.signal.aborted) {
          t.message = 'Paused: device is hot. Will continue when it cools down.';
          await save(t);
          await sleep(10_000, ctl.signal).catch(() => undefined);
        }
        return run();
      });
    } else void run();
    return t;
  },

  /** Waits for a task to finish (used by chat tools). */
  wait(taskId: string): Promise<GenerationTask> {
    return new Promise((resolve) => {
      const check = () => {
        const t = this.get(taskId);
        if (t && ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(t.status)) {
          off();
          resolve(t);
        }
      };
      const off = events.on('task:update', (u) => u.id === taskId && check());
      check();
    });
  },

  async cancel(taskId: string) {
    controllers.get(taskId)?.abort();
    const t = this.get(taskId);
    if (t?.modelRef.source === 'offline' && t.status === 'running') {
      await GgufGen.cancel({ requestId: t.id }).catch(() => undefined);
      if (t.category !== 'video') await Diffusion.cancel().catch(() => undefined);
    }
    if (t && (t.status === 'queued' || t.status === 'running')) {
      t.status = 'cancelled';
      t.message = 'Cancelled';
      await save(t);
    }
  },

  async remove(taskId: string) {
    await db().run('DELETE FROM generation_tasks WHERE id = ?', [taskId]);
    useTasks.setState((s) => ({ tasks: s.tasks.filter((t) => t.id !== taskId) }));
  },

  async execute(t: GenerationTask, signal: AbortSignal, ctx: GenContext) {
    if (signal.aborted) return;
    resourceManager.beginTask(t.id, `${label[t.category]} generation`, t.category);
    t.status = 'running';
    t.message = 'Starting…';
    await save(t);
    try {
      let created: Asset[] = [];
      if (t.modelRef.source === 'offline') created = await this.runLocal(t, signal, ctx);
      else created = await this.runOnline(t, signal, ctx);
      if (signal.aborted) throw new AppError('cancelled', 'Cancelled');
      t.resultAssetIds = created.map((a) => a.id);
      t.status = 'succeeded';
      t.progress = 1;
      t.message = `${created.length} ${label[t.category].toLowerCase()}${created.length === 1 ? '' : 's'} saved to Assets`;
    } catch (e) {
      const err = toAppError(e);
      t.status = err.code === 'cancelled' ? 'cancelled' : 'failed';
      t.error = err.code === 'cancelled' ? null : `${err.message} ${err.recovery}`;
      t.message = err.code === 'cancelled' ? 'Cancelled' : err.message;
      log.warn('generation', `${t.category} task failed: ${err.message}`);
    } finally {
      resourceManager.endTask(t.id);
      controllers.delete(t.id);
      await save(t);
    }
  },

  async runLocal(t: GenerationTask, signal: AbortSignal, ctx: GenContext): Promise<Asset[]> {
    const m = await localModels.get(t.modelRef.modelId);
    if (!m) throw new AppError('notFound', 'The selected local model was deleted.');
    if (m.compatibility.status === 'unsupported') throw new AppError('unsupportedModel', m.compatibility.reasons.join(' '));
    if (t.category === 'image') return this.localImages(t, m, t.params as unknown as ImageParams, signal, ctx);
    if (m.format === 'gguf-gen') return t.category === 'threeD' ? this.localMesh(t, m, signal, ctx) : this.localVideo(t, m, ctx);
    // Packages without an engine: the plugin explains why they cannot run.
    const r = await GenModels.generate({ path: m.path, kind: t.category === 'threeD' ? 'threeD' : 'video', params: t.params, outputPath: `tmp/${t.id}` });
    const name = t.category === 'threeD' ? 'model.glb' : 'video.mp4';
    return [await assets.fromAppFile(r.path, { name, chatId: ctx.chatId, messageId: ctx.messageId, taskId: t.id, metadata: { ...t.params, model: m.name, source: 'offline' } }, true)];
  },

  /** One run of the GGUF engine, with progress, a helpful GPU hint and the measured time and memory. */
  async runGguf(t: GenerationTask, m: LocalModel, o: Omit<Parameters<typeof GgufGen.generate>[0], 'requestId' | 'files' | 'gpu'>, span: [number, number] = [0, 1]): Promise<GgufGenResult> {
    await localModels.load(m.id);
    const gpu = m.config.gpu !== false;
    const kind = (m.info as unknown as SetInfo).family === 'trellis2' ? 'trellis' : o.kind;
    const off = GgufGen.addListener('progress', (d) => {
      if (d.requestId !== t.id || t.status !== 'running') return;
      const p = stageProgress(kind, d.stage, d.done, d.total);
      if (p.value != null) t.progress = span[0] + (span[1] - span[0]) * p.value;
      t.message = p.text;
      void save(t);
    });
    try {
      const r = await GgufGen.generate({ ...o, requestId: t.id, files: await modelSets.paths(m.id), gpu });
      await modelSets.recordRun(m.id, { seconds: r.seconds, peakMemoryBytes: r.peakMemoryBytes, gpu: gpu ? 1 : 0, measuredAt: now() }, physicalMemory());
      return r;
    } catch (e) {
      const err = toAppError(e);
      if (gpu && !['cancelled', 'notFound', 'invalidArgument', 'insufficientStorage'].includes(err.code))
        throw new AppError(err.code, `${err.message} You can turn off “Use GPU” for this model in Models and try again; that is slower.`);
      throw err;
    } finally {
      (await off).remove();
    }
  },

  /** Picture → 3D. With only a prompt, an on-device image model makes the picture first. */
  async localMesh(t: GenerationTask, m: LocalModel, signal: AbortSignal, ctx: GenContext): Promise<Asset[]> {
    const p = t.params as unknown as ThreeDParams;
    let picture = p.mode === 'image' && p.inputAssetId ? await assets.get(p.inputAssetId) : null;
    if (p.mode === 'image' && !picture) throw new AppError('notFound', 'The input image no longer exists.');
    let start = 0;
    if (!picture) {
      const im = await offlineImageModel();
      if (!im) throw new AppError('unsupportedModel', `${m.name} builds 3D models from a picture. Add a picture, or install an on-device image model to start from text.`);
      const { sizes } = localImageOptions(im);
      const size = closestSize(sizes ?? [], 512, 512);
      const image: ImageParams = {
        prompt: `${p.prompt}, single object, centered, whole object visible, plain white background, soft even light`, negativePrompt: 'cropped, multiple objects, text, busy background',
        mode: 'text', width: size.w, height: size.h, aspectRatio: '1:1', quality: 'auto', count: 1,
      };
      start = 0.5;
      picture = (await this.localImages(t, im, image, signal, ctx, [0, start]))[0];
      if (signal.aborted || !picture) throw new AppError('cancelled', 'Cancelled');
    }
    const r = await this.runGguf(t, m, {
      kind: 'mesh', initImagePath: picture.path, resolution: MESH_RESOLUTION[p.geometryQuality] ?? 192, triangles: MESH_TRIANGLES[p.geometryQuality] ?? 60_000, textureSize: p.textureResolution, steps: p.steps ?? setFamily(m)?.steps?.default,
      removeBackground: p.removeBackground !== false, outputPath: `tmp/${t.id}.glb`,
    }, [start, 1]);
    const model = await assets.fromAppFile(r.path, {
      name: `${(p.prompt || picture.name.replace(/\.[^.]+$/, '')).slice(0, 40) || 'model'}.glb`, chatId: ctx.chatId, messageId: ctx.messageId, taskId: t.id,
      metadata: { ...t.params, model: m.name, source: 'offline', sourceImageAssetId: picture.id, vertices: r.vertices, triangles: r.triangles, seconds: Math.round(r.seconds) },
    }, true);
    return start ? [model, picture] : [model];
  },

  async localVideo(t: GenerationTask, m: LocalModel, ctx: GenContext): Promise<Asset[]> {
    const p = t.params as unknown as VideoParams;
    const f = setFamily(m)!;
    const opts = localVideoOptions(m);
    if (!opts.modes.includes(p.mode)) throw new AppError('unsupportedFeature', `${m.name} supports ${opts.modes[0] === 'image' ? 'image → video' : 'text → video'} only.`);
    const [w, h] = p.resolution.split('x').map(Number);
    const size = closestSize(f.sizes, w || f.sizes[0].w, h || f.sizes[0].h);
    const fps = f.fps ?? 16;
    const seed = p.seed ?? Math.floor(Math.random() * 2 ** 31);
    const steps = p.steps ?? f.steps?.default;
    const init = p.mode === 'image' && p.inputAssetId ? await assets.get(p.inputAssetId) : null;
    if (p.mode === 'image' && !init) throw new AppError('notFound', 'The input image no longer exists.');
    const r = await this.runGguf(t, m, {
      kind: 'video', prompt: p.prompt, negativePrompt: p.negativePrompt, width: size.w, height: size.h, frames: videoFrames(p.durationSeconds, fps), fps, steps,
      guidance: f.guidance?.default, flowShift: f.flowShift, seed, initImagePath: init?.path, outputPath: `tmp/${t.id}.mp4`,
    });
    return [await assets.fromAppFile(r.path, {
      name: `${p.prompt.slice(0, 40) || 'video'}.mp4`, chatId: ctx.chatId, messageId: ctx.messageId, taskId: t.id,
      metadata: { ...t.params, resolution: `${r.width}x${r.height}`, frames: r.frames, fps: r.fps, seed, steps, model: m.name, source: 'offline', seconds: Math.round(r.seconds) },
    }, true)];
  },

  async localImages(t: GenerationTask, m: LocalModel, p: ImageParams, signal: AbortSignal, ctx: GenContext, span: [number, number] = [0, 1]): Promise<Asset[]> {
    if (m.format === 'gguf-gen') {
      const opts = localImageOptions(m);
      const size = closestSize(opts.sizes ?? [], p.width, p.height);
      const steps = p.steps ?? opts.steps?.default;
      const guidance = p.guidance ?? opts.guidance?.default;
      const init = p.mode !== 'text' && p.inputAssetId ? await assets.get(p.inputAssetId) : null;
      if (p.mode !== 'text' && !opts.modes.includes('image')) throw new AppError('unsupportedFeature', `${m.name} (${(m.info as unknown as SetInfo).familyLabel}) makes images from text only.`);
      const n = Math.max(1, p.count);
      const out: Asset[] = [];
      for (let i = 0; i < n && !signal.aborted; i++) {
        const seed = p.seed != null ? p.seed + i : Math.floor(Math.random() * 2 ** 31);
        const at = (x: number) => span[0] + ((span[1] - span[0]) * x) / n;
        const r = await this.runGguf(t, m, {
          kind: 'image', prompt: p.prompt, negativePrompt: opts.negativePrompt ? p.negativePrompt : undefined, width: size.w, height: size.h, steps, guidance, seed,
          initImagePath: init?.path, strength: p.strength ?? 0.6, outputPath: `tmp/${t.id}-${i}.png`,
        }, [at(i), at(i + 1)]);
        out.push(await assets.fromAppFile(r.path, {
          name: `${p.prompt.slice(0, 40) || 'image'}.png`, chatId: ctx.chatId, messageId: ctx.messageId, taskId: t.id,
          metadata: { prompt: p.prompt, negativePrompt: p.negativePrompt, seed, steps, guidance, model: m.name, source: 'offline', width: r.width, height: r.height, seconds: Math.round(r.seconds) },
        }, true));
      }
      return out;
    }
    await localModels.load(m.id);
    resourceManager.touch('image');
    const off = Diffusion.addListener('progress', (d) => {
      if (d.requestId !== t.id) return;
      t.progress = span[0] + ((span[1] - span[0]) * d.step) / Math.max(1, d.total);
      t.message = `Step ${d.step}/${d.total}`;
      void save(t);
    });
    try {
      const out: Asset[] = [];
      for (let i = 0; i < Math.max(1, p.count); i++) {
        if (signal.aborted) break;
        const seed = p.seed != null ? p.seed + i : Math.floor(Math.random() * 2 ** 31);
        let initImagePath: string | undefined;
        if (p.mode !== 'text' && p.inputAssetId) initImagePath = (await assets.get(p.inputAssetId))?.path;
        const r = await Diffusion.generate({
          requestId: t.id, prompt: p.prompt, negativePrompt: p.negativePrompt ?? '', steps: p.steps ?? 25, guidance: p.guidance ?? 7.5,
          seed, initImagePath, strength: p.strength ?? 0.6, outputPath: `tmp/${t.id}-${i}.png`,
        });
        out.push(
          await assets.fromAppFile(r.path, {
            name: `${p.prompt.slice(0, 40) || 'image'}.png`, chatId: ctx.chatId, messageId: ctx.messageId, taskId: t.id,
            metadata: { prompt: p.prompt, negativePrompt: p.negativePrompt, seed: r.seed, steps: p.steps ?? 25, guidance: p.guidance ?? 7.5, model: m.name, source: 'offline', width: r.width, height: r.height },
          }, true),
        );
      }
      return out;
    } finally {
      (await off).remove();
    }
  },

  async runOnline(t: GenerationTask, signal: AbortSignal, ctx: GenContext): Promise<Asset[]> {
    const p = await providers.require(t.modelRef.providerId);
    const model = t.modelRef.modelId;
    const meta = { model, provider: p.name, source: 'online' };
    if (t.category === 'image') {
      const ip = t.params as unknown as ImageParams;
      const req: ImageRequest = {
        model, prompt: ip.prompt, negativePrompt: ip.negativePrompt, mode: ip.mode, inputImage: await inputImage(ip.inputAssetId),
        maskImage: await inputImage(ip.maskAssetId), width: ip.width, height: ip.height, aspectRatio: ip.aspectRatio, quality: ip.quality,
        seed: ip.seed, count: ip.count, signal,
      };
      t.message = `Generating with ${p.name}…`;
      t.progress = 0.1;
      await save(t);
      const r = await imageAdapter(p.kind).generateImage(p, req);
      const out: Asset[] = [];
      for (const [i, img] of r.images.entries())
        out.push(
          await assets.fromBase64(img.base64, {
            name: `${ip.prompt.slice(0, 40) || 'image'}${r.images.length > 1 ? ` ${i + 1}` : ''}.${img.mime.includes('jpeg') ? 'jpg' : img.mime.split('/')[1] ?? 'png'}`,
            mime: img.mime, chatId: ctx.chatId, messageId: ctx.messageId, taskId: t.id, parentAssetId: ip.mode === 'edit' ? ip.inputAssetId : null,
            metadata: { ...meta, prompt: ip.prompt, negativePrompt: ip.negativePrompt, seed: r.seed ?? ip.seed, revisedPrompt: r.revisedPrompt, width: ip.width, height: ip.height, quality: ip.quality, mode: ip.mode },
          }),
        );
      return out;
    }
    // Long-running jobs: submit, persist the remote id (resumable), then poll.
    if (!t.remoteJobId) {
      let jobId: string;
      if (t.category === 'threeD') {
        const tp = t.params as unknown as ThreeDParams;
        let sourceJobId: string | undefined;
        if (tp.sourceAssetId) {
          const src = await assets.get(tp.sourceAssetId);
          sourceJobId = (src?.metadata.remoteJobId as string | undefined) ?? undefined;
          if (!sourceJobId) throw new AppError('unsupportedFeature', 'Refine/retexture needs a model generated by this provider.');
        }
        const req: ThreeDRequest = { model, mode: tp.mode, prompt: tp.prompt, inputImage: await inputImage(tp.inputAssetId), sourceJobId, geometryQuality: tp.geometryQuality, targetPolycount: tp.targetPolycount, textureResolution: tp.textureResolution, pbr: tp.pbr, texture: tp.texture, signal };
        jobId = (await threeDAdapter(p.kind).submit3D(p, req)).jobId;
      } else {
        const vp = t.params as unknown as VideoParams;
        const req: VideoRequest = { model, mode: vp.mode, prompt: vp.prompt, negativePrompt: vp.negativePrompt, inputImage: await inputImage(vp.inputAssetId), durationSeconds: vp.durationSeconds, resolution: vp.resolution, aspectRatio: vp.aspectRatio, fps: vp.fps, signal };
        jobId = (await videoAdapter(p.kind).submitVideo(p, req)).jobId;
      }
      t.remoteJobId = jobId;
      t.message = 'Submitted — waiting for the provider…';
      await save(t);
    }
    return this.pollUntilDone(t, p, signal, ctx);
  },

  async pollUntilDone(t: GenerationTask, p: ProviderConfig, signal: AbortSignal, ctx: GenContext): Promise<Asset[]> {
    const a = adapter(p.kind);
    const poll = (id: string): Promise<JobStatus> => (t.category === 'threeD' ? threeDAdapter(p.kind).poll3D(p, id) : videoAdapter(p.kind).pollVideo(p, id));
    let delay = 4000;
    const started = Date.now();
    for (;;) {
      if (signal.aborted) throw new AppError('cancelled', 'Cancelled');
      if (Date.now() - started > 60 * 60_000) throw new AppError('timeout', 'The provider did not finish within an hour.');
      let st: JobStatus;
      try {
        st = await poll(t.remoteJobId!);
      } catch (e) {
        const err = toAppError(e);
        if (err.code === 'network' || err.code === 'rateLimited') {
          t.message = `Connection issue, retrying… (${err.message.slice(0, 60)})`;
          await save(t);
          await sleep(Math.min(delay * 2, 30_000), signal);
          continue;
        }
        throw err;
      }
      t.progress = Math.max(t.progress, Math.min(0.95, st.progress || 0));
      t.message = st.message ?? (st.state === 'queued' ? 'Queued at provider' : `Generating… ${Math.round(t.progress * 100)}%`);
      await save(t);
      if (st.state === 'failed') throw new AppError('providerError', st.error ?? 'The provider reported a failure.');
      if (st.state === 'succeeded') {
        const out: Asset[] = [];
        t.message = 'Downloading result…';
        await save(t);
        for (const o of st.outputs ?? []) {
          out.push(
            await assets.fromUrl(o.url, {
              name: `${(t.params.prompt as string)?.slice(0, 40) || o.name.replace(/\.[^.]+$/, '')}.${o.name.split('.').pop()}`, mime: o.mime,
              chatId: ctx.chatId ?? t.chatId, messageId: ctx.messageId, taskId: t.id,
              parentAssetId: (t.params.sourceAssetId as string | undefined) ?? null,
              metadata: { ...t.params, model: t.modelRef.modelId, provider: p.name, source: 'online', remoteJobId: t.remoteJobId, providerKind: p.kind },
            }, o.authenticated ? a.downloadAuth?.(p) : undefined),
          );
        }
        if (!out.length) throw new AppError('providerError', 'The provider finished but returned no files.');
        return out;
      }
      await sleep(delay, signal);
      delay = Math.min(delay * 1.3, 15_000);
    }
  },

  async resumePolling(t: GenerationTask) {
    const ctl = new AbortController();
    controllers.set(t.id, ctl);
    resourceManager.beginTask(t.id, `${label[t.category]} generation`, t.category);
    try {
      const p = await providers.require(t.modelRef.providerId);
      t.message = 'Resumed after restart';
      await save(t);
      const created = await this.pollUntilDone(t, p, ctl.signal, { chatId: t.chatId });
      t.resultAssetIds = created.map((a) => a.id);
      t.status = 'succeeded';
      t.progress = 1;
      t.message = 'Saved to Assets';
    } catch (e) {
      const err = toAppError(e);
      t.status = err.code === 'cancelled' ? 'cancelled' : 'failed';
      t.error = err.message;
      t.message = err.message;
    } finally {
      resourceManager.endTask(t.id);
      controllers.delete(t.id);
      await save(t);
    }
  },
};
