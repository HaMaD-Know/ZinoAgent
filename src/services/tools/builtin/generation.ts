import type { Category, ModelRef } from '@/types';
import { isAutoRef } from '@/types';
import type { ToolDef } from '../types';
import { fail, num, obj, ok, str, bool } from '../types';
import { generation, type ImageParams, type ThreeDParams, type VideoParams } from '../../generation';
import { chooseAuto, findOption } from '../../ai-router/models';
import { settingsNow } from '@/state/app';
import { AppError } from '@/lib/errors';
import { imageAdapter, threeDAdapter, videoAdapter } from '@/providers/registry';
import { providers } from '../../provider-manager';
import { assets } from '../../asset-manager';
import { localModels } from '../../local-models';
import { closestSize, localVideoOptions, localImageOptions } from '../../local-models/options';

/** Studio model for a category; Auto resolves locally and never picks an unapproved online model. */
async function studioModel(c: Exclude<Category, 'chat'>, prompt: string): Promise<{ ref: ModelRef; online: boolean; paid: boolean; name: string }> {
  const ref = settingsNow().studioModels[c];
  if (!ref || isAutoRef(ref)) {
    const a = await chooseAuto(c, { prompt });
    if (!a.option)
      throw new AppError('unsupportedModel', `No ${c === 'threeD' ? '3D' : c} model is selected. ${a.needsPermission ? `Select ${a.needsPermission.providerName} in the ${c} studio to allow it.` : 'Install a model or add a provider first.'}`);
    return { ref: a.option.ref, online: a.option.source === 'online', paid: a.option.paid, name: a.option.modelName };
  }
  const o = await findOption(c, ref);
  if (!o) throw new AppError('unsupportedModel', 'The studio model is no longer available.');
  return { ref, online: o.source === 'online', paid: o.paid, name: `${o.providerName} · ${o.modelName}` };
}

const paidTier = (c: Exclude<Category, 'chat'>) => () => {
  const ref = settingsNow().studioModels[c];
  return ref?.source === 'online' ? 'confirm' : 'reversible';
};

async function finish(taskId: string, label: string) {
  const t = await generation.wait(taskId);
  if (t.status !== 'succeeded') return fail(`${label} ${t.status}: ${t.error ?? t.message}`);
  const list = await assets.many(t.resultAssetIds);
  return ok(`${label} done: ${list.map((a) => `${a.name} (asset ${a.id})`).join(', ')}. They are shown in the chat and saved in Assets.`, { taskId }, t.resultAssetIds);
}

export const generationTools: ToolDef[] = [
  {
    name: 'image_generate', title: 'Generate image', source: 'image', renderer: 'image', tier: paidTier('image'),
    description: 'Generate or edit an image with the model selected in Image Studio. For edits pass input_asset_id (an image asset).',
    parameters: obj({
      prompt: str('Detailed description'), negative_prompt: str('What to avoid (if supported)'),
      aspect_ratio: str('e.g. 1:1, 16:9, 9:16'), input_asset_id: str('Image asset to edit / use as reference'), count: num('Images (1-4)'),
    }, ['prompt']),
    describe: (a) => `Generate image: “${String(a.prompt).slice(0, 80)}”`,
    handler: async (a, c) => {
      const m = await studioModel('image', String(a.prompt));
      const ar = String(a.aspect_ratio ?? '1:1');
      const [w, h] = ar.split(':').map(Number);
      const base = 1024;
      const width = w && h ? Math.round((w >= h ? base : (base * w) / h) / 64) * 64 : base;
      const height = w && h ? Math.round((h >= w ? base : (base * h) / w) / 64) * 64 : base;
      let size = { w: width, h: height };
      if (m.online) {
        const p = await providers.require(m.ref.providerId);
        const opts = imageAdapter(p.kind).imageOptions(m.ref.modelId);
        if (opts.sizes?.length) size = opts.sizes.reduce((b, s) => (Math.abs(s.w / s.h - width / height) < Math.abs(b.w / b.h - width / height) ? s : b));
      }
      if (!m.online) size = closestSize(localImageOptions(await localModels.get(m.ref.modelId)).sizes ?? [], width, height);
      const params: ImageParams = {
        prompt: String(a.prompt), negativePrompt: a.negative_prompt as string | undefined, mode: a.input_asset_id ? 'edit' : 'text',
        inputAssetId: a.input_asset_id as string | undefined, width: size.w, height: size.h, aspectRatio: ar, quality: 'auto', count: Math.min(4, Math.max(1, Number(a.count ?? 1))),
      };
      c.progress?.(`Generating image with ${m.name}…`);
      const t = await generation.start('image', m.ref, params, { chatId: c.chatId, messageId: c.messageId });
      return finish(t.id, 'Image');
    },
  },
  {
    name: 'model3d_generate', title: 'Generate 3D model', source: 'threeD', renderer: 'model3d', tier: paidTier('threeD'),
    description: 'Generate a 3D model (GLB) from text or an image with the model selected in 3D Studio (online or on this iPad). The result appears inline in the chat and can be edited with scene tools.',
    parameters: obj({
      prompt: str('Description of the object'), input_asset_id: str('Image asset for image-to-3D'),
      quality: str('Geometry detail', { enum: ['low', 'medium', 'high', 'ultra'] }), pbr: bool('Physically based materials'),
    }, ['prompt']),
    describe: (a) => `Generate 3D model: “${String(a.prompt).slice(0, 80)}”`,
    handler: async (a, c) => {
      const m = await studioModel('threeD', String(a.prompt));
      if (m.online) {
        const p = await providers.require(m.ref.providerId);
        threeDAdapter(p.kind);
      }
      const params: ThreeDParams = {
        prompt: String(a.prompt), mode: a.input_asset_id ? 'image' : 'text', inputAssetId: a.input_asset_id as string | undefined,
        geometryQuality: (a.quality as ThreeDParams['geometryQuality']) ?? 'medium', textureResolution: 2048, pbr: a.pbr !== false, texture: true,
      };
      c.progress?.(`Generating 3D model with ${m.name} (this can take a few minutes)…`);
      const t = await generation.start('threeD', m.ref, params, { chatId: c.chatId, messageId: c.messageId });
      return finish(t.id, '3D model');
    },
  },
  {
    name: 'video_generate', title: 'Generate video', source: 'video', renderer: 'video', tier: paidTier('video'),
    description: 'Generate a short video from text or an image with the model selected in Video Studio.',
    parameters: obj({ prompt: str('What happens in the video'), input_asset_id: str('Image asset for image-to-video'), duration_seconds: num('Duration in seconds') }, ['prompt']),
    describe: (a) => `Generate video: “${String(a.prompt).slice(0, 80)}”`,
    handler: async (a, c) => {
      const m = await studioModel('video', String(a.prompt));
      let durations = [5];
      let resolution = '1280x720';
      let aspect = '16:9';
      if (m.online) {
        const p = await providers.require(m.ref.providerId);
        const o = videoAdapter(p.kind).videoOptions(m.ref.modelId);
        durations = o.durations;
        resolution = o.resolutions[0] ?? resolution;
        aspect = o.aspectRatios[0] ?? aspect;
      } else {
        const o = localVideoOptions(await localModels.get(m.ref.modelId));
        durations = o.durations.length ? o.durations : durations;
        resolution = o.resolutions[0] ?? resolution;
        aspect = '';
      }
      const want = Number(a.duration_seconds ?? durations[0]);
      const duration = durations.reduce((b, d) => (Math.abs(d - want) < Math.abs(b - want) ? d : b), durations[0]);
      const params: VideoParams = { prompt: String(a.prompt), mode: a.input_asset_id ? 'image' : 'text', inputAssetId: a.input_asset_id as string | undefined, durationSeconds: duration, resolution, aspectRatio: aspect };
      c.progress?.(`Generating ${duration}s video with ${m.name}…`);
      const t = await generation.start('video', m.ref, params, { chatId: c.chatId, messageId: c.messageId });
      return finish(t.id, 'Video');
    },
  },
  {
    name: 'assets_search', title: 'Search assets', source: 'assets', tier: 'read', renderer: 'json',
    description: 'Search the Assets library (generated images, 3D models, videos, imports).',
    parameters: obj({ query: str('Name or prompt text'), kind: str('Kind', { enum: ['image', 'model3d', 'video', 'file', 'export'] }) }),
    describe: (a) => `Search assets “${a.query ?? ''}”`,
    handler: async (a) => {
      const list = (await assets.list({ search: a.query as string | undefined, kind: a.kind as never })).slice(0, 40);
      return ok(list.length ? list.map((x) => `${x.id}: ${x.name} [${x.kind}, v${x.version}]${x.metadata.prompt ? ` prompt: ${String(x.metadata.prompt).slice(0, 80)}` : ''}`).join('\n') : 'No assets found.', list);
    },
  },
  {
    name: 'assets_show', title: 'Show asset', source: 'assets', tier: 'read', renderer: 'model3d',
    description: 'Show an existing asset inline in the chat (image, 3D model or video).',
    parameters: obj({ asset_id: str('Asset id') }, ['asset_id']),
    describe: (a) => `Show asset ${a.asset_id}`,
    handler: async (a) => {
      const x = await assets.get(String(a.asset_id));
      return x ? ok(`Showing ${x.name}.`, { asset: x }, [x.id]) : fail('Asset not found.');
    },
  },
];
