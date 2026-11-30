import type { Capability, ToolCall } from '@/types';
import type { ChatAdapter, ChatRequest, ChatResult, EffortSupport, ProviderConfig, ProviderMessage, ProviderModelInfo } from '../types';
import { requestJson, streamSSE } from '../transport';
import { applyAnthropicEffort, type ConcreteEffort } from '../effort';
import { baseUrl, requireKey } from './common';
import { AppError } from '@/lib/errors';
import type { HttpAuth } from '@/native';
import { Capacitor } from '@capacitor/core';

const DEFAULT = 'https://api.anthropic.com/v1';
const VERSION = '2023-06-01';

function auth(p: ProviderConfig): HttpAuth {
  return { keyId: requireKey(p)!, header: 'x-api-key', prefix: '' };
}
function headers(p: ProviderConfig): Record<string, string> {
  const h: Record<string, string> = { 'anthropic-version': VERSION };
  // Only needed for CORS in the browser preview; the iPad build calls the API natively.
  if (!Capacitor.isNativePlatform()) h['anthropic-dangerous-direct-browser-access'] = 'true';
  if (p.config.refusalFallback === true) h['anthropic-beta'] = 'server-side-fallback-2026-07-01';
  return h;
}

type Block = Record<string, unknown>;

export function toAnthropicMessages(messages: ProviderMessage[]): { role: 'user' | 'assistant'; content: Block[] }[] {
  const out: { role: 'user' | 'assistant'; content: Block[] }[] = [];
  const push = (role: 'user' | 'assistant', blocks: Block[]) => {
    if (!blocks.length) return;
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(...blocks);
    else out.push({ role, content: blocks });
  };
  for (const m of messages) {
    if (m.role === 'tool') {
      push('user', [{ type: 'tool_result', tool_use_id: m.toolCallId, content: m.content || '(empty)', ...(m.toolIsError ? { is_error: true } : {}) }]);
    } else if (m.role === 'assistant') {
      if (m.raw?.providerKind === 'anthropic' && Array.isArray(m.raw.content)) {
        // Replay provider-native blocks (thinking + signatures, tool_use) unchanged.
        push('assistant', m.raw.content as Block[]);
        continue;
      }
      const blocks: Block[] = [];
      if (m.content) blocks.push({ type: 'text', text: m.content });
      for (const c of m.toolCalls ?? []) blocks.push({ type: 'tool_use', id: c.id, name: c.name, input: c.arguments });
      push('assistant', blocks);
    } else {
      const blocks: Block[] = [];
      for (const i of m.images ?? []) blocks.push({ type: 'image', source: { type: 'base64', media_type: i.mime, data: i.base64 } });
      if (m.content) blocks.push({ type: 'text', text: m.content });
      push('user', blocks);
    }
  }
  if (out[0]?.role === 'assistant') out.unshift({ role: 'user', content: [{ type: 'text', text: '(conversation continues)' }] });
  return out;
}

interface AnthropicModel {
  id: string;
  display_name?: string;
  max_input_tokens?: number;
  max_tokens?: number;
  capabilities?: Record<string, any>;
}

const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];

/** Effort support from the Models API capability tree; conservative id-based fallback when absent. */
export function anthropicEffortSupport(m: AnthropicModel): EffortSupport {
  const caps = m.capabilities;
  if (caps) {
    const adaptive = !!caps.thinking?.types?.adaptive?.supported;
    if (caps.effort?.supported) {
      const levels = LEVELS.filter((l) => caps.effort?.[l]?.supported);
      return { kind: 'anthropic_effort', levels: levels.length ? levels : ['low', 'medium', 'high'], adaptiveThinking: adaptive };
    }
    if (adaptive) return { kind: 'anthropic_effort', levels: [], adaptiveThinking: true };
    if (caps.thinking?.types?.enabled?.supported) return { kind: 'anthropic_budget' };
    return { kind: 'none' };
  }
  const id = m.id;
  if (/haiku-4-5|sonnet-4-5|-3-|sonnet-4-2|opus-4-1|opus-4-2/.test(id)) return { kind: 'anthropic_budget' };
  if (/opus-4-6|sonnet-4-6/.test(id)) return { kind: 'anthropic_effort', levels: ['low', 'medium', 'high', 'max'], adaptiveThinking: true };
  if (/claude-(opus|sonnet|haiku|fable|mythos)/.test(id)) return { kind: 'anthropic_effort', levels: LEVELS, adaptiveThinking: true };
  return { kind: 'none' };
}

export function anthropicModelInfo(m: AnthropicModel): ProviderModelInfo {
  const caps: Capability[] = ['chat', 'toolCalling'];
  const vision = m.capabilities ? !!m.capabilities.image_input?.supported : true;
  if (vision) caps.push('vision');
  const effort = anthropicEffortSupport(m);
  if (effort.kind !== 'none') caps.push('reasoning');
  return { id: m.id, displayName: m.display_name ?? m.id, capabilities: caps, contextLength: m.max_input_tokens, maxOutput: m.max_tokens, effort };
}

export const anthropicAdapter: ChatAdapter = {
  kind: 'anthropic',
  label: 'Anthropic Claude',
  categories: ['chat'],
  defaultBaseUrl: DEFAULT,
  keyHelp: 'Create a key at platform.claude.com → API keys.',
  docsUrl: 'https://platform.claude.com/docs',

  async testConnection(p) {
    const r = await requestJson<{ data: unknown[] }>({ url: `${baseUrl(p, DEFAULT)}/models?limit=100`, auth: auth(p), headers: headers(p) }, p.name);
    return { ok: true, message: `Connected — ${r.data?.length ?? 0} models available.` };
  },

  async listModels(p, category) {
    if (category !== 'chat') return [];
    const out: ProviderModelInfo[] = [];
    let after: string | undefined;
    for (let page = 0; page < 10; page++) {
      const url = `${baseUrl(p, DEFAULT)}/models?limit=100${after ? `&after_id=${encodeURIComponent(after)}` : ''}`;
      const r = await requestJson<{ data: AnthropicModel[]; has_more?: boolean; last_id?: string }>({ url, auth: auth(p), headers: headers(p) }, p.name);
      out.push(...r.data.map(anthropicModelInfo));
      if (!r.has_more || !r.last_id) break;
      after = r.last_id;
    }
    return out;
  },

  async streamChat(p, req: ChatRequest): Promise<ChatResult> {
    const effort = req.effort === 'auto' ? 'medium' : (req.effort as ConcreteEffort);
    const applied = applyAnthropicEffort(effort, req.effortSupport, req.maxOutputTokens);
    const body: Record<string, unknown> = {
      model: req.model,
      max_tokens: req.maxOutputTokens,
      stream: true,
      messages: toAnthropicMessages(req.messages),
      ...applied.fields,
    };
    if (req.system) body.system = req.system;
    if (req.tools.length)
      body.tools = req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters, eager_input_streaming: true }));
    if (p.config.refusalFallback === true) body.fallbacks = 'default';

    const blocks: Block[] = [];
    const partialJson = new Map<number, string>();
    let text = '';
    let reasoning = '';
    let stopReason = 'end_turn';
    let refusalNote = '';
    let servedModel = req.model;
    const usage: ChatResult['usage'] = {};

    await streamSSE(
      { url: `${baseUrl(p, DEFAULT)}/messages`, method: 'POST', body: JSON.stringify(body), auth: auth(p), headers: headers(p), timeoutMs: 900_000 },
      p.name,
      (event, data) => {
        let j: Record<string, any>;
        try {
          j = JSON.parse(data);
        } catch {
          return;
        }
        const type = event ?? j.type;
        switch (type) {
          case 'message_start':
            usage.inputTokens = j.message?.usage?.input_tokens;
            if (j.message?.model) servedModel = j.message.model;
            break;
          case 'content_block_start': {
            const b = { ...(j.content_block as Block) };
            if (b.type === 'tool_use') {
              b.input = {};
              req.onDelta({ type: 'toolCallStart', id: String(b.id), name: String(b.name) });
            }
            if (b.type === 'fallback') req.onDelta({ type: 'status', text: 'Provider switched to its fallback model for this turn.' });
            blocks[j.index] = b;
            break;
          }
          case 'content_block_delta': {
            const b = blocks[j.index];
            const d = j.delta ?? {};
            if (!b) break;
            if (d.type === 'text_delta') {
              b.text = String(b.text ?? '') + d.text;
              text += d.text;
              req.onDelta({ type: 'text', text: d.text });
            } else if (d.type === 'thinking_delta') {
              b.thinking = String(b.thinking ?? '') + d.thinking;
              reasoning += d.thinking;
              req.onDelta({ type: 'reasoning', text: d.thinking });
            } else if (d.type === 'signature_delta') {
              b.signature = String(b.signature ?? '') + d.signature;
            } else if (d.type === 'input_json_delta') {
              partialJson.set(j.index, (partialJson.get(j.index) ?? '') + d.partial_json);
            } else if (d.type === 'citations_delta') {
              (b.citations as unknown[] | undefined)?.push(d.citation);
            }
            break;
          }
          case 'content_block_stop': {
            const b = blocks[j.index];
            if (b?.type === 'tool_use') {
              const raw = partialJson.get(j.index) ?? '';
              try {
                b.input = raw.trim() ? JSON.parse(raw) : {};
              } catch {
                b.input = {};
                b._invalidInput = true;
              }
            }
            break;
          }
          case 'message_delta':
            if (j.delta?.stop_reason) stopReason = j.delta.stop_reason;
            if (j.delta?.stop_details?.explanation) refusalNote = j.delta.stop_details.explanation;
            if (j.usage?.output_tokens != null) usage.outputTokens = j.usage.output_tokens;
            break;
          case 'error':
            throw new AppError(j.error?.type === 'overloaded_error' ? 'rateLimited' : 'providerError', `${p.name}: ${j.error?.message ?? 'stream error'}`);
        }
      },
      req.signal,
    );

    const finalBlocks = blocks.filter(Boolean);
    const toolCalls: ToolCall[] = [];
    for (const b of finalBlocks) {
      if (b.type !== 'tool_use') continue;
      if (b._invalidInput) {
        delete b._invalidInput;
        toolCalls.push({ id: String(b.id), name: String(b.name), arguments: { __invalid_json__: true } });
      } else toolCalls.push({ id: String(b.id), name: String(b.name), arguments: (b.input as Record<string, unknown>) ?? {} });
    }
    if (stopReason === 'refusal') {
      const msg = `The model declined this request${refusalNote ? `: ${refusalNote}` : '.'}`;
      text = text ? `${text}\n\n${msg}` : msg;
    }
    const dropTools = stopReason === 'max_tokens' || stopReason === 'refusal';
    const rawBlocks = dropTools ? finalBlocks.filter((b) => b.type !== 'tool_use') : finalBlocks;
    return {
      text,
      reasoning,
      toolCalls: dropTools ? [] : toolCalls,
      usage,
      stopReason,
      raw: stopReason === 'refusal' || !rawBlocks.length ? undefined : { providerKind: 'anthropic', modelId: servedModel, content: rawBlocks },
      appliedEffort: applied.label,
    };
  },
};
