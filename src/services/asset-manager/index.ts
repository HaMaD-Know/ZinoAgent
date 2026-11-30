import { Capacitor } from '@capacitor/core';
import { db, j, pj } from '@/database/db';
import { Files, Http, isNative, type HttpAuth } from '@/native';
import type { Asset, AssetKind } from '@/types';
import { uid, now } from '@/lib/id';
import { events } from '@/lib/events';
import { AppError, httpError } from '@/lib/errors';
import { extname } from '../file-manager/paths';
import { transport } from '@/providers/transport';

interface Row {
  id: string; kind: string; name: string; path: string; mime: string; size_bytes: number; chat_id: string | null;
  message_id: string | null; task_id: string | null; parent_asset_id: string | null; version: number; metadata_json: string; created_at: number;
}
const toAsset = (r: Row): Asset => ({
  id: r.id, kind: r.kind as AssetKind, name: r.name, path: r.path, mime: r.mime, sizeBytes: r.size_bytes, chatId: r.chat_id,
  messageId: r.message_id, taskId: r.task_id, parentAssetId: r.parent_asset_id, version: r.version, metadata: pj(r.metadata_json, {}), createdAt: r.created_at,
});

const EXT_MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', heic: 'image/heic',
  glb: 'model/gltf-binary', gltf: 'model/gltf+json', obj: 'model/obj', stl: 'model/stl', usdz: 'model/vnd.usdz+zip',
  mp4: 'video/mp4', mov: 'video/quicktime', m4v: 'video/mp4', webm: 'video/webm', pdf: 'application/pdf', txt: 'text/plain',
};
export const mimeOf = (name: string) => EXT_MIME[extname(name)] ?? 'application/octet-stream';
export function kindOf(name: string, mime?: string): AssetKind {
  const m = mime ?? mimeOf(name);
  if (m.startsWith('image/')) return 'image';
  if (m.startsWith('video/')) return 'video';
  if (m.startsWith('model/')) return 'model3d';
  return 'file';
}
const extFromMime = (m: string) => Object.entries(EXT_MIME).find(([, v]) => v === m)?.[0] ?? 'bin';

export interface NewAsset {
  kind?: AssetKind;
  name: string;
  mime?: string;
  chatId?: string | null;
  messageId?: string | null;
  taskId?: string | null;
  parentAssetId?: string | null;
  metadata?: Record<string, unknown>;
}

const urlCache = new Map<string, string>();

/** Unified local asset library. Generated outputs stay on-device; nothing is uploaded without permission. */
export const assets = {
  async insert(id: string, path: string, size: number, a: NewAsset & { mime: string; kind: AssetKind }): Promise<Asset> {
    let version = 1;
    if (a.parentAssetId) {
      const p = await this.get(a.parentAssetId);
      version = (p?.version ?? 0) + 1;
    }
    const asset: Asset = {
      id, kind: a.kind, name: a.name, path, mime: a.mime, sizeBytes: size, chatId: a.chatId ?? null, messageId: a.messageId ?? null,
      taskId: a.taskId ?? null, parentAssetId: a.parentAssetId ?? null, version, metadata: a.metadata ?? {}, createdAt: now(),
    };
    await db().run(
      `INSERT INTO assets(id,kind,name,path,mime,size_bytes,chat_id,message_id,task_id,parent_asset_id,version,metadata_json,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [asset.id, asset.kind, asset.name, asset.path, asset.mime, asset.sizeBytes, asset.chatId, asset.messageId, asset.taskId, asset.parentAssetId, asset.version, j(asset.metadata), asset.createdAt],
    );
    events.emit('asset:created', { assetId: asset.id, chatId: asset.chatId });
    return asset;
  },

  async fromBase64(base64: string, a: NewAsset): Promise<Asset> {
    const mime = a.mime ?? mimeOf(a.name);
    const kind = a.kind ?? kindOf(a.name, mime);
    const id = uid('asset');
    const ext = extname(a.name) || extFromMime(mime);
    const path = `assets/${kind}/${id}.${ext}`;
    const { size } = await Files.appWriteBase64({ path, base64 });
    return this.insert(id, path, size, { ...a, mime, kind });
  },

  /** Downloads a provider output straight to disk (no base64 round-trip natively). */
  async fromUrl(url: string, a: NewAsset, auth?: HttpAuth): Promise<Asset> {
    const mime = a.mime ?? mimeOf(a.name);
    const kind = a.kind ?? kindOf(a.name, mime);
    const id = uid('asset');
    const ext = extname(a.name) || extFromMime(mime);
    const path = `assets/${kind}/${id}.${ext}`;
    if (isNative()) {
      const r = await Http.request({ url, auth, responseType: 'file', saveToPath: path, timeoutMs: 600_000 });
      if (r.status < 200 || r.status >= 300) throw httpError(r.status, '', 'Download');
      const st = await Files.appStat({ path });
      return this.insert(id, path, st.size, { ...a, mime, kind });
    }
    const r = await transport().request({ url, auth, responseType: 'base64', timeoutMs: 600_000 });
    if (r.status < 200 || r.status >= 300) throw httpError(r.status, r.body, 'Download');
    const { size } = await Files.appWriteBase64({ path, base64: r.body });
    return this.insert(id, path, size, { ...a, mime, kind });
  },

  async fromAppFile(srcPath: string, a: NewAsset, move = false): Promise<Asset> {
    const mime = a.mime ?? mimeOf(a.name);
    const kind = a.kind ?? kindOf(a.name, mime);
    const id = uid('asset');
    const path = `assets/${kind}/${id}.${extname(srcPath) || extFromMime(mime)}`;
    await Files.appCopy({ from: srcPath, to: path });
    if (move) await Files.appDelete({ path: srcPath }).catch(() => undefined);
    const st = await Files.appStat({ path });
    return this.insert(id, path, st.size, { ...a, mime, kind });
  },

  async importFromFolder(folderId: string, srcPath: string, a: Omit<NewAsset, 'name'> & { name?: string }): Promise<Asset> {
    const name = a.name ?? srcPath.split('/').pop() ?? 'file';
    const mime = mimeOf(name);
    const kind = a.kind ?? kindOf(name, mime);
    const id = uid('asset');
    const path = `assets/${kind}/${id}.${extname(name) || 'bin'}`;
    const { size } = await Files.importFromFolder({ folderId, path: srcPath, destPath: path });
    return this.insert(id, path, size, { ...a, name, mime, kind });
  },

  async list(f: { kind?: AssetKind; chatId?: string; search?: string; sort?: 'new' | 'old' | 'name' | 'size' } = {}): Promise<Asset[]> {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (f.kind) (where.push('kind = ?'), params.push(f.kind));
    if (f.chatId) (where.push('chat_id = ?'), params.push(f.chatId));
    if (f.search?.trim()) (where.push('(name LIKE ? OR metadata_json LIKE ?)'), params.push(`%${f.search.trim()}%`, `%${f.search.trim()}%`));
    const order = { new: 'created_at DESC', old: 'created_at ASC', name: 'name COLLATE NOCASE', size: 'size_bytes DESC' }[f.sort ?? 'new'];
    return (await db().query<Row>(`SELECT * FROM assets ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ${order}`, params)).map(toAsset);
  },
  async get(id: string): Promise<Asset | null> {
    const r = await db().query<Row>('SELECT * FROM assets WHERE id = ?', [id]);
    return r[0] ? toAsset(r[0]) : null;
  },
  async many(ids: string[]): Promise<Asset[]> {
    if (!ids.length) return [];
    return (await db().query<Row>(`SELECT * FROM assets WHERE id IN (${ids.map(() => '?').join(',')})`, ids)).map(toAsset);
  },
  /** All versions sharing the same root as `id` (originals are never modified). */
  async versions(id: string): Promise<Asset[]> {
    let root = await this.get(id);
    while (root?.parentAssetId) root = await this.get(root.parentAssetId);
    if (!root) return [];
    const out: Asset[] = [root];
    const queue = [root.id];
    while (queue.length) {
      const pid = queue.shift()!;
      const kids = (await db().query<Row>('SELECT * FROM assets WHERE parent_asset_id = ? ORDER BY created_at', [pid])).map(toAsset);
      out.push(...kids);
      queue.push(...kids.map((k) => k.id));
    }
    return out;
  },
  async rename(id: string, name: string) {
    if (!name.trim()) throw new AppError('invalidArgument', 'Name cannot be empty.');
    await db().run('UPDATE assets SET name = ? WHERE id = ?', [name.trim(), id]);
    events.emit('asset:changed', { assetId: id });
  },
  async setMetadata(id: string, patch: Record<string, unknown>) {
    const a = await this.get(id);
    if (!a) return;
    await db().run('UPDATE assets SET metadata_json = ? WHERE id = ?', [j({ ...a.metadata, ...patch }), id]);
    events.emit('asset:changed', { assetId: id });
  },
  async attachToMessage(id: string, chatId: string, messageId: string) {
    await db().run('UPDATE assets SET chat_id = COALESCE(chat_id, ?), message_id = COALESCE(message_id, ?) WHERE id = ?', [chatId, messageId, id]);
  },
  async delete(id: string) {
    const a = await this.get(id);
    if (!a) return;
    await Files.appDelete({ path: a.path }).catch(() => undefined);
    // Children keep existing; they now point at a missing parent which the UI shows as "original deleted".
    await db().run('DELETE FROM assets WHERE id = ?', [id]);
    urlCache.delete(id);
    events.emit('asset:deleted', { assetId: id });
  },
  /** URL displayable in the web view. */
  async url(a: Asset): Promise<string> {
    const c = urlCache.get(a.id);
    if (c) return c;
    const { url } = await Files.appFileUrl({ path: a.path });
    const display = isNative() ? Capacitor.convertFileSrc(url) : url;
    urlCache.set(a.id, display);
    return display;
  },
  async base64(a: Asset): Promise<string> {
    return (await Files.appReadBase64({ path: a.path })).base64;
  },
  async share(a: Asset) {
    await Files.exportFile({ path: a.path });
  },
  async exportToFolder(a: Asset, folderId: string, dir = 'ZinoAgent Exports') {
    const safe = a.name.replace(/[\\/:*?"<>|]/g, '_');
    const ext = extname(a.path);
    const file = extname(safe) ? safe : `${safe}.${ext}`;
    return Files.exportToFolder({ path: a.path, folderId, destPath: `${dir}/${file}` });
  },
};
