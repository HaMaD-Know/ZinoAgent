import { create } from 'zustand';
import { fileManager, useFolders } from '../file-manager';
import { basename, dirname, extname, fileTypeOf, join, normalizeRel, TEXT_EXTS } from '../file-manager/paths';
import { tokenizeCommand, parseFlags } from './tokenize';
import { runJs, runPython } from './js-runner';
import { runGit } from './git';
import { events } from '@/lib/events';
import { bytes } from '@/lib/format';
import { AppError, toAppError } from '@/lib/errors';
import { Files, Http } from '@/native';
import { assets } from '../asset-manager';
import { skills } from '../skills';
import { useResources } from '../resources';

export interface TermLine {
  kind: 'cmd' | 'out' | 'err' | 'ai' | 'info';
  text: string;
  t: number;
}
interface Session {
  cwd: string;
  folderId: string | null;
  lines: TermLine[];
  history: string[];
}
export const useTerminal = create<{ sessions: Record<string, Session> }>(() => ({ sessions: {} }));

export type CommandHandler = (args: string[], s: { chatId: string; folderId: string | null; cwd: string }) => Promise<string>;
const external = new Map<string, { help: string; run: CommandHandler; ownerId?: string }>();

function session(chatId: string): Session {
  const s = useTerminal.getState().sessions[chatId];
  if (s) return s;
  const n: Session = { cwd: '', folderId: useFolders.getState().activeFolderId, lines: [], history: [] };
  useTerminal.setState((st) => ({ sessions: { ...st.sessions, [chatId]: n } }));
  return n;
}
function update(chatId: string, patch: Partial<Session>) {
  useTerminal.setState((st) => ({ sessions: { ...st.sessions, [chatId]: { ...session(chatId), ...patch } } }));
}
function push(chatId: string, kind: TermLine['kind'], text: string) {
  const s = session(chatId);
  update(chatId, { lines: [...s.lines, { kind, text, t: Date.now() }].slice(-1500) });
  events.emit('terminal:output', { chatId, text, kind: kind === 'info' ? 'out' : kind });
}

const HELP = `ZinoAgent workspace shell (sandboxed — iPadOS does not allow running native programs).
Files:   ls [-la] [path] · cd <path> · pwd · tree [path] [-d N] · cat|head|tail [-n N] <file>
         grep [-i] <pattern> [path] · find [path] [-name GLOB] [-type f|d|image|model3d|…] · du [path]
         mkdir <dir> · touch <file> · write <file> <text…> · cp <src> <dst-dir> · mv <src> <dst>
         rm <path> (to recoverable trash) · undo [id] · journal · sha256 <file> · folders · folder <id>
Run:     js <file.js> | js -e "<code>"  ·  python <file.py> | python -e "<code>" (downloads runtime once)
Git:     git init|clone|status|add|commit|log|branch|checkout|pull|push|remote|diff
Web:     curl <https-url> · open <url|file> (browser tab) · serve [file.html] (preview in browser)
Assets:  view <file> (3D/image into chat + Assets) · assets [query]
Other:   skills · plugins · sysinfo · history · clear · echo <text> · help`;

/** Executes one command line. Shared by the Terminal tab and the AI `terminal_run` tool. */
export async function execute(chatId: string, line: string, origin: 'user' | 'ai' = 'user'): Promise<string> {
  const s = session(chatId);
  const trimmed = line.trim();
  if (!trimmed) return '';
  push(chatId, origin === 'ai' ? 'ai' : 'cmd', `${s.cwd ? '/' + s.cwd : '~'} $ ${trimmed}`);
  update(chatId, { history: [...s.history, trimmed].slice(-200) });
  try {
    const out = await dispatch(chatId, trimmed, origin);
    if (out) push(chatId, 'out', out);
    return out;
  } catch (e) {
    const err = toAppError(e);
    const msg = `error: ${err.message}`;
    push(chatId, 'err', msg);
    throw new AppError(err.code, msg);
  }
}

function folder(chatId: string): string {
  const s = session(chatId);
  const id = s.folderId ?? useFolders.getState().activeFolderId;
  return fileManager.requireFolder(id);
}

async function readTextFile(fid: string, p: string) {
  const ext = extname(p);
  if (ext && !TEXT_EXTS.has(ext) && ext !== 'pdf') throw new AppError('unsupportedFormat', `${p} is not a text file.`);
  return (await fileManager.readText(fid, p, 2_000_000)).text;
}

async function dispatch(chatId: string, line: string, origin: 'user' | 'ai'): Promise<string> {
  const argv = tokenizeCommand(line);
  const [cmd, ...args] = argv;
  const s = session(chatId);
  const cwd = s.cwd;
  const P = (p?: string) => normalizeRel(p ?? '', cwd);
  const ctx = { origin: origin === 'ai' ? ('ai' as const) : ('terminal' as const), chatId };

  switch (cmd) {
    case 'help':
      return HELP + (external.size ? `\nPlugins: ${[...external.entries()].map(([k, v]) => `${k} — ${v.help}`).join('\n         ')}` : '');
    case 'clear':
      update(chatId, { lines: [] });
      return '';
    case 'echo':
      return args.join(' ');
    case 'history':
      return s.history.map((h, i) => `${i + 1}  ${h}`).join('\n');
    case 'pwd':
      return '/' + cwd;
    case 'folders': {
      const f = await fileManager.refreshFolders();
      return f.map((x) => `${x.id === (s.folderId ?? useFolders.getState().activeFolderId) ? '*' : ' '} ${x.id}  ${x.name}${x.accessible ? '' : ' (re-authorise in Files)'}`).join('\n') || 'No folders. Choose one in the Files tab.';
    }
    case 'folder': {
      if (!args[0] || !useFolders.getState().folders.some((f) => f.id === args[0])) throw new AppError('notFound', 'usage: folder <id> (see `folders`)');
      update(chatId, { folderId: args[0], cwd: '' });
      return `Switched to ${useFolders.getState().folders.find((f) => f.id === args[0])!.name}`;
    }
    case 'cd': {
      const fid = folder(chatId);
      const target = P(args[0] ?? '/');
      if (target) {
        const st = await fileManager.stat(fid, target);
        if (!st?.isDir) throw new AppError('notFound', `${args[0]}: no such directory`);
      }
      update(chatId, { cwd: target });
      return '';
    }
    case 'ls': {
      const { flags, rest } = parseFlags(args);
      const fid = folder(chatId);
      const es = await fileManager.list(fid, P(rest[0]));
      const shown = flags.a ? es : es.filter((e) => !e.name.startsWith('.'));
      if (flags.l) return shown.map((e) => `${e.isDir ? 'd' : '-'} ${e.isDir ? '        ' : bytes(e.size).padStart(8)}  ${new Date(e.modified).toLocaleString()}  ${e.name}${e.isDir ? '/' : ''}`).join('\n');
      return shown.map((e) => e.name + (e.isDir ? '/' : '')).join('  ') || '(empty)';
    }
    case 'tree': {
      const { flags, rest } = parseFlags(args, ['d']);
      const fid = folder(chatId);
      const root = P(rest[0]);
      const depth = Number(flags.d ?? 3);
      const all = await fileManager.list(fid, root, true, 3000);
      return (
        (root || '.') +
        '\n' +
        all
          .filter((e) => e.path.slice(root ? root.length + 1 : 0).split('/').length <= depth)
          .map((e) => {
            const relp = e.path.slice(root ? root.length + 1 : 0);
            const lvl = relp.split('/').length - 1;
            return `${'│  '.repeat(lvl)}├─ ${e.name}${e.isDir ? '/' : ''}`;
          })
          .join('\n')
      );
    }
    case 'cat':
    case 'head':
    case 'tail': {
      const { flags, rest } = parseFlags(args, ['n']);
      if (!rest[0]) throw new AppError('invalidArgument', `usage: ${cmd} <file>`);
      const text = await readTextFile(folder(chatId), P(rest[0]));
      if (cmd === 'cat') return text.length > 100_000 ? text.slice(0, 100_000) + '\n…(truncated)' : text;
      const n = Number(flags.n ?? 10);
      const lines = text.split('\n');
      return (cmd === 'head' ? lines.slice(0, n) : lines.slice(-n)).join('\n');
    }
    case 'grep': {
      const { flags, rest } = parseFlags(args);
      const [pattern, path] = rest;
      if (!pattern) throw new AppError('invalidArgument', 'usage: grep [-i] <pattern> [path]');
      const fid = folder(chatId);
      const re = new RegExp(pattern, flags.i ? 'i' : '');
      const base = P(path);
      const st = base ? await fileManager.stat(fid, base) : { isDir: true };
      const files = st?.isDir ? (await fileManager.list(fid, base, true, 5000)).filter((e) => !e.isDir && TEXT_EXTS.has(extname(e.path)) && e.size < 2_000_000) : [{ path: base }];
      const hits: string[] = [];
      for (const f of files) {
        const text = await readTextFile(fid, f.path).catch(() => '');
        text.split('\n').forEach((l, i) => {
          if (re.test(l) && hits.length < 500) hits.push(`${f.path}:${i + 1}: ${l.slice(0, 200)}`);
        });
      }
      return hits.join('\n') || '(no matches)';
    }
    case 'find': {
      const { flags, rest } = parseFlags(args, ['name', 'type']);
      const fid = folder(chatId);
      const t = flags.type as string | undefined;
      let es = await fileManager.search(fid, (flags.name as string) ?? '', { path: P(rest[0]), limit: 2000 });
      if (t === 'f') es = es.filter((e) => !e.isDir);
      else if (t === 'd') es = es.filter((e) => e.isDir);
      else if (t) es = es.filter((e) => !e.isDir && fileTypeOf(e.path) === t);
      return es.map((e) => e.path + (e.isDir ? '/' : '')).join('\n') || '(nothing found)';
    }
    case 'du': {
      const r = await fileManager.storageReport(folder(chatId), P(args[0]));
      return `${bytes(r.totalBytes)}  ${r.fileCount} files  ${r.folderCount} folders\n` + Object.entries(r.byType).map(([k, v]) => `  ${k.padEnd(10)} ${bytes(v.bytes).padStart(9)}  ${v.count}`).join('\n');
    }
    case 'mkdir': {
      const { rest } = parseFlags(args);
      const out: string[] = [];
      for (const d of rest) out.push(`created ${(await fileManager.mkdir(folder(chatId), P(d), ctx)).destPath}`);
      return out.join('\n');
    }
    case 'touch': {
      if (!args[0]) throw new AppError('invalidArgument', 'usage: touch <file>');
      return `created ${(await fileManager.writeText(folder(chatId), P(args[0]), '', ctx)).destPath}`;
    }
    case 'write': {
      const [f, ...text] = args;
      if (!f) throw new AppError('invalidArgument', 'usage: write <new-file> <text…>');
      return `created ${(await fileManager.writeText(folder(chatId), P(f), text.join(' ').replace(/\\n/g, '\n'), ctx)).destPath}`;
    }
    case 'cp': {
      if (args.length < 2) throw new AppError('invalidArgument', 'usage: cp <src> <dest-dir>');
      const e = await fileManager.copy(folder(chatId), P(args[0]), P(args[1]), ctx);
      return `copied to ${e.destPath}`;
    }
    case 'mv': {
      if (args.length < 2) throw new AppError('invalidArgument', 'usage: mv <src> <dest>');
      const fid = folder(chatId);
      const src = P(args[0]);
      const dst = P(args[1]);
      const st = await fileManager.stat(fid, dst);
      if (st?.isDir) return `moved to ${(await fileManager.move(fid, src, dst, ctx))?.destPath ?? dst}`;
      if (st) throw new AppError('nameCollision', `${args[1]} exists (no overwrite).`);
      if (dirname(dst) === dirname(src)) return `renamed to ${(await fileManager.rename(fid, src, basename(dst), ctx))?.destPath}`;
      throw new AppError('invalidArgument', 'Move into an existing folder, or rename within the same folder.');
    }
    case 'rm': {
      const { rest } = parseFlags(args);
      const out: string[] = [];
      for (const p of rest) {
        const e = await fileManager.trash(folder(chatId), P(p), ctx);
        out.push(`trashed ${p} (undo ${e.id})`);
      }
      return out.join('\n');
    }
    case 'undo': {
      let id = args[0];
      if (!id) id = (await fileManager.journal({ chatId, limit: 20 })).find((e) => !e.undone)?.id ?? '';
      if (!id) throw new AppError('notFound', 'Nothing to undo.');
      return fileManager.undo(id);
    }
    case 'journal':
      return (await fileManager.journal({ chatId, limit: 30 })).map((e) => `${e.id}  ${e.undone ? '(undone) ' : ''}${e.op} ${e.sourcePath ?? ''} ${e.destPath ? '→ ' + e.destPath : ''}`).join('\n') || '(empty)';
    case 'sha256':
      return (await Files.sha256({ folderId: folder(chatId), path: P(args[0]) })).hash;
    case 'js':
    case 'node': {
      const { flags, rest } = parseFlags(args, ['e']);
      const code = flags.e ? String(flags.e) : rest[0] ? await readTextFile(folder(chatId), P(rest[0])) : '';
      if (!code) throw new AppError('invalidArgument', 'usage: js <file.js> | js -e "<code>"');
      const r = await runJs(code);
      if (r.error) throw new AppError('unknown', `${r.output ? r.output + '\n' : ''}${r.error}`);
      return r.output;
    }
    case 'python':
    case 'python3': {
      const { flags, rest } = parseFlags(args, ['e', 'c']);
      const code = (flags.e ?? flags.c) ? String(flags.e ?? flags.c) : rest[0] ? await readTextFile(folder(chatId), P(rest[0])) : '';
      if (!code) throw new AppError('invalidArgument', 'usage: python <file.py> | python -e "<code>"');
      push(chatId, 'info', 'Running in Pyodide (WebAssembly)…');
      const r = await runPython(code);
      if (r.error) throw new AppError('unknown', `${r.output ? r.output + '\n' : ''}${r.error}`);
      return r.output;
    }
    case 'git': {
      const { plugins } = await import('../plugins');
      const keyId = await plugins.keyIdFor('github');
      return runGit(folder(chatId), cwd, args, keyId, { name: 'ZinoAgent User', email: 'user@zinoagent.local' });
    }
    case 'curl': {
      const url = args.find((a) => /^https?:\/\//.test(a));
      if (!url) throw new AppError('invalidArgument', 'usage: curl <https-url>');
      const r = await Http.request({ url, timeoutMs: 30_000 });
      return `HTTP ${r.status}\n${r.body.slice(0, 50_000)}`;
    }
    case 'open':
    case 'serve': {
      const target = args[0] ?? (cmd === 'serve' ? 'index.html' : '');
      if (/^https?:\/\//.test(target)) {
        events.emit('browser:navigate', { chatId, url: target });
        events.emit('dock:open', { chatId, tab: 'browser' });
        return `Opened ${target} in the Browser tab.`;
      }
      const fid = folder(chatId);
      const p = P(target);
      if (!(await fileManager.stat(fid, p))) throw new AppError('notFound', `${target} not found.`);
      const { url } = await Files.resolveUrl({ folderId: fid, path: p });
      events.emit('browser:navigate', { chatId, url: `${url}#zino-folder=${encodeURIComponent(fid)}` });
      events.emit('dock:open', { chatId, tab: 'browser' });
      return `Previewing ${p} in the Browser tab.`;
    }
    case 'view': {
      if (!args[0]) throw new AppError('invalidArgument', 'usage: view <file>');
      const a = await assets.importFromFolder(folder(chatId), P(args[0]), { chatId, metadata: { importedFrom: P(args[0]) } });
      if (a.kind === 'model3d') {
        events.emit('scene:open', { chatId, assetId: a.id });
        events.emit('dock:open', { chatId, tab: 'threeD' });
      }
      return `Imported ${a.name} as asset ${a.id}${a.kind === 'model3d' ? ' and opened it in the 3D tab' : ''}.`;
    }
    case 'assets':
      return (await assets.list({ search: args.join(' ') })).slice(0, 50).map((a) => `${a.id}  ${a.kind.padEnd(7)} v${a.version}  ${a.name}`).join('\n') || '(no assets)';
    case 'skills':
      return (await skills.list()).map((x) => `${x.enabled ? '●' : '○'} ${x.name} [${x.activation}] — ${x.description}`).join('\n');
    case 'plugins':
    case 'mcp': {
      const { plugins } = await import('../plugins');
      return (await plugins.list()).map((p: { enabled: boolean; name: string; kind: string; status: string; statusMessage: string | null }) => `${p.enabled ? '●' : '○'} ${p.name} (${p.kind}) — ${p.status}${p.statusMessage ? ': ' + p.statusMessage : ''}`).join('\n') || '(no plugins)';
    }
    case 'sysinfo': {
      const r = useResources.getState().snapshot;
      if (!r) return 'No data yet.';
      return `${r.deviceModel} · ${r.systemVersion}\nRAM ${bytes(r.physicalMemory)} · app ${bytes(r.appFootprint)} · available ${bytes(r.availableMemory)}\nThermal ${r.thermalState} · pressure ${r.memoryPressure} · disk free ${bytes(r.freeDiskBytes)}`;
    }
    default: {
      const ext = external.get(cmd);
      if (ext) return ext.run(args, { chatId, folderId: s.folderId, cwd });
      throw new AppError('invalidArgument', `${cmd}: command not found (type “help”)`);
    }
  }
}

export const terminal = {
  execute,
  session,
  registerCommand(name: string, help: string, run: CommandHandler, ownerId?: string) {
    external.set(name, { help, run, ownerId });
  },
  unregisterOwner(ownerId: string) {
    for (const [k, v] of external) if (v.ownerId === ownerId) external.delete(k);
  },
  setFolder(chatId: string, folderId: string) {
    update(chatId, { folderId, cwd: '' });
  },
  restore(chatId: string, cwd?: string) {
    if (cwd !== undefined) update(chatId, { cwd });
  },
};

export { join };
