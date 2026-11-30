import { memo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Copy, Check, ChevronDown, ChevronRight, Wrench, AlertCircle, RotateCcw, Brain, Terminal as TermIcon } from 'lucide-react';
import type { ChatMessage } from '@/types';
import { InlineAssets } from '@/components/AssetView';
import { toolRegistry } from '@/services/tools/registry';

function CodeBlock({ children }: { children?: React.ReactNode }) {
  const [copied, setCopied] = useState(false);
  const text = extractText(children);
  return (
    <pre>
      <button
        className="btn icon sm ghost"
        style={{ position: 'absolute', top: 4, right: 4 }}
        onClick={() => void navigator.clipboard?.writeText(text).then(() => (setCopied(true), setTimeout(() => setCopied(false), 1200)))}
        aria-label="Copy code"
      >
        {copied ? <Check size={13} /> : <Copy size={13} />}
      </button>
      {children}
    </pre>
  );
}
function extractText(n: React.ReactNode): string {
  if (typeof n === 'string') return n;
  if (Array.isArray(n)) return n.map(extractText).join('');
  if (n && typeof n === 'object' && 'props' in n) return extractText((n as { props: { children?: React.ReactNode } }).props.children);
  return '';
}

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ pre: CodeBlock, a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer">{children}</a> }}>
      {text}
    </ReactMarkdown>
  );
});

export function Reasoning({ text, live }: { text: string; live?: boolean }) {
  const [open, setOpen] = useState(!!live);
  if (!text) return null;
  return (
    <div>
      <button className="btn sm ghost" onClick={() => setOpen((o) => !o)}>
        <Brain size={13} /> {live ? 'Thinking…' : 'Reasoning'} {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
      </button>
      {open && <div className="reasoning selectable">{text}</div>}
    </div>
  );
}

export function ToolResult({ m, chatId }: { m: ChatMessage; chatId: string }) {
  const [open, setOpen] = useState(false);
  const def = m.toolName ? toolRegistry.get(m.toolName) : undefined;
  const ok = m.toolResult?.ok !== false;
  const isTerm = def?.renderer === 'terminal';
  return (
    <div className="msg assistant">
      <div className={`tool-chip ${ok ? '' : 'err'}`} onClick={() => setOpen((o) => !o)}>
        {isTerm ? <TermIcon size={14} /> : ok ? <Wrench size={14} /> : <AlertCircle size={14} />}
        <span className="grow ellipsis">{def?.title ?? m.toolName}{!ok ? ' — failed' : ''}</span>
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
      </div>
      {open && <div className="tool-out selectable">{m.content}</div>}
      {!!m.assetIds?.length && <InlineAssets ids={m.assetIds} chatId={chatId} />}
    </div>
  );
}

export function MessageView({ m, chatId, onRetry, isLast }: { m: ChatMessage; chatId: string; onRetry?: () => void; isLast?: boolean }) {
  const [copied, setCopied] = useState(false);
  if (m.role === 'tool') return <ToolResult m={m} chatId={chatId} />;
  if (m.role === 'user')
    return (
      <div className="msg user">
        {!!m.assetIds?.length && <div style={{ width: 'min(520px, 80%)' }}><InlineAssets ids={m.assetIds} chatId={chatId} /></div>}
        {m.content && <div className="bubble selectable">{m.content}</div>}
      </div>
    );
  return (
    <div className="msg assistant">
      {m.reasoning && <Reasoning text={m.reasoning} />}
      {m.content && (
        <div className="msg-body selectable">
          <Markdown text={m.content} />
        </div>
      )}
      {m.toolCalls?.map((c) => (
        <div key={c.id} className="tiny faint row"><Wrench size={11} /> {toolRegistry.get(c.name)?.describe(c.arguments) ?? c.name}</div>
      ))}
      {(m.status === 'error' || m.status === 'cancelled' || m.error) && (
        <div className={m.status === 'error' ? 'error-box row' : 'warn-box row'}>
          <AlertCircle size={15} />
          <span className="grow">{m.status === 'cancelled' ? 'Stopped.' : m.error}</span>
          {isLast && onRetry && (
            <button className="btn sm" onClick={onRetry}>
              <RotateCcw size={13} /> Retry
            </button>
          )}
        </div>
      )}
      {m.content && (
        <div className="msg-meta">
          <button className="btn icon sm ghost" aria-label="Copy" onClick={() => void navigator.clipboard?.writeText(m.content).then(() => (setCopied(true), setTimeout(() => setCopied(false), 1200)))}>
            {copied ? <Check size={12} /> : <Copy size={12} />}
          </button>
          {m.modelRef && <span>{m.modelRef.source === 'offline' ? 'on-device' : 'online'}</span>}
          {m.tokenCount != null && <span>{m.tokenCount} tokens</span>}
          {isLast && onRetry && m.status !== 'error' && (
            <button className="btn sm ghost" onClick={onRetry}><RotateCcw size={12} /> Regenerate</button>
          )}
        </div>
      )}
    </div>
  );
}
