import { describe, expect, it, beforeEach } from 'vitest';
import { registerBuiltinTools } from '@/services/tools/builtin';
import { toolRegistry, validateArgs } from '@/services/tools/registry';
import { plugins } from '@/services/plugins';
import { validateManifest, buildRequest } from '@/services/plugins/manifest';
import { BUILTIN_PLUGINS } from '@/services/plugins/builtin';
import { terminalTier } from '@/services/terminal/tool';
import { execute } from '@/services/terminal';
import { fileManager } from '@/services/file-manager';
import { tokenizeCommand } from '@/services/terminal/tokenize';
import { normalizeRel, uniqueName } from '@/services/file-manager/paths';
import { chatsRepo } from '@/database/repos/chats';

const RENDERERS = ['text', 'files', 'image', 'model3d', 'video', 'terminal', 'browser', 'json', 'diff'];

describe('tool registry wiring (nothing half-connected)', () => {
  beforeEach(async () => {
    registerBuiltinTools();
    await plugins.init();
  });
  it('every tool has a handler, schema, tier, renderer and description', () => {
    const all = toolRegistry.all();
    expect(all.length).toBeGreaterThan(35);
    const names = new Set<string>();
    for (const t of all) {
      expect(names.has(t.name)).toBe(false);
      names.add(t.name);
      expect(t.name).toMatch(/^[a-z][a-z0-9_]{1,63}$/);
      expect(typeof t.handler).toBe('function');
      expect(typeof t.describe).toBe('function');
      expect(t.description.length).toBeGreaterThan(10);
      expect(RENDERERS).toContain(t.renderer);
      expect((t.parameters as { type: string }).type).toBe('object');
      const tier = typeof t.tier === 'function' ? t.tier({}) : t.tier;
      expect(['read', 'reversible', 'confirm', 'online-consent']).toContain(tier);
      for (const r of ((t.parameters as { required?: string[] }).required ?? []))
        expect(Object.keys((t.parameters as { properties: object }).properties)).toContain(r);
    }
    for (const fam of ['files_', 'memory_', 'image_generate', 'model3d_generate', 'video_generate', 'terminal_run', 'browser_', 'scene_', 'skill_', 'github_', 'cloudflare_'])
      expect([...names].some((n) => n.startsWith(fam))).toBe(true);
  });
  it('destructive operations always require confirmation', () => {
    expect(toolRegistry.get('files_trash')!.tier).toBe('confirm');
    expect(terminalTier('rm a.txt')).toBe('confirm');
    expect(terminalTier('git push')).toBe('confirm');
    expect(terminalTier('ls -la')).toBe('read');
    expect(terminalTier('mkdir x')).toBe('reversible');
    const move = toolRegistry.get('files_move')!;
    expect(typeof move.tier === 'function' && move.tier({ paths: Array(30).fill('x') })).toBe('confirm');
  });
  it('validates arguments', () => {
    const t = toolRegistry.get('files_rename')!;
    expect(validateArgs(t.parameters, { path: 'a' })).toMatch(/new_name/);
    expect(validateArgs(t.parameters, { path: 'a', new_name: 3 })).toMatch(/string/);
    expect(validateArgs(t.parameters, { path: 'a', new_name: 'b', evil: 1 })).toMatch(/Unknown/);
    expect(validateArgs(t.parameters, { path: 'a', new_name: 'b' })).toBeNull();
  });
});

describe('paths & safety', () => {
  it('rejects escapes from the authorised folder', () => {
    expect(normalizeRel('a/b/../c')).toBe('a/c');
    expect(() => normalizeRel('../../etc/passwd')).toThrow(/leaves/);
    expect(() => normalizeRel('..', 'a')).not.toThrow();
    expect(normalizeRel('/x', 'deep/dir')).toBe('x');
    expect(uniqueName('car.glb', (n) => n === 'car.glb' || n === 'car (2).glb')).toBe('car (3).glb');
  });
  it('tokenizes shell lines', () => {
    expect(tokenizeCommand(`write "my file.txt" 'a b' c\\ d`)).toEqual(['write', 'my file.txt', 'a b', 'c d']);
  });
});

describe('terminal + file journal (web preview virtual folder)', () => {
  it('runs file commands, never overwrites, and undoes', async () => {
    await fileManager.refreshFolders();
    const chat = await chatsRepo.create();
    await execute(chat.id, 'mkdir cars');
    await execute(chat.id, 'write cars/list.txt "Twin Mill"');
    expect(await execute(chat.id, 'cat cars/list.txt')).toBe('Twin Mill');
    await expect(execute(chat.id, 'write cars/list.txt again')).rejects.toThrow(/already exists|never overwrites/);
    await execute(chat.id, 'cd cars');
    expect(await execute(chat.id, 'pwd')).toBe('/cars');
    await execute(chat.id, 'rm list.txt');
    expect(await execute(chat.id, 'ls')).toBe('(empty)');
    await execute(chat.id, 'undo');
    expect(await execute(chat.id, 'ls')).toContain('list.txt');
    await expect(execute(chat.id, 'cat ../../../etc/passwd')).rejects.toThrow(/leaves/);
    expect(await execute(chat.id, 'find / -name "*.txt"')).toContain('cars/list.txt');
  });
});

describe('plugin manifests', () => {
  it('validates built-ins and rejects bad manifests', () => {
    for (const m of BUILTIN_PLUGINS) expect(validateManifest(m).id).toBe(m.id);
    expect(() => validateManifest({ schema: 'zino-plugin/1', id: 'x', name: 'X', baseUrl: 'http://evil.com', tools: [] })).toThrow();
    expect(() => validateManifest({ ...BUILTIN_PLUGINS[0], tools: [{ ...BUILTIN_PLUGINS[0].tools[0], name: 'Bad-Name' }] })).toThrow(/invalid/);
  });
  it('builds requests from templates', () => {
    const gh = BUILTIN_PLUGINS[0];
    const r = buildRequest(gh, gh.tools.find((t) => t.name === 'get_file')!, { owner: 'a b', repo: 'r', path: 'x/y.md', ref: 'main' });
    expect(r.url).toBe('https://api.github.com/repos/a%20b/r/contents/x%2Fy.md?ref=main');
    const c = buildRequest(gh, gh.tools.find((t) => t.name === 'create_issue')!, { owner: 'o', repo: 'r', title: 'T', body: 'B' });
    expect(c.method).toBe('POST');
    expect(JSON.parse(c.body!)).toEqual({ title: 'T', body: 'B' });
  });
  it('installs a user manifest and registers its tools + terminal command', async () => {
    registerBuiltinTools();
    await plugins.installManifest({
      schema: 'zino-plugin/1', id: 'weather', name: 'Weather', baseUrl: 'https://api.example.com',
      tools: [{ name: 'forecast', description: 'Get a forecast', method: 'GET', path: '/forecast/{city}', parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] } }],
    });
    const t = toolRegistry.get('weather_forecast');
    expect(t?.tier).toBe('read');
    await plugins.setEnabled('weather', false);
    expect(toolRegistry.get('weather_forecast')).toBeUndefined();
  });
});
