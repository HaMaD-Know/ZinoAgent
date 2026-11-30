import { describe, expect, it, afterEach } from 'vitest';
import { setTransport, type Transport } from '@/providers/transport';
import { openaiAdapter, openAIModelInfo } from '@/providers/adapters/openai';
import { anthropicAdapter, anthropicEffortSupport, toAnthropicMessages } from '@/providers/adapters/anthropic';
import { geminiAdapter, geminiEffortSupport } from '@/providers/adapters/gemini';
import { applyAnthropicEffort, applyGeminiEffort, applyOpenAIEffort } from '@/providers/effort';
import type { ChatRequest, ProviderConfig } from '@/providers/types';
import type { HttpRequest } from '@/native';

const prov = (kind: ProviderConfig['kind']): ProviderConfig => ({
  id: 'p', kind, category: 'chat', name: kind, baseUrl: null, enabled: true, paid: true, defaultModel: null, activeKeyId: 'k',
  status: 'ok', statusMessage: null, lastTestedAt: null, config: {},
});

function fake(chunks: string[], capture: HttpRequest[] = []): Transport {
  return {
    async request(r) {
      capture.push(r);
      return { status: 200, headers: {}, body: '{}' };
    },
    async stream(r, onChunk) {
      capture.push(r);
      for (const c of chunks) onChunk(c);
      return { status: 200 };
    },
  };
}
const req = (over: Partial<ChatRequest> = {}): ChatRequest => ({
  model: 'm', system: 'sys', messages: [{ role: 'user', content: 'hi' }], tools: [{ name: 'files_list', description: 'list', parameters: { type: 'object', properties: {} } }],
  effort: 'high', effortSupport: { kind: 'none' }, maxOutputTokens: 1000, onDelta: () => undefined, ...over,
});

afterEach(() => setTransport(null));

describe('effort mapping uses only real API knobs', () => {
  it('maps per provider', () => {
    expect(applyOpenAIEffort('maximum', { kind: 'openai_reasoning_effort', levels: ['minimal', 'low', 'medium', 'high'] }).fields).toEqual({ reasoning_effort: 'high' });
    expect(applyOpenAIEffort('high', { kind: 'none' }).fields).toEqual({});
    expect(applyAnthropicEffort('maximum', { kind: 'anthropic_effort', levels: ['low', 'medium', 'high', 'xhigh', 'max'], adaptiveThinking: true }, 8000).fields).toEqual({
      thinking: { type: 'adaptive', display: 'summarized' }, output_config: { effort: 'max' },
    });
    expect(applyAnthropicEffort('high', { kind: 'anthropic_budget' }, 16000).fields).toEqual({ thinking: { type: 'enabled', budget_tokens: 12000 } });
    expect(applyGeminiEffort('minimal', { kind: 'gemini_budget', min: 128, max: 32768, canDisable: false }).fields).toEqual({ thinkingConfig: { thinkingBudget: 128, includeThoughts: true } });
    expect(applyGeminiEffort('medium', geminiEffortSupport('gemini-3-pro-preview')).fields).toEqual({ thinkingConfig: { thinkingLevel: 'high', includeThoughts: true } });
  });
  it('detects capabilities', () => {
    expect(openAIModelInfo('text-embedding-3-small')).toBeNull();
    expect(openAIModelInfo('gpt-image-1')!.capabilities).toContain('image');
    expect(openAIModelInfo('gpt-5')!.effort.kind).toBe('openai_reasoning_effort');
    expect(anthropicEffortSupport({ id: 'x', capabilities: { effort: { supported: true, low: { supported: true }, max: { supported: true } }, thinking: { types: { adaptive: { supported: true } } } } })).toEqual({
      kind: 'anthropic_effort', levels: ['low', 'max'], adaptiveThinking: true,
    });
    expect(anthropicEffortSupport({ id: 'claude-haiku-4-5' }).kind).toBe('anthropic_budget');
  });
});

describe('OpenAI streaming', () => {
  it('parses text and tool calls split across chunks', async () => {
    const cap: HttpRequest[] = [];
    setTransport(
      fake(
        [
          'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"lo"}}]}\n\ndata: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"files_list","arguments":"{\\"pa"}}]}}]}\n\n',
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"th\\":\\"\\"}"}}]},"finish_reason":"tool_calls"}]}\n\n',
          'data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":5}}\n\ndata: [DONE]\n\n',
        ],
        cap,
      ),
    );
    let streamed = '';
    const r = await openaiAdapter.streamChat(prov('openai'), req({ onDelta: (d) => d.type === 'text' && (streamed += d.text) }));
    expect(r.text).toBe('Hello');
    expect(streamed).toBe('Hello');
    expect(r.toolCalls).toEqual([{ id: 'c1', name: 'files_list', arguments: { path: '' } }]);
    expect(r.usage.inputTokens).toBe(12);
    const body = JSON.parse(cap[0].body!);
    expect(body.max_completion_tokens).toBe(1000);
    expect(body.tools[0].function.name).toBe('files_list');
    expect(cap[0].auth).toEqual({ keyId: 'k', header: 'Authorization', prefix: 'Bearer ' });
  });
});

describe('Anthropic streaming', () => {
  it('parses thinking, text and tool_use and keeps raw blocks for replay', async () => {
    const ev = (e: string, d: object) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`;
    const cap: HttpRequest[] = [];
    setTransport(
      fake(
        [
          ev('message_start', { type: 'message_start', message: { model: 'claude-x', usage: { input_tokens: 20 } } }),
          ev('content_block_start', { index: 0, content_block: { type: 'thinking', thinking: '' } }),
          ev('content_block_delta', { index: 0, delta: { type: 'thinking_delta', thinking: 'Let me list.' } }),
          ev('content_block_delta', { index: 0, delta: { type: 'signature_delta', signature: 'sig' } }),
          ev('content_block_stop', { index: 0 }),
          ev('content_block_start', { index: 1, content_block: { type: 'text', text: '' } }),
          ev('content_block_delta', { index: 1, delta: { type: 'text_delta', text: 'Checking.' } }),
          ev('content_block_start', { index: 2, content_block: { type: 'tool_use', id: 'tu1', name: 'files_list', input: {} } }),
          ev('content_block_delta', { index: 2, delta: { type: 'input_json_delta', partial_json: '{"path": "ca' } }),
          ev('content_block_delta', { index: 2, delta: { type: 'input_json_delta', partial_json: 'rs"}' } }),
          ev('content_block_stop', { index: 2 }),
          ev('message_delta', { delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 33 } }),
          ev('message_stop', {}),
        ],
        cap,
      ),
    );
    const r = await anthropicAdapter.streamChat(prov('anthropic'), req({ effortSupport: { kind: 'anthropic_effort', levels: ['low', 'medium', 'high'], adaptiveThinking: true } }));
    expect(r.reasoning).toBe('Let me list.');
    expect(r.text).toBe('Checking.');
    expect(r.toolCalls).toEqual([{ id: 'tu1', name: 'files_list', arguments: { path: 'cars' } }]);
    expect((r.raw!.content as { type: string; signature?: string }[])[0]).toMatchObject({ type: 'thinking', signature: 'sig' });
    const body = JSON.parse(cap[0].body!);
    expect(body.output_config).toEqual({ effort: 'high' });
    expect(body.temperature).toBeUndefined();
    expect(cap[0].headers!['anthropic-version']).toBe('2023-06-01');
    // Replay: raw blocks are sent back unchanged; tool results merge into one user turn.
    const msgs = toAnthropicMessages([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'Checking.', raw: r.raw, toolCalls: r.toolCalls },
      { role: 'tool', content: 'a.glb', toolCallId: 'tu1' },
    ]);
    expect(msgs[1].content[0]).toMatchObject({ type: 'thinking' });
    expect(msgs[2]).toEqual({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'a.glb' }] });
  });
});

describe('Gemini streaming', () => {
  it('parses thoughts, text and function calls', async () => {
    const cap: HttpRequest[] = [];
    setTransport(
      fake(
        [
          'data: {"candidates":[{"content":{"parts":[{"text":"plan","thought":true}]}}]}\r\n\r\n',
          'data: {"candidates":[{"content":{"parts":[{"text":"Sure"}]}}]}\r\n\r\n',
          'data: {"candidates":[{"content":{"parts":[{"functionCall":{"name":"files_list","args":{"path":""}},"thoughtSignature":"abc"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":9,"candidatesTokenCount":4}}\r\n\r\n',
        ],
        cap,
      ),
    );
    const r = await geminiAdapter.streamChat(prov('gemini'), req({ model: 'gemini-2.5-flash', effortSupport: geminiEffortSupport('gemini-2.5-flash') }));
    expect(r.reasoning).toBe('plan');
    expect(r.text).toBe('Sure');
    expect(r.toolCalls[0].name).toBe('files_list');
    expect((r.raw!.content as object[]).some((p) => (p as { thoughtSignature?: string }).thoughtSignature === 'abc')).toBe(true);
    expect(cap[0].url).toContain(':streamGenerateContent?alt=sse');
    expect(cap[0].auth?.header).toBe('x-goog-api-key');
    expect(JSON.parse(cap[0].body!).generationConfig.thinkingConfig.thinkingBudget).toBe(16384);
  });
});
