import type { ChatMessage } from '@/types';

export function renderTranscript(messages: ChatMessage[]): string {
  return messages
    .map((m) => {
      if (m.role === 'tool') return `[tool ${m.toolName ?? ''} result]: ${m.content}`;
      const calls = m.toolCalls?.length ? `\n[called tools: ${m.toolCalls.map((c) => `${c.name}(${JSON.stringify(c.arguments)})`).join('; ')}]` : '';
      return `${m.role.toUpperCase()}: ${m.content}${calls}`;
    })
    .join('\n\n');
}

export function summaryPrompt(messages: ChatMessage[], level = 1): { system: string; user: string } {
  const system =
    'You compress conversation history for an AI assistant with a small context window. ' +
    'Write a faithful, compact summary. NEVER invent, round, or change facts. Copy names, numbers, ' +
    'file names, paths, URLs, model names and settings EXACTLY as written. Use these sections, omitting empty ones:\n' +
    'FACTS:\nUSER INSTRUCTIONS:\nDECISIONS:\nTECHNICAL DETAILS:\nFILES & REFERENCES:\nOPEN TASKS:\nSETTINGS:\n' +
    'Use short bullet points. Output only the summary.';
  const user =
    (level > 1 ? 'Merge these earlier summaries into one higher-level summary, keeping every fact:\n\n' : 'Summarise this conversation segment:\n\n') +
    renderTranscript(messages);
  return { system, user };
}

export function repairPrompt(original: string, summary: string, missing: string[]): { system: string; user: string } {
  return {
    system: 'You fix conversation summaries. Return the corrected full summary only, keeping the same sections.',
    user: `The summary below lost or changed these items: ${missing.map((m) => `“${m}”`).join(', ')}.\n\nORIGINAL:\n${original}\n\nSUMMARY:\n${summary}\n\nRewrite the summary so every listed item appears exactly as in the original.`,
  };
}

export function judgePrompt(original: string, summary: string): { system: string; user: string } {
  return {
    system:
      'You verify summaries. Answer ONLY with JSON: {"ok": boolean, "problems": string[]}. ' +
      'ok=false if the summary drops or changes any user instruction, decision, unfinished task, name or number, or adds facts not in the original.',
    user: `ORIGINAL:\n${original}\n\nSUMMARY:\n${summary}`,
  };
}
