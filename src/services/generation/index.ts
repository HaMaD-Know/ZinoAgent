import { create } from 'zustand';
import { db, j, pj } from '@/database/db';
import { Diffusion, GenModels } from '@/native';
import type { Asset, Category, GenerationTask, ModelRef, TaskStatus } from '@/types';
import { uid, now } from '@/lib/id';
import { events } from '@/lib/events';
import { AppError, toAppError } from '@/lib/errors';
import { log } from '@/lib/log';
import { providers } from '../provider-manager';
import { imageAdapter, threeDAdapter, videoAdapter, adapter } from '@/providers/registry';
import type { ImageRequest, JobStatus, ProviderConfig, ProviderImage, ThreeDRequest, VideoRequest } from '@/providers/types';
import { assets } from '../asset-manager';
import { localModels } from '../local-models';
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
    if (t?.modelRef.source === 'offline' && t.category === 'image') await Diffusion.cancel().catch(() => undefined);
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
    if (t.category === 'image') {
      const p = t.params as unknown as ImageParams;
      await localModels.load(m.id);
      resourceManager.touch('image');
      const off = Diffusion.addListener('progress', (d) => {
        if (d.requestId !== t.id) return;
        t.progress = d.step / Math.max(1, d.total);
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
    }
    // 3D / video local packages: only runnable packages get here (inspect() marks others unsupported).
    const r = await GenModels.generate({ path: m.path, kind: t.category === 'threeD' ? 'threeD' : 'video', params: t.params, outputPath: `tmp/${t.id}` });
    const name = t.category === 'threeD' ? 'model.glb' : 'video.mp4';
    return [await assets.fromAppFile(r.path, { name, chatId: ctx.chatId, messageId: ctx.messageId, taskId: t.id, metadata: { ...t.params, model: m.name, source: 'offline' } }, true)];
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
