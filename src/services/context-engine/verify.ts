import type { ChatMessage } from '@/types';
import { renderTranscript } from './summarize';

/** Items that must survive summarisation, extracted deterministically from the originals. */
export interface CriticalItems {
  numbers: string[];
  names: string[];
  files: string[];
  urls: string[];
  quoted: string[];
  instructions: string[];
  tasks: string[];
}

const STOP_NAMES = new Set([
  'I', 'The', 'A', 'An', 'This', 'That', 'It', 'We', 'You', 'He', 'She', 'They', 'And', 'But', 'Or', 'If', 'So', 'Yes',
  'No', 'OK', 'Okay', 'Please', 'Thanks', 'Thank', 'Hi', 'Hello', 'Also', 'Then', 'Now', 'Here', 'There', 'What', 'When',
  'Where', 'Why', 'How', 'Which', 'Who', 'Can', 'Could', 'Would', 'Should', 'Will', 'Do', 'Does', 'Did', 'Is', 'Are',
  'USER', 'ASSISTANT', 'TOOL', 'Let', 'Sure', 'Great', 'Note', 'First', 'Next', 'Finally', 'For', 'In', 'On', 'At', 'To',
  'My', 'Your', 'Our', 'Their', 'Its', 'Some', 'All', 'Any', 'Each', 'Every', 'One', 'Two', 'Make', 'Use', 'Add', 'Create',
]);

export function extractCritical(messages: ChatMessage[]): CriticalItems {
  const text = messages.filter((m) => m.role !== 'tool').map((m) => m.content).join('\n');
  const toolText = messages.filter((m) => m.role === 'tool').map((m) => m.content).join('\n');
  const uniq = (a: string[]) => [...new Set(a.map((s) => s.trim()).filter(Boolean))];

  const urls = uniq((text.match(/https?:\/\/[^\s)>"']+/g) ?? []).map((u) => u.replace(/[.,;:!?]+$/, '')));
  const noUrl = text.replace(/https?:\/\/[^\s)>"']+/g, ' ');
  const files = uniq(noUrl.match(/(?:[\w.-]+\/)*[\w-]+\.(?:glb|gltf|obj|fbx|stl|usdz|png|jpe?g|webp|heic|gif|mp4|mov|pdf|docx?|txt|md|json|csv|xlsx?|gguf|zip|swift|tsx?|jsx?|py|html|css|ya?ml)\b/gi) ?? []);
  const numbers = uniq(
    (noUrl.match(/(?<![\w.])\d[\d,]*(?:\.\d+)?(?:\s?(?:%|gb|mb|kb|tb|px|ms|s|k|m|cm|mm|kg|g|°|x))?(?![\w])/gi) ?? []).filter(
      (n) => n.replace(/[^\d]/g, '').length >= 2 || /[%a-z°]/i.test(n),
    ),
  );
  const quoted = uniq((text.match(/[“"']([^“”"'\n]{3,60})[”"']/g) ?? []).map((q) => q.slice(1, -1)));
  const names: string[] = [];
  for (const m of noUrl.matchAll(/\b[A-Z][a-zA-Z0-9]+(?:[ -][A-Z][a-zA-Z0-9]+)*\b/g)) {
    const w = m[0];
    const first = w.split(/[ -]/)[0];
    if (STOP_NAMES.has(first) || w.length <= 2) continue;
    const before = noUrl.slice(Math.max(0, m.index! - 3), m.index!);
    const sentenceStart = m.index === 0 || /(^|[.!?:]\s+|\n\s*)$/.test(before);
    // A single capitalised word at the start of a sentence is usually not a name.
    if (sentenceStart && !/[ -]/.test(w) && !/[A-Z0-9]/.test(w.slice(1))) continue;
    names.push(w);
  }
  const sentences = messages.filter((m) => m.role === 'user').flatMap((m) => m.content.split(/(?<=[.!?\n])\s+/));
  const instructions = uniq(sentences.filter((s) => /\b(always|never|must|don['’]t|do not|make sure|remember|prefer|i want|please use|only)\b/i.test(s)).map((s) => s.slice(0, 160)));
  const tasks = uniq(
    (text + '\n' + toolText)
      .split(/(?<=[.!?\n])\s+/)
      .filter((s) => /\b(todo|to do|next step|still need|later|pending|not yet|remaining|follow up|unfinished)\b/i.test(s))
      .map((s) => s.slice(0, 160)),
  );
  return { numbers: numbers.slice(0, 60), names: uniq(names).slice(0, 60), files, urls, quoted: quoted.slice(0, 20), instructions, tasks };
}

const norm = (s: string) => s.toLowerCase().replace(/[,\s]+/g, ' ').trim();

/** Key words of a sentence that must be reflected (not necessarily verbatim) in the summary. */
function keyWords(sentence: string): string[] {
  return sentence
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s.-]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 4 && !/^(always|never|please|should|would|could|there|their|about|which|these|those|remember|make|sure)$/.test(w));
}

export interface VerificationResult {
  ok: boolean;
  missing: string[];
  checked: number;
  notes: string;
}

/** Deterministic verification: every critical literal must appear; instructions/tasks by key-word coverage. */
export function verifySummary(items: CriticalItems, summary: string): VerificationResult {
  const s = norm(summary);
  const sCompact = s.replace(/\s/g, '');
  const missing: string[] = [];
  let checked = 0;
  const literal = (x: string) => {
    checked++;
    const n = norm(x);
    if (!s.includes(n) && !sCompact.includes(n.replace(/\s/g, ''))) missing.push(x);
  };
  items.numbers.forEach(literal);
  items.files.forEach(literal);
  items.urls.forEach(literal);
  items.names.forEach(literal);
  for (const ins of [...items.instructions, ...items.tasks]) {
    checked++;
    const kws = keyWords(ins);
    if (!kws.length) continue;
    const hit = kws.filter((k) => s.includes(k)).length / kws.length;
    if (hit < 0.5) missing.push(ins);
  }
  return {
    ok: missing.length === 0,
    missing,
    checked,
    notes: missing.length ? `Missing ${missing.length}/${checked}: ${missing.slice(0, 8).join(' | ')}` : `All ${checked} critical items present`,
  };
}

/** Last-resort repair: append the original sentences that contain the missing items, verbatim. */
export function preserveMissing(messages: ChatMessage[], summary: string, missing: string[]): string {
  const sentences = messages.flatMap((m) =>
    m.content.split(/(?<=[.!?\n])\s+/).map((s) => ({ s: s.trim(), role: m.role })),
  );
  const keep: string[] = [];
  for (const item of missing) {
    const n = norm(item);
    const found = sentences.find((x) => norm(x.s).includes(n)) ?? sentences.find((x) => keyWords(item).every((k) => norm(x.s).includes(k)));
    const line = found ? `${found.role}: ${found.s}` : item;
    if (!keep.includes(line)) keep.push(line);
  }
  return keep.length ? `${summary.trim()}\n\nPRESERVED VERBATIM:\n${keep.map((k) => `- ${k}`).join('\n')}` : summary;
}

export { renderTranscript };
