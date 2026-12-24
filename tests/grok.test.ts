import { afterEach, describe, expect, it } from 'vitest';
import { setTransport, type Transport } from '@/providers/transport';
import { grokChatModel, toResponsesInput, xaiAdapter } from '@/providers/adapters/xai';
import { applyXaiEffort } from '@/providers/effort';
import { providers } from '@/services/provider-manager';
import type { ChatRequest, ProviderConfig, VideoRequest } from '@/providers/types';
import type { HttpRequest } from '@/native';

const p: ProviderConfig = {
  id: 'p', kind: 'xai', category: 'chat', name: 'Grok', baseUrl: null, enabled: true, paid: true, defaultModel: null, activeKeyId: 'k',
  status: 'ok', statusMessage: null, lastTestedAt: null, config: {},
};
const ev = (type: string, d: object = {}) => `event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`;
const req = (over: Partial<ChatRequest> = {}): ChatRequest => ({
  model: 'grok-4.7', system: 'sys', messages: [{ role: 'user', content: 'hi' }],
  tools: [{ name: 'files_list', description: 'list', parameters: { type: 'object', properties: {} } }], effort: 'maximum',
  effortSupport: { kind: 'xai_effort', levels: ['low', 'medium', 'high', 'xhigh'] }, maxOutputTokens: 900, onDelta: () => undefined, ...over,
});
function fake(o: { json?: (r: HttpRequest) => object; chunks?: string[] }): { sent: HttpRequest[]; t: Transport } {
  const sent: HttpRequest[] = [];
  return {
    sent,
    t: {
      async request(r) {
        sent.push(r);
        return { status: 200, headers: {}, body: JSON.stringify(o.json?.(r) ?? {}) };
      },
      async stream(r, onChunk) {
        sent.push(r);
        o.chunks?.forEach(onChunk);
        return { status: 200 };
      },
    },
  };
}
afterEach(() => setTransport(null));

const reasoning = { type: 'reasoning', id: 'r1', encrypted_content: 'abc', summary: [{ type: 'summary_text', text: 'Look first.' }] };
const fc = { type: 'function_call', call_id: 'c1', name: 'files_list', arguments: '{"path":"cars"}' };

describe('Grok chat (Responses API)', () => {
  it('streams text, reasoning and tool calls and replays native items', async () => {
    const f = fake({
      chunks: [
        ev('response.created', { response: { status: 'in_progress' } }),
        ev('response.reasoning_summary_text.delta', { delta: 'Look first.' }),
        ev('response.output_item.done', { item: reasoning }),
        ev('response.output_text.delta', { delta: 'Check' }) + ev('response.output_text.delta', { delta: 'ing.' }),
        ev('response.output_item.added', { item: fc }) + ev('response.output_item.done', { item: fc }),
        ev('response.completed', { response: { status: 'completed', output: [reasoning, fc], usage: { input_tokens: 9, output_tokens: 7, output_tokens_details: { reasoning_tokens: 4 } } } }),
      ],
    });
    setTransport(f.t);
    let streamed = '';
    const r = await xaiAdapter.streamChat(p, req({ onDelta: (d) => d.type === 'text' && (streamed += d.text) }));
    expect(streamed).toBe('Checking.');
    expect(r).toMatchObject({ text: 'Checking.', reasoning: 'Look first.', usage: { inputTokens: 9, outputTokens: 7, reasoningTokens: 4 }, appliedEffort: 'reasoning effort=xhigh' });
    expect(r.toolCalls).toEqual([{ id: 'c1', name: 'files_list', arguments: { path: 'cars' } }]);
    expect(f.sent[0].url).toBe('https://api.grok.com/v1/responses');
    const body = JSON.parse(f.sent[0].body!);
    expect(body).toMatchObject({ instructions: 'sys', store: false, max_output_tokens: 900, reasoning: { effort: 'xhigh' } });
    expect(body.tools[0]).toMatchObject({ type: 'function', name: 'files_list' });

    const turn = [
      { role: 'assistant' as const, content: 'Checking.', toolCalls: r.toolCalls, raw: r.raw },
      { role: 'tool' as const, content: 'a.glb', toolCallId: 'c1' },
    ];
    expect(toResponsesInput(turn, 'grok-4.7')).toEqual([reasoning, fc, { type: 'function_call_output', call_id: 'c1', output: 'a.glb' }]);
    // Encrypted reasoning belongs to the model that wrote it.
    const other = toResponsesInput(turn, 'grok-build-0.1');
    expect(JSON.stringify(other)).not.toContain('encrypted_content');
    expect(other[1]).toMatchObject({ type: 'function_call', call_id: 'c1' });
  });

  it('never runs a tool call from a cut-off reply, and reports failures', async () => {
    setTransport(fake({ chunks: [ev('response.incomplete', { response: { status: 'incomplete', output: [reasoning, { ...fc, arguments: '{"pa' }] } })] }).t);
    const r = await xaiAdapter.streamChat(p, req());
    expect(r.toolCalls).toEqual([]);
    expect(r.stopReason).toBe('max_tokens');
    expect(r.raw!.content).toEqual([reasoning]);
    setTransport(fake({ chunks: [ev('response.failed', { response: { error: { message: 'no credits' } } })] }).t);
    await expect(xaiAdapter.streamChat(p, req())).rejects.toThrow(/no credits/);
    setTransport(fake({ chunks: [ev('response.created')] }).t);
    await expect(xaiAdapter.streamChat(p, req())).rejects.toThrow(/before it was complete/);
  });

  it('uses the effort levels the model reports', () => {
    expect(grokChatModel({ id: 'grok-x', capabilities: { reasoning_effort: ['low', 'high'] } }).effort).toEqual({ kind: 'xai_effort', levels: ['low', 'high'] });
    expect(applyXaiEffort('minimal', grokChatModel({ id: 'grok-4.3' }).effort).fields).toEqual({ reasoning: { effort: 'none' } });
    expect(applyXaiEffort('high', grokChatModel({ id: 'grok-4.3' }).effort).fields).toEqual({ reasoning: { effort: 'medium' } });
    expect(applyXaiEffort('high', grokChatModel({ id: 'grok-build-0.1' }).effort).fields).toEqual({});
  });
});

describe('Grok images and video', () => {
  it('generates and edits images', async () => {
    const f = fake({ json: () => ({ data: [{ b64_json: '/9j/AAA' }] }) });
    setTransport(f.t);
    const base = { model: 'grok-imagine-image-2.0', prompt: 'car', width: 1, height: 1, aspectRatio: '7:5', quality: 'medium' as const, count: 2 };
    expect((await xaiAdapter.generateImage(p, { ...base, mode: 'text' })).images[0].mime).toBe('image/jpeg');
    expect(JSON.parse(f.sent[0].body!)).toEqual({ model: 'grok-imagine-image-2.0', prompt: 'car', n: 2, aspect_ratio: 'auto', response_format: 'b64_json', quality: 'medium' });
    await xaiAdapter.generateImage(p, { ...base, mode: 'edit', inputImage: { mime: 'image/png', base64: 'QQ==' } });
    expect(f.sent[1].url).toMatch(/\/images\/edits$/);
    expect(JSON.parse(f.sent[1].body!).image.url).toBe('data:image/png;base64,QQ==');
  });

  it('submits and polls video', async () => {
    let status: object = { status: 'pending', progress: 40 };
    const f = fake({ json: (r) => (r.method === 'POST' ? { request_id: 'v1' } : status) });
    setTransport(f.t);
    const v: VideoRequest = { model: 'grok-imagine-video-1.5', mode: 'image', prompt: 'drive', inputImage: { mime: 'image/png', base64: 'QQ==' }, durationSeconds: 6, resolution: '720p', aspectRatio: '16:9' };
    expect((await xaiAdapter.submitVideo(p, v)).jobId).toBe('v1');
    expect(JSON.parse(f.sent[0].body!)).toEqual({ model: v.model, prompt: 'drive', duration: 6, resolution: '720p', image: { url: 'data:image/png;base64,QQ==' } });
    expect(await xaiAdapter.pollVideo(p, 'v1')).toMatchObject({ state: 'running', progress: 0.4 });
    status = { status: 'done', video: { url: 'https://x/v.mp4' } };
    expect((await xaiAdapter.pollVideo(p, 'v1')).outputs![0].url).toBe('https://x/v.mp4');
    status = { status: 'failed', error: { message: 'blocked' } };
    expect(await xaiAdapter.pollVideo(p, 'v1')).toMatchObject({ state: 'failed', error: 'blocked' });
  });
});

describe('typed model ids', () => {
  it('keeps the Grok Build model when the key’s list omits it, and says so', async () => {
    setTransport(fake({ json: (r) => (r.url.endsWith('/language-models') ? { models: [{ id: 'grok-4.7', input_modalities: ['text', 'image'] }] } : { data: [{ id: 'grok-4.7', context_length: 500000 }] }) }).t);
    const c = await providers.create({ kind: 'xai', category: 'chat', name: 'Grok Build', config: { customModels: ['grok-build-0.1'] } });
    await providers.addKey(c.id, 'xai-test-key-123');
    await providers.update(c.id, { defaultModel: 'grok-build-0.1' });
    const models = await providers.refreshModels(c.id);
    expect(models.map((m) => m.id)).toEqual(['grok-4.7', 'grok-build-0.1']);
    expect(models[0].contextLength).toBe(500000);
    expect(models[0].capabilities).toContain('vision');
    const after = (await providers.get(c.id))!;
    expect(after.defaultModel).toBe('grok-build-0.1');
    expect(after.statusMessage).toContain('not in this key’s list: grok-build-0.1');
    await providers.addCustomModel(c.id, 'my-model');
    expect((await providers.models(c.id)).map((m) => m.id)).toContain('my-model');
    await providers.removeCustomModel(c.id, 'my-model');
    expect((await providers.models(c.id)).map((m) => m.id)).not.toContain('my-model');
  });
});
