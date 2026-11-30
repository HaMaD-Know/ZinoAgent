import { useEffect, useState } from 'react';
import { Folder, FileText, Image as ImageIcon, Box, Film, FolderPlus, Search, RefreshCw, ChevronRight, Undo2, MoreHorizontal, FolderOpen, History } from 'lucide-react';
import { fileManager, useFolders } from '@/services/file-manager';
import { fileTypeOf, dirname, basename } from '@/services/file-manager/paths';
import type { NativeEntry } from '@/native';
import { isNative } from '@/native';
import { useLive, useAction, promptDialog, confirmDialog, MenuButton, Empty, Modal, Spinner, Seg } from '../ui';
import { bytes, relTime } from '@/lib/format';
import { events } from '@/lib/events';
import { assets } from '@/services/asset-manager';

function icon(e: NativeEntry) {
  if (e.isDir) return <Folder size={17} color="var(--accent)" />;
  const t = fileTypeOf(e.path);
  if (t === 'image') return <ImageIcon size={17} />;
  if (t === 'model3d') return <Box size={17} />;
  if (t === 'video') return <Film size={17} />;
  return <FileText size={17} />;
}

/** Browser for user-authorised folders (security-scoped bookmarks on iPad). All actions are journaled. */
export function FileExplorer({ chatId }: { chatId?: string }) {
  const folders = useFolders((s) => s.folders);
  const active = useFolders((s) => s.activeFolderId);
  const [path, setPath] = useState('');
  const [q, setQ] = useState('');
  const [preview, setPreview] = useState<{ path: string; text: string } | null>(null);
  const [journal, setJournal] = useState(false);
  const { run, busy } = useAction();
  useEffect(() => setPath(''), [active]);
  const { data, loading, error, reload } = useLive(
    async () => (active ? (q.trim() ? fileManager.search(active, q, { path, limit: 300 }) : fileManager.list(active, path)) : []),
    [active, path, q],
    ['files:changed'],
  );
  const ctx = { origin: 'user' as const, chatId };
  const crumbs = path ? path.split('/') : [];

  if (!folders.length)
    return (
      <Empty icon={<FolderOpen size={30} />} title="No folder authorised">
        {isNative() ? 'Choose a folder from the Files app. ZinoAgent can only work inside folders you pick.' : 'In the web preview an in-memory demo folder is used.'}
        <div style={{ marginTop: 12 }}>
          <button className="btn primary" onClick={() => void run(() => fileManager.pickFolder())}>Choose folder…</button>
        </div>
      </Empty>
    );

  const open = async (e: NativeEntry) => {
    if (e.isDir) return setPath(e.path);
    const t = fileTypeOf(e.path);
    if (t === 'model3d' || t === 'image' || t === 'video') {
      await run(async () => {
        const a = await assets.importFromFolder(active!, e.path, { chatId: chatId ?? null, metadata: { importedFrom: e.path } });
        if (a.kind === 'model3d' && chatId) {
          events.emit('scene:open', { chatId, assetId: a.id });
          events.emit('dock:open', { chatId, tab: 'threeD' });
        }
        return a;
      }, `Imported ${e.name} into Assets`);
      return;
    }
    if (/\.html?$/i.test(e.name) && chatId && isNative()) {
      const { Files } = await import('@/native');
      const { url } = await Files.resolveUrl({ folderId: active!, path: e.path });
      events.emit('browser:navigate', { chatId, url: `${url}#zino-folder=${encodeURIComponent(active!)}` });
      events.emit('dock:open', { chatId, tab: 'browser' });
      return;
    }
    await run(async () => {
      const r = await fileManager.readText(active!, e.path, 400_000);
      setPreview({ path: e.path, text: r.text + (r.truncated ? '\n…(truncated)' : '') });
    });
  };

  return (
    <div className="col" style={{ flex: 1, minHeight: 0, gap: 0 }}>
      <div className="row" style={{ padding: 8, gap: 6, borderBottom: '1px solid var(--border)' }}>
        <select className="select" style={{ height: 32, flex: 1 }} value={active ?? ''} onChange={(e) => fileManager.setActive(e.target.value)}>
          {folders.map((f) => (
            <option key={f.id} value={f.id}>{f.name}{f.accessible ? '' : ' (re-authorise)'}</option>
          ))}
        </select>
        <MenuButton
          items={[
            { label: 'Add folder…', icon: <FolderPlus size={15} />, onClick: () => void run(() => fileManager.pickFolder()) },
            { label: 'Operation history', icon: <History size={15} />, onClick: () => setJournal(true) },
            { divider: true, label: '' },
            { label: 'Remove access to this folder', danger: true, onClick: async () => (await confirmDialog('Remove folder access?', 'Files stay where they are; ZinoAgent just stops accessing them.')) && run(() => fileManager.removeFolder(active!)) },
          ]}
        >
          <MoreHorizontal size={16} />
        </MenuButton>
      </div>
      <div className="row" style={{ padding: '6px 8px', gap: 6 }}>
        <Search size={14} className="faint" />
        <input className="input" style={{ height: 30 }} placeholder="Search names, e.g. *.glb" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="btn icon sm ghost" title="New folder" onClick={async () => {
          const n = await promptDialog('New folder', '', { placeholder: 'Folder name' });
          if (n) await run(() => fileManager.mkdir(active!, path ? `${path}/${n}` : n, ctx));
        }}><FolderPlus size={15} /></button>
        <button className="btn icon sm ghost" title="Refresh" onClick={reload}><RefreshCw size={14} /></button>
      </div>
      <div className="row small" style={{ padding: '0 10px 6px', gap: 2, flexWrap: 'wrap' }}>
        <button className="btn sm ghost" onClick={() => setPath('')}>Root</button>
        {crumbs.map((c, i) => (
          <span key={i} className="row" style={{ gap: 2 }}>
            <ChevronRight size={12} className="faint" />
            <button className="btn sm ghost" onClick={() => setPath(crumbs.slice(0, i + 1).join('/'))}>{c}</button>
          </span>
        ))}
      </div>
      <div className="scroll" style={{ flex: 1, padding: '0 4px 8px' }}>
        {loading && !data && <div className="row" style={{ padding: 12 }}><Spinner /> Loading…</div>}
        {error && <div className="error-box" style={{ margin: 8 }}>{error}</div>}
        {data && !data.length && <div className="empty small">{q ? 'No matches' : 'Empty folder'}</div>}
        {data?.map((e) => (
          <div key={e.path} className="list-row" onClick={() => void open(e)}>
            {icon(e)}
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="ellipsis small" style={{ fontWeight: 500 }}>{q ? e.path : e.name}</div>
              <div className="tiny faint">{e.isDir ? 'Folder' : bytes(e.size)} · {relTime(e.modified)}</div>
            </div>
            <MenuButton
              items={[
                { label: 'Rename', onClick: async () => { const n = await promptDialog('Rename', e.name); if (n && n !== e.name) await run(() => fileManager.rename(active!, e.path, n, ctx)); } },
                { label: 'Move to…', onClick: async () => { const d = await promptDialog('Move to folder', dirname(e.path), { message: 'Folder path relative to the root ("" for root).' }); if (d !== null) await run(() => fileManager.move(active!, e.path, d, ctx)); } },
                { label: 'Duplicate', onClick: () => void run(() => fileManager.copy(active!, e.path, dirname(e.path), ctx)) },
                ...(chatId ? [{ label: 'Attach to chat', onClick: () => void run(async () => {
                  const a = await assets.importFromFolder(active!, e.path, { chatId, metadata: { importedFrom: e.path } });
                  events.emit('asset:created', { assetId: a.id, chatId });
                  window.dispatchEvent(new CustomEvent('zino:attach', { detail: { chatId, assetId: a.id } }));
                }) }] : []),
                { divider: true, label: '' },
                { label: 'Move to trash', danger: true, onClick: async () => (await confirmDialog(`Move “${basename(e.path)}” to trash?`, 'It goes to .zino_trash and can be restored from Operation history.', { danger: true, confirmLabel: 'Move to trash' })) && run(() => fileManager.trash(active!, e.path, ctx)) },
              ]}
            >
              <MoreHorizontal size={15} />
            </MenuButton>
          </div>
        ))}
      </div>
      {preview && (
        <Modal title={preview.path} onClose={() => setPreview(null)} wide>
          <pre className="mono selectable" style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{preview.text}</pre>
        </Modal>
      )}
      {journal && active && <Journal folderId={active} onClose={() => setJournal(false)} busy={busy} />}
    </div>
  );
}

function Journal({ folderId, onClose }: { folderId: string; onClose: () => void; busy: boolean }) {
  const { data, reload } = useLive(() => fileManager.journal({ folderId, limit: 200 }), [folderId], ['files:changed']);
  const { run } = useAction();
  const [filter, setFilter] = useState<'all' | 'ai'>('all');
  return (
    <Modal title="Operation history" onClose={onClose} wide>
      <Seg value={filter} onChange={setFilter} options={[{ value: 'all', label: 'All' }, { value: 'ai', label: 'By AI' }]} />
      <div style={{ marginTop: 10 }}>
        {data?.filter((e) => filter === 'all' || e.origin === 'ai').map((e) => (
          <div key={e.id} className="row list-row" style={{ cursor: 'default' }}>
            <span className="badge">{e.op}</span>
            <span className="grow small ellipsis">{e.sourcePath ?? ''}{e.destPath ? ` → ${e.destPath}` : ''}</span>
            <span className="tiny faint">{e.origin} · {relTime(e.createdAt)}</span>
            <button className="btn sm" disabled={e.undone} onClick={() => void run(async () => { const m = await fileManager.undo(e.id); reload(); return m; }, 'Undone')}>
              <Undo2 size={13} /> {e.undone ? 'Undone' : 'Undo'}
            </button>
          </div>
        ))}
        {!data?.length && <div className="empty small">No operations yet.</div>}
      </div>
    </Modal>
  );
}
