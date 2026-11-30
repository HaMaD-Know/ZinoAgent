import type { ChatMessage } from '@/types';
import type { AssembledContext, ContextBreakdown, MemoryRecord, Summary } from './types';
import { MESSAGE_OVERHEAD, type TokenCounter } from './tokenizer';
import { atomicUnits, planBatches } from './batching';
import { extractCritical, preserveMissing, verifySummary } from './verify';
import { judgePrompt, renderTranscript, repairPrompt, summaryPrompt } from './summarize';
import { bm25, isComplexQuery } from './retrieval';
import { contextRepo } from '@/database/repos/context';
import { messagesRepo } from '@/database/repos/chats';
import type { ContextSettings } from '../settings';
import { log } from '@/lib/log';

/** A model call used for summarisation/verification (same model the chat uses, or the local one). */
export type CompleteFn = (system: string, user: string, maxTokens: number) => Promise<string>;

export interface AssembleInput {
  chatId: string;
  systemPrompt: string;
  toolsTokens: number;
  messages: ChatMessage[];
  summaries: Summary[];
  memory: MemoryRecord[];
  contextLimit: number;
  counter: TokenCounter;
  settings: ContextSettings;
  thresholdOverride?: number;
  /** Retrieval depth from the effort level (number of original batches to restore for complex queries). */
  retrievalDepth: number;
}

async function tokensOf(m: ChatMessage, counter: TokenCounter): Promise<number> {
  if (m.tokenCount != null && (m.tokenExact || !counter.exact)) return m.tokenCount + MESSAGE_OVERHEAD;
  let text = m.content;
  if (m.toolCalls?.length) text += JSON.stringify(m.toolCalls);
  return (await counter.count(text)) + MESSAGE_OVERHEAD;
}

/** Keeps at least `keep` trailing messages, extended so tool-call groups are never split. */
export function recentWindow(messages: ChatMessage[], keep: number): number {
  const units = atomicUnits(messages);
  let count = 0;
  let start = messages.length;
  for (let u = units.length - 1; u >= 0 && count < keep; u--) {
    count += units[u].length;
    start -= units[u].length;
  }
  return Math.max(0, start);
}

const memoryBlock = (mem: MemoryRecord[]) =>
  mem.length ? `\n\n# Long-term memory (persistent instructions and facts)\n${mem.map((m) => `- [${m.kind}] ${m.content}`).join('\n')}` : '';

function summariesBlock(sums: Summary[]): string {
  if (!sums.length) return '';
  return (
    '\n\n# Earlier conversation (compressed; originals are stored and can be recalled)\n' +
    sums.map((s, i) => `## Part ${i + 1}${s.level > 1 ? ` (level ${s.level})` : ''}\n${s.content}`).join('\n\n')
  );
}

/**
 * Builds the prompt for the next model call. Recent messages stay verbatim, summarised batches are
 * represented by their summaries, and for complex questions the most relevant original batches are
 * restored in full. Never claims more context than the model's real limit.
 */
export async function assembleContext(i: AssembleInput): Promise<AssembledContext> {
  const { counter, settings } = i;
  const msgs = i.messages.filter((m) => m.status !== 'streaming' && !(m.role === 'assistant' && m.status === 'error' && !m.content));
  const reserved = Math.min(settings.reserveForOutput, Math.floor(i.contextLimit * 0.25));
  const usable = i.contextLimit - reserved;
  const threshold = i.thresholdOverride ?? settings.compactionThreshold;

  const summarizedIds = new Set(i.summaries.flatMap((s) => s.originalMessageIds));
  const query = [...msgs].reverse().find((m) => m.role === 'user')?.content ?? '';

  const recentStart = recentWindow(msgs, settings.keepRecent);
  const recent = msgs.slice(recentStart);
  const older = msgs.slice(0, recentStart);
  const olderUnsummarized = older.filter((m) => !summarizedIds.has(m.id));

  // Retrieval of original batches for complex queries.
  const retrieved: ChatMessage[] = [];
  const retrievedBatchIds: string[] = [];
  if (settings.retrieval === 'smart' && i.summaries.length && query) {
    const docs = i.summaries.map((s) => ({ id: s.id, text: s.content }));
    const ranked = bm25(docs, query);
    const complex = isComplexQuery(query);
    const top = ranked.filter((r, idx) => idx < i.retrievalDepth && (complex || r.score > 4));
    for (const r of top) {
      const s = i.summaries.find((x) => x.id === r.id)!;
      const orig = msgs.filter((m) => s.originalMessageIds.includes(m.id));
      if (orig.length) {
        retrieved.push(...orig);
        if (s.batchId) retrievedBatchIds.push(s.batchId);
        else retrievedBatchIds.push(s.id);
      }
    }
  }

  const systemBase = i.systemPrompt + memoryBlock(i.memory);
  const sysTokens = await counter.count(i.systemPrompt);
  const memTokens = i.memory.length ? await counter.count(memoryBlock(i.memory)) : 0;
  const sumText = summariesBlock(i.summaries);
  const sumTokens = sumText ? await counter.count(sumText) : 0;

  let retrievedTokens = 0;
  for (const m of retrieved) retrievedTokens += await tokensOf(m, counter);
  let recentTokens = 0;
  let toolResultTokens = 0;
  for (const m of [...olderUnsummarized, ...recent]) {
    const t = await tokensOf(m, counter);
    recentTokens += t;
    if (m.role === 'tool') toolResultTokens += t;
  }
  let fullHistoryTokens = 0;
  for (const m of msgs) fullHistoryTokens += await tokensOf(m, counter);

  // Drop retrieved originals if they do not fit — summaries already cover them.
  let useRetrieved = retrieved;
  const fixed = sysTokens + memTokens + i.toolsTokens + sumTokens + recentTokens;
  if (fixed + retrievedTokens > usable) {
    useRetrieved = [];
    retrievedTokens = 0;
    retrievedBatchIds.length = 0;
  }

  const total = fixed + retrievedTokens;
  const retrievedBlock = useRetrieved.length
    ? `\n\n# Recalled original messages (verbatim, relevant to the current question)\n${renderTranscript(useRetrieved)}`
    : '';

  const breakdown: ContextBreakdown = {
    capacity: i.contextLimit,
    reservedOutput: reserved,
    system: sysTokens,
    tools: i.toolsTokens,
    memory: memTokens,
    summaries: sumTokens,
    retrieved: retrievedTokens,
    recent: recentTokens - toolResultTokens,
    toolResults: toolResultTokens,
    total,
    exact: counter.exact,
    compactionThreshold: threshold,
    summaryCount: i.summaries.length,
    retrievedBatchIds,
    summarizedMessageCount: summarizedIds.size,
    fullHistoryTokens,
  };
  return {
    system: systemBase + sumText + retrievedBlock,
    messages: [...olderUnsummarized, ...recent],
    breakdown,
    needsCompaction: total >= threshold * usable && olderUnsummarized.length > 0,
  };
}

export interface CompactionReport {
  batchesCreated: number;
  summariesVerified: number;
  summariesRepaired: number;
  higherLevelSummaries: number;
  tokensBefore: number;
  tokensAfter: number;
}

/**
 * Automatic compaction: plans adaptive batches over older unsummarised messages, summarises each,
 * verifies against the originals (retrying, then preserving missing items verbatim), and stores the
 * summary linked to its batch. Original messages are never deleted.
 */
export async function compact(opts: {
  chatId: string;
  messages: ChatMessage[];
  summaries: Summary[];
  contextLimit: number;
  counter: TokenCounter;
  settings: ContextSettings;
  complete: CompleteFn;
  onProgress?: (text: string) => void;
}): Promise<CompactionReport> {
  const { settings, counter } = opts;
  const summarizedIds = new Set(opts.summaries.flatMap((s) => s.originalMessageIds));
  const msgs = opts.messages.filter((m) => m.status !== 'streaming');
  const recentStart = recentWindow(msgs, settings.keepRecent);
  const candidates = msgs.slice(0, recentStart).filter((m) => !summarizedIds.has(m.id));
  const tokenMap = new Map<string, number>();
  for (const m of candidates) tokenMap.set(m.id, await tokensOf(m, counter));
  const tokensBefore = [...tokenMap.values()].reduce((a, b) => a + b, 0);
  const report: CompactionReport = { batchesCreated: 0, summariesVerified: 0, summariesRepaired: 0, higherLevelSummaries: 0, tokensBefore, tokensAfter: 0 };

  const { batches } = planBatches(candidates, {
    target: settings.targetBatchSize,
    contextLimit: opts.contextLimit,
    mode: settings.batchMode,
    tokenOf: (m) => tokenMap.get(m.id) ?? 0,
  });
  // Unfinished tail: if nothing formed a full batch but we are over budget, batch everything older.
  const plan = batches.length ? batches : candidates.length >= 2 ? [{ messages: candidates, tokens: tokensBefore }] : [];
  const summaryBudget = (t: number) => Math.max(160, Math.min(1200, Math.floor(t * 0.35)));

  for (const [idx, b] of plan.entries()) {
    opts.onProgress?.(`Summarising batch ${idx + 1}/${plan.length}…`);
    const original = renderTranscript(b.messages);
    const items = extractCritical(b.messages);
    const sp = summaryPrompt(b.messages);
    let summary = (await opts.complete(sp.system, sp.user, summaryBudget(b.tokens))).trim();
    let v = verifySummary(items, summary);
    let notes = v.notes;
    let verified = v.ok;
    if (settings.verifySummaries) {
      if (!v.ok) {
        const rp = repairPrompt(original, summary, v.missing.slice(0, 20));
        summary = (await opts.complete(rp.system, rp.user, summaryBudget(b.tokens) + 200)).trim();
        v = verifySummary(items, summary);
        notes = `retry: ${v.notes}`;
        verified = v.ok;
      }
      if (v.ok) {
        // Semantic check for decisions/instructions the literal check cannot see.
        try {
          const jp = judgePrompt(original, summary);
          const raw = await opts.complete(jp.system, jp.user, 300);
          const m = raw.match(/\{[\s\S]*\}/);
          const parsed = m ? (JSON.parse(m[0]) as { ok?: boolean; problems?: string[] }) : null;
          if (parsed && parsed.ok === false && parsed.problems?.length) {
            summary = preserveMissing(b.messages, summary, parsed.problems.slice(0, 6));
            notes += ` | judge flagged: ${parsed.problems.slice(0, 3).join('; ')} (originals preserved)`;
            report.summariesRepaired++;
          }
        } catch (e) {
          notes += ` | judge unavailable (${(e as Error).message.slice(0, 60)})`;
        }
      }
      if (!v.ok) {
        summary = preserveMissing(b.messages, summary, v.missing);
        const v2 = verifySummary(items, summary);
        verified = v2.ok;
        notes += ` | preserved ${v.missing.length} original items verbatim`;
        report.summariesRepaired++;
      }
    }
    if (verified) report.summariesVerified++;
    const sumTokens = await counter.count(summary);
    if (sumTokens >= b.tokens) {
      log.info('context', `Batch ${idx + 1} not compacted: summary was not smaller than the originals.`);
      continue;
    }
    await contextRepo.saveBatchWithSummary(opts.chatId, b.messages.map((m) => m.id), b.tokens, {
      level: 1,
      parentSummaryIds: [],
      originalMessageIds: b.messages.map((m) => m.id),
      content: summary,
      tokenCount: sumTokens,
      verified,
      verificationNotes: notes,
    });
    report.batchesCreated++;
  }

  // Multi-level memory: merge level-1 summaries when they take too much of the budget.
  const active = await contextRepo.summaries(opts.chatId);
  const sumTokens = active.reduce((a, s) => a + s.tokenCount, 0);
  if (sumTokens > opts.contextLimit * 0.25 && active.length >= 4) {
    const group = active.slice(0, Math.ceil(active.length / 2));
    opts.onProgress?.('Merging older summaries…');
    const fake: ChatMessage[] = group.map((s) => ({ id: s.id, chatId: opts.chatId, role: 'assistant', content: s.content, createdAt: s.createdAt }));
    const sp = summaryPrompt(fake, 2);
    let merged = (await opts.complete(sp.system, sp.user, 1200)).trim();
    const items = extractCritical(fake.map((m) => ({ ...m, role: 'user' as const })));
    const v = verifySummary(items, merged);
    if (!v.ok) merged = preserveMissing(fake, merged, v.missing);
    const mt = await counter.count(merged);
    if (mt < group.reduce((a, s) => a + s.tokenCount, 0)) {
      await contextRepo.saveHigherSummary(opts.chatId, group, merged, mt, v.ok, v.notes);
      report.higherLevelSummaries++;
    }
  }

  const after = await contextRepo.summaries(opts.chatId);
  const covered = new Set(after.flatMap((s) => s.originalMessageIds));
  let rest = 0;
  for (const m of candidates) if (!covered.has(m.id)) rest += tokenMap.get(m.id) ?? 0;
  report.tokensAfter = rest + after.reduce((a, s) => a + s.tokenCount, 0);
  return report;
}

/** Loads everything the engine needs for a chat. */
export async function loadContextState(chatId: string) {
  const [messages, summaries, memory] = await Promise.all([messagesRepo.list(chatId), contextRepo.summaries(chatId), contextRepo.memory(chatId)]);
  return { messages, summaries, memory };
}
