import { create } from 'zustand';
import { db, j, pj } from '@/database/db';
import { Download, Files } from '@/native';
import type { Category } from '@/types';
import { uid, now } from '@/lib/id';
import { events } from '@/lib/events';
import { AppError, toAppError } from '@/lib/errors';
import { requestJson } from '@/providers/transport';
import { CATALOG, catalogBytes, hfResolveUrl, hfTreeUrl, type CatalogEntry } from '../local-models/catalog';
import { isWeightsFile, localModels } from '../local-models';
import { modelSets } from '../local-models/sets';
import { log } from '@/lib/log';

export type DownloadState = 'queued' | 'downloading' | 'paused' | 'verifying' | 'extracting' | 'completed' | 'failed' | 'cancelled';

export interface DownloadItem {
  id: string;
  category: Category;
  name: string;
  url: string;
  destPath: string;
  sha256: string | null;
  totalBytes: number | null;
  receivedBytes: number;
  bytesPerSecond: number;
  state: DownloadState;
  error: string | null;
  license: string | null;
  meta: { catalogId?: string; unzipTo?: string; contextLength?: number };
}

interface Row {
  id: string; category: string; name: string; url: string; dest_path: string; sha256: string | null; total_bytes: number | null;
  received_bytes: number; state: string; error: string | null; license: string | null; meta_json: string;
}
const toItem = (r: Row): DownloadItem => ({
  id: r.id,
  category: r.category as Category,
  name: r.name,
  url: r.url,
  destPath: r.dest_path,
  sha256: r.sha256,
  totalBytes: r.total_bytes,
  receivedBytes: r.received_bytes,
  bytesPerSecond: 0,
  state: r.state as DownloadState,
  error: r.error,
  license: r.license,
  meta: pj(r.meta_json, {}),
});

export const useDownloads = create<{ items: DownloadItem[] }>(() => ({ items: [] }));

async function persist(id: string, patch: Partial<DownloadItem>) {
  const sets: string[] = ['updated_at = ?'];
  const params: (string | number | null)[] = [now()];
  if (patch.state) (sets.push('state = ?'), params.push(patch.state));
  if (patch.error !== undefined) (sets.push('error = ?'), params.push(patch.error));
  if (patch.receivedBytes != null) (sets.push('received_bytes = ?'), params.push(patch.receivedBytes));
  if (patch.totalBytes != null) (sets.push('total_bytes = ?'), params.push(patch.totalBytes));
  params.push(id);
  await db().run(`UPDATE downloads SET ${sets.join(', ')} WHERE id = ?`, params);
}

function patchLocal(id: string, patch: Partial<DownloadItem>) {
  useDownloads.setState((s) => ({ items: s.items.map((i) => (i.id === id ? { ...i, ...patch } : i)) }));
  events.emit('download:update', { id });
}

let listening = false;
function listen() {
  if (listening) return;
  listening = true;
  void Download.addListener('progress', (d) => {
    patchLocal(d.id, { receivedBytes: d.received, totalBytes: d.total > 0 ? d.total : undefined, bytesPerSecond: d.bytesPerSecond, state: 'downloading' });
  }).catch(() => undefined);
  void Download.addListener('state', (d) => {
    void onState(d.id, d.state as DownloadState, d.error, d.path);
  }).catch(() => undefined);
}

async function onState(id: string, state: DownloadState, error?: string, path?: string) {
  const item = useDownloads.getState().items.find((i) => i.id === id);
  patchLocal(id, { state, error: error ?? null });
  const cur = item?.receivedBytes;
  await persist(id, { state, error: error ?? null, receivedBytes: cur });
  if (state === 'completed' && item) {
    try {
      await localModels.register(item.category, path ?? item.meta.unzipTo ?? item.destPath, {
        name: item.name,
        license: item.license,
        sourceUrl: item.url,
        sha256: item.sha256,
        contextLength: item.meta.contextLength,
      });
      log.info('downloads', `Installed ${item.name}`);
    } catch (e) {
      const err = toAppError(e);
      // An unusable multi-gigabyte file must not stay behind unseen.
      if (isWeightsFile(item.destPath)) await Files.appDelete({ path: item.destPath }).catch(() => undefined);
      patchLocal(id, { state: 'failed', error: `Downloaded, but it cannot be used: ${err.message}` });
      await persist(id, { state: 'failed', error: err.message });
    }
  }
}

export const downloads = {
  async load() {
    listen();
    const rows = await db().query<Row>('SELECT * FROM downloads ORDER BY created_at DESC');
    useDownloads.setState({ items: rows.map(toItem) });
  },

  async startCatalog(entry: CatalogEntry) {
    const files = [{ name: entry.name, hf: entry.hf, license: entry.license }, ...(entry.extra ?? [])];
    if (files.length === 1) return this.startCatalogFile(entry, files[0], 0);
    const have = new Set((await modelSets.files()).map((f) => f.sourceUrl));
    const active = new Set(useDownloads.getState().items.filter((d) => !['failed', 'cancelled', 'completed'].includes(d.state)).map((d) => d.url));
    const todo = files.map((f, i) => ({ f, i, url: hfResolveUrl(f) })).filter((x) => !have.has(x.url) && !active.has(x.url));
    if (!todo.length) throw new AppError('invalidArgument', 'All files of this model are already installed or downloading.');
    const free = (await Files.appInfo()).freeBytes;
    const need = catalogBytes(entry) * 1.05;
    if (todo.length === files.length && free > 0 && need > free) throw new AppError('insufficientStorage', `Needs ${(need / 1e9).toFixed(1)} GB free; ${(free / 1e9).toFixed(1)} GB available.`);
    let first: DownloadItem | undefined;
    for (const { f, i } of todo) {
      const d = await this.startCatalogFile(entry, f, i);
      first ??= d;
    }
    return first!;
  },

  async startCatalogFile(entry: CatalogEntry, file: { name: string; hf: CatalogEntry['hf']; license: string }, index: number) {
    // Expected size + SHA-256 come from the publisher's repository metadata (Git LFS oid).
    const tree = await requestJson<{ path: string; size: number; lfs?: { oid: string; size: number } }[]>({ url: hfTreeUrl(file) }, 'Hugging Face');
    const f = tree.find((x) => x.path === file.hf.file);
    if (!f) throw new AppError('notFound', `${file.hf.file} is no longer in ${file.hf.repo}.`);
    const size = f.lfs?.size ?? f.size;
    const sha = f.lfs?.oid ?? null;
    const ext = entry.unzip ? 'zip' : file.hf.file.split('.').pop()!;
    const dir = `models/${entry.category}`;
    const destPath = `${dir}/${entry.id}${index ? `-${index}` : ''}.${ext}`;
    return this.start({
      category: entry.category,
      name: file.name,
      url: hfResolveUrl(file),
      destPath,
      sha256: sha,
      totalBytes: size,
      license: file.license,
      meta: { catalogId: entry.id, unzipTo: entry.unzip ? `${dir}/${entry.id}` : undefined, contextLength: entry.recommendedContext },
    });
  },

  async startCustom(category: Category, url: string, name: string, sha256?: string) {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      throw new AppError('invalidArgument', 'Enter a valid https:// URL.');
    }
    if (u.protocol !== 'https:') throw new AppError('invalidArgument', 'Only https downloads are allowed.');
    const file = decodeURIComponent(u.pathname.split('/').pop() || 'model');
    const isZip = /\.zip$/i.test(file);
    if (category === 'chat' && !/\.gguf$/i.test(file)) throw new AppError('unsupportedFormat', 'Chat models must be .gguf files.');
    if (category !== 'chat' && !isZip && !isWeightsFile(file)) throw new AppError('unsupportedFormat', 'Image, 3D and video models must be a .gguf or .safetensors file, or a .zip of a Core ML folder.');
    const ext = isZip ? 'zip' : /\.safetensors$/i.test(file) ? 'safetensors' : 'gguf';
    const id = uid('dl');
    const dir = `models/${category}`;
    return this.start({
      category,
      name: name || file,
      url,
      destPath: `${dir}/${id}.${ext}`,
      sha256: sha256?.trim().toLowerCase() || null,
      totalBytes: null,
      license: null,
      meta: { unzipTo: isZip ? `${dir}/${id}` : undefined },
      id,
    });
  },

  async start(d: { category: Category; name: string; url: string; destPath: string; sha256: string | null; totalBytes: number | null; license: string | null; meta: DownloadItem['meta']; id?: string }) {
    listen();
    const info = await Files.appInfo();
    const need = (d.totalBytes ?? 0) * (d.meta.unzipTo ? 2.1 : 1.05);
    if (need > 0 && info.freeBytes > 0 && need > info.freeBytes)
      throw new AppError('insufficientStorage', `Needs ${(need / 1e9).toFixed(1)} GB free; ${(info.freeBytes / 1e9).toFixed(1)} GB available.`);
    const item: DownloadItem = {
      id: d.id ?? uid('dl'),
      category: d.category,
      name: d.name,
      url: d.url,
      destPath: d.destPath,
      sha256: d.sha256,
      totalBytes: d.totalBytes,
      receivedBytes: 0,
      bytesPerSecond: 0,
      state: 'queued',
      error: null,
      license: d.license,
      meta: d.meta,
    };
    await db().run(
      `INSERT INTO downloads(id,category,name,url,dest_path,sha256,total_bytes,received_bytes,state,error,license,meta_json,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [item.id, item.category, item.name, item.url, item.destPath, item.sha256, item.totalBytes, 0, 'queued', null, item.license, j(item.meta), now(), now()],
    );
    useDownloads.setState((s) => ({ items: [item, ...s.items] }));
    await Download.start({
      id: item.id,
      url: item.url,
      destPath: item.destPath,
      sha256: item.sha256 ?? undefined,
      expectedBytes: item.totalBytes ?? undefined,
      unzipTo: item.meta.unzipTo,
    });
    return item;
  },

  pause: (id: string) => Download.pause({ id }),
  async resume(id: string) {
    const item = useDownloads.getState().items.find((i) => i.id === id);
    if (!item) return;
    if (item.state === 'failed' || item.state === 'cancelled') return this.retry(id);
    await Download.resume({ id });
  },
  async retry(id: string) {
    const item = useDownloads.getState().items.find((i) => i.id === id);
    if (!item) return;
    patchLocal(id, { state: 'queued', error: null, receivedBytes: 0 });
    await persist(id, { state: 'queued', error: null, receivedBytes: 0 });
    await Download.start({ id, url: item.url, destPath: item.destPath, sha256: item.sha256 ?? undefined, expectedBytes: item.totalBytes ?? undefined, unzipTo: item.meta.unzipTo });
  },
  async cancel(id: string) {
    await Download.cancel({ id }).catch(() => undefined);
    patchLocal(id, { state: 'cancelled' });
    await persist(id, { state: 'cancelled' });
  },
  async remove(id: string) {
    const item = useDownloads.getState().items.find((i) => i.id === id);
    if (item && ['downloading', 'queued', 'paused'].includes(item.state)) await this.cancel(id);
    await db().run('DELETE FROM downloads WHERE id = ?', [id]);
    useDownloads.setState((s) => ({ items: s.items.filter((i) => i.id !== id) }));
  },
  catalog: CATALOG,
};
