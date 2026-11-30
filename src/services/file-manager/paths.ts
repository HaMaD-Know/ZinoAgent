import { AppError } from '@/lib/errors';

/**
 * Normalises a folder-relative path. Rejects absolute escapes and `..` that leave the root.
 * Returns '' for the root. Output never starts or ends with '/'.
 */
export function normalizeRel(input: string, cwd = ''): string {
  if (input.includes('\0')) throw new AppError('pathOutsideScope', 'Invalid path.');
  const raw = input.trim();
  const base = raw.startsWith('/') || raw.startsWith('~') ? [] : splitParts(cwd);
  const parts = [...base];
  for (const p of splitParts(raw.replace(/^~\/?/, ''))) {
    if (p === '.') continue;
    if (p === '..') {
      if (parts.length === 0) throw new AppError('pathOutsideScope', `Path “${input}” leaves the authorised folder.`);
      parts.pop();
      continue;
    }
    parts.push(p);
  }
  return parts.join('/');
}

function splitParts(p: string): string[] {
  return p.split(/[\\/]+/).filter((x) => x.length > 0);
}

export const dirname = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
export const basename = (p: string) => (p.includes('/') ? p.slice(p.lastIndexOf('/') + 1) : p);
export const join = (...ps: string[]) => ps.filter(Boolean).join('/').replace(/\/+/g, '/');
export function extname(p: string): string {
  const b = basename(p);
  const i = b.lastIndexOf('.');
  return i > 0 ? b.slice(i + 1).toLowerCase() : '';
}

const INVALID_NAME = /[\\/:*?"<>|\0]/;
export function validateName(name: string): void {
  if (!name || name === '.' || name === '..' || INVALID_NAME.test(name) || name.length > 255)
    throw new AppError('invalidArgument', `“${name}” is not a valid file name.`);
}

/** Returns a non-colliding name like "file (2).png". */
export function uniqueName(name: string, exists: (n: string) => boolean): string {
  if (!exists(name)) return name;
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let i = 2; i < 10000; i++) {
    const n = `${stem} (${i})${ext}`;
    if (!exists(n)) return n;
  }
  throw new AppError('nameCollision', 'Could not find a free name.');
}

export const FILE_TYPES: Record<string, string[]> = {
  image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'heif', 'bmp', 'tiff', 'svg'],
  model3d: ['glb', 'gltf', 'obj', 'fbx', 'stl', 'usdz', 'usd', 'ply', '3mf', 'blend'],
  video: ['mp4', 'mov', 'm4v', 'webm', 'avi', 'mkv'],
  pdf: ['pdf'],
  document: ['pdf', 'doc', 'docx', 'txt', 'md', 'rtf', 'pages', 'odt'],
  code: ['js', 'ts', 'tsx', 'jsx', 'py', 'swift', 'json', 'html', 'css', 'md', 'yml', 'yaml', 'sh', 'c', 'cpp', 'h', 'java', 'kt', 'go', 'rs'],
  audio: ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg'],
  archive: ['zip', 'tar', 'gz', '7z', 'rar'],
  model: ['gguf', 'mlmodelc', 'mlpackage', 'safetensors'],
};

export function fileTypeOf(path: string): string {
  const e = extname(path);
  for (const [k, v] of Object.entries(FILE_TYPES)) if (k !== 'document' && v.includes(e)) return k;
  if (FILE_TYPES.document.includes(e)) return 'document';
  return 'other';
}

export const TEXT_EXTS = new Set([
  'txt', 'md', 'markdown', 'json', 'csv', 'tsv', 'xml', 'html', 'htm', 'css', 'js', 'mjs', 'ts', 'tsx', 'jsx',
  'py', 'swift', 'yml', 'yaml', 'toml', 'ini', 'sh', 'c', 'cpp', 'h', 'hpp', 'java', 'kt', 'go', 'rs', 'rb',
  'php', 'sql', 'log', 'gltf', 'obj', 'svg', 'env', 'gitignore', 'lock',
]);
