import type { ToolDef } from '../types';
import { obj, ok, str, fail } from '../types';
import { contextRepo } from '@/database/repos/context';
import { messagesRepo } from '@/database/repos/chats';
import { bm25 } from '../../context-engine/retrieval';

export const memoryTools: ToolDef[] = [
  {
    name: 'memory_remember', title: 'Remember', source: 'memory', tier: 'reversible', renderer: 'text',
    description: 'Save a durable instruction, preference, decision or project fact to long-term memory. Use global scope only for things that apply to all chats.',
    parameters: obj({ content: str('What to remember, self-contained'), kind: str('Kind', { enum: ['instruction', 'preference', 'fact', 'decision', 'project'] }), scope: str('Scope', { enum: ['chat', 'global'] }) }, ['content', 'kind']),
    describe: (a) => `Remember: ${String(a.content).slice(0, 80)}`,
    handler: async (a, c) => {
      const id = await contextRepo.addMemory({ scope: (a.scope as 'chat' | 'global') ?? 'chat', chatId: a.scope === 'global' ? null : c.chatId, kind: a.kind as never, content: String(a.content) });
      return ok(`Saved to memory (${id}).`);
    },
  },
  {
    name: 'memory_recall', title: 'Search history', source: 'memory', tier: 'read', renderer: 'text',
    description: 'Search the full original conversation history of this chat (including messages that were summarised) and long-term memory.',
    parameters: obj({ query: str('What to look for') }, ['query']),
    describe: (a) => `Search history for “${a.query}”`,
    handler: async (a, c) => {
      const msgs = (await messagesRepo.list(c.chatId)).filter((m) => m.role !== 'tool' && m.content);
      const mem = await contextRepo.memory(c.chatId);
      const ranked = bm25([...msgs.map((m) => ({ id: m.id, text: m.content })), ...mem.map((m) => ({ id: m.id, text: m.content }))], String(a.query)).slice(0, 6);
      if (!ranked.length) return fail('Nothing relevant found in this chat’s history.');
      const lines = ranked.map((r) => {
        const m = msgs.find((x) => x.id === r.id);
        if (m) return `[${new Date(m.createdAt).toLocaleString()} · ${m.role}] ${m.content.slice(0, 800)}`;
        return `[memory] ${mem.find((x) => x.id === r.id)?.content}`;
      });
      return ok(lines.join('\n\n'));
    },
  },
];
