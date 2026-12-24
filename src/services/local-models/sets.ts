import { db, j, pj } from '@/database/db';
import { Files, GgufGen } from '@/native';
import type { Compatibility } from '@/types';
import { uid, now } from '@/lib/id';
import { events } from '@/lib/events';
import { AppError } from '@/lib/errors';
import { classify, family, FAMILIES, ggmlTypeName, MAIN_ROLES, ROLE_LABEL, type FileRole, type PartNeed } from './roles';
import { usableAppMemory } from './compatibility';

/**
 * Model sets. Image, video and 3D models often come as several files (main model, text encoder,
 * VAE). Every file is stored once and can be used by more than one set.
 */
export interface ModelFile {
  id: string;
  path: string;
  name: string;
  sizeBytes: number;
  sha256: string | null;
  role: FileRole;
  kind: string;
  info: { label: string; contains: FileRole[]; quant?: string };
  license: string | null;
  sourceUrl: string | null;
}
interface FileRow {
  id: string; path: string; name: string; size_bytes: number; sha256: string | null; role: string; kind: string; info_json: string; license: string | null; source_url: string | null;
}
const toFile = (r: FileRow): ModelFile => ({
  id: r.id, path: r.path, name: r.name, sizeBytes: r.size_bytes, sha256: r.sha256, role: r.role as FileRole, kind: r.kind,
  info: pj(r.info_json, { label: '', contains: [] }), license: r.license, sourceUrl: r.source_url,
});

/** What a set stores in `models.info_json`. */
export interface SetInfo {
  engine: 'gguf-gen';
  family: string;
  familyLabel: string;
  quant?: string;
  parts: { role: FileRole; label: string; hint: string; optional: boolean; fileId: string | null; fileName: string | null }[];
  missing: string[];
}
export interface MeasuredRun {
  seconds: number;
  peakMemoryBytes: number;
  gpu: number;
  measuredAt: number;
}

export interface AddedFile {
  file: ModelFile;
  /** Set when the file is a main model and became a new entry in the model list. */
  modelId?: string;
}
export interface FileMeta {
  name?: string;
  license?: string | null;
  sourceUrl?: string | null;
  sha256?: string | null;
}

const needs = (main: ModelFile): PartNeed[] => family(main.kind).parts.filter((p) => !main.info.contains.includes(p.role));
const fits = (n: PartNeed, f: ModelFile) => f.role === n.role && f.kind === n.kind;

/** Rough peak memory: one stage is in memory at a time, so the largest file counts, not the sum. */
export function estimateSetRam(main: ModelFile, parts: ModelFile[]): number {
  return Math.max(main.sizeBytes, ...parts.map((p) => p.sizeBytes)) + family(main.kind).workBytes;
}

export function setCompatibility(main: ModelFile, parts: ModelFile[], missing: string[], measured: MeasuredRun | null, physical: number): Compatibility {
  const ram = measured?.peakMemoryBytes || estimateSetRam(main, parts);
  const usable = usableAppMemory(physical);
  const gb = (n: number) => `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (missing.length) return { status: 'unsupported', reasons: [`Incomplete. Still needed: ${missing.join(', ')}.`], estimatedRamBytes: ram };
  if (measured)
    return {
      status: ram > usable * 0.8 ? 'limited' : 'compatible',
      reasons: [`Has run on this device: ${Math.round(measured.seconds)} s, ${gb(ram)} peak memory${measured.gpu ? '' : ', on the CPU'}.`],
      estimatedRamBytes: ram,
    };
  if (ram > usable * 1.4) return { status: 'unsupported', reasons: [`Needs about ${gb(ram)} of memory; an app can use about ${gb(usable)} here. Try a smaller quantisation.`], estimatedRamBytes: ram };
  const reasons = ['Experimental: it has not run on this device yet. The memory figure is an estimate.'];
  if (ram > usable * 0.8) reasons.push('It may run out of memory, and iPadOS would then close the app. Your chats and files are saved.');
  return { status: 'experimental', reasons, estimatedRamBytes: ram };
}

async function fileById(id: string): Promise<ModelFile | null> {
  const r = await db().query<FileRow>('SELECT * FROM model_files WHERE id = ?', [id]);
  return r[0] ? toFile(r[0]) : null;
}

export const modelSets = {
  async files(): Promise<ModelFile[]> {
    return (await db().query<FileRow>('SELECT * FROM model_files ORDER BY created_at DESC')).map(toFile);
  },
  async components(modelId: string): Promise<ModelFile[]> {
    return (await db().query<FileRow>('SELECT f.* FROM model_components c JOIN model_files f ON f.id = c.file_id WHERE c.model_id = ?', [modelId])).map(toFile);
  },

  /** Recognises a file already in app storage. A main model becomes a set; other files become parts and fill gaps. */
  async addFile(path: string, meta: FileMeta, physical: number): Promise<AddedFile> {
    const raw = await GgufGen.inspectFile({ path });
    const p = classify(raw);
    if (!p.role) throw new AppError('unsupportedModel', p.reason ?? 'This model type is not supported.');
    const file: ModelFile = {
      id: uid('mfile'), path, name: meta.name || path.split('/').pop() || p.label, sizeBytes: raw.sizeBytes, sha256: meta.sha256 ?? null, role: p.role, kind: p.kind,
      info: { label: p.label, contains: p.contains, quant: ggmlTypeName(raw.mainType) }, license: meta.license ?? null, sourceUrl: meta.sourceUrl ?? null,
    };
    await db().run(
      'INSERT INTO model_files(id,path,name,size_bytes,sha256,role,kind,info_json,license,source_url,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      [file.id, file.path, file.name, file.sizeBytes, file.sha256, file.role, file.kind, j(file.info), file.license, file.sourceUrl, now()],
    );
    let modelId: string | undefined;
    if (MAIN_ROLES.includes(file.role)) {
      modelId = uid('model');
      await db().run(
        `INSERT INTO models(id,category,name,path,format,size_bytes,sha256,info_json,compatibility_json,config_json,license,source_url,benchmark_json,created_at)
         VALUES (?,?,?,?,'gguf-gen',?,?,'{}','{}',?,?,?,NULL,?)`,
        [modelId, family(file.kind).category, file.name, file.path, file.sizeBytes, file.sha256, j({ gpu: true }), file.license, file.sourceUrl, now()],
      );
      await db().run('INSERT INTO model_components(model_id,role,file_id) VALUES (?,?,?)', [modelId, file.role, file.id]);
    }
    await this.fillGaps(physical);
    events.emit('models:changed', undefined);
    return { file, modelId };
  },

  /** Gives every set the parts it still needs, when a matching file is installed. */
  async fillGaps(physical: number) {
    const all = await this.files();
    for (const { id } of await db().query<{ id: string }>("SELECT id FROM models WHERE format = 'gguf-gen'")) {
      const have = await this.components(id);
      const main = have.find((f) => MAIN_ROLES.includes(f.role));
      for (const n of main ? needs(main) : []) {
        if (have.some((f) => f.role === n.role)) continue;
        const match = all.find((f) => fits(n, f));
        if (match) await db().run('INSERT INTO model_components(model_id,role,file_id) VALUES (?,?,?)', [id, n.role, match.id]);
      }
      await this.refresh(id, physical);
    }
  },

  /** Recomputes what the model list shows for a set. */
  async refresh(modelId: string, physical: number) {
    const have = await this.components(modelId);
    const main = have.find((f) => MAIN_ROLES.includes(f.role));
    if (!main) return;
    const parts: SetInfo['parts'] = needs(main).map((n) => {
      const f = have.find((x) => x.role === n.role);
      return { role: n.role, label: ROLE_LABEL[n.role], hint: n.hint, optional: !!n.optional, fileId: f?.id ?? null, fileName: f?.name ?? null };
    });
    const missing = parts.filter((p) => !p.fileId && !p.optional).map((p) => `${p.label}, ${p.hint}`);
    const row = (await db().query<{ benchmark_json: string | null }>('SELECT benchmark_json FROM models WHERE id = ?', [modelId]))[0];
    const others = have.filter((f) => f !== main);
    const info: SetInfo = { engine: 'gguf-gen', family: main.kind, familyLabel: FAMILIES[main.kind as keyof typeof FAMILIES].label, quant: main.info.quant, parts, missing };
    await db().run('UPDATE models SET info_json = ?, compatibility_json = ?, size_bytes = ? WHERE id = ?', [
      j(info), j(setCompatibility(main, others, missing, pj<MeasuredRun | null>(row?.benchmark_json, null), physical)), have.reduce((s, f) => s + f.sizeBytes, 0), modelId,
    ]);
  },

  /** Installed files that fit an open slot of a set. */
  async candidates(modelId: string, role: FileRole): Promise<ModelFile[]> {
    const main = (await this.components(modelId)).find((f) => MAIN_ROLES.includes(f.role));
    const need = main && needs(main).find((n) => n.role === role);
    return need ? (await this.files()).filter((f) => fits(need, f)) : [];
  },

  async attach(modelId: string, role: FileRole, fileId: string, physical: number) {
    if (!(await this.candidates(modelId, role)).some((f) => f.id === fileId)) throw new AppError('invalidArgument', 'That file does not fit this model.');
    await db().run('INSERT INTO model_components(model_id,role,file_id) VALUES (?,?,?) ON CONFLICT(model_id,role) DO UPDATE SET file_id = excluded.file_id', [modelId, role, fileId]);
    await db().run('UPDATE models SET benchmark_json = NULL WHERE id = ?', [modelId]);
    await this.refresh(modelId, physical);
    events.emit('models:changed', undefined);
  },

  /** Role → path for the engine. */
  async paths(modelId: string): Promise<Record<string, string>> {
    return Object.fromEntries((await this.components(modelId)).map((f) => [f.role, f.path]));
  },

  async recordRun(modelId: string, run: MeasuredRun, physical: number) {
    await db().run('UPDATE models SET benchmark_json = ? WHERE id = ?', [j(run), modelId]);
    await this.refresh(modelId, physical);
    events.emit('models:changed', undefined);
  },

  /** Files only this set uses; they are deleted together with it. */
  async exclusiveFiles(modelId: string): Promise<ModelFile[]> {
    const out: ModelFile[] = [];
    for (const f of await this.components(modelId)) {
      const n = await db().query<{ n: number }>('SELECT COUNT(*) AS n FROM model_components WHERE file_id = ? AND model_id <> ?', [f.id, modelId]);
      if (!n[0].n) out.push(f);
    }
    return out;
  },

  async deleteFile(id: string, physical: number) {
    const f = await fileById(id);
    if (!f) return;
    await Files.appDelete({ path: f.path }).catch(() => undefined);
    await db().run('DELETE FROM model_components WHERE file_id = ?', [id]);
    await db().run('DELETE FROM model_files WHERE id = ?', [id]);
    await this.fillGaps(physical);
    events.emit('models:changed', undefined);
  },

  /** Parts that no set uses. */
  async spareFiles(): Promise<ModelFile[]> {
    return (await db().query<FileRow>('SELECT * FROM model_files WHERE id NOT IN (SELECT file_id FROM model_components) ORDER BY created_at DESC')).map(toFile);
  },
};
