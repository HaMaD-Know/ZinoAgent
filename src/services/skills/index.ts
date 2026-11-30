import { parse as parseYaml } from 'yaml';
import { db, j, pj } from '@/database/db';
import { uid, now } from '@/lib/id';
import { events } from '@/lib/events';
import { AppError } from '@/lib/errors';
import { bm25 } from '../context-engine/retrieval';
import { estimateTokens } from '../context-engine/tokenizer';
import { transport } from '@/providers/transport';
import { fileManager } from '../file-manager';
import type { ChatSettings } from '@/types';

export type SkillActivation = 'always' | 'auto' | 'manual';

export interface Skill {
  id: string;
  name: string;
  description: string;
  body: string;
  source: string;
  enabled: boolean;
  activation: SkillActivation;
  builtin: boolean;
  meta: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
}

/** Parses the standard SKILL.md format: YAML front matter (name, description) + Markdown body. */
export function parseSkillMarkdown(md: string, fallbackName = 'skill'): { name: string; description: string; body: string; meta: Record<string, unknown> } {
  const m = md.match(/^﻿?---\s*\r?\n([\s\S]*?)\r?\n---\s*\r?\n?([\s\S]*)$/);
  let meta: Record<string, unknown> = {};
  let body = md;
  if (m) {
    try {
      const y = parseYaml(m[1]);
      if (y && typeof y === 'object') meta = y as Record<string, unknown>;
    } catch (e) {
      throw new AppError('unsupportedFormat', `SKILL.md front matter is not valid YAML: ${(e as Error).message}`);
    }
    body = m[2];
  }
  const name = String(meta.name ?? '').trim() || (body.match(/^#\s+(.+)$/m)?.[1] ?? fallbackName).trim();
  const description = String(meta.description ?? '').trim() || body.replace(/^#.*$/m, '').trim().split(/\n\s*\n/)[0]?.slice(0, 300) || name;
  if (!body.trim()) throw new AppError('unsupportedFormat', 'The skill has no instructions.');
  return { name: name.slice(0, 80), description: description.slice(0, 1000), body: body.trim(), meta };
}

interface Row {
  id: string; name: string; description: string; body: string; source: string; enabled: number; activation: string; builtin: number;
  meta_json: string; created_at: number; updated_at: number;
}
const toSkill = (r: Row): Skill => ({
  id: r.id, name: r.name, description: r.description, body: r.body, source: r.source, enabled: !!r.enabled,
  activation: r.activation as SkillActivation, builtin: !!r.builtin, meta: pj(r.meta_json, {}), createdAt: r.created_at, updatedAt: r.updated_at,
});

const BUILTINS: { name: string; description: string; body: string }[] = [
  {
    name: 'File organiser',
    description: 'Organise, rename, de-duplicate or tidy files and folders in the authorised folder.',
    body: `When organising files:
1. First call files_list or files_search to see what exists. Never guess paths.
2. Propose the target structure in one short list before moving anything with many items.
3. Use files_create_folder, files_move and files_rename. Never delete; use files_trash only when the user asked and it can be undone.
4. Report what changed and remind the user that every operation can be undone from the journal.`,
  },
  {
    name: '3D asset prep',
    description: 'Inspect, edit, recolour, transform or prepare 3D models (GLB/GLTF/OBJ) for printing, games or display.',
    body: `For 3D work:
- Open the model with scene_open, then scene_list_nodes before editing.
- Use scene_set_material for colour/metalness/roughness, scene_set_transform for position/rotation/scale (units are scene units; GLB uses metres).
- Never overwrite originals: scene_save creates a new version linked to the original.
- Report polygon counts from scene_stats when quality matters. Do not reduce quality unless asked.`,
  },
  {
    name: 'Code helper',
    description: 'Write, explain, debug or review code and scripts; use the terminal for running JavaScript.',
    body: `For code tasks:
- Prefer small, complete, runnable snippets.
- To run JavaScript use terminal_run with "js <file>" or "js -e '<code>'". Python needs the optional runtime ("python" in the terminal).
- Save files with files_write only when the user asked; never overwrite existing files.`,
  },
];

export const skills = {
  async list(): Promise<Skill[]> {
    return (await db().query<Row>('SELECT * FROM skills ORDER BY builtin DESC, name COLLATE NOCASE')).map(toSkill);
  },
  async get(id: string) {
    const r = await db().query<Row>('SELECT * FROM skills WHERE id = ?', [id]);
    return r[0] ? toSkill(r[0]) : null;
  },
  async seed() {
    const n = (await db().query<{ n: number }>('SELECT COUNT(*) AS n FROM skills WHERE builtin = 1'))[0]?.n ?? 0;
    if (n > 0) return;
    for (const b of BUILTINS) await this.create({ ...b, source: 'built-in', builtin: true });
  },
  async create(s: { name: string; description: string; body: string; source: string; builtin?: boolean; activation?: SkillActivation; meta?: Record<string, unknown>; files?: Record<string, string> }) {
    const id = uid('skill');
    const t = now();
    await db().transaction([
      {
        sql: 'INSERT INTO skills(id,name,description,body,source,enabled,activation,builtin,meta_json,created_at,updated_at) VALUES (?,?,?,?,?,1,?,?,?,?,?)',
        params: [id, s.name, s.description, s.body, s.source, s.activation ?? 'auto', s.builtin ? 1 : 0, j({ ...(s.meta ?? {}), hasResources: Object.keys(s.files ?? {}).length > 0 }), t, t],
      },
      ...Object.entries(s.files ?? {}).map(([path, content]) => ({ sql: 'INSERT INTO skill_files(skill_id,path,content) VALUES (?,?,?)', params: [id, path, content] })),
    ]);
    events.emit('skills:changed', undefined);
    return id;
  },
  async update(id: string, patch: Partial<Pick<Skill, 'name' | 'description' | 'body' | 'enabled' | 'activation'>>) {
    const cols: [string, string | number][] = [];
    if (patch.name !== undefined) cols.push(['name', patch.name]);
    if (patch.description !== undefined) cols.push(['description', patch.description]);
    if (patch.body !== undefined) cols.push(['body', patch.body]);
    if (patch.enabled !== undefined) cols.push(['enabled', patch.enabled ? 1 : 0]);
    if (patch.activation !== undefined) cols.push(['activation', patch.activation]);
    if (!cols.length) return;
    await db().run(`UPDATE skills SET ${cols.map(([c]) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, [...cols.map(([, v]) => v), now(), id]);
    events.emit('skills:changed', undefined);
  },
  async remove(id: string) {
    await db().run('DELETE FROM skills WHERE id = ?', [id]);
    events.emit('skills:changed', undefined);
  },
  async files(id: string): Promise<{ path: string; content: string }[]> {
    return db().query('SELECT path, content FROM skill_files WHERE skill_id = ? ORDER BY path', [id]);
  },

  async importMarkdown(md: string, source: string, files: Record<string, string> = {}) {
    const p = parseSkillMarkdown(md, source.split('/').pop()?.replace(/\.md$/i, ''));
    const activation = (['always', 'auto', 'manual'] as const).find((a) => a === p.meta.activation) ?? 'auto';
    return this.create({ name: p.name, description: p.description, body: p.body, source, activation, meta: p.meta, files });
  },

  /** Imports SKILL.md (or a folder containing it plus text resources) from the authorised folder. */
  async importFromFolder(folderId: string, path: string) {
    const st = await fileManager.stat(folderId, path);
    if (!st) throw new AppError('notFound', `${path} not found.`);
    if (!st.isDir) return this.importMarkdown((await fileManager.readText(folderId, path)).text, `files:${path}`);
    const entries = await fileManager.list(folderId, path, true, 200);
    const skillFile = entries.find((e) => /(^|\/)SKILL\.md$/i.test(e.path));
    if (!skillFile) throw new AppError('unsupportedFormat', 'That folder has no SKILL.md.');
    const files: Record<string, string> = {};
    for (const e of entries) {
      if (e.isDir || e.path === skillFile.path || e.size > 200_000) continue;
      try {
        files[e.path.slice(path.length).replace(/^\//, '')] = (await fileManager.readText(folderId, e.path)).text;
      } catch {
        /* binary resources are skipped */
      }
    }
    return this.importMarkdown((await fileManager.readText(folderId, skillFile.path)).text, `files:${path}`, files);
  },

  /** Imports from an https URL to a SKILL.md, or a GitHub tree/blob URL. Content is data, never executed. */
  async importFromUrl(url: string) {
    let u = url.trim();
    const gh = u.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+)\/(?:blob|tree)\/([^/]+)\/(.+)$/);
    if (gh) {
      const path = gh[4].endsWith('.md') ? gh[4] : `${gh[4].replace(/\/$/, '')}/SKILL.md`;
      u = `https://raw.githubusercontent.com/${gh[1]}/${gh[2]}/${gh[3]}/${path}`;
    }
    if (!/^https:\/\//.test(u)) throw new AppError('invalidArgument', 'Use an https:// link to a SKILL.md file or GitHub folder.');
    const r = await transport().request({ url: u, timeoutMs: 30_000 });
    if (r.status !== 200) throw new AppError('network', `Could not download the skill (HTTP ${r.status}).`);
    if (r.body.length > 300_000) throw new AppError('unsupportedFormat', 'The skill file is too large.');
    return this.importMarkdown(r.body, url);
  },

  /**
   * Skills to inject for this turn: “always” skills, skills enabled for the chat, and — for
   * “auto” skills — those whose description matches the user's request.
   */
  async active(chat: ChatSettings, query: string): Promise<Skill[]> {
    const all = (await this.list()).filter((s) => s.enabled);
    const chatEnabled = new Set(chat.enabledSkills ?? []);
    const chosen = all.filter((s) => s.activation === 'always' || chatEnabled.has(s.id));
    const auto = all.filter((s) => s.activation === 'auto' && !chosen.includes(s));
    if (auto.length && query.trim()) {
      const ranked = bm25(auto.map((s) => ({ id: s.id, text: `${s.name} ${s.description}` })), query);
      for (const r of ranked.slice(0, 2)) if (r.score > 1.2) chosen.push(auto.find((s) => s.id === r.id)!);
    }
    return chosen;
  },

  promptBlock(active: Skill[]): string {
    if (!active.length) return '';
    return (
      '\n\n# Active skills\n' +
      active.map((s) => `## ${s.name}\n${s.body}${s.meta.hasResources ? '\n(Resources available via skill_read_resource.)' : ''}`).join('\n\n')
    );
  },
  tokenCount: (active: Skill[]) => estimateTokens(skills.promptBlock(active)),
};
