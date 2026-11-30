import { useEffect, useState } from 'react';
import { Layers } from 'lucide-react';
import type { Chat } from '@/types';
import type { ContextBreakdown } from '@/services/context-engine/types';
import { assembleContext, compact, loadContextState } from '@/services/context-engine/engine';
import { estimatingCounter, familyForProvider } from '@/services/context-engine/tokenizer';
import { resolveChatModel } from '@/services/ai-router/agent';
import { useApp } from '@/state/app';
import { num, pct } from '@/lib/format';
import { events } from '@/lib/events';
import { useStreams } from '@/state/streams';
import { contextRepo } from '@/database/repos/context';
import type { Summary, MemoryRecord } from '@/services/context-engine/types';
import { useAction, Spinner, confirmDialog } from '../ui';
import { localComplete } from '@/services/ai-router/local-chat';
import { providers } from '@/services/provider-manager';
import { chatAdapter } from '@/providers/registry';
import { Pin, Trash2 } from 'lucide-react';

const COLORS: Record<string, string> = {
  system: '#8e8e93', tools: '#5856d6', memory: '#af52de', summaries: '#ff9500', retrieved: '#34c759', recent: '#0a84ff', toolResults: '#30b0c7',
};
const LABELS: Record<string, string> = {
  system: 'System + skills', tools: 'Tool definitions', memory: 'Long-term memory', summaries: 'Summaries', retrieved: 'Recalled originals', recent: 'Recent messages', toolResults: 'Tool results',
};

export function useContextBreakdown(chat: Chat | null) {
  const [b, setB] = useState<ContextBreakdown | null>(null);
  const [model, setModel] = useState<string>('');
  const settings = useApp((s) => s.settings);
  const streaming = useStreams((s) => (chat ? !!s.live[chat.id] : false));
  const [tick, setTick] = useState(0);
  useEffect(() => events.on('chats:changed', () => setTick((t) => t + 1)), []);
  useEffect(() => {
    if (!chat || streaming) return;
    let alive = true;
    (async () => {
      try {
        const o = chat.modelRef || settings.studioModels.chat ? await resolveChatModel(chat, '').catch(() => null) : null;
        const limit = o?.contextLength ?? (o?.source === 'offline' ? settings.llama.defaultContext : 32000);
        const st = await loadContextState(chat.id);
        const r = await assembleContext({
          chatId: chat.id, systemPrompt: chat.settings.systemPrompt || settings.agent.systemPrompt, toolsTokens: 0, ...st, contextLimit: limit,
          counter: estimatingCounter(familyForProvider(o?.source === 'offline' ? 'llama' : o?.providerKind)), settings: settings.context, retrievalDepth: 2,
        });
        if (alive) (setB(r.breakdown), setModel(o ? `${o.modelName}` : 'no model'));
      } catch {
        if (alive) setB(null);
      }
    })();
    return () => {
      alive = false;
    };
  }, [chat?.id, chat?.modelRef?.modelId, streaming, tick, settings.context]);
  return { breakdown: b, model };
}

export function ContextChip({ chat, onOpen }: { chat: Chat | null; onOpen: () => void }) {
  const { breakdown: b } = useContextBreakdown(chat);
  if (!b) return null;
  const p = pct(b.total, b.capacity - b.reservedOutput);
  return (
    <button className="ms-trigger" onClick={onOpen} title="Context usage">
      <Layers size={15} />
      <span className="small" style={{ fontVariantNumeric: 'tabular-nums' }}>{Math.round(p)}%</span>
      <div className="progress" style={{ width: 46 }}>
        <div style={{ width: `${p}%`, background: p > b.compactionThreshold * 100 ? 'var(--warn)' : undefined }} />
      </div>
    </button>
  );
}

/** Context dashboard (dock tab): capacity, usage by part, summaries, memory, manual compaction. */
export function ContextDashboard({ chat }: { chat: Chat }) {
  const { breakdown: b, model } = useContextBreakdown(chat);
  const [sums, setSums] = useState<Summary[]>([]);
  const [mem, setMem] = useState<MemoryRecord[]>([]);
  const { busy, run } = useAction();
  const settings = useApp((s) => s.settings);
  const load = () => {
    void contextRepo.summaries(chat.id, false).then(setSums);
    void contextRepo.memory(chat.id).then(setMem);
  };
  useEffect(load, [chat.id, b?.summaryCount]);
  if (!b) return <div className="empty"><Spinner /></div>;
  const usable = b.capacity - b.reservedOutput;
  const parts = (['system', 'tools', 'memory', 'summaries', 'retrieved', 'recent', 'toolResults'] as const).map((k) => [k, b[k]] as const);
  const compactNow = () =>
    run(async () => {
      const o = await resolveChatModel(chat, '');
      const st = await loadContextState(chat.id);
      const complete =
        o.source === 'offline'
          ? (s: string, u: string, m: number) => localComplete(o.ref.modelId, s, u, m)
          : async (s: string, u: string, m: number) => {
              const p = await providers.require(o.ref.providerId);
              return (await chatAdapter(p.kind).streamChat(p, { model: o.ref.modelId, system: s, messages: [{ role: 'user', content: u }], tools: [], effort: 'minimal', effortSupport: o.effort, maxOutputTokens: Math.max(512, m), onDelta: () => undefined })).text;
            };
      const rep = await compact({ chatId: chat.id, ...st, contextLimit: o.contextLength ?? settings.llama.defaultContext, counter: estimatingCounter(familyForProvider(o.providerKind)), settings: { ...settings.context, keepRecent: settings.context.keepRecent }, complete });
      events.emit('chats:changed', undefined);
      load();
      return rep;
    }, 'Compaction finished');
  return (
    <div className="scroll" style={{ padding: 14, flex: 1 }}>
      <div className="row between" style={{ marginBottom: 8 }}>
        <h3>Context · {model}</h3>
        <span className={`badge ${b.exact ? 'ok' : ''}`}>{b.exact ? 'exact tokenizer' : 'estimated tokens'}</span>
      </div>
      <div className="grid" style={{ gridTemplateColumns: 'repeat(3, 1fr)', marginBottom: 12 }}>
        <div className="stat"><span className="v">{num(b.total)}</span><span className="k">used of {num(usable)}</span></div>
        <div className="stat"><span className="v">{num(Math.max(0, usable - b.total))}</span><span className="k">remaining</span></div>
        <div className="stat"><span className="v">{Math.round(pct(b.total, usable))}%</span><span className="k">compacts at {Math.round(b.compactionThreshold * 100)}%</span></div>
      </div>
      <div className="ctx-bar" style={{ marginBottom: 8 }}>
        {parts.map(([k, v]) => (v > 0 ? <div key={k} style={{ width: `${pct(v, usable)}%`, background: COLORS[k] }} title={`${LABELS[k]}: ${v}`} /> : null))}
      </div>
      <div className="legend" style={{ marginBottom: 12 }}>
        {parts.map(([k, v]) => (
          <span key={k}><i style={{ background: COLORS[k] }} />{LABELS[k]} {num(v)}</span>
        ))}
      </div>
      <p className="small muted">
        Model context limit: {num(b.capacity)} tokens ({num(b.reservedOutput)} reserved for the reply). Summaries free space in the prompt; they do not raise the model’s native limit.
        Full uncompressed history would be {num(b.fullHistoryTokens)} tokens. {b.summarizedMessageCount} original messages are represented by summaries and kept in the database.
      </p>
      <div className="row" style={{ marginBottom: 12 }}>
        <button className="btn sm" disabled={busy} onClick={() => void compactNow()}>{busy ? <Spinner size={13} /> : null} Compact now</button>
      </div>
      <div className="section-title">Summaries ({sums.length})</div>
      {!sums.length && <div className="small faint">No summaries yet. They are created automatically near {Math.round(settings.context.compactionThreshold * 100)}% usage.</div>}
      {sums.map((s) => (
        <details key={s.id} className="card" style={{ marginBottom: 6, opacity: s.supersededBy ? 0.6 : 1 }}>
          <summary className="small row" style={{ cursor: 'pointer' }}>
            <span className="badge">L{s.level}</span>
            <span className={`badge ${s.verified ? 'ok' : 'warn'}`}>{s.verified ? 'verified' : 'originals preserved'}</span>
            <span className="faint">{s.originalMessageIds.length} msgs · {num(s.tokenCount)} tokens{s.supersededBy ? ' · merged' : ''}</span>
          </summary>
          <pre className="mono selectable" style={{ whiteSpace: 'pre-wrap', marginTop: 8 }}>{s.content}</pre>
          {s.verificationNotes && <div className="tiny faint">{s.verificationNotes}</div>}
        </details>
      ))}
      <div className="section-title">Long-term memory ({mem.length})</div>
      {mem.map((m) => (
        <div key={m.id} className="row card" style={{ marginBottom: 6 }}>
          <span className="badge">{m.kind}</span>
          <span className="grow small selectable">{m.content}</span>
          <span className="tiny faint">{m.scope}</span>
          <button className="btn icon sm ghost" title={m.pinned ? 'Unpin' : 'Pin'} onClick={() => void contextRepo.updateMemory(m.id, { pinned: !m.pinned }).then(load)}><Pin size={13} style={{ opacity: m.pinned ? 1 : 0.4 }} /></button>
          <button className="btn icon sm ghost" title="Forget" onClick={async () => (await confirmDialog('Forget this memory?', m.content, { danger: true })) && contextRepo.deleteMemory(m.id).then(load)}><Trash2 size={13} /></button>
        </div>
      ))}
      <button className="btn sm" onClick={async () => {
        const { promptDialog } = await import('../ui');
        const t = await promptDialog('Add to memory', '', { message: 'An instruction, preference or fact the assistant should always keep in mind for this chat.' });
        if (t) await contextRepo.addMemory({ scope: 'chat', chatId: chat.id, kind: 'instruction', content: t, pinned: true });
        load();
      }}>Add memory</button>
    </div>
  );
}
