/**
 * Token counting. When a local llama.cpp model is loaded its own tokenizer gives exact counts.
 * Otherwise a family-calibrated estimate is used and reported as "estimated" in the UI.
 */
export type TokenFamily = 'openai' | 'anthropic' | 'gemini' | 'llama' | 'generic';

const CHARS_PER_TOKEN: Record<TokenFamily, number> = {
  openai: 3.9,
  anthropic: 3.4,
  gemini: 4.0,
  llama: 3.7,
  generic: 3.6,
};

export function estimateTokens(text: string, family: TokenFamily = 'generic'): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  let ws = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    if ((c >= 0x3000 && c <= 0x9fff) || (c >= 0xac00 && c <= 0xd7af) || (c >= 0xf900 && c <= 0xfaff)) cjk++;
    else if (ch === ' ' || ch === '\n' || ch === '\t') ws++;
    else other++;
  }
  // Symbols/code tokenize denser than prose.
  const symbols = (text.match(/[{}()[\];=<>/\\|*&^%$#@!~`+-]/g) ?? []).length;
  const base = (other + ws * 0.3) / CHARS_PER_TOKEN[family];
  return Math.ceil(base + cjk * 1.1 + symbols * 0.25 + 1);
}

export const MESSAGE_OVERHEAD = 4;

export interface TokenCounter {
  family: TokenFamily;
  exact: boolean;
  count(text: string): Promise<number>;
}

export function estimatingCounter(family: TokenFamily): TokenCounter {
  return { family, exact: false, count: async (t) => estimateTokens(t, family) };
}

export function familyForProvider(kind: string | null | undefined): TokenFamily {
  if (kind === 'openai' || kind === 'openai-compatible') return 'openai';
  if (kind === 'anthropic') return 'anthropic';
  if (kind === 'gemini') return 'gemini';
  if (kind === 'llama') return 'llama';
  return 'generic';
}
