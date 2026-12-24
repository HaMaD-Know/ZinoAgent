import type { EffortLevel } from '@/types';
import type { EffortSupport } from './types';

export type ConcreteEffort = Exclude<EffortLevel, 'auto'>;
const ORDER: ConcreteEffort[] = ['minimal', 'low', 'medium', 'high', 'maximum'];

/** Picks the closest supported provider level for a ZinoAgent effort level. */
export function nearestLevel(effort: ConcreteEffort, supported: string[], preference: Record<ConcreteEffort, string[]>): string | null {
  for (const cand of preference[effort]) if (supported.includes(cand)) return cand;
  return null;
}

const OPENAI_PREF: Record<ConcreteEffort, string[]> = {
  minimal: ['minimal', 'none', 'low'],
  low: ['low', 'minimal'],
  medium: ['medium'],
  high: ['high'],
  maximum: ['xhigh', 'high'],
};
const ANTHROPIC_PREF: Record<ConcreteEffort, string[]> = {
  minimal: ['low'],
  low: ['low'],
  medium: ['medium'],
  high: ['high'],
  maximum: ['max', 'xhigh', 'high'],
};
const GEMINI_LEVEL_PREF: Record<ConcreteEffort, string[]> = {
  minimal: ['minimal', 'low'],
  low: ['low'],
  medium: ['medium', 'high'],
  high: ['high'],
  maximum: ['high'],
};

const XAI_PREF: Record<ConcreteEffort, string[]> = {
  minimal: ['none', 'low'],
  low: ['low'],
  medium: ['medium'],
  high: ['high', 'medium'],
  maximum: ['xhigh', 'high', 'medium'],
};

/** Default output budget per effort, clamped to the model's max output. */
export function maxOutputFor(effort: ConcreteEffort, modelMax?: number): number {
  const table: Record<ConcreteEffort, number> = { minimal: 1024, low: 2048, medium: 8192, high: 16000, maximum: 32000 };
  return Math.min(table[effort], modelMax ?? Number.MAX_SAFE_INTEGER);
}

export interface AppliedEffort {
  /** Body fields to merge into the request (provider-specific shape). */
  fields: Record<string, unknown>;
  /** Human-readable description of what was actually sent. */
  label: string;
}

export function applyOpenAIEffort(effort: ConcreteEffort, s: EffortSupport): AppliedEffort {
  if (s.kind !== 'openai_reasoning_effort') return { fields: {}, label: 'not supported by this model' };
  const lvl = nearestLevel(effort, s.levels, OPENAI_PREF);
  return lvl ? { fields: { reasoning_effort: lvl }, label: `reasoning_effort=${lvl}` } : { fields: {}, label: 'not supported' };
}

export function applyXaiEffort(effort: ConcreteEffort, s: EffortSupport): AppliedEffort {
  if (s.kind !== 'xai_effort') return { fields: {}, label: 'not supported by this model' };
  const lvl = nearestLevel(effort, s.levels, XAI_PREF);
  return lvl ? { fields: { reasoning: { effort: lvl } }, label: `reasoning effort=${lvl}` } : { fields: {}, label: 'not supported' };
}

export function applyAnthropicEffort(effort: ConcreteEffort, s: EffortSupport, maxTokens: number): AppliedEffort {
  if (s.kind === 'anthropic_effort') {
    const lvl = nearestLevel(effort, s.levels, ANTHROPIC_PREF);
    const fields: Record<string, unknown> = {};
    if (s.adaptiveThinking) fields.thinking = { type: 'adaptive', display: 'summarized' };
    if (lvl) fields.output_config = { effort: lvl };
    return { fields, label: lvl ? `effort=${lvl}${s.adaptiveThinking ? ', adaptive thinking' : ''}` : 'adaptive thinking' };
  }
  if (s.kind === 'anthropic_budget') {
    if (effort === 'minimal' || effort === 'low') return { fields: {}, label: 'thinking off' };
    const budget = { medium: 4096, high: 12000, maximum: 24000 }[effort];
    const b = Math.max(1024, Math.min(budget, maxTokens - 1024));
    if (b < 1024 || b >= maxTokens) return { fields: {}, label: 'thinking off (output budget too small)' };
    return { fields: { thinking: { type: 'enabled', budget_tokens: b } }, label: `thinking budget=${b}` };
  }
  return { fields: {}, label: 'not supported by this model' };
}

export function applyGeminiEffort(effort: ConcreteEffort, s: EffortSupport): AppliedEffort {
  if (s.kind === 'gemini_level') {
    const lvl = nearestLevel(effort, s.levels, GEMINI_LEVEL_PREF);
    return lvl
      ? { fields: { thinkingConfig: { thinkingLevel: lvl, includeThoughts: true } }, label: `thinkingLevel=${lvl}` }
      : { fields: {}, label: 'not supported' };
  }
  if (s.kind === 'gemini_budget') {
    const want = { minimal: 0, low: 1024, medium: 4096, high: 16384, maximum: s.max }[effort];
    let b = want;
    if (b === 0 && !s.canDisable) b = s.min;
    b = Math.min(Math.max(b, b === 0 ? 0 : s.min), s.max);
    return {
      fields: { thinkingConfig: { thinkingBudget: b, includeThoughts: b > 0 } },
      label: b === 0 ? 'thinking off' : `thinkingBudget=${b}`,
    };
  }
  return { fields: {}, label: 'not supported by this model' };
}

/** Auto effort: pick a level from the shape of the request (local heuristic, no network). */
export function autoEffort(prompt: string, toolCount: number): ConcreteEffort {
  const len = prompt.length;
  const hard = /\b(why|prove|debug|plan|design|architecture|analy[sz]e|compare|refactor|optimi[sz]e|step[- ]by[- ]step|algorithm|calculate)\b/i.test(prompt);
  if (len < 40 && !hard) return 'low';
  if (hard && len > 400) return 'high';
  if (hard || toolCount > 0 || len > 600) return 'medium';
  return 'low';
}

export const effortIndex = (e: ConcreteEffort) => ORDER.indexOf(e);
