import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Terminal as TermIcon, Globe, Box, FolderOpen, Layers, X, ArrowLeft, ArrowRight, RotateCw, ExternalLink } from 'lucide-react';
import type { Chat, DockState } from '@/types';
import { useTerminal, terminal } from '@/services/terminal';
import { browser, useBrowser } from '@/services/browser';
import { isNative } from '@/native';
import { ThreeDEditor } from '@/components/ThreeDViewer';
import { FileExplorer } from '@/components/FileExplorer';
import { ContextDashboard } from '@/components/ContextMonitor';
import { Spinner } from '@/components/ui';

type Tab = NonNullable<DockState['tab']>;
export const DOCK_TABS: { id: Tab; label: string; icon: React.ReactNode }[] = [
  { id: 'terminal', label: 'Terminal', icon: <TermIcon size={14} /> },
  { id: 'browser', label: 'Browser', icon: <Globe size={14} /> },
  { id: 'threeD', label: '3D', icon: <Box size={14} /> },
  { id: 'files', label: 'Files', icon: <FolderOpen size={14} /> },
  { id: 'context', label: 'Context', icon: <Layers size={14} /> },
];

export function TerminalPanel({ chatId }: { chatId: string }) {
  const s = useTerminal((st) => st.sessions[chatId]);
  const [line, setLine] = useState('');
  const [hi, setHi] = useState(-1);
  const [running, setRunning] = useState(false);
  const out = useRef<HTMLDivElement>(null);
  useEffect(() => void terminal.session(chatId), [chatId]);
  useLayoutEffect(() => {
    out.current?.scrollTo(0, out.current.scrollHeight);
  }, [s?.lines.length]);
  const submit = async () => {
    const l = line;
    setLine('');
    setHi(-1);
    setRunning(true);
    try {
      await terminal.execute(chatId, l, 'user');
    } catch {
      /* already printed */
    } finally {
      setRunning(false);
    }
  };
  return (
    <div className="terminal">
      <div className="out" ref={out}>
        {!s?.lines.length && <div className="l-info">ZinoAgent workspace shell — sandboxed (iPadOS cannot run native programs). Type “help”. The AI’s commands appear here in green.</div>}
        {s?.lines.map((l, i) => (
          <div key={i} className={`l-${l.kind}`}>{l.text}</div>
        ))}
      </div>
      <div className="in">
        <span style={{ color: '#7cc4ff' }}>{s?.cwd ? `/${s.cwd}` : '~'} $</span>
        <input
          aria-label="Terminal input"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          value={line}
          onChange={(e) => setLine(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && line.trim()) void submit();
            else if (e.key === 'ArrowUp' && s?.history.length) {
              const i = hi < 0 ? s.history.length - 1 : Math.max(0, hi - 1);
              setHi(i);
              setLine(s.history[i]);
            } else if (e.key === 'ArrowDown' && s && hi >= 0) {
              const i = hi + 1;
              setHi(i >= s.history.length ? -1 : i);
              setLine(i >= s.history.length ? '' : s.history[i]);
            }
          }}
        />
        {running && <Spinner size={13} />}
      </div>
    </div>
  );
}

export function BrowserPanel({ chatId, visible }: { chatId: string; visible: boolean }) {
  const tab = useBrowser((s) => s.tabs[chatId]);
  const [addr, setAddr] = useState('');
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => setAddr(tab?.url && tab.url !== 'about:blank' ? tab.url : ''), [tab?.url]);
  // Keep the native WKWebView positioned over this panel.
  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    if (!visible) {
      void browser.hide(chatId);
      return;
    }
    const sync = () => {
      const r = el.getBoundingClientRect();
      void browser.attach(chatId, { x: r.left, y: r.top, width: r.width, height: r.height });
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    window.addEventListener('resize', sync);
    window.addEventListener('orientationchange', sync);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', sync);
      window.removeEventListener('orientationchange', sync);
      void browser.hide(chatId);
    };
  }, [chatId, visible]);
  const go = () => addr.trim() && void browser.navigate(chatId, addr);
  return (
    <div className="col" style={{ flex: 1, minHeight: 0, gap: 0 }}>
      <div className="browser-bar">
        <button className="btn icon sm ghost" disabled={!tab?.canGoBack} onClick={() => void browser.back(chatId)} aria-label="Back"><ArrowLeft size={15} /></button>
        <button className="btn icon sm ghost" disabled={!tab?.canGoForward} onClick={() => void browser.forward(chatId)} aria-label="Forward"><ArrowRight size={15} /></button>
        <button className="btn icon sm ghost" onClick={() => void browser.reload(chatId)} aria-label="Reload">{tab?.loading ? <Spinner size={14} /> : <RotateCw size={14} />}</button>
        <input className="input" style={{ height: 30 }} value={addr} placeholder="Search or enter address" autoCapitalize="off" autoCorrect="off" onChange={(e) => setAddr(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && go()} />
        {tab?.url && /^https?:/.test(tab.url) && (
          <a className="btn icon sm ghost" href={tab.url} target="_blank" rel="noreferrer" aria-label="Open in Safari"><ExternalLink size={14} /></a>
        )}
      </div>
      {tab && tab.progress > 0 && tab.progress < 1 && <div className="progress" style={{ borderRadius: 0, height: 2 }}><div style={{ width: `${tab.progress * 100}%` }} /></div>}
      <div className="browser-view" ref={host}>
        {!isNative() &&
          (tab?.url && tab.url !== 'about:blank' ? (
            <iframe title="Browser" src={tab.url} sandbox="allow-scripts allow-same-origin allow-forms allow-popups" />
          ) : (
            <div className="empty small" style={{ background: 'var(--bg)', height: '100%' }}>
              Web preview: pages load in an iframe, and many sites block that. On iPad this is a full native browser the agent can read and screenshot.
            </div>
          ))}
        {isNative() && (!tab?.url || tab.url === 'about:blank') && (
          <div className="empty small" style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>Enter an address, or ask the agent to open a page.</div>
        )}
      </div>
    </div>
  );
}

export function Dock({ chat, state, onChange }: { chat: Chat; state: DockState; onChange: (d: DockState) => void }) {
  const drag = useRef<{ x: number; w: number } | null>(null);
  const tab = state.tab;
  if (!tab) return null;
  return (
    <aside className="dock" style={{ width: state.width }}>
      <div
        className="dock-resize"
        onPointerDown={(e) => {
          drag.current = { x: e.clientX, w: state.width };
          (e.target as HTMLElement).setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (!drag.current) return;
          const w = Math.min(Math.max(320, drag.current.w + (drag.current.x - e.clientX)), Math.round(window.innerWidth * 0.7));
          onChange({ ...state, width: w });
        }}
        onPointerUp={() => (drag.current = null)}
      />
      <div className="dock-tabs">
        {DOCK_TABS.map((t) => (
          <button key={t.id} className={tab === t.id ? 'on' : ''} onClick={() => onChange({ ...state, tab: t.id })}>
            {t.icon}
            {t.label}
          </button>
        ))}
        <span className="grow" />
        <button className="btn icon sm ghost" onClick={() => onChange({ ...state, tab: null })} aria-label="Close panel"><X size={16} /></button>
      </div>
      <div className="dock-body">
        <div className={tab === 'terminal' ? 'dock-body' : 'hidden'}><TerminalPanel chatId={chat.id} /></div>
        <div className={tab === 'browser' ? 'dock-body' : 'hidden'}><BrowserPanel chatId={chat.id} visible={tab === 'browser'} /></div>
        {tab === 'threeD' && <ThreeDEditor chatId={chat.id} />}
        {tab === 'files' && <FileExplorer chatId={chat.id} />}
        {tab === 'context' && <ContextDashboard chat={chat} />}
      </div>
    </aside>
  );
}
