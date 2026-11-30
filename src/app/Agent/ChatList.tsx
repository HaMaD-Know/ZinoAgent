import { useMemo, useState } from 'react';
import { Plus, Search, MoreHorizontal, Pin, Archive, FolderInput, Pencil, Download, Trash2, ArchiveRestore, Folder, FolderPlus, ChevronDown, ChevronRight } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import type { Chat } from '@/types';
import { chatsRepo } from '@/database/repos/chats';
import { useLive, MenuButton, promptDialog, confirmDialog, selectDialog, useAction, Seg } from '@/components/ui';
import { relTime } from '@/lib/format';
import { exportChat } from '../ChatHistory/export';
import { shareOrDownload } from '@/components/AssetView';
import { useApp } from '@/state/app';
import { useStreams } from '@/state/streams';

export function ChatList({ activeId, open }: { activeId: string | null; open: boolean }) {
  const [q, setQ] = useState('');
  const [view, setView] = useState<'chats' | 'archived'>('chats');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const navigate = useNavigate();
  const { run } = useAction();
  const toast = useApp((s) => s.toast);
  const live = useStreams((s) => s.live);
  const { data: chats } = useLive(() => chatsRepo.list({ archived: view === 'archived', search: q }), [q, view], ['chats:changed']);
  const { data: folders } = useLive(() => chatsRepo.folders(), [], ['chats:changed']);

  const groups = useMemo(() => {
    const list = chats ?? [];
    return {
      pinned: list.filter((c) => c.pinned),
      byFolder: (folders ?? []).map((f) => ({ folder: f, chats: list.filter((c) => !c.pinned && c.folderId === f.id) })),
      rest: list.filter((c) => !c.pinned && !c.folderId),
    };
  }, [chats, folders]);

  const newChat = async () => {
    const c = await chatsRepo.create();
    navigate(`/agent/${c.id}`);
  };

  const menu = (c: Chat) => [
    { label: 'Rename', icon: <Pencil size={15} />, onClick: async () => { const t = await promptDialog('Rename chat', c.title); if (t) await chatsRepo.update(c.id, { title: t, titleIsAuto: false }); } },
    { label: c.pinned ? 'Unpin' : 'Pin', icon: <Pin size={15} />, onClick: () => void chatsRepo.update(c.id, { pinned: !c.pinned }) },
    {
      label: 'Move to folder', icon: <FolderInput size={15} />,
      onClick: async () => {
        const opts = [{ value: '__none', label: 'No folder' }, ...(folders ?? []).map((f) => ({ value: f.id, label: f.name })), { value: '__new', label: 'New folder…' }];
        let v = await selectDialog('Move to folder', opts);
        if (!v) return;
        if (v === '__new') {
          const n = await promptDialog('New folder');
          if (!n) return;
          v = (await chatsRepo.createFolder(n)).id;
        }
        await chatsRepo.update(c.id, { folderId: v === '__none' ? null : v });
      },
    },
    { label: c.archived ? 'Unarchive' : 'Archive', icon: c.archived ? <ArchiveRestore size={15} /> : <Archive size={15} />, onClick: () => void chatsRepo.update(c.id, { archived: !c.archived }) },
    { label: 'Export as Markdown', icon: <Download size={15} />, onClick: () => void run(async () => { const a = await exportChat(c, 'md'); await shareOrDownload(a); toast('success', 'Exported to Assets → Exports'); }) },
    { label: 'Export as JSON', icon: <Download size={15} />, onClick: () => void run(async () => { const a = await exportChat(c, 'json'); await shareOrDownload(a); toast('success', 'Exported to Assets → Exports'); }) },
    { divider: true, label: '' },
    {
      label: 'Delete', icon: <Trash2 size={15} />, danger: true,
      onClick: async () => {
        if (!(await confirmDialog(`Delete “${c.title}”?`, 'Messages, summaries and history of this chat are deleted. Generated assets stay in Assets.', { danger: true, confirmLabel: 'Delete' }))) return;
        await chatsRepo.remove(c.id);
        if (c.id === activeId) navigate('/agent');
      },
    },
  ];

  const row = (c: Chat) => (
    <div key={c.id} className={`chat-row ${c.id === activeId ? 'active' : ''}`} onClick={() => navigate(`/agent/${c.id}`)}>
      <div className="grow" style={{ minWidth: 0 }}>
        <div className="title ellipsis">{c.pinned && <Pin size={11} style={{ marginRight: 4 }} />}{c.title}</div>
        <div className="tiny faint">{live[c.id] ? 'Generating…' : relTime(c.updatedAt)}</div>
      </div>
      <MenuButton items={menu(c)} label="Chat actions"><MoreHorizontal size={16} /></MenuButton>
    </div>
  );

  return (
    <aside className={`chatlist ${open ? '' : 'closed'}`}>
      <div className="head">
        <div className="row">
          <h2 className="grow">Chats</h2>
          <button className="btn icon sm ghost" title="New folder" onClick={async () => { const n = await promptDialog('New folder'); if (n) await chatsRepo.createFolder(n); }}><FolderPlus size={16} /></button>
          <button className="btn sm primary" onClick={() => void newChat()}><Plus size={15} /> New</button>
        </div>
        <div className="row">
          <Search size={14} className="faint" />
          <input className="input" style={{ height: 32 }} placeholder="Search chats" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <Seg value={view} onChange={setView} options={[{ value: 'chats', label: 'Chats' }, { value: 'archived', label: 'Archived' }]} />
      </div>
      <div className="scroll" style={{ flex: 1, paddingBottom: 12 }}>
        {groups.pinned.length > 0 && <div className="section-title" style={{ margin: '8px 16px 4px' }}>Pinned</div>}
        {groups.pinned.map(row)}
        {groups.byFolder.map(({ folder, chats: cs }) => (
          <div key={folder.id}>
            <div className="row section-title" style={{ margin: '10px 10px 4px', cursor: 'pointer' }} onClick={() => setCollapsed((s) => { const n = new Set(s); n.has(folder.id) ? n.delete(folder.id) : n.add(folder.id); return n; })}>
              {collapsed.has(folder.id) ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
              <Folder size={13} /> <span className="grow">{folder.name}</span> <span>{cs.length}</span>
              <span onClick={(e) => e.stopPropagation()}>
                <MenuButton items={[
                  { label: 'Rename folder', onClick: async () => { const n = await promptDialog('Rename folder', folder.name); if (n) await chatsRepo.renameFolder(folder.id, n); } },
                  { label: 'Delete folder (keeps chats)', danger: true, onClick: async () => (await confirmDialog('Delete folder?', 'Chats inside are kept and moved out of the folder.')) && chatsRepo.deleteFolder(folder.id) },
                ]}><MoreHorizontal size={14} /></MenuButton>
              </span>
            </div>
            {!collapsed.has(folder.id) && cs.map(row)}
          </div>
        ))}
        {groups.rest.length > 0 && (groups.pinned.length > 0 || groups.byFolder.length > 0) && <div className="section-title" style={{ margin: '10px 16px 4px' }}>Recent</div>}
        {groups.rest.map(row)}
        {chats && !chats.length && <div className="empty small">{q ? 'No chats match.' : view === 'archived' ? 'No archived chats.' : 'No chats yet.'}</div>}
      </div>
    </aside>
  );
}
