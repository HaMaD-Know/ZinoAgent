import { db, j, pj } from '@/database/db';
import { Diffusion, Files, GenModels, Llama, type GgufInfo, type DiffusionModelInfo, type GenPackageInfo } from '@/native';
import { CATEGORY_LABEL, type Category, type Compatibility } from '@/types';
import { uid, now } from '@/lib/id';
import { events } from '@/lib/events';
import { AppError, toAppError } from '@/lib/errors';
import { ggufCompatibility, quantLabel, sizeCompatibility } from './compatibility';
import { resourceManager, useResources } from '../resources';
import { settingsNow } from '@/state/app';
import { modelSets, type AddedFile } from './sets';
import { family, ROLE_LABEL } from './roles';

export type LocalFormat = 'gguf' | 'coreml-sd' | 'zino-package' | 'gguf-gen';

export interface LocalModel {
  id: string;
  category: Category;
  name: string;
  path: string;
  format: LocalFormat;
  sizeBytes: number;
  sha256: string | null;
  info: Record<string, unknown>;
  compatibility: Compatibility;
  config: { contextLength?: number; gpu?: boolean };
  license: string | null;
  sourceUrl: string | null;
  benchmark: Record<string, number> | null;
  createdAt: number;
}

interface Row {
  id: string; category: string; name: string; path: string; format: string; size_bytes: number; sha256: string | null;
  info_json: string; compatibility_json: string; config_json: string; license: string | null; source_url: string | null;
  benchmark_json: string | null; created_at: number;
}
const toModel = (r: Row): LocalModel => ({
  id: r.id,
  category: r.category as Category,
  name: r.name,
  path: r.path,
  format: r.format as LocalFormat,
  sizeBytes: r.size_bytes,
  sha256: r.sha256,
  info: pj(r.info_json, {}),
  compatibility: pj(r.compatibility_json, { status: 'experimental', reasons: [] }),
  config: pj(r.config_json, {}),
  license: r.license,
  sourceUrl: r.source_url,
  benchmark: pj(r.benchmark_json, null),
  createdAt: r.created_at,
});

const IMPORT_TYPES: Record<Category, string[]> = {
  chat: ['gguf'],
  image: ['public.folder', 'zip', 'gguf'],
  threeD: ['public.folder', 'zip', 'gguf'],
  video: ['public.folder', 'zip', 'gguf'],
};
/** Files that go through the GGUF generation engine (Image, 3D and Video tabs). */
export const isWeightsFile = (path: string) => /\.(gguf|safetensors)$/i.test(path);
export const physicalMemory = () => memory().physical;

function describeAdded(a: AddedFile, tab: Category): string {
  if (!a.modelId) return `${a.file.name} added as ${ROLE_LABEL[a.file.role]}`;
  const cat = family(a.file.kind).category;
  return `${a.file.name} recognised as ${a.file.info.label}${cat === tab ? '' : `, listed under ${CATEGORY_LABEL[cat]}`}`;
}

function memory() {
  const s = useResources.getState().snapshot;
  return { physical: s?.physicalMemory ?? 8 * 1024 ** 3, available: s?.availableMemory };
}

export const localModels = {
  async list(category?: Category): Promise<LocalModel[]> {
    const r = category
      ? await db().query<Row>('SELECT * FROM models WHERE category = ? ORDER BY created_at DESC', [category])
      : await db().query<Row>('SELECT * FROM models ORDER BY created_at DESC');
    return r.map(toModel);
  },
  async get(id: string): Promise<LocalModel | null> {
    const r = await db().query<Row>('SELECT * FROM models WHERE id = ?', [id]);
    return r[0] ? toModel(r[0]) : null;
  },

  /** Inspects a model file already in app storage and computes real compatibility. */
  async inspect(category: Category, path: string, ctx?: number): Promise<{ info: Record<string, unknown>; compatibility: Compatibility; format: LocalFormat; name?: string; size: number }> {
    const { physical, available } = memory();
    if (category === 'chat') {
      const g: GgufInfo = await Llama.inspect({ path });
      const context = Math.min(ctx ?? settingsNow().llama.defaultContext, g.contextLength ?? 1_000_000);
      return {
        format: 'gguf',
        info: { ...g, quant: quantLabel(g) },
        compatibility: ggufCompatibility(g, context, physical, available),
        name: g.name,
        size: g.sizeBytes,
      };
    }
    if (category === 'image') {
      const d: DiffusionModelInfo = await Diffusion.inspect({ path });
      if (!d.valid) return { format: 'coreml-sd', info: { ...d }, size: d.sizeBytes, compatibility: { status: 'unsupported', reasons: [`Missing ${d.missing.join(', ')}. Import a compiled Core ML Stable Diffusion folder.`] } };
      const c = sizeCompatibility(d.sizeBytes, d.estimatedRamBytes, physical, available);
      if (d.isXL && c.status === 'compatible') c.status = 'limited';
      if (d.isXL) c.reasons.push('SDXL is slow and memory-hungry on iPad.');
      return { format: 'coreml-sd', info: { ...d }, compatibility: c, name: d.name, size: d.sizeBytes };
    }
    const g: GenPackageInfo = await GenModels.inspect({ path, kind: category === 'threeD' ? 'threeD' : 'video' });
    const status = !g.valid ? 'unsupported' : g.runnable ? 'experimental' : 'unsupported';
    return { format: 'zino-package', info: { ...g }, compatibility: { status, reasons: g.reasons }, name: g.name, size: g.sizeBytes };
  },

  /** Adds a model from app storage. Returns null when the file is only a part (text encoder, VAE…) of other models. */
  async register(category: Category, path: string, extra: { name?: string; license?: string | null; sourceUrl?: string | null; sha256?: string | null; contextLength?: number } = {}): Promise<LocalModel | null> {
    if (category !== 'chat' && isWeightsFile(path)) {
      const { modelId } = await modelSets.addFile(path, extra, memory().physical);
      return modelId ? this.get(modelId) : null;
    }
    const ins = await this.inspect(category, path, extra.contextLength);
    const m: LocalModel = {
      id: uid('model'),
      category,
      name: extra.name ?? ins.name ?? path.split('/').pop() ?? 'Model',
      path,
      format: ins.format,
      sizeBytes: ins.size,
      sha256: extra.sha256 ?? null,
      info: ins.info,
      compatibility: ins.compatibility,
      config: { contextLength: extra.contextLength ?? settingsNow().llama.defaultContext, gpu: settingsNow().llama.gpu },
      license: extra.license ?? null,
      sourceUrl: extra.sourceUrl ?? null,
      benchmark: null,
      createdAt: now(),
    };
    await db().run(
      `INSERT INTO models(id,category,name,path,format,size_bytes,sha256,info_json,compatibility_json,config_json,license,source_url,benchmark_json,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [m.id, m.category, m.name, m.path, m.format, m.sizeBytes, m.sha256, j(m.info), j(m.compatibility), j(m.config), m.license, m.sourceUrl, null, m.createdAt],
    );
    events.emit('models:changed', undefined);
    return m;
  },

  /** Imports user model files through the Files picker; they are copied into app-private storage. */
  async importFromFiles(category: Category): Promise<string | null> {
    const res = await Files.importFiles({ types: IMPORT_TYPES[category], destDir: `models/${category}`, multiple: true, asDirectory: category !== 'chat' });
    const done: string[] = [];
    for (const f of res.files) {
      try {
        const name = f.name.replace(/\.(gguf|safetensors|zip)$/i, '');
        if (category !== 'chat' && isWeightsFile(f.path)) done.push(describeAdded(await modelSets.addFile(f.path, { name }, memory().physical), category));
        else done.push(`${(await this.register(category, f.path, { name }))?.name} imported and inspected`);
      } catch (e) {
        await Files.appDelete({ path: f.path }).catch(() => undefined);
        const err = toAppError(e);
        throw new AppError(err.code, `${f.name}: ${err.message}${done.length ? ` (Added before it: ${done.join('. ')}.)` : ''}`);
      }
    }
    return done.length ? `${done.join('. ')}.` : null;
  },

  async setConfig(id: string, config: LocalModel['config']) {
    const m = await this.get(id);
    if (!m) return;
    const next = { ...m.config, ...config };
    let compat = m.compatibility;
    if (m.category === 'chat' && config.contextLength) compat = (await this.inspect('chat', m.path, config.contextLength)).compatibility;
    await db().run('UPDATE models SET config_json = ?, compatibility_json = ? WHERE id = ?', [j(next), j(compat), id]);
    events.emit('models:changed', undefined);
  },

  async rename(id: string, name: string) {
    await db().run('UPDATE models SET name = ? WHERE id = ?', [name, id]);
    events.emit('models:changed', undefined);
  },

  async delete(id: string) {
    const m = await this.get(id);
    if (!m) return;
    if (useResources.getState().loaded.some((l) => l.modelId === id)) await resourceManager.unload(m.category);
    if (m.format === 'gguf-gen') {
      const own = await modelSets.exclusiveFiles(id);
      await db().run('DELETE FROM models WHERE id = ?', [id]);
      for (const f of own) await modelSets.deleteFile(f.id, memory().physical);
    } else {
      await Files.appDelete({ path: m.path }).catch(() => undefined);
    }
    await db().run('DELETE FROM models WHERE id = ?', [id]);
    events.emit('models:changed', undefined);
  },

  isLoaded(id: string) {
    return useResources.getState().loaded.some((l) => l.modelId === id);
  },

  /** Loads a heavy local model, unloading others first when the one-heavy-model policy is on. */
  async load(id: string): Promise<void> {
    const m = await this.get(id);
    if (!m) throw new AppError('notFound', 'Model not found.');
    if (m.compatibility.status === 'unsupported') throw new AppError('unsupportedModel', m.compatibility.reasons.join(' ') || 'This model is not supported on this device.');
    if (m.format === 'gguf-gen') return this.makeRoom();
    if (this.isLoaded(id)) return;
    if (resourceManager.busy(m.category)) throw new AppError('invalidArgument', 'A generation is running with the current model. Cancel it first.');
    for (const c of resourceManager.conflicts(m.category, settingsNow().resources.oneHeavyModel)) await resourceManager.unload(c.category);
    if (m.category === 'chat') {
      await Llama.load({ path: m.path, contextLength: m.config.contextLength ?? 4096, gpu: m.config.gpu ?? true, modelId: m.id });
    } else if (m.category === 'image') {
      await Diffusion.load({ path: m.path });
    } else {
      throw new AppError('unsupportedModel', 'Local 3D/video packages are loaded per generation by their adapter.');
    }
    resourceManager.markLoaded({ category: m.category, modelId: m.id, name: m.name, estimatedRamBytes: m.compatibility.estimatedRamBytes ?? m.sizeBytes });
  },

  /** GGUF image/video/3D models load for each generation and need all the memory they can get. */
  async makeRoom() {
    await resourceManager.unloadAllExcept();
  },

  async unload(category: Category) {
    await resourceManager.unload(category);
  },

  async benchmark(id: string) {
    const m = await this.get(id);
    if (!m || m.category !== 'chat') throw new AppError('unsupportedFeature', 'Benchmarks are available for chat models.');
    await this.load(id);
    resourceManager.beginTask('bench', `Benchmark ${m.name}`, 'chat');
    try {
      const b = await Llama.benchmark({ promptTokens: 256, genTokens: 64 });
      const result = { ...b, measuredAt: Date.now() };
      await db().run('UPDATE models SET benchmark_json = ? WHERE id = ?', [j(result), id]);
      events.emit('models:changed', undefined);
      return result;
    } finally {
      resourceManager.endTask('bench');
    }
  },
};

resourceManager.registerUnloader('chat', () => Llama.unload());
resourceManager.registerUnloader('image', () => Diffusion.unload());
