import type { Capability } from '@/types';
import type { ChatAdapter, EffortSupport, ImageAdapter, ProviderImage, ProviderModelInfo } from '../types';
import { requestJson, transport } from '../transport';
import { openAIChatStream } from './openai';
import { baseUrl, bearer } from './common';
import { AppError, httpError } from '@/lib/errors';

interface CompatModel {
  id: string;
  name?: string;
  context_length?: number;
  max_context_length?: number;
  top_provider?: { max_completion_tokens?: number };
  architecture?: { input_modalities?: string[]; output_modalities?: string[] };
  supported_parameters?: string[];
}

/**
 * Any OpenAI-compatible server: OpenRouter, Ollama, LM Studio, vLLM, llama.cpp server, Together, Groq…
 * Capabilities are read from the /models payload when the server reports them (OpenRouter does);
 * otherwise only “chat” is assumed and tool calling follows the provider's “Tool calling” toggle.
 */
export function compatModelInfo(m: CompatModel, toolCallingDefault: boolean): ProviderModelInfo {
  const caps: Capability[] = [];
  const inMods = m.architecture?.input_modalities;
  const outMods = m.architecture?.output_modalities;
  const params = m.supported_parameters;
  if (!outMods || outMods.includes('text')) caps.push('chat');
  if (outMods?.includes('image')) caps.push('image');
  if (inMods?.includes('image')) caps.push('vision');
  if (params ? params.includes('tools') : toolCallingDefault) caps.push('toolCalling');
  const reasoning = !!params?.some((x) => x === 'reasoning' || x === 'reasoning_effort' || x === 'include_reasoning');
  if (reasoning) caps.push('reasoning');
  const effort: EffortSupport = params?.includes('reasoning_effort') || params?.includes('reasoning')
    ? { kind: 'openai_reasoning_effort', levels: ['low', 'medium', 'high'] }
    : { kind: 'none', note: 'This server does not report a reasoning-effort parameter for this model.' };
  return {
    id: m.id,
    displayName: m.name ?? m.id,
    capabilities: caps,
    contextLength: m.context_length ?? m.max_context_length,
    maxOutput: m.top_provider?.max_completion_tokens,
    effort,
  };
}

export const compatibleAdapter: ChatAdapter & ImageAdapter = {
  kind: 'openai-compatible',
  label: 'OpenAI-compatible',
  categories: ['chat', 'image'],
  defaultBaseUrl: '',
  needsBaseUrl: true,
  keyOptional: true,
  keyHelp: 'Optional for local servers (Ollama, LM Studio). Required for hosted services such as OpenRouter.',
  docsUrl: 'https://platform.openai.com/docs/api-reference/chat',

  async testConnection(p) {
    const r = await requestJson<{ data?: unknown[] }>({ url: `${baseUrl(p, '')}/models`, auth: bearer(p, true) }, p.name);
    return { ok: true, message: `Connected — ${r.data?.length ?? 0} models listed.` };
  },

  async listModels(p, category) {
    const r = await requestJson<{ data?: CompatModel[] }>({ url: `${baseUrl(p, '')}/models`, auth: bearer(p, true) }, p.name);
    const tc = p.config.toolCalling !== false;
    return (r.data ?? [])
      .map((m) => compatModelInfo(m, tc))
      .filter((m) => (category === 'chat' ? m.capabilities.includes('chat') : category === 'image' ? m.capabilities.includes('image') : false))
      .sort((a, b) => a.id.localeCompare(b.id));
  },

  streamChat(p, req) {
    return openAIChatStream(
      {
        url: `${baseUrl(p, '')}/chat/completions`,
        auth: bearer(p, true),
        providerName: p.name,
        providerKind: 'openai-compatible',
        useMaxCompletionTokens: false,
        includeUsage: p.config.includeUsage !== false,
      },
      req,
    );
  },

  imageOptions() {
    return {
      sizes: [{ w: 1024, h: 1024 }, { w: 1536, h: 1024 }, { w: 1024, h: 1536 }, { w: 512, h: 512 }],
      qualities: ['auto'],
      seed: false,
      negativePrompt: false,
      maxCount: 1,
      modes: ['text'],
    };
  },

  async generateImage(p, req) {
    const res = await transport().request({
      url: `${baseUrl(p, '')}/images/generations`,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      auth: bearer(p, true),
      timeoutMs: 300_000,
      body: JSON.stringify({ model: req.model, prompt: req.prompt, n: req.count, size: `${req.width}x${req.height}`, response_format: 'b64_json' }),
    });
    if (res.status < 200 || res.status >= 300) throw httpError(res.status, res.body, p.name);
    const j = JSON.parse(res.body) as { data?: { b64_json?: string }[] };
    const images: ProviderImage[] = (j.data ?? []).filter((d) => d.b64_json).map((d) => ({ mime: 'image/png', base64: d.b64_json! }));
    if (!images.length) throw new AppError('providerError', `${p.name} returned no image data (server may not support /images/generations).`);
    return { images };
  },
};
