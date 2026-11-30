import { describe, expect, it, afterEach, beforeEach } from 'vitest';
import { setTransport, type Transport } from '@/providers/transport';
import { providers } from '@/services/provider-manager';
import { chatsRepo, messagesRepo } from '@/database/repos/chats';
import { sendMessage } from '@/services/ai-router/agent';
import { registerBuiltinTools } from '@/services/tools/builtin';
import { fileManager } from '@/services/file-manager';
import { useApp } from '@/state/app';
import { DEFAULT_SETTINGS } from '@/services/settings';
import { usePermissions } from '@/services/permissions';
import { chooseAuto } from '@/services/ai-router/models';
import { generation } from '@/services/generation';
import { assets } from '@/services/asset-manager';
import { parseSkillMarkdown, skills } from '@/services/skills';
import { parseToolCalls, splitThinking } from '@/services/ai-router/local-chat';

const sse = (chunks: object[]) => chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';

function scripted(replies: ((body: Record<string, unknown>) => string)[], json: (url: string) => object = () => ({ data: [{ id: 'm1', supported_parameters: ['tools'], context_length: 16000 }] })): { t: Transport; bodies: Record<string, unknown>[] } {
  const bodies: Record<string, unknown>[] = [];
  let i = 0;
  return {
    bodies,
    t: {
      async request(r) {
        return { status: 200, headers: {}, body: JSON.stringify(json(r.url)) };
      },
      async stream(r, onChunk) {
        const b = JSON.parse(r.body!);
        bodies.push(b);
        onChunk(replies[Math.min(i++, replies.length - 1)](b));
        return { status: 200 };
      },
    },
  };
}

beforeEach(async () => {
  registerBuiltinTools();
  useApp.setState({ settings: structuredClone(DEFAULT_SETTINGS), online: true });
  await fileManager.refreshFolders();
});
afterEach(() => setTransport(null));

async function compatProvider() {
  const p = await providers.create({ kind: 'openai-compatible', category: 'chat', name: 'Local', baseUrl: 'http://ollama.local/v1' });
  await providers.refreshModels(p.id);
  useApp.getState().setStudioModel('chat', { source: 'online', providerId: p.id, modelId: 'm1' });
  return p;
}

describe('agent loop', () => {
  it('streams a reply, executes a read tool automatically and loops back', async () => {
    const { t, bodies } = scripted([
      () => sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'files_list', arguments: '{"path":"notes"}' } }] }, finish_reason: 'tool_calls' }] }]),
      () => sse([{ choices: [{ delta: { content: 'You have ideas.txt.' } }] }]),
      () => sse([{ choices: [{ delta: { content: 'Notes overview' } }] }]),
    ]);
    setTransport(t);
    await compatProvider();
    const chat = await chatsRepo.create();
    await sendMessage({ chatId: chat.id, text: 'What is in my notes folder?' });
    const msgs = await messagesRepo.list(chat.id);
    expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant']);
    expect(msgs[2].content).toContain('notes/ideas.txt');
    expect(msgs[3].content).toBe('You have ideas.txt.');
    // second request contains the tool result in OpenAI format
    const second = bodies[1].messages as { role: string; tool_call_id?: string }[];
    expect(second.some((m) => m.role === 'tool' && m.tool_call_id === 'c1')).toBe(true);
    expect((bodies[0].tools as unknown[]).length).toBeGreaterThan(10);
  });

  it('asks before destructive tools and respects a denial', async () => {
    const { t } = scripted([
      () => sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'files_trash', arguments: '{"paths":["README.md"]}' } }] } }] }]),
      () => sse([{ choices: [{ delta: { content: 'OK, I did not delete it.' } }] }]),
    ]);
    setTransport(t);
    await compatProvider();
    const chat = await chatsRepo.create();
    const unsub = usePermissions.subscribe((s) => s.pending.forEach((p) => p.chatId === chat.id && p.resolve({ decision: 'deny', remember: false })));
    await sendMessage({ chatId: chat.id, text: 'Delete the readme' });
    unsub();
    const msgs = await messagesRepo.list(chat.id);
    expect(msgs[2].content).toBe('The user declined this action.');
    expect(await fileManager.exists('web-preview', 'README.md')).toBe(true);
  });

  it('reports provider errors in the chat instead of failing silently', async () => {
    setTransport({
      async request() {
        return { status: 200, headers: {}, body: JSON.stringify({ data: [{ id: 'm1' }] }) };
      },
      async stream() {
        return { status: 401, body: '{"error":{"message":"bad key"}}' };
      },
    });
    await compatProvider();
    const chat = await chatsRepo.create();
    await sendMessage({ chatId: chat.id, text: 'hi' });
    const last = (await messagesRepo.list(chat.id)).pop()!;
    expect(last.status).toBe('error');
    expect(last.error).toMatch(/authentication failed/i);
  });
});

describe('Auto mode never silently uses online/paid models', () => {
  it('returns needsPermission for unapproved online providers', async () => {
    setTransport(scripted([]).t);
    const p = await providers.create({ kind: 'openai-compatible', category: 'chat', baseUrl: 'http://x/v1', paid: true });
    await providers.refreshModels(p.id);
    const c = await chooseAuto('chat', { prompt: 'hello' });
    expect(c.option).toBeNull();
    expect(c.needsPermission?.ref.providerId).toBe(p.id);
    useApp.getState().updateSettings((s) => ({ ...s, auto: { allowOnline: true, approvedProviderIds: [p.id] } }));
    expect((await chooseAuto('chat', { prompt: 'hello' })).option?.ref.providerId).toBe(p.id);
  });
});

describe('generation runner (online, resumable job)', () => {
  it('submits, polls and saves the result as an asset', async () => {
    const glb = Buffer.from('glTF fake bytes').toString('base64');
    let polls = 0;
    setTransport({
      async request(r) {
        if (r.url.endsWith('/openapi/v2/text-to-3d') && r.method === 'POST') return { status: 200, headers: {}, body: '{"result":"j1"}' };
        if (r.url.includes('/openapi/v2/text-to-3d/j1'))
          return { status: 200, headers: {}, body: JSON.stringify(++polls < 2 ? { status: 'IN_PROGRESS', progress: 40 } : { status: 'SUCCEEDED', progress: 100, model_urls: { glb: 'https://cdn/x.glb' } }) };
        if (r.url === 'https://cdn/x.glb') return { status: 200, headers: {}, body: glb };
        return { status: 404, headers: {}, body: '' };
      },
      async stream() {
        return { status: 500 };
      },
    });
    const p = await providers.create({ kind: 'meshy', category: 'threeD' });
    await providers.addKey(p.id, 'msy_secret_key_000');
    const t = await generation.start('threeD', { source: 'online', providerId: p.id, modelId: 'meshy-5' }, { prompt: 'car', mode: 'text', geometryQuality: 'high', textureResolution: 2048, pbr: true, texture: true });
    const done = await generation.wait(t.id);
    expect(done.status).toBe('succeeded');
    const a = await assets.get(done.resultAssetIds[0]);
    expect(a?.kind).toBe('model3d');
    expect(a?.metadata.remoteJobId).toBe('text:j1');
    expect(await assets.base64(a!)).toBe(glb);
  }, 20_000);
});

describe('skills & local tool protocol', () => {
  it('parses SKILL.md and activates auto skills by relevance', async () => {
    const p = parseSkillMarkdown('---\nname: Car photos\ndescription: product photography of toy cars\n---\nUse soft light.');
    expect(p.name).toBe('Car photos');
    await skills.seed();
    await skills.importMarkdown('---\nname: Car photos\ndescription: product photography of toy cars and die-cast models\n---\nUse soft light.', 'test');
    const active = await skills.active({}, 'make product photography for my toy cars');
    expect(active.map((s) => s.name)).toContain('Car photos');
    expect((await skills.active({}, 'what is 2+2')).map((s) => s.name)).not.toContain('Car photos');
  });
  it('parses on-device <tool_call> blocks and <think> reasoning', () => {
    const r = parseToolCalls('Sure.\n<tool_call>{"name": "files_list", "arguments": {"path": ""}}</tool_call>');
    expect(r.visible).toBe('Sure.');
    expect(r.calls[0].name).toBe('files_list');
    expect(parseToolCalls('<tool_call>{bad</tool_call>').errors.length).toBe(1);
    expect(splitThinking('<think>plan</think>Answer')).toEqual({ reasoning: 'plan', answer: 'Answer' });
  });
});
