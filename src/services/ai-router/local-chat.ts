import { Llama } from '@/native';
import type { ToolCall } from '@/types';
import type { ChatResult, ProviderMessage, StreamDelta, ToolSpec } from '@/providers/types';
import { uid } from '@/lib/id';
import { AppError } from '@/lib/errors';
import { localModels } from '../local-models';
import { resourceManager } from '../resources';
import type { OfflineEffortConfig } from './models';

/**
 * On-device tool calling. Local GGUF chat templates differ, so ZinoAgent uses one documented
 * protocol (the Hermes/Qwen `<tool_call>` format many open models are trained on) and parses it
 * strictly. Malformed calls are reported back to the model instead of being guessed.
 */
export function toolProtocolPrompt(tools: ToolSpec[]): string {
  if (!tools.length) return '';
  const list = tools
    .map((t) => `- ${t.name}: ${t.description}\n  parameters: ${JSON.stringify(t.parameters)}`)
    .join('\n');
  return (
    '\n\n# Tools\nYou can call tools. To call one, reply with exactly one block and nothing after it:\n' +
    '<tool_call>{"name": "tool_name", "arguments": {...}}</tool_call>\n' +
    'Then wait for the tool result before continuing. Only call tools listed here. If no tool is needed, answer normally.\n\n' +
    list
  );
}

export function parseToolCalls(text: string): { visible: string; calls: ToolCall[]; errors: string[] } {
  const calls: ToolCall[] = [];
  const errors: string[] = [];
  const re = /<tool_call>\s*([\s\S]*?)\s*(?:<\/tool_call>|$)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const body = m[1].trim().replace(/^```(?:json)?|```$/g, '').trim();
    if (!body) continue;
    try {
      const j = JSON.parse(body) as { name?: string; arguments?: unknown; parameters?: unknown };
      if (!j.name) throw new Error('missing name');
      const args = (j.arguments ?? j.parameters ?? {}) as Record<string, unknown>;
      calls.push({ id: uid('call'), name: String(j.name), arguments: typeof args === 'string' ? JSON.parse(args) : args });
    } catch (e) {
      errors.push(`Malformed tool call: ${(e as Error).message}`);
    }
  }
  const visible = text.replace(/<tool_call>[\s\S]*?(<\/tool_call>|$)/g, '').trim();
  return { visible, calls, errors };
}

/** Splits `<think>…</think>` reasoning (Qwen3, DeepSeek-R1 style) from the answer. */
export function splitThinking(text: string): { reasoning: string; answer: string } {
  const m = text.match(/^\s*<think>([\s\S]*?)(<\/think>|$)/);
  if (!m) return { reasoning: '', answer: text };
  return { reasoning: m[1].trim(), answer: text.slice(m[0].length).trim() };
}

export function renderLocalMessages(system: string, messages: ProviderMessage[], noThink: boolean): { role: string; content: string }[] {
  const out: { role: string; content: string }[] = [{ role: 'system', content: system }];
  for (const m of messages) {
    if (m.role === 'tool') out.push({ role: 'tool', content: `${m.toolName ?? 'tool'} result${m.toolIsError ? ' (error)' : ''}:\n${m.content}` });
    else if (m.role === 'assistant') {
      const calls = (m.toolCalls ?? []).map((c) => `<tool_call>${JSON.stringify({ name: c.name, arguments: c.arguments })}</tool_call>`).join('\n');
      out.push({ role: 'assistant', content: [m.content, calls].filter(Boolean).join('\n') });
    } else out.push({ role: 'user', content: m.content + (m.images?.length ? '\n[An image was attached but this on-device model cannot see images.]' : '') });
  }
  if (noThink) {
    for (let i = out.length - 1; i >= 0; i--)
      if (out[i].role === 'user') {
        out[i] = { ...out[i], content: out[i].content + ' /no_think' };
        break;
      }
  }
  return out;
}

export async function localChat(o: {
  modelId: string;
  system: string;
  messages: ProviderMessage[];
  tools: ToolSpec[];
  effort: OfflineEffortConfig;
  signal?: AbortSignal;
  onDelta: (d: StreamDelta) => void;
}): Promise<ChatResult> {
  const m = await localModels.get(o.modelId);
  if (!m) throw new AppError('notFound', 'The selected on-device model was deleted.');
  if (!localModels.isLoaded(m.id)) {
    o.onDelta({ type: 'status', text: `Loading ${m.name}…` });
    await localModels.load(m.id);
  }
  resourceManager.touch('chat');
  const isQwen3 = /qwen3/i.test(String(m.info.architecture ?? ''));
  const system = o.system + toolProtocolPrompt(o.tools);
  const messages = renderLocalMessages(system, o.messages, isQwen3 && !o.effort.thinking);
  const requestId = uid('gen');

  // Stream visible text; hide <think> and <tool_call> regions from the answer stream.
  let raw = '';
  let emittedAnswer = 0;
  let emittedReason = 0;
  const flush = () => {
    const toolIdx = raw.indexOf('<tool_call>');
    const body = toolIdx >= 0 ? raw.slice(0, toolIdx) : raw;
    const { reasoning, answer } = splitThinking(body);
    const inThink = /^\s*<think>/.test(body) && !/<\/think>/.test(body);
    if (reasoning.length > emittedReason) {
      o.onDelta({ type: 'reasoning', text: reasoning.slice(emittedReason) });
      emittedReason = reasoning.length;
    }
    if (!inThink) {
      // keep back a few chars that could be the start of "<tool_call>"
      const safe = toolIdx >= 0 ? answer.length : Math.max(emittedAnswer, answer.length - 11);
      if (safe > emittedAnswer) {
        o.onDelta({ type: 'text', text: answer.slice(emittedAnswer, safe) });
        emittedAnswer = safe;
      }
    }
  };
  const handle = await Llama.addListener('token', (d) => {
    if (d.requestId !== requestId) return;
    raw += d.text;
    flush();
  });
  const onAbort = () => void Llama.cancel({ requestId });
  o.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const r = await Llama.generate({
      requestId,
      messages,
      config: {
        maxTokens: o.effort.maxTokens,
        temperature: o.effort.temperature,
        topP: o.effort.topP,
        topK: o.effort.topK,
        repeatPenalty: 1.1,
        stop: o.tools.length ? ['</tool_call>'] : [],
      },
    });
    raw = r.text;
    if (r.stopReason === 'stop' && raw.includes('<tool_call>') && !raw.includes('</tool_call>')) raw += '</tool_call>';
    if (o.signal?.aborted || r.stopReason === 'cancelled') throw new AppError('cancelled', 'Cancelled');
    const { reasoning, answer } = splitThinking(raw);
    const parsed = parseToolCalls(answer);
    const finalVisible = parsed.visible;
    if (finalVisible.length > emittedAnswer) o.onDelta({ type: 'text', text: finalVisible.slice(emittedAnswer) });
    let text = finalVisible;
    if (parsed.errors.length && !parsed.calls.length) text = `${text}\n\n(${parsed.errors.join('; ')})`.trim();
    return {
      text,
      reasoning,
      toolCalls: parsed.calls,
      usage: { inputTokens: r.promptTokens, outputTokens: r.completionTokens, tokensPerSecond: r.tokensPerSecond },
      stopReason: r.stopReason,
      appliedEffort: `max ${o.effort.maxTokens} tokens, temperature ${o.effort.temperature}${isQwen3 ? (o.effort.thinking ? ', thinking on' : ', thinking off') : ''}`,
    };
  } finally {
    o.signal?.removeEventListener('abort', onAbort);
    await handle.remove();
  }
}

/** Non-streaming completion on the local model (used for summaries and titles). */
export async function localComplete(modelId: string, system: string, user: string, maxTokens: number): Promise<string> {
  const r = await localChat({
    modelId,
    system,
    messages: [{ role: 'user', content: user }],
    tools: [],
    effort: { maxTokens, temperature: 0.2, topP: 0.9, topK: 40, retrievalDepth: 0, verificationPasses: 0, thinking: false },
    onDelta: () => undefined,
  });
  return r.text;
}
