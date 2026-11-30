import type { ToolDef } from '../types';
import { arr, fail, num, obj, ok, str } from '../types';
import { fileManager, useFolders } from '../../file-manager';
import { FILE_TYPES } from '../../file-manager/paths';
import { bytes } from '@/lib/format';
import { assets } from '../../asset-manager';

const folderArg = { folder: str('Folder id (optional, defaults to the active authorised folder)') };
const fid = (a: Record<string, unknown>) => fileManager.requireFolder((a.folder as string) || null);
const listing = (es: { path: string; isDir: boolean; size: number }[], max = 300) =>
  es.slice(0, max).map((e) => `${e.isDir ? '[dir] ' : ''}${e.path}${e.isDir ? '' : `  (${bytes(e.size)})`}`).join('\n') + (es.length > max ? `\n… ${es.length - max} more` : '');
const hasFolder = () => useFolders.getState().folders.length > 0;

export const fileTools: ToolDef[] = [
  {
    name: 'files_folders', title: 'List authorised folders', source: 'files', tier: 'read', renderer: 'json',
    description: 'List folders the user has authorised from the Files app.',
    parameters: obj({}), describe: () => 'List authorised folders',
    handler: async () => {
      const f = await fileManager.refreshFolders();
      return f.length ? ok(f.map((x) => `${x.id}: ${x.name}${x.accessible ? '' : ' (access expired)'}`).join('\n'), f) : ok('No folders authorised yet. Ask the user to choose one in Files.');
    },
  },
  {
    name: 'files_list', title: 'List files', source: 'files', tier: 'read', renderer: 'files', available: hasFolder,
    description: 'List the contents of a folder inside the authorised folder. Paths are relative to its root ("" = root).',
    parameters: obj({ path: str('Folder path, "" for root'), recursive: { type: 'boolean', description: 'Include subfolders' }, ...folderArg }, ['path']),
    describe: (a) => `List ${a.path || 'root'}${a.recursive ? ' (recursive)' : ''}`,
    handler: async (a) => {
      const es = await fileManager.list(fid(a), String(a.path ?? ''), !!a.recursive, 2000);
      return ok(es.length ? listing(es) : '(empty)', es.slice(0, 500));
    },
  },
  {
    name: 'files_search', title: 'Search files', source: 'files', tier: 'read', renderer: 'files', available: hasFolder,
    description: `Search by name (supports * and ? wildcards) and/or type. Types: ${Object.keys(FILE_TYPES).join(', ')}.`,
    parameters: obj({ query: str('Name text or glob, e.g. "*.glb"; "" for all'), type: str('Optional file type', { enum: Object.keys(FILE_TYPES) }), path: str('Limit to this subfolder'), ...folderArg }, ['query']),
    describe: (a) => `Search “${a.query}”${a.type ? ` (${a.type})` : ''}`,
    handler: async (a) => {
      const es = await fileManager.search(fid(a), String(a.query ?? ''), { type: a.type as string | undefined, path: a.path as string | undefined });
      return ok(es.length ? `${es.length} match(es):\n${listing(es)}` : 'No matches.', es.slice(0, 500));
    },
  },
  {
    name: 'files_read', title: 'Read a document', source: 'files', tier: 'read', privateResult: true, renderer: 'text', available: hasFolder,
    description: 'Read the text of a supported document (text, code, markdown, JSON, CSV, PDF).',
    parameters: obj({ path: str('File path'), max_chars: num('Maximum characters (default 20000)'), ...folderArg }, ['path']),
    describe: (a) => `Read ${a.path}`,
    handler: async (a) => {
      const max = Math.min(Number(a.max_chars ?? 20000), 100_000);
      const r = await fileManager.readText(fid(a), String(a.path), max * 4);
      const t = r.text.slice(0, max);
      return ok(t + (r.truncated || r.text.length > max ? '\n…(truncated)' : ''));
    },
  },
  {
    name: 'files_create_folder', title: 'Create folder', source: 'files', tier: 'reversible', renderer: 'text', available: hasFolder,
    description: 'Create a new folder. Fails if it already exists.',
    parameters: obj({ path: str('New folder path'), ...folderArg }, ['path']),
    describe: (a) => `Create folder ${a.path}`,
    handler: async (a, c) => {
      const e = await fileManager.mkdir(fid(a), String(a.path), { origin: 'ai', chatId: c.chatId });
      return ok(`Created folder ${e.destPath}. (undo id ${e.id})`);
    },
  },
  {
    name: 'files_rename', title: 'Rename', source: 'files', tier: 'reversible', renderer: 'text', available: hasFolder,
    description: 'Rename a file or folder in place. Never overwrites an existing item.',
    parameters: obj({ path: str('Current path'), new_name: str('New name (no slashes)'), ...folderArg }, ['path', 'new_name']),
    describe: (a) => `Rename ${a.path} → ${a.new_name}`,
    handler: async (a, c) => {
      const e = await fileManager.rename(fid(a), String(a.path), String(a.new_name), { origin: 'ai', chatId: c.chatId });
      return ok(e ? `Renamed to ${e.destPath}. (undo id ${e.id})` : 'Name unchanged.');
    },
  },
  {
    name: 'files_move', title: 'Move items', source: 'files', renderer: 'text', available: hasFolder,
    tier: (a) => ((a.paths as unknown[])?.length > 20 ? 'confirm' : 'reversible'),
    description: 'Move one or more items into a destination folder. Never overwrites; collisions are reported.',
    parameters: obj({ paths: arr({ type: 'string' }, 'Items to move'), destination: str('Destination folder path'), ...folderArg }, ['paths', 'destination']),
    describe: (a) => `Move ${(a.paths as string[]).length} item(s) to ${a.destination || 'root'}`,
    handler: async (a, c) => {
      const f = fid(a);
      const res: string[] = [];
      let n = 0;
      for (const p of a.paths as string[]) {
        try {
          const e = await fileManager.move(f, p, String(a.destination), { origin: 'ai', chatId: c.chatId });
          if (e) n++;
          res.push(e ? `✓ ${p} → ${e.destPath}` : `= ${p} already there`);
        } catch (err) {
          res.push(`✗ ${p}: ${(err as Error).message}`);
        }
      }
      return { ok: n > 0 || !(a.paths as string[]).length, content: `Moved ${n}/${(a.paths as string[]).length}.\n${res.join('\n')}` };
    },
  },
  {
    name: 'files_copy', title: 'Copy items', source: 'files', renderer: 'text', available: hasFolder,
    tier: (a) => ((a.paths as unknown[])?.length > 20 ? 'confirm' : 'reversible'),
    description: 'Copy items into a folder. Name collisions get a " (2)" suffix — nothing is overwritten.',
    parameters: obj({ paths: arr({ type: 'string' }, 'Items to copy'), destination: str('Destination folder'), ...folderArg }, ['paths', 'destination']),
    describe: (a) => `Copy ${(a.paths as string[]).length} item(s) to ${a.destination || 'root'}`,
    handler: async (a, c) => {
      const f = fid(a);
      const res: string[] = [];
      for (const p of a.paths as string[]) {
        try {
          const e = await fileManager.copy(f, p, String(a.destination), { origin: 'ai', chatId: c.chatId });
          res.push(`✓ ${p} → ${e.destPath}`);
        } catch (err) {
          res.push(`✗ ${p}: ${(err as Error).message}`);
        }
      }
      return ok(res.join('\n'));
    },
  },
  {
    name: 'files_trash', title: 'Move to trash', source: 'files', tier: 'confirm', renderer: 'text', available: hasFolder,
    description: 'Move items to the recoverable .zino_trash folder (never permanently deletes). Always requires user confirmation.',
    parameters: obj({ paths: arr({ type: 'string' }, 'Items to trash'), ...folderArg }, ['paths']),
    describe: (a) => `Move to trash: ${(a.paths as string[]).slice(0, 5).join(', ')}${(a.paths as string[]).length > 5 ? '…' : ''}`,
    handler: async (a, c) => {
      const f = fid(a);
      const res: string[] = [];
      for (const p of a.paths as string[]) {
        try {
          const e = await fileManager.trash(f, p, { origin: 'ai', chatId: c.chatId });
          res.push(`✓ ${p} (undo id ${e.id})`);
        } catch (err) {
          res.push(`✗ ${p}: ${(err as Error).message}`);
        }
      }
      return ok(res.join('\n'));
    },
  },
  {
    name: 'files_write', title: 'Create a text file', source: 'files', tier: 'reversible', renderer: 'text', available: hasFolder,
    description: 'Create a NEW text file. Fails if the file exists (ZinoAgent never overwrites).',
    parameters: obj({ path: str('New file path'), content: str('File content'), ...folderArg }, ['path', 'content']),
    describe: (a) => `Create file ${a.path}`,
    handler: async (a, c) => {
      const e = await fileManager.writeText(fid(a), String(a.path), String(a.content), { origin: 'ai', chatId: c.chatId });
      return ok(`Created ${e.destPath}. (undo id ${e.id})`);
    },
  },
  {
    name: 'files_duplicates', title: 'Find duplicates', source: 'files', tier: 'read', renderer: 'json', available: hasFolder,
    description: 'Find byte-identical duplicate files (size + SHA-256).',
    parameters: obj({ type: str('Optional file type filter', { enum: Object.keys(FILE_TYPES) }), path: str('Limit to subfolder'), ...folderArg }),
    describe: (a) => `Find duplicate ${a.type ?? ''} files`,
    handler: async (a, c) => {
      c.progress?.('Hashing candidate files…');
      const g = await fileManager.duplicates(fid(a), { type: a.type as string | undefined, path: a.path as string | undefined });
      return ok(g.length ? g.map((x, i) => `Group ${i + 1} (${bytes(x.size)}):\n  ${x.paths.join('\n  ')}`).join('\n') : 'No duplicates found.', g);
    },
  },
  {
    name: 'files_storage_report', title: 'Storage report', source: 'files', tier: 'read', renderer: 'json', available: hasFolder,
    description: 'Report storage usage by file type and the largest files.',
    parameters: obj({ path: str('Subfolder (optional)'), ...folderArg }),
    describe: () => 'Storage report',
    handler: async (a) => {
      const r = await fileManager.storageReport(fid(a), String(a.path ?? ''));
      const types = Object.entries(r.byType).sort((x, y) => y[1].bytes - x[1].bytes).map(([k, v]) => `${k}: ${v.count} files, ${bytes(v.bytes)}`).join('\n');
      return ok(`Total ${bytes(r.totalBytes)} in ${r.fileCount} files, ${r.folderCount} folders.\n${types}\nLargest:\n${r.largest.map((e) => `${e.path} ${bytes(e.size)}`).join('\n')}`, r);
    },
  },
  {
    name: 'files_undo', title: 'Undo file operation', source: 'files', tier: 'reversible', renderer: 'text', available: hasFolder,
    description: 'Undo a previous file operation by its undo id (from earlier results), or the most recent one in this chat.',
    parameters: obj({ undo_id: str('Undo id; omit for the latest operation in this chat') }),
    describe: (a) => `Undo ${a.undo_id ?? 'last operation'}`,
    handler: async (a, c) => {
      let id = a.undo_id as string | undefined;
      if (!id) id = (await fileManager.journal({ chatId: c.chatId, limit: 50 })).find((e) => !e.undone)?.id;
      if (!id) return fail('Nothing to undo in this chat.');
      return ok(await fileManager.undo(id));
    },
  },
  {
    name: 'files_import_asset', title: 'Import into Assets', source: 'files', tier: 'reversible', renderer: 'model3d', available: hasFolder,
    description: 'Copy a file from the authorised folder into the Assets library (e.g. to view or edit a 3D model or image in chat). The original is untouched.',
    parameters: obj({ path: str('File path'), ...folderArg }, ['path']),
    describe: (a) => `Import ${a.path} into Assets`,
    handler: async (a, c) => {
      const asset = await assets.importFromFolder(fid(a), String(a.path), { chatId: c.chatId, messageId: c.messageId, metadata: { importedFrom: a.path } });
      return ok(`Imported as asset ${asset.id} (${asset.kind}).`, { asset }, [asset.id]);
    },
  },
];
