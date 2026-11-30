import { useEffect, useRef, useState } from 'react';
import { ArrowUp, Square, Paperclip, X, Image as ImageIcon, FolderOpen, Library } from 'lucide-react';
import type { Asset } from '@/types';
import { assets } from '@/services/asset-manager';
import { Files, isNative } from '@/native';
import { MenuButton, selectDialog, useAction } from '@/components/ui';
import { events } from '@/lib/events';

export function Composer({ chatId, busy, onSend, onStop }: { chatId: string; busy: boolean; onSend: (text: string, assetIds: string[]) => void; onStop: () => void }) {
  const [text, setText] = useState('');
  const [att, setAtt] = useState<Asset[]>([]);
  const ta = useRef<HTMLTextAreaElement>(null);
  const { run } = useAction();
  useEffect(() => {
    const h = (e: Event) => {
      const d = (e as CustomEvent).detail as { chatId: string; assetId: string };
      if (d.chatId === chatId) void assets.get(d.assetId).then((a) => a && setAtt((x) => [...x, a]));
    };
    window.addEventListener('zino:attach', h);
    return () => window.removeEventListener('zino:attach', h);
  }, [chatId]);
  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(200, el.scrollHeight) + 'px';
  }, [text]);
  const send = () => {
    if (busy || (!text.trim() && !att.length)) return;
    onSend(text.trim(), att.map((a) => a.id));
    setText('');
    setAtt([]);
  };
  const addFromDevice = (types: string[]) =>
    run(async () => {
      const r = await Files.importFiles({ types, destDir: 'tmp/imports', multiple: true });
      for (const f of r.files) {
        const a = await assets.fromAppFile(f.path, { name: f.name, chatId, metadata: { imported: true } }, true);
        setAtt((x) => [...x, a]);
      }
    });
  const addFromAssets = () =>
    run(async () => {
      const list = await assets.list();
      if (!list.length) return;
      const id = await selectDialog('Attach from Assets', list.slice(0, 200).map((a) => ({ value: a.id, label: `${a.name} · ${a.kind}` })));
      if (id) setAtt((x) => [...x, list.find((a) => a.id === id)!]);
    });
  return (
    <div className="composer">
      <div className="composer-inner">
        {att.length > 0 && (
          <div className="attach-row">
            {att.map((a) => (
              <span key={a.id} className="attach-pill">
                {a.name}
                <button className="btn icon sm ghost" style={{ height: 20, width: 20 }} onClick={() => setAtt((x) => x.filter((y) => y.id !== a.id))} aria-label="Remove attachment">
                  <X size={12} />
                </button>
              </span>
            ))}
          </div>
        )}
        <div className="composer-box">
          <MenuButton
            className="btn icon ghost"
            label="Attach"
            items={[
              { label: 'Photo or image', icon: <ImageIcon size={15} />, onClick: () => void addFromDevice(['public.image']), disabled: !isNative() },
              { label: 'File (3D model, video, document)', icon: <Paperclip size={15} />, onClick: () => void addFromDevice(['public.item']), disabled: !isNative() },
              { label: 'From Assets', icon: <Library size={15} />, onClick: () => void addFromAssets() },
              { label: 'From authorised folder…', icon: <FolderOpen size={15} />, onClick: () => events.emit('dock:open', { chatId, tab: 'files' }) },
            ]}
          >
            <Paperclip size={18} />
          </MenuButton>
          <textarea
            ref={ta}
            rows={1}
            placeholder="Message ZinoAgent…  (ask it to make a 3D model, organise files, browse, run code)"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send();
              }
            }}
          />
          {busy ? (
            <button className="btn icon" onClick={onStop} aria-label="Stop" title="Stop">
              <Square size={15} />
            </button>
          ) : (
            <button className="btn icon primary" onClick={send} disabled={!text.trim() && !att.length} aria-label="Send">
              <ArrowUp size={18} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
