import type { ChatMessage } from '@/types';

export interface PlannedBatch {
  messages: ChatMessage[];
  tokens: number;
}

export interface BatchPlanOptions {
  target: number;
  contextLimit: number;
  mode: 'adaptive' | 'fixed';
  tokenOf: (m: ChatMessage) => number;
}

const IMPORTANT = /\b(always|never|must|don['’]t|do not|remember|important|decid(e|ed)|agreed|deadline|password|budget|requirement)\b/i;

/**
 * Groups consecutive messages into "atomic units" so an assistant tool call is never separated
 * from the tool results that answer it.
 */
export function atomicUnits(messages: ChatMessage[]): ChatMessage[][] {
  const units: ChatMessage[][] = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === 'assistant' && m.toolCalls?.length) {
      const unit = [m];
      const ids = new Set(m.toolCalls.map((c) => c.id));
      while (i + 1 < messages.length && messages[i + 1].role === 'tool' && ids.has(messages[i + 1].toolCallId ?? '')) unit.push(messages[++i]);
      units.push(unit);
    } else if (m.role === 'tool' && units.length && units[units.length - 1][0].toolCalls?.some((c) => c.id === m.toolCallId)) {
      units[units.length - 1].push(m);
    } else units.push([m]);
  }
  return units;
}

/**
 * Adaptive batch planner. Five messages is the reference target, but a batch closes earlier
 * when it grows past its token budget or contains important instructions, and later when its
 * messages are tiny. Only complete batches are returned; the remainder stays unbatched.
 */
export function planBatches(messages: ChatMessage[], o: BatchPlanOptions): { batches: PlannedBatch[]; remainder: ChatMessage[] } {
  const units = atomicUnits(messages);
  const maxTokens = Math.max(400, Math.min(8000, Math.floor(o.contextLimit * 0.18)));
  const minTokens = Math.max(120, Math.floor(maxTokens * 0.25));
  const batches: PlannedBatch[] = [];
  let cur: ChatMessage[] = [];
  let tokens = 0;
  let important = false;

  const close = () => {
    if (cur.length) batches.push({ messages: cur, tokens });
    cur = [];
    tokens = 0;
    important = false;
  };

  for (const unit of units) {
    const ut = unit.reduce((a, m) => a + o.tokenOf(m), 0);
    if (o.mode === 'fixed') {
      cur.push(...unit);
      tokens += ut;
      if (cur.length >= o.target) close();
      continue;
    }
    // A unit that alone exceeds the budget becomes its own batch.
    if (ut >= maxTokens) {
      close();
      cur = [...unit];
      tokens = ut;
      close();
      continue;
    }
    if (tokens + ut > maxTokens && cur.length) close();
    cur.push(...unit);
    tokens += ut;
    if (unit.some((m) => m.role === 'user' && IMPORTANT.test(m.content))) important = true;
    const targetCount = important ? Math.max(2, o.target - 2) : o.target;
    const tinyMessages = tokens < minTokens;
    if (cur.length >= targetCount && !tinyMessages) close();
    else if (cur.length >= o.target * 2) close();
  }
  // Leftover partial batch stays unbatched (it will be completed by later messages).
  const remainder = cur;
  return { batches, remainder };
}
