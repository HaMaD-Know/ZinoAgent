import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@/types';
import { planBatches, atomicUnits } from '@/services/context-engine/batching';
import { extractCritical, verifySummary, preserveMissing } from '@/services/context-engine/verify';
import { bm25, isComplexQuery } from '@/services/context-engine/retrieval';
import { estimateTokens, estimatingCounter } from '@/services/context-engine/tokenizer';
import { assembleContext, compact, loadContextState } from '@/services/context-engine/engine';
import { chatsRepo, messagesRepo } from '@/database/repos/chats';
import { DEFAULT_SETTINGS } from '@/services/settings';

const msg = (i: number, role: ChatMessage['role'], content: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id: `m${i}`, chatId: 'c', role, content, createdAt: i, ...extra,
});

describe('adaptive batching', () => {
  it('never splits a tool call from its results', () => {
    const ms = [
      msg(1, 'user', 'list files'),
      msg(2, 'assistant', '', { toolCalls: [{ id: 'a', name: 'files_list', arguments: {} }, { id: 'b', name: 'files_stat', arguments: {} }] }),
      msg(3, 'tool', 'x', { toolCallId: 'a' }),
      msg(4, 'tool', 'y', { toolCallId: 'b' }),
      msg(5, 'assistant', 'done'),
    ];
    expect(atomicUnits(ms).map((u) => u.length)).toEqual([1, 3, 1]);
    const { batches } = planBatches(ms, { target: 2, contextLimit: 4000, mode: 'adaptive', tokenOf: () => 200 });
    for (const b of batches) {
      const ids = b.messages.map((m) => m.id);
      if (ids.includes('m2')) expect(ids).toEqual(expect.arrayContaining(['m3', 'm4']));
    }
  });

  it('adapts batch size to message length', () => {
    const small = Array.from({ length: 20 }, (_, i) => msg(i, i % 2 ? 'assistant' : 'user', 'ok'));
    const big = Array.from({ length: 20 }, (_, i) => msg(i, i % 2 ? 'assistant' : 'user', 'x'.repeat(4000)));
    const tokenOf = (m: ChatMessage) => estimateTokens(m.content);
    const s = planBatches(small, { target: 5, contextLimit: 8000, mode: 'adaptive', tokenOf });
    const b = planBatches(big, { target: 5, contextLimit: 8000, mode: 'adaptive', tokenOf });
    const avg = (x: typeof s) => x.batches.reduce((a, y) => a + y.messages.length, 0) / Math.max(1, x.batches.length);
    expect(avg(s)).toBeGreaterThan(avg(b));
    for (const batch of b.batches) expect(batch.tokens).toBeLessThanOrEqual(Math.floor(8000 * 0.18) + 1200);
  });
});

describe('summary verification', () => {
  const ms = [
    msg(1, 'user', 'My project is called Redline Garage. Always export models as GLB. The budget is 2,500 dollars.'),
    msg(2, 'assistant', 'Noted. I saved car_v2.glb and https://example.com/spec.pdf. Next step: retopology still pending.'),
  ];
  it('detects dropped names, numbers and files', () => {
    const items = extractCritical(ms);
    expect(items.files).toEqual(expect.arrayContaining(['car_v2.glb']));
    expect(items.numbers.join(' ')).toContain('2,500');
    const bad = verifySummary(items, 'User has a garage project.');
    expect(bad.ok).toBe(false);
    expect(bad.missing.length).toBeGreaterThan(2);
    const good = verifySummary(
      items,
      'FACTS: Project Redline Garage; budget 2,500 dollars.\nUSER INSTRUCTIONS: always export models as GLB.\nFILES: car_v2.glb, https://example.com/spec.pdf\nOPEN TASKS: retopology still pending (next step).',
    );
    expect(good.missing).toEqual([]);
    expect(good.ok).toBe(true);
  });
  it('preserves missing originals verbatim as a last resort', () => {
    const items = extractCritical(ms);
    const v = verifySummary(items, 'Garage stuff.');
    const repaired = preserveMissing(ms, 'Garage stuff.', v.missing);
    expect(verifySummary(items, repaired).ok).toBe(true);
  });
});

describe('retrieval', () => {
  it('ranks relevant summaries and detects complex queries', () => {
    const r = bm25(
      [
        { id: 'a', text: 'We discussed the Hot Wheels Twin Mill model and its wheels' },
        { id: 'b', text: 'Budget planning for the kitchen' },
      ],
      'twin mill wheels',
    );
    expect(r[0].id).toBe('a');
    expect(isComplexQuery('What exactly did I say earlier about the wheels?')).toBe(true);
    expect(isComplexQuery('hi')).toBe(false);
  });
});

describe('assembly and compaction (end to end with SQLite)', () => {
  it('compacts older history, keeps originals and frees context', async () => {
    const chat = await chatsRepo.create();
    for (let i = 0; i < 30; i++) {
      await messagesRepo.add({
        chatId: chat.id,
        role: i % 2 ? 'assistant' : 'user',
        content: i === 2 ? 'Remember: the Twin Mill file is twin_mill.glb and the scale is 1:64.' : `Message ${i} ` + 'lorem ipsum dolor sit amet '.repeat(20),
      });
    }
    const counter = estimatingCounter('generic');
    const settings = { ...DEFAULT_SETTINGS.context, keepRecent: 4, reserveForOutput: 256 };
    let st = await loadContextState(chat.id);
    const before = await assembleContext({ chatId: chat.id, systemPrompt: 'sys', toolsTokens: 0, ...st, contextLimit: 4000, counter, settings, retrievalDepth: 2 });
    expect(before.needsCompaction).toBe(true);

    // Deterministic fake summariser: keeps key literals from the transcript.
    const complete = async (_s: string, user: string) => {
      if (user.startsWith('ORIGINAL:')) return '{"ok": true, "problems": []}';
      const keep = user.match(/twin_mill\.glb|1:64|Twin Mill|Message \d+/g) ?? [];
      return `FACTS:\n- ${[...new Set(keep)].join(', ')}`;
    };
    const rep = await compact({ chatId: chat.id, ...st, contextLimit: 4000, counter, settings, complete });
    expect(rep.batchesCreated).toBeGreaterThan(0);

    st = await loadContextState(chat.id);
    expect(st.messages.length).toBe(30); // originals preserved
    expect(st.summaries.length).toBeGreaterThan(0);
    for (const s of st.summaries) expect(s.originalMessageIds.length).toBeGreaterThan(0);
    const after = await assembleContext({ chatId: chat.id, systemPrompt: 'sys', toolsTokens: 0, ...st, contextLimit: 4000, counter, settings, retrievalDepth: 2 });
    expect(after.breakdown.total).toBeLessThan(before.breakdown.total);
    expect(after.breakdown.summarizedMessageCount).toBeGreaterThan(0);

    // A complex question restores the original batch verbatim.
    await messagesRepo.add({ chatId: chat.id, role: 'user', content: 'What exactly did I say earlier about the Twin Mill file and scale?' });
    st = await loadContextState(chat.id);
    const recall = await assembleContext({ chatId: chat.id, systemPrompt: 'sys', toolsTokens: 0, ...st, contextLimit: 8000, counter, settings, retrievalDepth: 2 });
    expect(recall.breakdown.retrievedBatchIds.length).toBeGreaterThan(0);
    expect(recall.system).toContain('twin_mill.glb');
  });
});
