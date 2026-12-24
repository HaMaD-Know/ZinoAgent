import { afterEach, describe, expect, it, vi } from 'vitest';
import headers from './fixtures/model-headers.json';
import type { GenFileInfo } from '@/native';
import { classify, FAMILIES } from '@/services/local-models/roles';
import { modelSets, type SetInfo } from '@/services/local-models/sets';
import { localModels } from '@/services/local-models';
import { closestSize, local3DOptions, localImageOptions, localVideoOptions, videoFrames } from '@/services/local-models/options';
import { CATALOG, hfResolveUrl, hfTreeUrl } from '@/services/local-models/catalog';
import { modelOptions } from '@/services/ai-router/models';
import { generation, stageProgress } from '@/services/generation';
import { assets } from '@/services/asset-manager';
import { db } from '@/database/db';

// Capacitor plugins are proxies that cannot be spied on, so the two used here are replaced.
const { GgufGen, Files } = vi.hoisted(() => ({
  GgufGen: { inspectFile: vi.fn(), generate: vi.fn(), cancel: vi.fn(), addListener: vi.fn(async () => ({ remove: async () => undefined })) },
  Files: { appDelete: vi.fn(async () => undefined), appStat: vi.fn(async () => ({ exists: true, size: 10, isDir: false })), appCopy: vi.fn(async () => undefined) },
}));
vi.mock('@/native', async (original) => ({ ...(await original<typeof import('@/native')>()), GgufGen, Files }));

// Tensor names and shapes read from the real files named in the catalog (shortened).
const TRELLIS = ['shape_flow_512', 'dinov3', 'ss_flow', 'ss_dec', 'shape_dec', 'tex_flow_512', 'tex_dec'] as const;
const real = headers as unknown as Record<'sdxs' | 'wan13' | 'umt5' | 'wanVae' | 'triposr' | (typeof TRELLIS)[number], GenFileInfo>;
const file = (tensors: Record<string, number[]>, architecture = ''): GenFileInfo => ({ container: 'gguf', architecture, sizeBytes: 1, tensors });
const RAM = 8 * 1024 ** 3;

function fakeFiles(map: Record<string, GenFileInfo>) {
  GgufGen.inspectFile.mockImplementation(async ({ path }: { path: string }) => map[path]);
  return Files.appDelete;
}
afterEach(() => vi.clearAllMocks());

describe('recognising model files', () => {
  it('recognises the real catalog files', () => {
    expect(classify(real.sdxs)).toMatchObject({ role: 'checkpoint', kind: 'sdxs', contains: ['vae', 'clipL'] });
    expect(classify(real.wan13)).toMatchObject({ role: 'diffusion', kind: 'wanT2VSmall' });
    expect(classify(real.umt5)).toMatchObject({ role: 't5', kind: 'umt5' });
    expect(classify(real.wanVae)).toMatchObject({ role: 'vae', kind: 'wan21' });
    expect(classify(real.triposr)).toMatchObject({ role: 'mesh', kind: 'triposr' });
  });

  it('recognises the seven TRELLIS.2 files, whose networks look alike', () => {
    expect(TRELLIS.map((n) => classify(real[n]).role)).toEqual(['mesh', 'imageEncoder', 'structure', 'structureDecoder', 'shapeDecoder', 'texture', 'textureDecoder']);
    expect(classify(real.shape_flow_512).kind).toBe('trellis2');
    const big = { ...real.shape_flow_512, config: '{"args":{"resolution":64,"in_channels":32}}' };
    expect(classify(big)).toMatchObject({ role: null, reason: expect.stringContaining('512 version') });
    expect(classify({ ...real.shape_flow_512, config: undefined }).role).toBeNull();
  });

  it('tells Wan variants apart, also when a converter merged dimensions', () => {
    const wan = (patch: number[], dim: number, extra = {}) => classify(file({ 'patch_embedding.weight': patch, 'blocks.0.modulation': [1, 6, dim], 'blocks.0.cross_attn.k.weight': [dim, dim], ...extra }, 'wan')).kind;
    expect(wan([5120, 16, 1, 2, 2], 5120)).toBe('wanT2V');
    expect(wan([5120, 36, 1, 2, 2], 5120)).toBe('wan22I2V');
    expect(wan([184320, 1, 2, 2], 5120)).toBe('wan22I2V');
    expect(wan([5120, 36, 1, 2, 2], 5120, { 'img_emb.proj.0.weight': [1280] })).toBe('wanI2V');
    expect(wan([3072, 48, 1, 2, 2], 3072)).toBe('wan22TI2V');
  });

  it('recognises Stable Diffusion parts and explains what it cannot run', () => {
    const unet = { 'input_blocks.0.0.weight': [320, 4, 3, 3], 'middle_block.0.in_layers.2.weight': [1], 'input_blocks.1.1.transformer_blocks.0.attn2.to_k.weight': [320, 768] };
    expect(classify(file(unet))).toMatchObject({ role: 'diffusion', kind: 'sd1', contains: [] });
    expect(classify(file({ ...unet, 'label_emb.0.0.weight': [1280, 2816] })).kind).toBe('sdxl');
    expect(classify(file({ 'decoder.conv_in.weight': [512, 16, 3, 3] }))).toMatchObject({ role: 'vae', kind: 'flux' });
    expect(classify(file({ 'token_embd.weight': [151936, 2560], 'blk.0.attn_k.weight': [1] }, 'qwen3'))).toMatchObject({ role: 'llm', kind: 'llm-2560' });
    const trellis = classify(file({ 'sparse_structure_flow.blocks.0.weight': [1] }, 'trellis'));
    expect(trellis.role).toBeNull();
    expect(trellis.reason).toContain('TRELLIS');
    expect(classify(file({ a: [1] }, 'mystery')).reason).toContain('mystery');
  });
});

describe('model sets', () => {
  const paths = { 'models/video/wan.gguf': { ...real.wan13, sizeBytes: 0.98e9 }, 'models/video/umt5.gguf': { ...real.umt5, sizeBytes: 2.86e9 }, 'models/image/vae.safetensors': { ...real.wanVae, sizeBytes: 0.25e9 }, 'models/video/wan2.gguf': { ...real.wan13, sizeBytes: 0.9e9 } };

  it('shows what is missing, fills gaps in any order and shares files', async () => {
    const del = fakeFiles(paths);
    const vae = await modelSets.addFile('models/image/vae.safetensors', {}, RAM);
    expect(vae.modelId).toBeUndefined();
    expect((await modelSets.spareFiles()).map((f) => f.id)).toEqual([vae.file.id]);

    const { modelId } = await modelSets.addFile('models/video/wan.gguf', { name: 'Wan' }, RAM);
    let m = (await localModels.get(modelId!))!;
    expect(m).toMatchObject({ category: 'video', format: 'gguf-gen', name: 'Wan' });
    expect(m.compatibility.status).toBe('unsupported');
    expect(m.compatibility.reasons[0]).toContain('umt5-xxl');
    expect((await modelOptions('video')).find((o) => o.ref.modelId === modelId)?.status).toBe('unavailable');

    await modelSets.addFile('models/video/umt5.gguf', {}, RAM);
    m = (await localModels.get(modelId!))!;
    expect((m.info as unknown as SetInfo).missing).toEqual([]);
    expect(m.compatibility.status).toBe('experimental');
    // One stage at a time: the largest file counts, not the sum.
    expect(m.compatibility.estimatedRamBytes!).toBeLessThan(3.6e9);
    expect(m.sizeBytes).toBe(0.98e9 + 2.86e9 + 0.25e9);
    expect(await modelSets.paths(modelId!)).toEqual({ diffusion: 'models/video/wan.gguf', t5: 'models/video/umt5.gguf', vae: 'models/image/vae.safetensors' });
    expect((await modelOptions('video')).find((o) => o.ref.modelId === modelId)).toMatchObject({ status: 'ready', capabilities: ['textToVideo'] });

    const second = await modelSets.addFile('models/video/wan2.gguf', {}, RAM);
    expect((await modelSets.exclusiveFiles(modelId!)).map((f) => f.role)).toEqual(['diffusion']);
    await localModels.delete(modelId!);
    expect((del.mock.calls as unknown as [{ path: string }][]).map((c) => c[0].path)).toEqual(['models/video/wan.gguf']);
    expect(Object.keys(await modelSets.paths(second.modelId!)).sort()).toEqual(['diffusion', 't5', 'vae']);
    await localModels.delete(second.modelId!);
    expect(await modelSets.files()).toEqual([]);
  });

  it('refuses parts that do not fit and unknown files', async () => {
    fakeFiles({ ...paths, 'models/video/flux-vae.safetensors': file({ 'decoder.conv_in.weight': [512, 16, 3, 3] }), 'models/video/x.gguf': file({ a: [1] }, 'mystery') });
    const { modelId } = await modelSets.addFile('models/video/wan.gguf', {}, RAM);
    const wrong = await modelSets.addFile('models/video/flux-vae.safetensors', {}, RAM);
    await expect(modelSets.attach(modelId!, 'vae', wrong.file.id, RAM)).rejects.toThrow('does not fit');
    await expect(modelSets.addFile('models/video/x.gguf', {}, RAM)).rejects.toThrow('mystery');
  });

  it('builds a TRELLIS.2 set from its files in any order and runs it with its own settings', async () => {
    fakeFiles(Object.fromEntries(TRELLIS.map((n) => [`models/threeD/${n}.gguf`, { ...real[n], sizeBytes: 0.8e9 }])));
    let id = '';
    for (const n of [...TRELLIS].reverse()) id = (await modelSets.addFile(`models/threeD/${n}.gguf`, {}, RAM)).modelId ?? id;
    const m = (await localModels.get(id))!;
    expect(m.compatibility.status).toBe('experimental');
    expect(Object.keys(await modelSets.paths(id))).toHaveLength(7);
    expect(local3DOptions(m, null)).toMatchObject({ steps: { default: 12 }, textureResolutions: [1024, 2048], modes: ['image'] });

    const picture = await assets.insert('asset_chair', 'assets/chair.png', 1, { name: 'chair.png', mime: 'image/png', kind: 'image' });
    const run = GgufGen.generate.mockImplementation(async (o: { outputPath: string }) => ({ path: o.outputPath, seconds: 300, peakMemoryBytes: 2e9, vertices: 10, triangles: 20 }));
    const t = await generation.wait((await generation.start('threeD', { source: 'offline', providerId: 'local', modelId: id }, {
      prompt: '', mode: 'image', inputAssetId: picture.id, geometryQuality: 'high', textureResolution: 2048, pbr: true, texture: true, steps: 20,
    })).id);
    expect(t.error).toBeNull();
    expect(run.mock.calls.at(-1)![0]).toMatchObject({ kind: 'mesh', steps: 20, triangles: 120_000, textureSize: 2048, files: { mesh: 'models/threeD/shape_flow_512.gguf', structure: 'models/threeD/ss_flow.gguf' } });
    expect(stageProgress('trellis', 'shape', 600, 1200)).toEqual({ value: expect.closeTo(0.49), text: 'Adding shape detail…' });
  });

  it('says compatible only after a real run', async () => {
    fakeFiles({ 'models/threeD/t.gguf': { ...real.triposr, sizeBytes: 0.45e9 } });
    const { modelId } = await modelSets.addFile('models/threeD/t.gguf', {}, RAM);
    expect((await localModels.get(modelId!))!.compatibility.status).toBe('experimental');
    await modelSets.recordRun(modelId!, { seconds: 42, peakMemoryBytes: 1.2e9, gpu: 1, measuredAt: 1 }, RAM);
    const c = (await localModels.get(modelId!))!.compatibility;
    expect(c.status).toBe('compatible');
    expect(c.reasons[0]).toContain('42 s');
  });
});

describe('on-device generation', () => {
  async function setup() {
    fakeFiles({ 'models/threeD/t.gguf': { ...real.triposr, sizeBytes: 1 }, 'models/image/s.gguf': { ...real.sdxs, sizeBytes: 1 } });
    const run = GgufGen.generate.mockImplementation(async (o: { outputPath: string; width?: number; height?: number }) => ({ path: o.outputPath, seconds: 3, peakMemoryBytes: 1e9, width: o.width, height: o.height }));
    const mesh = (await modelSets.addFile('models/threeD/t.gguf', { name: 'TripoSR' }, RAM)).modelId!;
    return { run, mesh };
  }
  const params = { prompt: 'a red car', mode: 'text' as const, geometryQuality: 'high' as const, textureResolution: 2048 as const, pbr: false, texture: true };

  it('makes text → 3D in two steps, and says what is missing without an image model', async () => {
    const { run, mesh } = await setup();
    const ref = { source: 'offline' as const, providerId: 'local', modelId: mesh };
    const failed = await generation.wait((await generation.start('threeD', ref, params)).id);
    expect(failed.status).toBe('failed');
    expect(failed.error).toContain('install an on-device image model');
    expect(run).not.toHaveBeenCalled();

    await modelSets.addFile('models/image/s.gguf', { name: 'SDXS' }, RAM);
    const t = await generation.wait((await generation.start('threeD', ref, params)).id);
    expect(t.error).toBeNull();
    expect(run.mock.calls.map((c) => c[0].kind)).toEqual(['image', 'mesh']);
    expect(run.mock.calls[0][0]).toMatchObject({ width: 512, height: 512, steps: 1, files: { checkpoint: 'models/image/s.gguf' } });
    expect(run.mock.calls[1][0]).toMatchObject({ resolution: 256, removeBackground: true, files: { mesh: 'models/threeD/t.gguf' } });
    const kinds = await db().query<{ kind: string }>('SELECT kind FROM assets ORDER BY kind');
    expect(kinds.map((k) => k.kind)).toEqual(['image', 'model3d']);
  });

  it('suggests the CPU when the GPU run fails', async () => {
    const { run, mesh } = await setup();
    await modelSets.addFile('models/image/s.gguf', {}, RAM);
    run.mockRejectedValue(Object.assign(new Error('The device stopped the calculation.'), { code: 'unknown' }));
    const t = await generation.wait((await generation.start('threeD', { source: 'offline', providerId: 'local', modelId: mesh }, params)).id);
    expect(t.status).toBe('failed');
    expect(t.error).toContain('Use GPU');
  });

  it('offers only what a model supports', async () => {
    const { mesh } = await setup();
    const img = (await modelSets.addFile('models/image/s.gguf', {}, RAM)).modelId!;
    expect(localImageOptions(await localModels.get(img))).toMatchObject({ modes: ['text'], negativePrompt: false, steps: { default: 1 } });
    expect(localVideoOptions(await localModels.get(mesh)).resolutions).toEqual([]);
    expect(closestSize(FAMILIES.sd1.sizes, 1024, 1024)).toEqual({ w: 512, h: 512 });
    expect(closestSize(FAMILIES.sdxl.sizes, 576, 1024)).toEqual({ w: 832, h: 1216 });
    expect([videoFrames(1, 16), videoFrames(5, 16), videoFrames(1, 24)]).toEqual([17, 81, 25]);
    expect(stageProgress('video', 'loading', 5, 5).value).toBeNull();
    expect(stageProgress('video', 'tiling', 1, 2)).toEqual({ value: expect.closeTo(0.91), text: 'Decoding the frames…' });
    expect(stageProgress('mesh', 'shape', 8, 16).text).toContain('shape');
  });
});

it('catalog links point into sub-folders correctly', () => {
  const vae = CATALOG.find((c) => c.id === 'wan21-13b-q4')!.extra![1];
  expect(hfResolveUrl(vae)).toBe('https://huggingface.co/Comfy-Org/Wan-2.1/resolve/main/split_files/vae/wan_2.1_vae.safetensors');
  expect(hfTreeUrl(vae)).toBe('https://huggingface.co/api/models/Comfy-Org/Wan-2.1/tree/main/split_files/vae');
});
