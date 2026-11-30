import type { Capability, Category, ToolCall } from '@/types';
import type {
  ChatAdapter, ChatResult, EffortSupport, ImageAdapter, ImageOption, JobStatus, ProviderConfig, ProviderImage,
  ProviderMessage, ProviderModelInfo, VideoAdapter, VideoOptions,
} from '../types';
import { requestJson, streamSSE } from '../transport';
import { applyGeminiEffort, type ConcreteEffort } from '../effort';
import { baseUrl, requireKey } from './common';
import { AppError } from '@/lib/errors';
import type { HttpAuth } from '@/native';
import { uid } from '@/lib/id';

const DEFAULT = 'https://generativelanguage.googleapis.com/v1beta';
const auth = (p: ProviderConfig): HttpAuth => ({ keyId: requireKey(p)!, header: 'x-goog-api-key', prefix: '' });

type Part = Record<string, unknown>;

export function toGeminiContents(messages: ProviderMessage[]): { role: 'user' | 'model'; parts: Part[] }[] {
  const out: { role: 'user' | 'model'; parts: Part[] }[] = [];
  const push = (role: 'user' | 'model', parts: Part[]) => {
    if (!parts.length) return;
    const last = out[out.length - 1];
    if (last && last.role === role) last.parts.push(...parts);
    else out.push({ role, parts });
  };
  for (const m of messages) {
    if (m.role === 'tool') {
      push('user', [{ functionResponse: { name: m.toolName ?? 'tool', response: m.toolIsError ? { error: m.content } : { result: m.content } } }]);
    } else if (m.role === 'assistant') {
      if (m.raw?.providerKind === 'gemini' && Array.isArray(m.raw.content)) {
        push('model', m.raw.content as Part[]);
        continue;
      }
      const parts: Part[] = [];
      if (m.content) parts.push({ text: m.content });
      for (const c of m.toolCalls ?? []) parts.push({ functionCall: { name: c.name, args: c.arguments } });
      push('model', parts);
    } else {
      const parts: Part[] = [];
      for (const i of m.images ?? []) parts.push({ inlineData: { mimeType: i.mime, data: i.base64 } });
      if (m.content) parts.push({ text: m.content });
      push('user', parts);
    }
  }
  return out;
}

interface GeminiModel {
  name: string;
  displayName?: string;
  inputTokenLimit?: number;
  outputTokenLimit?: number;
  supportedGenerationMethods?: string[];
  thinking?: boolean;
}

export function geminiEffortSupport(id: string, thinking?: boolean): EffortSupport {
  if (/gemini-[3-9]/.test(id)) return { kind: 'gemini_level', levels: /flash/.test(id) ? ['minimal', 'low', 'medium', 'high'] : ['low', 'high'] };
  if (/gemini-2\.5-pro/.test(id)) return { kind: 'gemini_budget', min: 128, max: 32768, canDisable: false };
  if (/gemini-2\.5-flash-lite/.test(id)) return { kind: 'gemini_budget', min: 512, max: 24576, canDisable: true };
  if (/gemini-2\.5-flash/.test(id)) return { kind: 'gemini_budget', min: 1, max: 24576, canDisable: true };
  if (thinking) return { kind: 'gemini_budget', min: 1, max: 24576, canDisable: false };
  return { kind: 'none' };
}

export function geminiModelInfo(m: GeminiModel): ProviderModelInfo | null {
  const id = m.name.replace(/^models\//, '');
  const methods = m.supportedGenerationMethods ?? [];
  const caps: Capability[] = [];
  if (/^veo/.test(id) && methods.includes('predictLongRunning')) caps.push('textToVideo', 'imageToVideo');
  else if (/^imagen/.test(id) && methods.includes('predict')) caps.push('image');
  else if (/^gemini/.test(id) && methods.includes('generateContent')) {
    if (/(tts|embedding|native-audio|live)/.test(id)) return null;
    if (/image/.test(id)) caps.push('image', 'imageEdit', 'imageToImage');
    else caps.push('chat', 'toolCalling', 'vision');
  } else return null;
  const effort = caps.includes('chat') ? geminiEffortSupport(id, m.thinking) : ({ kind: 'none' } as EffortSupport);
  if (effort.kind !== 'none') caps.push('reasoning');
  return { id, displayName: m.displayName ?? id, capabilities: caps, contextLength: m.inputTokenLimit, maxOutput: m.outputTokenLimit, effort };
}

const forCategory = (m: ProviderModelInfo, c: Category) =>
  c === 'chat' ? m.capabilities.includes('chat') : c === 'image' ? m.capabilities.includes('image') : c === 'video' ? m.capabilities.includes('textToVideo') : false;

function ratioOf(w: number, h: number): string {
  const r = w / h;
  const opts: [string, number][] = [['1:1', 1], ['16:9', 16 / 9], ['9:16', 9 / 16], ['4:3', 4 / 3], ['3:4', 3 / 4], ['3:2', 1.5], ['2:3', 2 / 3], ['21:9', 21 / 9]];
  return opts.reduce((a, b) => (Math.abs(b[1] - r) < Math.abs(a[1] - r) ? b : a))[0];
}

export const geminiAdapter: ChatAdapter & ImageAdapter & VideoAdapter = {
  kind: 'gemini',
  label: 'Google Gemini',
  categories: ['chat', 'image', 'video'],
  defaultBaseUrl: DEFAULT,
  keyHelp: 'Create a key at aistudio.google.com → Get API key.',
  docsUrl: 'https://ai.google.dev/api',

  downloadAuth: (p) => auth(p),

  async testConnection(p) {
    const r = await requestJson<{ models?: unknown[] }>({ url: `${baseUrl(p, DEFAULT)}/models?pageSize=50`, auth: auth(p) }, p.name);
    return { ok: true, message: `Connected — ${r.models?.length ?? 0}+ models visible.` };
  },

  async listModels(p, category) {
    const out: ProviderModelInfo[] = [];
    let token: string | undefined;
    for (let i = 0; i < 10; i++) {
      const r = await requestJson<{ models?: GeminiModel[]; nextPageToken?: string }>(
        { url: `${baseUrl(p, DEFAULT)}/models?pageSize=1000${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`, auth: auth(p) },
        p.name,
      );
      for (const m of r.models ?? []) {
        const info = geminiModelInfo(m);
        if (info && forCategory(info, category)) out.push(info);
      }
      if (!r.nextPageToken) break;
      token = r.nextPageToken;
    }
    return out.sort((a, b) => a.id.localeCompare(b.id));
  },

  async streamChat(p, req): Promise<ChatResult> {
    const effort = req.effort === 'auto' ? 'medium' : (req.effort as ConcreteEffort);
    const applied = applyGeminiEffort(effort, req.effortSupport);
    const body: Record<string, unknown> = {
      contents: toGeminiContents(req.messages),
      generationConfig: { maxOutputTokens: req.maxOutputTokens, ...applied.fields },
    };
    if (req.system) body.systemInstruction = { parts: [{ text: req.system }] };
    if (req.tools.length)
      body.tools = [{ functionDeclarations: req.tools.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: t.parameters })) }];

    let text = '';
    let reasoning = '';
    let stopReason = 'STOP';
    const usage: ChatResult['usage'] = {};
    const rawParts: Part[] = [];
    const toolCalls: ToolCall[] = [];

    await streamSSE(
      {
        url: `${baseUrl(p, DEFAULT)}/models/${encodeURIComponent(req.model)}:streamGenerateContent?alt=sse`,
        method: 'POST',
        body: JSON.stringify(body),
        auth: auth(p),
        timeoutMs: 900_000,
      },
      p.name,
      (_e, data) => {
        let j: Record<string, any>;
        try {
          j = JSON.parse(data);
        } catch {
          return;
        }
        if (j.error) throw new AppError('providerError', `${p.name}: ${j.error.message}`);
        if (j.promptFeedback?.blockReason) throw new AppError('providerError', `${p.name} blocked the prompt (${j.promptFeedback.blockReason}).`);
        if (j.usageMetadata) {
          usage.inputTokens = j.usageMetadata.promptTokenCount;
          usage.outputTokens = j.usageMetadata.candidatesTokenCount;
          usage.reasoningTokens = j.usageMetadata.thoughtsTokenCount;
        }
        const cand = j.candidates?.[0];
        if (!cand) return;
        if (cand.finishReason) stopReason = cand.finishReason;
        for (const part of cand.content?.parts ?? []) {
          if (part.thought && typeof part.text === 'string') {
            reasoning += part.text;
            req.onDelta({ type: 'reasoning', text: part.text });
            rawParts.push(part);
          } else if (typeof part.text === 'string') {
            text += part.text;
            req.onDelta({ type: 'text', text: part.text });
            const last = rawParts[rawParts.length - 1];
            if (last && typeof last.text === 'string' && !last.thought && !last.thoughtSignature && !part.thoughtSignature) last.text += part.text;
            else rawParts.push({ ...part });
          } else if (part.functionCall) {
            const id = part.functionCall.id ?? uid('call');
            toolCalls.push({ id, name: part.functionCall.name, arguments: part.functionCall.args ?? {} });
            req.onDelta({ type: 'toolCallStart', id, name: part.functionCall.name });
            rawParts.push(part);
          } else rawParts.push(part);
        }
      },
      req.signal,
    );
    if (['SAFETY', 'RECITATION', 'PROHIBITED_CONTENT', 'BLOCKLIST'].includes(stopReason) && !text)
      text = `The model stopped without an answer (${stopReason}).`;
    return {
      text,
      reasoning,
      toolCalls,
      usage,
      stopReason,
      raw: rawParts.length ? { providerKind: 'gemini', modelId: req.model, content: rawParts } : undefined,
      appliedEffort: applied.label,
    };
  },

  imageOptions(model): ImageOption {
    if (model.startsWith('imagen'))
      return { aspectRatios: ['1:1', '3:4', '4:3', '9:16', '16:9'], seed: false, negativePrompt: false, maxCount: 4, modes: ['text'] };
    return { aspectRatios: ['1:1', '3:2', '2:3', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'], seed: false, negativePrompt: false, maxCount: 1, modes: ['text', 'image', 'edit'] };
  },

  async generateImage(p, req) {
    const base = baseUrl(p, DEFAULT);
    const aspectRatio = req.aspectRatio || ratioOf(req.width, req.height);
    if (req.model.startsWith('imagen')) {
      const j = await requestJson<{ predictions?: { bytesBase64Encoded?: string; mimeType?: string }[] }>(
        {
          url: `${base}/models/${encodeURIComponent(req.model)}:predict`,
          method: 'POST',
          auth: auth(p),
          timeoutMs: 300_000,
          body: JSON.stringify({ instances: [{ prompt: req.prompt }], parameters: { sampleCount: req.count, aspectRatio } }),
        },
        p.name,
      );
      const images = (j.predictions ?? []).filter((x) => x.bytesBase64Encoded).map((x) => ({ mime: x.mimeType ?? 'image/png', base64: x.bytesBase64Encoded! }));
      if (!images.length) throw new AppError('providerError', `${p.name} returned no images (the prompt may have been filtered).`);
      return { images };
    }
    const parts: Part[] = [];
    if (req.inputImage) parts.push({ inlineData: { mimeType: req.inputImage.mime, data: req.inputImage.base64 } });
    parts.push({ text: req.prompt });
    const j = await requestJson<{ candidates?: { content?: { parts?: Part[] } }[] }>(
      {
        url: `${base}/models/${encodeURIComponent(req.model)}:generateContent`,
        method: 'POST',
        auth: auth(p),
        timeoutMs: 300_000,
        body: JSON.stringify({
          contents: [{ role: 'user', parts }],
          generationConfig: { responseModalities: ['TEXT', 'IMAGE'], imageConfig: { aspectRatio } },
        }),
      },
      p.name,
    );
    const images: ProviderImage[] = [];
    for (const part of j.candidates?.[0]?.content?.parts ?? []) {
      const d = (part.inlineData ?? part.inline_data) as { mimeType?: string; mime_type?: string; data?: string } | undefined;
      if (d?.data) images.push({ mime: d.mimeType ?? d.mime_type ?? 'image/png', base64: d.data });
    }
    if (!images.length) throw new AppError('providerError', `${p.name} returned no image (the model may have answered with text only).`);
    return { images };
  },

  videoOptions(model): VideoOptions {
    const v3 = /veo-3/.test(model);
    return {
      modes: ['text', 'image'],
      durations: v3 ? [4, 6, 8] : [5, 6, 7, 8],
      resolutions: v3 ? ['720p', '1080p'] : ['720p'],
      aspectRatios: ['16:9', '9:16'],
      fps: null,
      negativePrompt: true,
    };
  },

  async submitVideo(p, req) {
    const instance: Record<string, unknown> = { prompt: req.prompt };
    if (req.mode === 'image' && req.inputImage) instance.image = { bytesBase64Encoded: req.inputImage.base64, mimeType: req.inputImage.mime };
    const parameters: Record<string, unknown> = { aspectRatio: req.aspectRatio, durationSeconds: req.durationSeconds };
    if (/veo-3/.test(req.model)) parameters.resolution = req.resolution;
    if (req.negativePrompt) parameters.negativePrompt = req.negativePrompt;
    const j = await requestJson<{ name: string }>(
      {
        url: `${baseUrl(p, DEFAULT)}/models/${encodeURIComponent(req.model)}:predictLongRunning`,
        method: 'POST',
        auth: auth(p),
        body: JSON.stringify({ instances: [instance], parameters }),
      },
      p.name,
    );
    return { jobId: j.name };
  },

  async pollVideo(p, jobId): Promise<JobStatus> {
    const j = await requestJson<{ done?: boolean; error?: { message?: string }; response?: any }>(
      { url: `${baseUrl(p, DEFAULT)}/${jobId}`, auth: auth(p) },
      p.name,
    );
    if (j.error) return { state: 'failed', progress: 0, error: j.error.message };
    if (!j.done) return { state: 'running', progress: 0, message: 'Generating…' };
    const samples = j.response?.generateVideoResponse?.generatedSamples ?? [];
    const outputs = samples
      .map((s: any, i: number) => s?.video?.uri && { url: s.video.uri, mime: 'video/mp4', name: `veo-${i + 1}.mp4`, authenticated: true })
      .filter(Boolean);
    if (!outputs.length) {
      const reasons = j.response?.generateVideoResponse?.raiMediaFilteredReasons;
      return { state: 'failed', progress: 1, error: reasons?.join('; ') || 'No video returned.' };
    }
    return { state: 'succeeded', progress: 1, outputs };
  },
};
