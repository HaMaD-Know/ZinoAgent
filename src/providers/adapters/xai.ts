import type { Capability, Category, ToolCall } from '@/types';
import type {
  ChatAdapter, ChatResult, EffortSupport, ImageAdapter, ImageOption, JobStatus, ProviderImage, ProviderMessage, ProviderModelInfo,
  VideoAdapter, VideoOptions,
} from '../types';
import { requestJson, streamSSE } from '../transport';
import { applyXaiEffort, type ConcreteEffort } from '../effort';
import { baseUrl, bearer, dataUrl } from './common';
import { AppError } from '@/lib/errors';

/** docs.grok.com uses api.grok.com; https://api.x.ai/v1 answers too and can be set as the base URL. */
const DEFAULT = 'https://api.grok.com/v1';
export const GROK_BUILD_MODEL = 'grok-build-0.1';

type Item = Record<string, any>;

// ---------- chat (Responses API: current Grok models list no other chat API) ----------

/** Conversation → Responses input items. Native items (incl. encrypted reasoning) are replayed only to the model that made them. */
export function toResponsesInput(messages: ProviderMessage[], model: string): Item[] {
  const out: Item[] = [];
  for (const m of messages) {
    if (m.role === 'tool') {
      out.push({ type: 'function_call_output', call_id: m.toolCallId, output: m.content || '(empty)' });
    } else if (m.role === 'assistant') {
      if (m.raw?.providerKind === 'xai' && m.raw.modelId === model && Array.isArray(m.raw.content)) {
        out.push(...(m.raw.content as Item[]));
        continue;
      }
      if (m.content) out.push({ role: 'assistant', content: m.content });
      for (const c of m.toolCalls ?? []) out.push({ type: 'function_call', call_id: c.id, name: c.name, arguments: JSON.stringify(c.arguments) });
    } else if (m.images?.length) {
      out.push({
        role: 'user',
        content: [
          ...(m.content ? [{ type: 'input_text', text: m.content }] : []),
          ...m.images.map((i) => ({ type: 'input_image', image_url: dataUrl(i.mime, i.base64) })),
        ],
      });
    } else out.push({ role: 'user', content: m.content });
  }
  return out;
}

function parseArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object') return raw as Record<string, unknown>;
  const s = String(raw ?? '').trim();
  if (!s) return {};
  try {
    const v = JSON.parse(s);
    if (v && typeof v === 'object' && !Array.isArray(v)) return v;
  } catch {
    /* reported to the model by the tool validator */
  }
  return { __invalid_json__: true };
}

// ---------- models ----------

/** Effort levels when the API does not list them (documented per model; unknown models get no knob). */
export function grokEffortFallback(id: string): EffortSupport {
  if (/^grok-4\.[67]/.test(id)) return { kind: 'xai_effort', levels: ['low', 'medium', 'high', 'xhigh'] };
  if (/^grok-4\.5/.test(id)) return { kind: 'xai_effort', levels: ['low', 'medium', 'high'] };
  if (/^grok-4\.3/.test(id)) return { kind: 'xai_effort', levels: ['none', 'low', 'medium'] };
  return { kind: 'none', note: 'This model does not report a reasoning-effort setting.' };
}

interface GrokModel {
  id: string;
  context_length?: number;
  input_modalities?: string[];
  capabilities?: { reasoning_effort?: unknown };
}

export function grokChatModel(m: GrokModel): ProviderModelInfo {
  const caps: Capability[] = ['chat', 'toolCalling'];
  if (m.input_modalities?.includes('image')) caps.push('vision');
  const reported = m.capabilities?.reasoning_effort;
  const effort: EffortSupport =
    Array.isArray(reported) && reported.length ? { kind: 'xai_effort', levels: reported.map(String) } : grokEffortFallback(m.id);
  if (effort.kind !== 'none') caps.push('reasoning');
  return { id: m.id, displayName: m.id, capabilities: caps, contextLength: m.context_length, effort };
}

const IMAGE_RATIOS = ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '2:1', '1:2', '21:9', '5:2', 'auto'];
const VIDEO_RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4', '3:2', '2:3', '21:9', '5:2'];

export const xaiAdapter: ChatAdapter & ImageAdapter & VideoAdapter = {
  kind: 'xai',
  label: 'xAI Grok',
  categories: ['chat', 'image', 'video'],
  defaultBaseUrl: DEFAULT,
  keyHelp: 'Create a key at console.x.ai → API Keys. Grok Build uses the same kind of key; a Grok Build subscription login does not work in other apps.',
  docsUrl: 'https://docs.grok.com',
  downloadAuth: () => undefined,

  async testConnection(p) {
    const r = await requestJson<{ data?: unknown[] }>({ url: `${baseUrl(p, DEFAULT)}/models`, auth: bearer(p) }, p.name);
    return { ok: true, message: `Connected — ${r.data?.length ?? 0} models visible to this key.` };
  },

  async listModels(p, category: Category) {
    const base = baseUrl(p, DEFAULT);
    const get = async (path: string) => (await requestJson<{ models?: GrokModel[] }>({ url: `${base}/${path}`, auth: bearer(p) }, p.name)).models ?? [];
    if (category === 'chat') {
      const models = await get('language-models');
      // Only /models carries context_length; the list is still usable without it.
      const extra = await requestJson<{ data?: GrokModel[] }>({ url: `${base}/models`, auth: bearer(p) }, p.name).catch(() => ({ data: [] as GrokModel[] }));
      const byId = new Map((extra.data ?? []).map((m) => [m.id, m]));
      return models
        .map((m) => grokChatModel({ ...m, context_length: m.context_length ?? byId.get(m.id)?.context_length, capabilities: m.capabilities ?? byId.get(m.id)?.capabilities }))
        .sort((a, b) => b.id.localeCompare(a.id, undefined, { numeric: true }));
    }
    if (category === 'image')
      return (await get('image-generation-models')).map((m) => ({ id: m.id, displayName: m.id, capabilities: ['image', 'imageEdit'] as Capability[], effort: { kind: 'none' as const } }));
    if (category === 'video')
      return (await get('video-generation-models')).map((m) => ({ id: m.id, displayName: m.id, capabilities: ['textToVideo', 'imageToVideo'] as Capability[], effort: { kind: 'none' as const } }));
    return [];
  },

  customModel(id, category) {
    return category === 'chat' ? grokChatModel({ id }) : null;
  },

  async streamChat(p, req): Promise<ChatResult> {
    const applied = applyXaiEffort(req.effort === 'auto' ? 'medium' : (req.effort as ConcreteEffort), req.effortSupport);
    const body: Record<string, unknown> = {
      model: req.model,
      input: toResponsesInput(req.messages, req.model),
      stream: true,
      // Nothing is kept on xAI's side; encrypted reasoning comes back to us and is replayed instead.
      store: false,
      include: ['reasoning.encrypted_content'],
      max_output_tokens: req.maxOutputTokens,
      ...applied.fields,
    };
    if (req.system) body.instructions = req.system;
    if (req.tools.length) body.tools = req.tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters }));

    let text = '';
    let reasoning = '';
    let final: Item | null = null;
    const collected: Item[] = [];
    await streamSSE(
      { url: `${baseUrl(p, DEFAULT)}/responses`, method: 'POST', body: JSON.stringify(body), auth: bearer(p), timeoutMs: 900_000 },
      p.name,
      (event, data) => {
        if (data === '[DONE]') return;
        let j: Item;
        try {
          j = JSON.parse(data);
        } catch {
          return;
        }
        switch (j.type ?? event) {
          case 'response.output_text.delta':
            text += j.delta ?? '';
            req.onDelta({ type: 'text', text: j.delta ?? '' });
            break;
          case 'response.reasoning_summary_text.delta':
          case 'response.reasoning_text.delta':
            reasoning += j.delta ?? '';
            req.onDelta({ type: 'reasoning', text: j.delta ?? '' });
            break;
          case 'response.output_item.added':
            if (j.item?.type === 'function_call') req.onDelta({ type: 'toolCallStart', id: j.item.call_id, name: j.item.name });
            break;
          case 'response.output_item.done':
            if (j.item) collected.push(j.item);
            break;
          case 'response.completed':
          case 'response.incomplete':
            final = j.response ?? {};
            break;
          case 'response.failed':
          case 'error':
            throw new AppError('providerError', `${p.name}: ${j.response?.error?.message ?? j.error?.message ?? j.message ?? 'the response failed'}`);
        }
      },
      req.signal,
    );

    const done = final as Item | null;
    if (!done && !collected.length && !text) throw new AppError('providerError', `${p.name}: the reply ended before it was complete.`);
    const output: Item[] = done?.output?.length ? done.output : collected;
    if (!text)
      text = output
        .filter((i) => i.type === 'message')
        .flatMap((i) => i.content ?? [])
        .map((c: Item) => c.text ?? c.refusal ?? '')
        .join('');
    const truncated = done?.status === 'incomplete';
    // A cut-off reply may hold half a tool call: never run it, and never replay it without a result.
    const kept = truncated ? output.filter((i) => i.type !== 'function_call') : output;
    const toolCalls: ToolCall[] = kept.filter((i) => i.type === 'function_call').map((i) => ({ id: i.call_id, name: i.name, arguments: parseArgs(i.arguments) }));
    return {
      text,
      reasoning,
      toolCalls,
      usage: {
        inputTokens: done?.usage?.input_tokens,
        outputTokens: done?.usage?.output_tokens,
        reasoningTokens: done?.usage?.output_tokens_details?.reasoning_tokens,
      },
      stopReason: truncated ? 'max_tokens' : toolCalls.length ? 'tool_calls' : 'stop',
      raw: kept.length ? { providerKind: 'xai', modelId: req.model, content: kept } : undefined,
      appliedEffort: applied.label,
    };
  },

  imageOptions(model): ImageOption {
    return {
      aspectRatios: IMAGE_RATIOS,
      qualities: model.startsWith('grok-imagine-image-2') ? ['low', 'medium', 'auto'] : undefined,
      seed: false,
      negativePrompt: false,
      maxCount: 10,
      modes: ['text', 'edit'],
    };
  },

  async generateImage(p, req) {
    const edit = req.mode !== 'text' && !!req.inputImage;
    const body: Record<string, unknown> = {
      model: req.model,
      prompt: req.prompt,
      n: req.count,
      aspect_ratio: IMAGE_RATIOS.includes(req.aspectRatio) ? req.aspectRatio : 'auto',
      response_format: 'b64_json',
    };
    if (edit) body.image = { type: 'image_url', url: dataUrl(req.inputImage!.mime, req.inputImage!.base64) };
    else if (req.model.startsWith('grok-imagine-image-2') && req.quality !== 'high') body.quality = req.quality;
    const j = await requestJson<{ data?: { b64_json?: string; mime_type?: string }[] }>(
      { url: `${baseUrl(p, DEFAULT)}/images/${edit ? 'edits' : 'generations'}`, method: 'POST', auth: bearer(p), body: JSON.stringify(body), timeoutMs: 300_000 },
      p.name,
    );
    const images: ProviderImage[] = (j.data ?? []).filter((d) => d.b64_json).map((d) => ({ mime: d.mime_type ?? sniffImage(d.b64_json!), base64: d.b64_json! }));
    if (!images.length) throw new AppError('providerError', `${p.name} returned no image.`);
    return { images };
  },

  videoOptions(model): VideoOptions {
    return {
      modes: ['text', 'image'],
      durations: [4, 6, 8, 10, 12, 15],
      resolutions: model.startsWith('grok-imagine-video-1.5') ? ['480p', '720p', '1080p'] : ['480p', '720p'],
      aspectRatios: VIDEO_RATIOS,
      fps: null,
      negativePrompt: false,
    };
  },

  async submitVideo(p, req) {
    const body: Record<string, unknown> = { model: req.model, prompt: req.prompt, duration: req.durationSeconds, resolution: req.resolution };
    // The output follows the input picture's shape, so aspect_ratio only applies to text-to-video.
    if (req.mode === 'image' && req.inputImage) body.image = { url: dataUrl(req.inputImage.mime, req.inputImage.base64) };
    else if (req.aspectRatio) body.aspect_ratio = req.aspectRatio;
    const j = await requestJson<{ request_id: string }>(
      { url: `${baseUrl(p, DEFAULT)}/videos/generations`, method: 'POST', auth: bearer(p), body: JSON.stringify(body) },
      p.name,
    );
    if (!j.request_id) throw new AppError('providerError', `${p.name} did not return a request id.`);
    return { jobId: j.request_id };
  },

  async pollVideo(p, jobId): Promise<JobStatus> {
    const j = await requestJson<{ status?: string; progress?: number; video?: { url?: string }; error?: { code?: string; message?: string } }>(
      { url: `${baseUrl(p, DEFAULT)}/videos/${encodeURIComponent(jobId)}`, auth: bearer(p) },
      p.name,
    );
    if (j.status === 'done') {
      if (!j.video?.url) return { state: 'failed', progress: 1, error: 'The video finished but no file was returned (it may have been filtered).' };
      return { state: 'succeeded', progress: 1, outputs: [{ url: j.video.url, mime: 'video/mp4', name: 'grok.mp4' }] };
    }
    if (j.status === 'failed' || j.status === 'expired') return { state: 'failed', progress: 0, error: j.error?.message ?? `Request ${j.status}` };
    return { state: 'running', progress: (j.progress ?? 0) / 100 };
  },
};

function sniffImage(b64: string): string {
  return b64.startsWith('/9j/') ? 'image/jpeg' : b64.startsWith('UklG') ? 'image/webp' : 'image/png';
}
