import type { Capability, Category, ToolCall } from '@/types';
import type {
  ChatAdapter, ChatRequest, ChatResult, EffortSupport, ImageAdapter, ImageOption, ImageRequest, JobStatus,
  ProviderImage, ProviderMessage, ProviderModelInfo, TestResult, VideoAdapter, VideoOptions, VideoRequest,
} from '../types';
import { requestJson, streamSSE, transport } from '../transport';
import { applyOpenAIEffort, type ConcreteEffort } from '../effort';
import { baseUrl, bearer, dataUrl, safeJson } from './common';
import { AppError, httpError } from '@/lib/errors';
import type { HttpAuth } from '@/native';

// ---------- shared OpenAI-style chat completions (also used by OpenAI-compatible servers) ----------

export function toOpenAIMessages(system: string, messages: ProviderMessage[]): unknown[] {
  const out: unknown[] = [];
  if (system) out.push({ role: 'system', content: system });
  for (const m of messages) {
    if (m.role === 'tool') {
      out.push({ role: 'tool', tool_call_id: m.toolCallId, content: m.content || '(empty)' });
    } else if (m.role === 'assistant') {
      const msg: Record<string, unknown> = { role: 'assistant', content: m.content || null };
      if (m.toolCalls?.length)
        msg.tool_calls = m.toolCalls.map((c) => ({
          id: c.id,
          type: 'function',
          function: { name: c.name, arguments: JSON.stringify(c.arguments) },
        }));
      out.push(msg);
    } else if (m.images?.length) {
      out.push({
        role: 'user',
        content: [
          ...(m.content ? [{ type: 'text', text: m.content }] : []),
          ...m.images.map((i) => ({ type: 'image_url', image_url: { url: dataUrl(i.mime, i.base64) } })),
        ],
      });
    } else out.push({ role: 'user', content: m.content });
  }
  return out;
}

export interface OpenAIChatOptions {
  url: string;
  auth?: HttpAuth;
  providerName: string;
  providerKind: string;
  useMaxCompletionTokens: boolean;
  includeUsage: boolean;
  extraHeaders?: Record<string, string>;
}

export async function openAIChatStream(o: OpenAIChatOptions, req: ChatRequest): Promise<ChatResult> {
  const effort = req.effort === 'auto' ? 'medium' : (req.effort as ConcreteEffort);
  const applied = applyOpenAIEffort(effort, req.effortSupport);
  const body: Record<string, unknown> = {
    model: req.model,
    messages: toOpenAIMessages(req.system, req.messages),
    stream: true,
    ...applied.fields,
  };
  body[o.useMaxCompletionTokens ? 'max_completion_tokens' : 'max_tokens'] = req.maxOutputTokens;
  if (o.includeUsage) body.stream_options = { include_usage: true };
  if (req.tools.length)
    body.tools = req.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));

  let text = '';
  let reasoning = '';
  let stopReason = 'stop';
  const usage: ChatResult['usage'] = {};
  const calls = new Map<number, { id: string; name: string; args: string }>();

  await streamSSE(
    { url: o.url, method: 'POST', body: JSON.stringify(body), auth: o.auth, headers: o.extraHeaders },
    o.providerName,
    (_ev, data) => {
      if (data === '[DONE]') return;
      let j: Record<string, any>;
      try {
        j = JSON.parse(data);
      } catch {
        return;
      }
      if (j.error) throw new AppError('providerError', `${o.providerName}: ${j.error.message ?? 'stream error'}`);
      if (j.usage) {
        usage.inputTokens = j.usage.prompt_tokens;
        usage.outputTokens = j.usage.completion_tokens;
        usage.reasoningTokens = j.usage.completion_tokens_details?.reasoning_tokens;
      }
      const ch = j.choices?.[0];
      if (!ch) return;
      const d = ch.delta ?? {};
      if (typeof d.content === 'string' && d.content) {
        text += d.content;
        req.onDelta({ type: 'text', text: d.content });
      }
      const r = d.reasoning_content ?? d.reasoning;
      if (typeof r === 'string' && r) {
        reasoning += r;
        req.onDelta({ type: 'reasoning', text: r });
      }
      for (const tc of d.tool_calls ?? []) {
        const idx = tc.index ?? 0;
        let c = calls.get(idx);
        if (!c) {
          c = { id: tc.id ?? `call_${idx}`, name: tc.function?.name ?? '', args: '' };
          calls.set(idx, c);
          if (c.name) req.onDelta({ type: 'toolCallStart', id: c.id, name: c.name });
        }
        if (tc.id) c.id = tc.id;
        if (tc.function?.name && !c.name) c.name = tc.function.name;
        if (tc.function?.arguments) c.args += tc.function.arguments;
      }
      if (ch.finish_reason) stopReason = ch.finish_reason;
    },
    req.signal,
  );

  const toolCalls: ToolCall[] = [...calls.values()].map((c) => ({ id: c.id, name: c.name, arguments: safeJson(c.args) }));
  return { text, reasoning, toolCalls, usage, stopReason, appliedEffort: applied.label };
}

// ---------- OpenAI model knowledge (only used where the API itself does not report it) ----------

const CONTEXT: [RegExp, number, number][] = [
  [/^gpt-5/, 400_000, 128_000],
  [/^gpt-4\.1/, 1_047_576, 32_768],
  [/^gpt-4o/, 128_000, 16_384],
  [/^o[34]/, 200_000, 100_000],
  [/^o1/, 200_000, 100_000],
];

export function openAIModelInfo(id: string): ProviderModelInfo | null {
  const l = id.toLowerCase();
  if (/(embedding|tts|whisper|moderation|realtime|audio|transcribe|search|davinci|babbage|computer-use|codex-mini)/.test(l)) return null;
  if (/^(gpt-image|dall-e|chatgpt-image)/.test(l)) {
    const caps: Capability[] = ['image'];
    if (!l.startsWith('dall-e-3')) caps.push('imageEdit', 'imageToImage');
    return { id, displayName: id, capabilities: caps, effort: { kind: 'none' } };
  }
  if (/^sora/.test(l)) return { id, displayName: id, capabilities: ['textToVideo', 'imageToVideo'], effort: { kind: 'none' } };
  if (!/^(gpt-|o\d|chatgpt)/.test(l)) return null;
  const reasoning = /^(o\d|gpt-5)/.test(l) && !/chat-latest/.test(l);
  const caps: Capability[] = ['chat', 'toolCalling'];
  if (/^(gpt-4o|gpt-4\.1|gpt-5|o3|o4|o1(?!-mini)|chatgpt-4o)/.test(l)) caps.push('vision');
  if (reasoning) caps.push('reasoning');
  let effort: EffortSupport = { kind: 'none', note: 'This model has no reasoning-effort parameter.' };
  if (/^gpt-5/.test(l) && reasoning) effort = { kind: 'openai_reasoning_effort', levels: ['minimal', 'low', 'medium', 'high'] };
  else if (/^o[134]/.test(l) && !/^o1-mini/.test(l)) effort = { kind: 'openai_reasoning_effort', levels: ['low', 'medium', 'high'] };
  const ctx = CONTEXT.find(([re]) => re.test(l));
  return { id, displayName: id, capabilities: caps, contextLength: ctx?.[1], maxOutput: ctx?.[2], effort };
}

const forCategory = (m: ProviderModelInfo, c: Category) =>
  c === 'chat'
    ? m.capabilities.includes('chat')
    : c === 'image'
      ? m.capabilities.includes('image')
      : c === 'video'
        ? m.capabilities.includes('textToVideo')
        : false;

// ---------- adapter ----------

const DEFAULT = 'https://api.openai.com/v1';

export const openaiAdapter: ChatAdapter & ImageAdapter & VideoAdapter = {
  kind: 'openai',
  label: 'OpenAI',
  categories: ['chat', 'image', 'video'],
  defaultBaseUrl: DEFAULT,
  keyHelp: 'Create a key at platform.openai.com → API keys.',
  docsUrl: 'https://platform.openai.com/docs/api-reference',

  downloadAuth: (p) => bearer(p),

  async testConnection(p): Promise<TestResult> {
    const r = await requestJson<{ data: unknown[] }>({ url: `${baseUrl(p, DEFAULT)}/models`, auth: bearer(p) }, p.name);
    return { ok: true, message: `Connected — ${r.data?.length ?? 0} models visible.` };
  },

  async listModels(p, category) {
    const r = await requestJson<{ data: { id: string }[] }>({ url: `${baseUrl(p, DEFAULT)}/models`, auth: bearer(p) }, p.name);
    return r.data
      .map((m) => openAIModelInfo(m.id))
      .filter((m): m is ProviderModelInfo => !!m && forCategory(m, category))
      .sort((a, b) => a.id.localeCompare(b.id));
  },

  streamChat(p, req) {
    return openAIChatStream(
      {
        url: `${baseUrl(p, DEFAULT)}/chat/completions`,
        auth: bearer(p),
        providerName: p.name,
        providerKind: 'openai',
        useMaxCompletionTokens: true,
        includeUsage: true,
      },
      req,
    );
  },

  imageOptions(model): ImageOption {
    if (model.startsWith('dall-e-3'))
      return {
        sizes: [{ w: 1024, h: 1024 }, { w: 1792, h: 1024 }, { w: 1024, h: 1792 }],
        qualities: ['standard', 'hd'],
        seed: false,
        negativePrompt: false,
        maxCount: 1,
        modes: ['text'],
      };
    return {
      sizes: [{ w: 1024, h: 1024 }, { w: 1536, h: 1024 }, { w: 1024, h: 1536 }],
      qualities: ['low', 'medium', 'high', 'auto'],
      seed: false,
      negativePrompt: false,
      maxCount: 4,
      modes: ['text', 'image', 'edit'],
    };
  },

  async generateImage(p, req: ImageRequest) {
    const base = baseUrl(p, DEFAULT);
    const size = `${req.width}x${req.height}`;
    const isDalle3 = req.model.startsWith('dall-e-3');
    let res;
    if (req.mode === 'text' || !req.inputImage) {
      const body: Record<string, unknown> = { model: req.model, prompt: req.prompt, n: req.count, size };
      if (isDalle3) {
        body.response_format = 'b64_json';
        body.quality = req.quality === 'high' ? 'hd' : 'standard';
      } else if (req.quality !== 'auto') body.quality = req.quality;
      res = await transport().request({
        url: `${base}/images/generations`,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        auth: bearer(p),
        timeoutMs: 300_000,
      });
    } else {
      res = await transport().request({
        url: `${base}/images/edits`,
        method: 'POST',
        auth: bearer(p),
        timeoutMs: 300_000,
        multipart: [
          { name: 'model', value: req.model },
          { name: 'prompt', value: req.prompt },
          { name: 'n', value: String(req.count) },
          { name: 'size', value: size },
          ...(req.quality !== 'auto' ? [{ name: 'quality', value: req.quality }] : []),
          { name: 'image[]', base64: req.inputImage.base64, filename: 'input.png', contentType: req.inputImage.mime },
          ...(req.maskImage ? [{ name: 'mask', base64: req.maskImage.base64, filename: 'mask.png', contentType: 'image/png' }] : []),
        ],
      });
    }
    if (res.status < 200 || res.status >= 300) throw httpError(res.status, res.body, p.name);
    const j = JSON.parse(res.body) as { data: { b64_json?: string; revised_prompt?: string }[] };
    const images: ProviderImage[] = j.data.filter((d) => d.b64_json).map((d) => ({ mime: 'image/png', base64: d.b64_json! }));
    if (!images.length) throw new AppError('providerError', `${p.name} returned no image data.`);
    return { images, revisedPrompt: j.data[0]?.revised_prompt };
  },

  videoOptions(model): VideoOptions {
    const pro = model.includes('pro');
    return {
      modes: ['text', 'image'],
      durations: [4, 8, 12],
      resolutions: pro ? ['1280x720', '720x1280', '1792x1024', '1024x1792'] : ['1280x720', '720x1280'],
      aspectRatios: [],
      fps: null,
      negativePrompt: false,
    };
  },

  async submitVideo(p, req: VideoRequest) {
    const res = await transport().request({
      url: `${baseUrl(p, DEFAULT)}/videos`,
      method: 'POST',
      auth: bearer(p),
      multipart: [
        { name: 'model', value: req.model },
        { name: 'prompt', value: req.prompt },
        { name: 'seconds', value: String(req.durationSeconds) },
        { name: 'size', value: req.resolution },
        ...(req.mode === 'image' && req.inputImage
          ? [{ name: 'input_reference', base64: req.inputImage.base64, filename: 'reference.png', contentType: req.inputImage.mime }]
          : []),
      ],
    });
    if (res.status < 200 || res.status >= 300) throw httpError(res.status, res.body, p.name);
    const j = JSON.parse(res.body) as { id: string };
    return { jobId: j.id };
  },

  async pollVideo(p, jobId): Promise<JobStatus> {
    const base = baseUrl(p, DEFAULT);
    const j = await requestJson<{ status: string; progress?: number; error?: { message?: string } }>(
      { url: `${base}/videos/${encodeURIComponent(jobId)}`, auth: bearer(p) },
      p.name,
    );
    const state = j.status === 'completed' ? 'succeeded' : j.status === 'failed' ? 'failed' : j.status === 'queued' ? 'queued' : 'running';
    return {
      state,
      progress: (j.progress ?? (state === 'succeeded' ? 100 : 0)) / 100,
      error: j.error?.message,
      outputs:
        state === 'succeeded'
          ? [{ url: `${base}/videos/${encodeURIComponent(jobId)}/content`, mime: 'video/mp4', name: `${jobId}.mp4`, authenticated: true }]
          : undefined,
    };
  },
};
