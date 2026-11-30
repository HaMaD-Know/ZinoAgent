import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { PanelLeft, PanelRight, MessageSquarePlus, Sparkles } from 'lucide-react';
import type { Chat, DockState } from '@/types';
import { chatsRepo, messagesRepo } from '@/database/repos/chats';
import { sendMessage, regenerate } from '@/services/ai-router/agent';
import { resolveEffortSetting } from '@/services/ai-router/models';
import { useStreams, streams } from '@/state/streams';
import { useApp } from '@/state/app';
import { useLive, useAction, Spinner } from '@/components/ui';
import { ModelSelector, useModelOption } from '@/components/ModelSelector';
import { EffortSelector } from '@/components/EffortSelector';
import { ContextChip } from '@/components/ContextMonitor';
import { ApprovalCards } from '@/components/Approval';
import { ChatList } from './ChatList';
import { MessageView, Markdown, Reasoning } from './Message';
import { Composer } from './Composer';
import { Dock, DOCK_TABS } from './Dock';
import { events } from '@/lib/events';
import { scenes } from '@/services/scene';
import { assets } from '@/services/asset-manager';
import { terminal } from '@/services/terminal';
import { browser } from '@/services/browser';

const DEFAULT_DOCK: DockState = { tab: null, width: 440 };

export function AgentPage() {
  const { chatId } = useParams();
  const navigate = useNavigate();
  const [listOpen, setListOpen] = useState(window.innerWidth > 900);
  const { data: chat, reload } = useLive(async () => (chatId ? chatsRepo.get(chatId) : null), [chatId], ['chats:changed']);

  // Open the most recent chat (or create one) when none is selected.
  useEffect(() => {
    if (chatId) return;
    let cancelled = false;
    void (async () => {
      const list = await chatsRepo.list();
      if (cancelled) return;
      const c = list[0] ?? (await chatsRepo.create());
      if (!cancelled) navigate(`/agent/${c.id}`, { replace: true });
    })();
    return () => {
      cancelled = true;
    };
  }, [chatId, navigate]);

  return (
    <div className="agent">
      <ChatList activeId={chatId ?? null} open={listOpen} />
      {chat ? <ChatWorkspace key={chat.id} chat={chat} onToggleList={() => setListOpen((o) => !o)} onDockOpen={() => window.innerWidth < 1500 && setListOpen(false)} reloadChat={reload} /> : <div className="chat-center empty"><Spinner /></div>}
    </div>
  );
}

function ChatWorkspace({ chat, onToggleList, onDockOpen, reloadChat }: { chat: Chat; onToggleList: () => void; onDockOpen: () => void; reloadChat: () => void }) {
  const settings = useApp((s) => s.settings);
  const live = useStreams((s) => s.live[chat.id]);
  const { run } = useAction();
  const { data: messages } = useLive(() => messagesRepo.list(chat.id), [chat.id, live?.messageId], ['chats:changed']);
  const [dock, setDock] = useState<DockState>(chat.settings.dock ?? DEFAULT_DOCK);
  const dockRef = useRef<DockState['tab']>(dock.tab);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const modelRef = chat.modelRef ?? settings.studioModels.chat;
  const option = useModelOption('chat', modelRef);

  // Restore per-chat workspace state: dock, terminal cwd, browser URL, open 3D scene.
  useEffect(() => {
    const d = chat.settings.dock;
    if (d?.terminalCwd !== undefined) terminal.restore(chat.id, d.terminalCwd);
    if (d?.browserUrl && !browser.tab(chat.id)?.url) void browser.navigate(chat.id, d.browserUrl);
    if (d?.sceneAssetId && !scenes.doc(chat.id)) void assets.get(d.sceneAssetId).then((a) => a && scenes.open(chat.id, a)).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat.id]);

  const saveDock = useCallback(
    (d: DockState) => {
      if (d.tab && !dockRef.current) onDockOpen();
      dockRef.current = d.tab;
      setDock(d);
      const sess = terminal.session(chat.id);
      const tab = browser.tab(chat.id);
      void chatsRepo.patchSettings(chat.id, { dock: { ...d, terminalCwd: sess.cwd, browserUrl: tab?.url, sceneAssetId: scenes.doc(chat.id)?.assetId } });
    },
    [chat.id, onDockOpen],
  );

  useEffect(() => events.on('dock:open', (e) => e.chatId === chat.id && saveDock({ ...dock, tab: e.tab })), [chat.id, dock, saveDock]);
  useEffect(() => events.on('scene:changed', (e) => e.chatId === chat.id && scenes.doc(chat.id) && void chatsRepo.patchSettings(chat.id, { dock: { ...dock, sceneAssetId: scenes.doc(chat.id)!.assetId } })), [chat.id, dock]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages?.length, live?.text, live?.reasoning, live?.toolActivity]);

  const send = (text: string, assetIds: string[]) => {
    stick.current = true;
    void run(() => sendMessage({ chatId: chat.id, text, assetIds }));
  };
  const effortInherited = resolveEffortSetting(settings, 'chat', modelRef, undefined);

  return (
    <>
      <section className="chat-center">
        <header className="chat-header">
          <button className="btn icon sm ghost" onClick={onToggleList} aria-label="Toggle chat list"><PanelLeft size={18} /></button>
          <h2 className="ellipsis" style={{ maxWidth: 260 }}>{chat.title}</h2>
          <span className="grow" />
          <ModelSelector
            category="chat"
            value={modelRef}
            onChange={(ref) => void chatsRepo.update(chat.id, { modelRef: ref }).then(() => {
              useApp.getState().setStudioModel('chat', ref);
              reloadChat();
            })}
          />
          <EffortSelector value={chat.settings.effort} inherited={effortInherited} support={option?.effort} onChange={(e) => void chatsRepo.patchSettings(chat.id, { effort: e })} />
          <ContextChip chat={chat} onOpen={() => saveDock({ ...dock, tab: 'context' })} />
          {!dock.tab && (
            <div className="row" style={{ gap: 2 }}>
              {DOCK_TABS.slice(0, 4).map((t) => (
                <button key={t.id} className="btn icon sm ghost" title={t.label} onClick={() => saveDock({ ...dock, tab: t.id })}>{t.icon}</button>
              ))}
            </div>
          )}
          {dock.tab && <button className="btn icon sm ghost" onClick={() => saveDock({ ...dock, tab: null })} aria-label="Hide panel"><PanelRight size={18} /></button>}
        </header>
        <div className="messages" ref={scroller} onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}>
          <div className="messages-inner">
            {messages && !messages.length && !live && <Welcome onPick={(t) => send(t, [])} />}
            {messages?.map((m, i) => (
              <MessageView key={m.id} m={m} chatId={chat.id} isLast={i === messages.length - 1 && !live} onRetry={() => void run(() => regenerate(chat.id))} />
            ))}
            {live && (
              <div className="msg assistant">
                {live.reasoning && <Reasoning text={live.reasoning} live />}
                {live.text ? <div className="msg-body selectable"><Markdown text={live.text} /></div> : null}
                {(live.toolActivity || !live.text) && (
                  <div className="row small muted"><Spinner size={13} /> <span className="pulse">{live.toolActivity ?? live.status}</span></div>
                )}
              </div>
            )}
            <ApprovalCards chatId={chat.id} />
          </div>
        </div>
        <Composer chatId={chat.id} busy={!!live} onSend={send} onStop={() => streams.cancel(chat.id)} />
      </section>
      <Dock chat={chat} state={dock} onChange={saveDock} />
    </>
  );
}

function Welcome({ onPick }: { onPick: (t: string) => void }) {
  const ideas = [
    'Make a 3D model of a vintage race car and let me edit its colours',
    'Find all GLB files in my folder and organise them into a Models folder',
    'Open the Three.js docs and summarise how GLTFLoader works',
    'Write a JavaScript snippet that converts inches to millimetres and run it',
  ];
  return (
    <div className="empty" style={{ paddingTop: 60 }}>
      <Sparkles size={30} />
      <h2 style={{ marginBottom: 6 }}>What would you like to do?</h2>
      <div className="small muted" style={{ marginBottom: 16 }}>Chat, files, terminal, browser and 3D all work together in this chat.</div>
      <div className="grid grid-2" style={{ maxWidth: 680, margin: '0 auto', textAlign: 'left' }}>
        {ideas.map((t) => (
          <button key={t} className="card list-row" style={{ cursor: 'pointer', border: '1px solid var(--border)' }} onClick={() => onPick(t)}>
            <MessageSquarePlus size={16} className="faint" />
            <span className="small">{t}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
