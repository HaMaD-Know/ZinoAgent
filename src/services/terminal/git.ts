import '@/polyfills';
import { Files, Http } from '@/native';
import { AppError } from '@/lib/errors';
import { dirname, normalizeRel } from '../file-manager/paths';

const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = (u: Uint8Array) => {
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

function errno(code: string, p: string) {
  const e = new Error(`${code}: ${p}`) as Error & { code: string };
  e.code = code;
  return e;
}

/**
 * Minimal Node-style fs for isomorphic-git backed by the authorised folder. Working-tree
 * deletions go to .zino_trash; only files inside `.git/` are deleted permanently.
 */
export function folderFs(folderId: string) {
  const rel = (p: string) => normalizeRel(p.replace(/^\/+/, ''));
  const stat = async (p: string) => {
    const e = (await Files.stat({ folderId, path: rel(p) })).entry;
    if (!e && rel(p) !== '') throw errno('ENOENT', p);
    const isDir = e ? e.isDir : true;
    const mtime = e?.modified ?? Date.now();
    return {
      type: isDir ? 'dir' : 'file', mode: isDir ? 0o40755 : 0o100644, size: e?.size ?? 0, ino: 0, mtimeMs: mtime, ctimeMs: mtime, uid: 1, gid: 1, dev: 1,
      isFile: () => !isDir, isDirectory: () => isDir, isSymbolicLink: () => false,
    };
  };
  return {
    promises: {
      async readFile(p: string, opts?: { encoding?: string } | string) {
        try {
          const { base64 } = await Files.readBase64({ folderId, path: rel(p) });
          const data = unb64(base64);
          const encd = typeof opts === 'string' ? opts : opts?.encoding;
          return encd === 'utf8' ? dec.decode(data) : data;
        } catch {
          throw errno('ENOENT', p);
        }
      },
      async writeFile(p: string, data: Uint8Array | string) {
        const u = typeof data === 'string' ? enc.encode(data) : data;
        await Files.writeBase64({ folderId, path: rel(p), base64: b64(u), createOnly: false });
      },
      async unlink(p: string) {
        const r = rel(p);
        if (r.split('/').includes('.git')) await Files.deleteGitInternal({ folderId, path: r });
        else await Files.trash({ folderId, path: r });
      },
      async readdir(p: string) {
        try {
          return (await Files.list({ folderId, path: rel(p) })).entries.map((e) => e.name);
        } catch {
          throw errno('ENOENT', p);
        }
      },
      async mkdir(p: string) {
        const r = rel(p);
        if ((await Files.stat({ folderId, path: r })).entry) throw errno('EEXIST', p);
        if (dirname(r) && !(await Files.stat({ folderId, path: dirname(r) })).entry) throw errno('ENOENT', p);
        await Files.mkdir({ folderId, path: r });
      },
      async rmdir(p: string) {
        const r = rel(p);
        if (r.split('/').includes('.git')) await Files.deleteGitInternal({ folderId, path: r });
        else await Files.trash({ folderId, path: r });
      },
      stat,
      lstat: stat,
      async readlink(p: string): Promise<string> {
        throw errno('ENOENT', p);
      },
      async symlink(_t: string, p: string) {
        throw errno('EPERM', p);
      },
      async chmod() {},
    },
  };
}

async function collect(body?: AsyncIterableIterator<Uint8Array> | Uint8Array[]): Promise<Uint8Array | undefined> {
  if (!body) return undefined;
  const parts: Uint8Array[] = [];
  for await (const c of body as AsyncIterable<Uint8Array>) parts.push(c);
  const n = parts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) (out.set(p, o), (o += p.length));
  return out;
}

/** isomorphic-git HTTP client routed through the native HTTP plugin (token from Keychain). */
export function gitHttp(keyId?: string | null) {
  return {
    async request(req: { url: string; method?: string; headers?: Record<string, string>; body?: AsyncIterableIterator<Uint8Array> }) {
      const body = await collect(req.body);
      const r = await Http.request({
        url: req.url,
        method: (req.method as 'GET' | 'POST') ?? 'GET',
        headers: req.headers,
        bodyBase64: body ? b64(body) : undefined,
        responseType: 'base64',
        auth: keyId ? { keyId, basicUser: 'x-access-token' } : undefined,
        timeoutMs: 300_000,
      });
      const data = unb64(r.body);
      return {
        url: req.url, method: req.method, statusCode: r.status, statusMessage: String(r.status), headers: r.headers,
        body: (async function* () {
          yield data;
        })(),
      };
    },
  };
}

export async function runGit(folderId: string, cwd: string, args: string[], keyId: string | null, author: { name: string; email: string }): Promise<string> {
  const git = (await import('isomorphic-git')).default;
  const fs = folderFs(folderId);
  const dir = '/' + cwd;
  const http = gitHttp(keyId);
  const [sub, ...rest] = args;
  const onProgress = undefined;
  switch (sub) {
    case 'init':
      await git.init({ fs, dir });
      return `Initialised empty repository in ${dir}`;
    case 'clone': {
      const url = rest[0];
      if (!url) throw new AppError('invalidArgument', 'usage: git clone <https-url> [folder]');
      const name = rest[1] ?? url.split('/').pop()!.replace(/\.git$/, '');
      const target = `${dir.replace(/\/$/, '')}/${name}`;
      if ((await Files.stat({ folderId, path: normalizeRel(target) })).entry) throw new AppError('nameCollision', `${name} already exists.`);
      await Files.mkdir({ folderId, path: normalizeRel(target) });
      await git.clone({ fs, http, dir: target, url, singleBranch: true, depth: 50, onProgress });
      return `Cloned into ${name}`;
    }
    case 'status': {
      const m = await git.statusMatrix({ fs, dir });
      const lines = m
        .filter(([, h, w, s]) => !(h === 1 && w === 1 && s === 1))
        .map(([f, h, w, s]) => `${h === 0 ? (s ? 'A ' : '??') : w === 0 ? 'D ' : s === 2 ? 'M ' : ' M'} ${f}`);
      const branch = await git.currentBranch({ fs, dir }).catch(() => null);
      return `On branch ${branch ?? '(detached)'}\n${lines.join('\n') || 'nothing to commit, working tree clean'}`;
    }
    case 'add': {
      if (!rest.length) throw new AppError('invalidArgument', 'usage: git add <path>|.');
      if (rest[0] === '.') {
        for (const [f, , w] of await git.statusMatrix({ fs, dir })) w === 0 ? await git.remove({ fs, dir, filepath: f }) : await git.add({ fs, dir, filepath: f });
      } else for (const f of rest) await git.add({ fs, dir, filepath: f });
      return 'Staged.';
    }
    case 'commit': {
      const i = rest.indexOf('-m');
      const message = i >= 0 ? rest[i + 1] : '';
      if (!message) throw new AppError('invalidArgument', 'usage: git commit -m "message"');
      const sha = await git.commit({ fs, dir, message, author });
      return `[${sha.slice(0, 7)}] ${message}`;
    }
    case 'log': {
      const l = await git.log({ fs, dir, depth: Number(rest[0]?.replace(/^-/, '')) || 10 });
      return l.map((c) => `${c.oid.slice(0, 7)} ${c.commit.author.name}: ${c.commit.message.split('\n')[0]}`).join('\n');
    }
    case 'branch':
      return (await git.listBranches({ fs, dir })).join('\n');
    case 'checkout':
      await git.checkout({ fs, dir, ref: rest[0] });
      return `Switched to ${rest[0]}`;
    case 'pull':
      await git.pull({ fs, http, dir, author, singleBranch: true });
      return 'Pulled.';
    case 'push': {
      if (!keyId) throw new AppError('invalidApiKey', 'Add a Git token in Settings → Plugins → GitHub to push.');
      const r = await git.push({ fs, http, dir, remote: rest[0] ?? 'origin', ref: rest[1] });
      return r.ok ? 'Pushed.' : `Push failed: ${r.error ?? 'unknown'}`;
    }
    case 'remote':
      if (rest[0] === 'add') {
        await git.addRemote({ fs, dir, remote: rest[1], url: rest[2] });
        return `Added remote ${rest[1]}`;
      }
      return (await git.listRemotes({ fs, dir })).map((r) => `${r.remote}\t${r.url}`).join('\n');
    case 'diff': {
      const m = await git.statusMatrix({ fs, dir });
      return m.filter(([, h, w, s]) => h !== w || w !== s).map(([f]) => `changed: ${f}`).join('\n') || 'No changes.';
    }
    default:
      return 'git commands: init, clone, status, add, commit, log, branch, checkout, pull, push, remote, diff';
  }
}
