import { WebPlugin } from '@capacitor/core';
import type { NativeEntry, NativeFolder, ZinoFilesPlugin } from './definitions';
import { AppError } from '@/lib/errors';
import { basename, dirname, normalizeRel } from '@/services/file-manager/paths';

interface VNode {
  isDir: boolean;
  data?: Uint8Array;
  modified: number;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

function b64(bytes: Uint8Array) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function unb64(s: string) {
  const bin = atob(s);
  const o = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) o[i] = bin.charCodeAt(i);
  return o;
}

/**
 * In-memory virtual folder used in the web preview and in tests. It applies the same
 * boundary/collision rules as FileAccessPlugin.swift. Data is not persisted.
 */
export class VirtualFs {
  nodes = new Map<string, VNode>([['', { isDir: true, modified: Date.now() }]]);

  private need(p: string): VNode {
    const n = this.nodes.get(p);
    if (!n) throw new AppError('notFound', `“${p || '/'}” does not exist.`);
    return n;
  }
  private parentMustExist(p: string) {
    const parent = this.nodes.get(dirname(p));
    if (!parent || !parent.isDir) throw new AppError('notFound', `Folder “${dirname(p) || '/'}” does not exist.`);
  }
  list(path: string, recursive = false, limit = 5000): NativeEntry[] {
    const root = normalizeRel(path);
    const n = this.need(root);
    if (!n.isDir) throw new AppError('invalidArgument', `“${root}” is not a folder.`);
    const out: NativeEntry[] = [];
    const prefix = root ? root + '/' : '';
    for (const [p, v] of this.nodes) {
      if (p === root || !p.startsWith(prefix)) continue;
      const rest = p.slice(prefix.length);
      if (!recursive && rest.includes('/')) continue;
      if (p.split('/').some((seg) => seg === '.zino_trash')) continue;
      out.push({ path: p, name: basename(p), isDir: v.isDir, size: v.data?.length ?? 0, modified: v.modified });
      if (out.length >= limit) break;
    }
    return out.sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1));
  }
  stat(path: string): NativeEntry | null {
    const p = normalizeRel(path);
    const n = this.nodes.get(p);
    return n ? { path: p, name: basename(p), isDir: n.isDir, size: n.data?.length ?? 0, modified: n.modified } : null;
  }
  read(path: string): Uint8Array {
    const n = this.need(normalizeRel(path));
    if (n.isDir) throw new AppError('invalidArgument', 'Cannot read a folder.');
    return n.data ?? new Uint8Array();
  }
  write(path: string, data: Uint8Array, createOnly: boolean) {
    const p = normalizeRel(path);
    if (!p) throw new AppError('invalidArgument', 'Invalid file path.');
    this.parentMustExist(p);
    const ex = this.nodes.get(p);
    if (ex && (createOnly || ex.isDir)) throw new AppError('nameCollision', `“${p}” already exists.`);
    this.nodes.set(p, { isDir: false, data, modified: Date.now() });
  }
  mkdir(path: string) {
    const p = normalizeRel(path);
    if (this.nodes.has(p)) throw new AppError('nameCollision', `“${p}” already exists.`);
    this.parentMustExist(p);
    this.nodes.set(p, { isDir: true, modified: Date.now() });
  }
  mkdirp(path: string) {
    const parts = normalizeRel(path).split('/').filter(Boolean);
    let cur = '';
    for (const part of parts) {
      cur = cur ? `${cur}/${part}` : part;
      if (!this.nodes.has(cur)) this.nodes.set(cur, { isDir: true, modified: Date.now() });
    }
  }
  move(from: string, to: string) {
    const f = normalizeRel(from);
    const t = normalizeRel(to);
    if (!f) throw new AppError('invalidArgument', 'Cannot move the root folder.');
    this.need(f);
    if (this.nodes.has(t)) throw new AppError('nameCollision', `“${t}” already exists.`);
    if (t === f || t.startsWith(f + '/')) throw new AppError('invalidArgument', 'Cannot move a folder into itself.');
    this.parentMustExist(t);
    const moves: [string, VNode][] = [];
    for (const [p, v] of this.nodes) if (p === f || p.startsWith(f + '/')) moves.push([p, v]);
    for (const [p] of moves) this.nodes.delete(p);
    for (const [p, v] of moves) this.nodes.set(t + p.slice(f.length), { ...v, modified: Date.now() });
  }
  copy(from: string, to: string) {
    const f = normalizeRel(from);
    const t = normalizeRel(to);
    this.need(f);
    if (this.nodes.has(t)) throw new AppError('nameCollision', `“${t}” already exists.`);
    if (t.startsWith(f + '/')) throw new AppError('invalidArgument', 'Cannot copy a folder into itself.');
    this.parentMustExist(t);
    const copies: [string, VNode][] = [];
    for (const [p, v] of this.nodes) if (p === f || p.startsWith(f + '/')) copies.push([p, v]);
    for (const [p, v] of copies)
      this.nodes.set(t + p.slice(f.length), { isDir: v.isDir, data: v.data ? v.data.slice() : undefined, modified: Date.now() });
  }
  trash(path: string): string {
    const p = normalizeRel(path);
    if (!p) throw new AppError('invalidArgument', 'Cannot trash the root folder.');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const dest = `.zino_trash/${stamp}/${p}`;
    this.mkdirp(dirname(dest));
    this.move(p, dest);
    return dest;
  }
}

const SEED: Record<string, string> = {
  'README.md': '# Web preview workspace\n\nThis in-memory folder exists only in the browser preview. On iPad, pick a real folder from Files.\n',
  'notes/ideas.txt': 'Hot Wheels display shelf\nRedesign garage diorama\n',
  'models/README.txt': 'Put GLB/GLTF models here.\n',
  'images/README.txt': 'Images folder.\n',
};

export class WebFiles extends WebPlugin implements ZinoFilesPlugin {
  private folders = new Map<string, { folder: NativeFolder; fs: VirtualFs }>();

  constructor() {
    super();
    const fs = new VirtualFs();
    for (const [p, c] of Object.entries(SEED)) {
      fs.mkdirp(dirname(p));
      fs.write(p, enc.encode(c), true);
    }
    this.folders.set('web-preview', { folder: { id: 'web-preview', name: 'Web Preview Workspace', accessible: true }, fs });
  }

  /** Test hook. */
  fsFor(id: string): VirtualFs {
    const f = this.folders.get(id);
    if (!f) throw new AppError('permissionDenied', 'Folder is not authorised.');
    return f.fs;
  }
  addVirtualFolder(id: string, name: string, fs = new VirtualFs()) {
    this.folders.set(id, { folder: { id, name, accessible: true }, fs });
  }

  async pickFolder() {
    return { folder: null };
  }
  async listFolders() {
    return { folders: [...this.folders.values()].map((f) => f.folder) };
  }
  async removeFolder(o: { folderId: string }) {
    this.folders.delete(o.folderId);
  }
  async list(o: { folderId: string; path: string; recursive?: boolean; limit?: number }) {
    return { entries: this.fsFor(o.folderId).list(o.path, o.recursive, o.limit) };
  }
  async stat(o: { folderId: string; path: string }) {
    return { entry: this.fsFor(o.folderId).stat(o.path) };
  }
  async readText(o: { folderId: string; path: string; maxBytes?: number }) {
    const d = this.fsFor(o.folderId).read(o.path);
    const max = o.maxBytes ?? 512_000;
    return { text: dec.decode(d.subarray(0, max)), truncated: d.length > max };
  }
  async readBase64(o: { folderId: string; path: string; maxBytes?: number }) {
    const d = this.fsFor(o.folderId).read(o.path);
    return { base64: b64(o.maxBytes ? d.subarray(0, o.maxBytes) : d) };
  }
  async writeText(o: { folderId: string; path: string; text: string; createOnly: boolean }) {
    this.fsFor(o.folderId).write(o.path, enc.encode(o.text), o.createOnly);
  }
  async writeBase64(o: { folderId: string; path: string; base64: string; createOnly: boolean }) {
    this.fsFor(o.folderId).write(o.path, unb64(o.base64), o.createOnly);
  }
  async mkdir(o: { folderId: string; path: string }) {
    this.fsFor(o.folderId).mkdir(o.path);
  }
  async move(o: { folderId: string; from: string; to: string }) {
    this.fsFor(o.folderId).move(o.from, o.to);
  }
  async copy(o: { folderId: string; from: string; to: string }) {
    this.fsFor(o.folderId).copy(o.from, o.to);
  }
  async trash(o: { folderId: string; path: string }) {
    return { trashPath: this.fsFor(o.folderId).trash(o.path) };
  }
  async sha256(o: { folderId: string; path: string }) {
    const d = this.fsFor(o.folderId).read(o.path);
    const h = await crypto.subtle.digest('SHA-256', d as BufferSource);
    return { hash: [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('') };
  }
  async resolveUrl(o: { folderId: string; path: string }) {
    const d = this.fsFor(o.folderId).read(o.path);
    return { url: URL.createObjectURL(new Blob([d as BlobPart])) };
  }
  async importFiles(): Promise<{ files: { path: string; name: string; size: number }[] }> {
    throw new AppError('nativeUnavailable', 'Importing from the Files app requires the iPad build.');
  }
  async exportFile(): Promise<void> {
    throw new AppError('nativeUnavailable', 'Sharing requires the iPad build.');
  }
  async appInfo() {
    const est = (await navigator.storage?.estimate?.()) ?? {};
    return { dataDir: 'web', freeBytes: (est.quota ?? 0) - (est.usage ?? 0), totalBytes: est.quota ?? 0 };
  }
  async appDirSize() {
    return { bytes: 0 };
  }
  async appDelete() {}
}
