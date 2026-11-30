import { create } from 'zustand';
import { Files, type NativeEntry, type NativeFolder } from '@/native';
import { db, j, pj } from '@/database/db';
import { uid, now } from '@/lib/id';
import { events } from '@/lib/events';
import { AppError } from '@/lib/errors';
import { basename, dirname, extname, fileTypeOf, join, normalizeRel, TEXT_EXTS, uniqueName, validateName } from './paths';

export type FileOp = 'mkdir' | 'rename' | 'move' | 'copy' | 'trash' | 'write';

export interface JournalEntry {
  id: string;
  folderId: string;
  op: FileOp;
  sourcePath: string | null;
  destPath: string | null;
  metadata: Record<string, unknown>;
  origin: 'user' | 'ai' | 'terminal';
  chatId: string | null;
  undone: boolean;
  createdAt: number;
}

interface FolderState {
  folders: NativeFolder[];
  activeFolderId: string | null;
}
export const useFolders = create<FolderState>(() => ({ folders: [], activeFolderId: null }));

async function record(e: Omit<JournalEntry, 'id' | 'createdAt' | 'undone'>): Promise<JournalEntry> {
  const entry: JournalEntry = { ...e, id: uid('op'), undone: false, createdAt: now() };
  await db().run(
    'INSERT INTO file_operations(id,folder_id,op,source_path,dest_path,metadata_json,origin,chat_id,undone,created_at) VALUES (?,?,?,?,?,?,?,?,0,?)',
    [entry.id, entry.folderId, entry.op, entry.sourcePath, entry.destPath, j(entry.metadata), entry.origin, entry.chatId, entry.createdAt],
  );
  events.emit('files:changed', { folderId: e.folderId });
  return entry;
}

export interface OpContext {
  origin: JournalEntry['origin'];
  chatId?: string | null;
}

/**
 * File operations inside a user-authorised folder. Every path is normalised and checked here
 * AND again natively (FileAccessPlugin.swift). Nothing is ever overwritten; deletes go to
 * `.zino_trash` and every mutation is journaled for undo.
 */
export const fileManager = {
  async refreshFolders() {
    const { folders } = await Files.listFolders();
    const cur = useFolders.getState().activeFolderId;
    useFolders.setState({ folders, activeFolderId: folders.some((f) => f.id === cur) ? cur : folders[0]?.id ?? null });
    return folders;
  },
  async pickFolder() {
    const { folder } = await Files.pickFolder();
    if (folder) {
      await this.refreshFolders();
      useFolders.setState({ activeFolderId: folder.id });
    }
    return folder;
  },
  async removeFolder(id: string) {
    await Files.removeFolder({ folderId: id });
    await this.refreshFolders();
  },
  setActive(id: string) {
    useFolders.setState({ activeFolderId: id });
  },
  requireFolder(folderId?: string | null): string {
    const id = folderId ?? useFolders.getState().activeFolderId;
    if (!id) throw new AppError('permissionDenied', 'No folder is authorised yet. Choose a folder from the Files app first.');
    const f = useFolders.getState().folders.find((x) => x.id === id);
    if (f && !f.accessible) throw new AppError('permissionDenied', `Access to “${f.name}” expired. Re-select it in Files.`);
    return id;
  },

  async list(folderId: string, path = '', recursive = false, limit = 5000): Promise<NativeEntry[]> {
    return (await Files.list({ folderId, path: normalizeRel(path), recursive, limit })).entries;
  },
  async stat(folderId: string, path: string) {
    return (await Files.stat({ folderId, path: normalizeRel(path) })).entry;
  },
  async exists(folderId: string, path: string) {
    return !!(await this.stat(folderId, path));
  },
  async readText(folderId: string, path: string, maxBytes = 200_000) {
    const p = normalizeRel(path);
    const e = extname(p);
    if (e === 'pdf') return Files.readText({ folderId, path: p, maxBytes }); // native extracts PDF text
    if (!TEXT_EXTS.has(e) && e !== '') throw new AppError('unsupportedFormat', `Reading .${e} files as text is not supported.`);
    return Files.readText({ folderId, path: p, maxBytes });
  },
  async search(folderId: string, query: string, opts: { type?: string; path?: string; limit?: number } = {}) {
    const all = await this.list(folderId, opts.path ?? '', true, 20000);
    const q = query.trim().toLowerCase();
    const globRe = /[*?]/.test(q) ? new RegExp('^' + q.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i') : null;
    return all
      .filter((e) => (opts.type ? fileTypeOf(e.path) === opts.type && !e.isDir : true))
      .filter((e) => !q || (globRe ? globRe.test(e.name) : e.name.toLowerCase().includes(q) || e.path.toLowerCase().includes(q)))
      .slice(0, opts.limit ?? 500);
  },

  async mkdir(folderId: string, path: string, ctx: OpContext) {
    const p = normalizeRel(path);
    validateName(basename(p));
    if (await this.exists(folderId, p)) throw new AppError('nameCollision', `“${p}” already exists.`);
    await Files.mkdir({ folderId, path: p });
    return record({ folderId, op: 'mkdir', sourcePath: null, destPath: p, metadata: {}, origin: ctx.origin, chatId: ctx.chatId ?? null });
  },
  async rename(folderId: string, path: string, newName: string, ctx: OpContext) {
    const p = normalizeRel(path);
    validateName(newName);
    const dest = join(dirname(p), newName);
    if (dest === p) return null;
    if (await this.exists(folderId, dest)) throw new AppError('nameCollision', `“${newName}” already exists in this folder.`);
    await Files.move({ folderId, from: p, to: dest });
    return record({ folderId, op: 'rename', sourcePath: p, destPath: dest, metadata: {}, origin: ctx.origin, chatId: ctx.chatId ?? null });
  },
  async move(folderId: string, path: string, destDir: string, ctx: OpContext) {
    const p = normalizeRel(path);
    const d = normalizeRel(destDir);
    const dirEntry = d ? await this.stat(folderId, d) : { isDir: true };
    if (!dirEntry?.isDir) throw new AppError('notFound', `Destination folder “${d}” does not exist.`);
    const dest = join(d, basename(p));
    if (dest === p) return null;
    if (await this.exists(folderId, dest)) throw new AppError('nameCollision', `“${basename(p)}” already exists in “${d || '/'}”.`);
    await Files.move({ folderId, from: p, to: dest });
    return record({ folderId, op: 'move', sourcePath: p, destPath: dest, metadata: {}, origin: ctx.origin, chatId: ctx.chatId ?? null });
  },
  async copy(folderId: string, path: string, destDir: string, ctx: OpContext, newName?: string) {
    const p = normalizeRel(path);
    const d = normalizeRel(destDir);
    const names = new Set((await this.list(folderId, d)).map((e) => e.name));
    const name = newName ? (validateName(newName), newName) : uniqueName(basename(p), (n) => names.has(n));
    if (names.has(name)) throw new AppError('nameCollision', `“${name}” already exists.`);
    const dest = join(d, name);
    await Files.copy({ folderId, from: p, to: dest });
    return record({ folderId, op: 'copy', sourcePath: p, destPath: dest, metadata: {}, origin: ctx.origin, chatId: ctx.chatId ?? null });
  },
  async trash(folderId: string, path: string, ctx: OpContext) {
    const p = normalizeRel(path);
    const { trashPath } = await Files.trash({ folderId, path: p });
    return record({ folderId, op: 'trash', sourcePath: p, destPath: trashPath, metadata: {}, origin: ctx.origin, chatId: ctx.chatId ?? null });
  },
  async writeText(folderId: string, path: string, text: string, ctx: OpContext) {
    const p = normalizeRel(path);
    validateName(basename(p));
    if (await this.exists(folderId, p)) throw new AppError('nameCollision', `“${p}” already exists; ZinoAgent never overwrites files.`);
    await Files.writeText({ folderId, path: p, text, createOnly: true });
    return record({ folderId, op: 'write', sourcePath: null, destPath: p, metadata: { bytes: text.length }, origin: ctx.origin, chatId: ctx.chatId ?? null });
  },
  async writeBase64(folderId: string, path: string, base64: string, ctx: OpContext) {
    const p = normalizeRel(path);
    if (await this.exists(folderId, p)) throw new AppError('nameCollision', `“${p}” already exists.`);
    await Files.writeBase64({ folderId, path: p, base64, createOnly: true });
    return record({ folderId, op: 'write', sourcePath: null, destPath: p, metadata: {}, origin: ctx.origin, chatId: ctx.chatId ?? null });
  },

  async journal(opts: { folderId?: string; chatId?: string; limit?: number } = {}): Promise<JournalEntry[]> {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (opts.folderId) (where.push('folder_id = ?'), params.push(opts.folderId));
    if (opts.chatId) (where.push('chat_id = ?'), params.push(opts.chatId));
    params.push(opts.limit ?? 200);
    const r = await db().query<{
      id: string; folder_id: string; op: string; source_path: string | null; dest_path: string | null; metadata_json: string;
      origin: string; chat_id: string | null; undone: number; created_at: number;
    }>(`SELECT * FROM file_operations ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at DESC LIMIT ?`, params);
    return r.map((x) => ({
      id: x.id, folderId: x.folder_id, op: x.op as FileOp, sourcePath: x.source_path, destPath: x.dest_path,
      metadata: pj(x.metadata_json, {}), origin: x.origin as JournalEntry['origin'], chatId: x.chat_id, undone: !!x.undone, createdAt: x.created_at,
    }));
  },

  /** Undo with state checks: the result must still be where we left it and the original slot must be free. */
  async undo(entryId: string): Promise<string> {
    const e = (await this.journal({ limit: 1000 })).find((x) => x.id === entryId);
    if (!e) throw new AppError('notFound', 'Journal entry not found.');
    if (e.undone) throw new AppError('invalidArgument', 'Already undone.');
    const f = e.folderId;
    const need = async (p: string | null, what: string) => {
      if (!p || !(await this.exists(f, p))) throw new AppError('notFound', `Cannot undo: ${what} “${p}” no longer exists.`);
    };
    const free = async (p: string | null) => {
      if (p && (await this.exists(f, p))) throw new AppError('nameCollision', `Cannot undo: “${p}” is occupied now.`);
    };
    let msg = '';
    switch (e.op) {
      case 'rename':
      case 'move':
      case 'trash':
        await need(e.destPath, 'item');
        await free(e.sourcePath);
        await Files.move({ folderId: f, from: e.destPath!, to: e.sourcePath! });
        msg = `Restored “${e.sourcePath}”.`;
        break;
      case 'copy':
      case 'write':
      case 'mkdir': {
        await need(e.destPath, 'item');
        if (e.op === 'mkdir' && (await this.list(f, e.destPath!)).length) throw new AppError('invalidArgument', 'Cannot undo: the folder is no longer empty.');
        const { trashPath } = await Files.trash({ folderId: f, path: e.destPath! });
        msg = `Moved “${e.destPath}” to trash (${trashPath}).`;
        break;
      }
    }
    await db().run('UPDATE file_operations SET undone = 1 WHERE id = ?', [e.id]);
    events.emit('files:changed', { folderId: f });
    return msg;
  },

  async duplicates(folderId: string, opts: { type?: string; path?: string } = {}) {
    const files = (await this.search(folderId, '', { type: opts.type, path: opts.path, limit: 20000 })).filter((e) => !e.isDir && e.size > 0);
    const bySize = new Map<number, NativeEntry[]>();
    for (const f of files) bySize.set(f.size, [...(bySize.get(f.size) ?? []), f]);
    const groups: { hash: string; size: number; paths: string[] }[] = [];
    for (const [size, list] of bySize) {
      if (list.length < 2) continue;
      const byHash = new Map<string, string[]>();
      for (const f of list) {
        const { hash } = await Files.sha256({ folderId, path: f.path });
        byHash.set(hash, [...(byHash.get(hash) ?? []), f.path]);
      }
      for (const [hash, paths] of byHash) if (paths.length > 1) groups.push({ hash, size, paths });
    }
    return groups;
  },

  async storageReport(folderId: string, path = '') {
    const all = await this.list(folderId, path, true, 50000);
    const byType: Record<string, { count: number; bytes: number }> = {};
    let total = 0;
    for (const e of all) {
      if (e.isDir) continue;
      const t = fileTypeOf(e.path);
      byType[t] ??= { count: 0, bytes: 0 };
      byType[t].count++;
      byType[t].bytes += e.size;
      total += e.size;
    }
    const largest = all.filter((e) => !e.isDir).sort((a, b) => b.size - a.size).slice(0, 10);
    return { totalBytes: total, fileCount: all.filter((e) => !e.isDir).length, folderCount: all.filter((e) => e.isDir).length, byType, largest };
  },
};
