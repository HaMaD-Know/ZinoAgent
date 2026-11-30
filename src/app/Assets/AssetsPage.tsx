import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search, Library, Pencil, Trash2, MessageSquare, Share2, FolderDown, GitBranch } from 'lucide-react';
import type { Asset, AssetKind } from '@/types';
import { assets } from '@/services/asset-manager';
import { useLive, useAction, Seg, Empty, Modal, promptDialog, confirmDialog, selectDialog } from '@/components/ui';
import { AssetCard, AssetMeta, shareOrDownload, useAssetUrl } from '@/components/AssetView';
import { useFolders } from '@/services/file-manager';
import { bytes, relTime } from '@/lib/format';
import { isNative } from '@/native';

const KINDS: { value: AssetKind | 'all'; label: string }[] = [
  { value: 'all', label: 'All' }, { value: 'image', label: 'Images' }, { value: 'model3d', label: '3D models' }, { value: 'video', label: 'Videos' },
  { value: 'file', label: 'Imported' }, { value: 'export', label: 'Exports' },
];

export function AssetsPage() {
  const [kind, setKind] = useState<AssetKind | 'all'>('all');
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<'new' | 'old' | 'name' | 'size'>('new');
  const [open, setOpen] = useState<Asset | null>(null);
  const { data } = useLive(() => assets.list({ kind: kind === 'all' ? undefined : kind, search: q, sort }), [kind, q, sort], ['asset:created', 'asset:deleted', 'asset:changed']);
  return (
    <div className="page">
      <div className="page-header">
        <h1>Assets</h1>
        <span className="grow" />
        <div className="row" style={{ width: 260 }}><Search size={14} className="faint" /><input className="input" style={{ height: 32 }} placeholder="Search name or prompt" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <select className="select" style={{ width: 130, height: 32 }} value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}>
          <option value="new">Newest</option><option value="old">Oldest</option><option value="name">Name</option><option value="size">Size</option>
        </select>
      </div>
      <div className="page-body">
        <div style={{ marginBottom: 14 }}><Seg value={kind} onChange={setKind} options={KINDS} /></div>
        {data && !data.length && <Empty icon={<Library size={30} />} title="No assets yet">Generated images, 3D models and videos, and anything you import, are stored here on this device.</Empty>}
        <div className="grid grid-thumbs">
          {data?.map((a) => <Tile key={a.id} a={a} onOpen={() => setOpen(a)} />)}
        </div>
      </div>
      {open && <AssetDetail asset={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function Tile({ a, onOpen }: { a: Asset; onOpen: () => void }) {
  const url = useAssetUrl(a.kind === 'image' || a.kind === 'video' ? a : null);
  return (
    <div className="card" style={{ padding: 0, overflow: 'hidden', cursor: 'pointer' }} onClick={onOpen}>
      <div style={{ aspectRatio: '1', background: 'var(--bg-sunken)', display: 'grid', placeItems: 'center' }}>
        {a.kind === 'image' && url && <img src={url} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />}
        {a.kind === 'video' && url && <video src={url} muted preload="metadata" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />}
        {(a.kind === 'model3d' || a.kind === 'file' || a.kind === 'export') && <span className="badge">{a.kind === 'model3d' ? '3D' : a.name.split('.').pop()?.toUpperCase()}</span>}
      </div>
      <div style={{ padding: '6px 8px' }}>
        <div className="small ellipsis" style={{ fontWeight: 500 }}>{a.name}</div>
        <div className="tiny faint">{a.version > 1 ? `v${a.version} · ` : ''}{bytes(a.sizeBytes)} · {relTime(a.createdAt)}</div>
      </div>
    </div>
  );
}

function AssetDetail({ asset, onClose }: { asset: Asset; onClose: () => void }) {
  const navigate = useNavigate();
  const { run } = useAction();
  const folders = useFolders((s) => s.folders);
  const { data: versions } = useLive(() => assets.versions(asset.id), [asset.id], ['asset:created']);
  const { data: fresh } = useLive(() => assets.get(asset.id), [asset.id], ['asset:changed']);
  const a = fresh ?? asset;
  return (
    <Modal title={a.name} onClose={onClose} wide>
      <AssetCard asset={a} chatId={a.chatId ?? undefined} />
      <div className="row wrap" style={{ marginTop: 10 }}>
        <button className="btn sm" onClick={async () => { const n = await promptDialog('Rename', a.name); if (n) await run(() => assets.rename(a.id, n)); }}><Pencil size={13} /> Rename</button>
        <button className="btn sm" onClick={() => void run(() => shareOrDownload(a))}><Share2 size={13} /> {isNative() ? 'Share / Save' : 'Download'}</button>
        {folders.length > 0 && <button className="btn sm" onClick={() => void run(async () => {
          const f = folders.length === 1 ? folders[0].id : await selectDialog('Export to folder', folders.map((x) => ({ value: x.id, label: x.name })));
          if (f) return assets.exportToFolder(a, f);
        }, 'Exported')}><FolderDown size={13} /> Export to folder</button>}
        {a.chatId && !a.chatId.startsWith('studio-') && <button className="btn sm" onClick={() => (onClose(), navigate(`/agent/${a.chatId}`))}><MessageSquare size={13} /> Open source chat</button>}
        <span className="grow" />
        <button className="btn sm danger" onClick={async () => (await confirmDialog(`Delete ${a.name}?`, 'Only this version is deleted; other versions are kept.', { danger: true, confirmLabel: 'Delete' })) && run(async () => (await assets.delete(a.id), onClose()))}><Trash2 size={13} /> Delete</button>
      </div>
      <div className="section-title">File</div>
      <div className="small muted">{a.kind} · {a.mime} · {bytes(a.sizeBytes)} · created {new Date(a.createdAt).toLocaleString()}</div>
      {versions && versions.length > 1 && (
        <>
          <div className="section-title"><GitBranch size={12} /> Versions (originals are never overwritten)</div>
          {versions.map((v) => <div key={v.id} className={`small ${v.id === a.id ? '' : 'muted'}`}>v{v.version} · {v.name} · {relTime(v.createdAt)}</div>)}
        </>
      )}
      <div className="section-title">Generation metadata</div>
      <AssetMeta asset={a} />
    </Modal>
  );
}
