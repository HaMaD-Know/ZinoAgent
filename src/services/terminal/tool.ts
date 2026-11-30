import type { ToolDef } from '../tools/types';
import { obj, ok, str, fail } from '../tools/types';
import { execute } from './index';
import { tokenizeCommand } from './tokenize';

const READ_ONLY = new Set(['ls', 'pwd', 'tree', 'cat', 'head', 'tail', 'grep', 'find', 'du', 'sha256', 'help', 'history', 'journal', 'folders', 'assets', 'skills', 'plugins', 'mcp', 'sysinfo', 'echo', 'cd']);
const REVERSIBLE = new Set(['mkdir', 'touch', 'write', 'cp', 'mv', 'undo', 'js', 'node', 'python', 'python3', 'view', 'open', 'serve', 'folder']);

/** Tier per command: reads auto, reversible auto, anything else (rm, git push, curl, plugins) confirms. */
export function terminalTier(line: string) {
  let argv: string[];
  try {
    argv = tokenizeCommand(line);
  } catch {
    return 'confirm' as const;
  }
  const c = argv[0];
  if (c === 'git') return ['status', 'log', 'branch', 'diff', 'remote'].includes(argv[1]) && argv[2] !== 'add' ? ('read' as const) : ('confirm' as const);
  if (READ_ONLY.has(c)) return 'read' as const;
  if (REVERSIBLE.has(c)) return 'reversible' as const;
  return 'confirm' as const;
}

export const terminalTool: ToolDef = {
  name: 'terminal_run',
  title: 'Run terminal command',
  source: 'terminal',
  renderer: 'terminal',
  privateResult: true,
  tier: (a) => terminalTier(String(a.command ?? '')),
  description:
    'Run one command in this chat’s sandboxed workspace shell (shown live in the Terminal tab). Not bash: iPadOS cannot run native programs. ' +
    'Commands: ls, cd, pwd, tree, cat, head, tail, grep, find, du, mkdir, touch, write, cp, mv, rm (to trash), undo, sha256, ' +
    'js -e "<code>" / js <file>, python -e "<code>", git <init|clone|status|add|commit|log|pull|push>, curl <url>, open <url|file>, serve <file.html>, view <3d-or-image-file>, help.',
  parameters: obj({ command: str('A single command line') }, ['command']),
  describe: (a) => `$ ${String(a.command).slice(0, 140)}`,
  handler: async (a, c) => {
    try {
      const out = await execute(c.chatId, String(a.command), 'ai');
      return ok(out.length > 30_000 ? out.slice(0, 30_000) + '\n…(truncated)' : out || '(no output)');
    } catch (e) {
      return fail((e as Error).message);
    }
  },
};
