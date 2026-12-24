import { useShallow } from 'zustand/react/shallow';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { MessageSquare, Share2, Trash2, FolderDown, ImagePlus, X } from 'lucide-react';
import type { Asset, Category, GenerationTask } from '@/types';
import { useTasks } from '@/services/generation';
import type { ModelOption } from '@/services/ai-router/models';
import { assets } from '@/services/asset-manager';
import { chatsRepo, messagesRepo } from '@/database/repos/chats';
import { useFolders } from '@/services/file-manager';
import { events } from '@/lib/events';
import { useAction, useLive, confirmDialog, selectDialog } from '@/components/ui';
import { shareOrDownload, useAssetUrl } from '@/components/AssetView';
import { GenerationProgress } from '@/components/GenerationProgress';
import { Files, isNative } from '@/native';
import { scenes } from '@/services/scene';

export function useStudioTasks(category: Exclude<Category, 'chat'>) {
  return useTasks(useShallow((s) => s.tasks.filter((t) => t.category === category)));
}

/** Honest status of an on-device model above the studio controls. */
export function LocalNotice({ option }: { option: ModelOption | null }) {
  if (option?.source !== 'offline' || !option.compatibility?.reasons.length) return null;
  const ok = option.compatibility.status === 'compatible';
  return <div className={`${ok ? 'info-box' : 'warn-box'} small`} style={{ marginBottom: 12 }}>{option.compatibility.reasons.join(' ')}</div>;
}

export function ActiveTasks({ tasks }: { tasks: GenerationTask[] }) {
  const shown = tasks.filter((t) => t.status === 'running' || t.status === 'queued' || (t.status === 'failed' && Date.now() - t.updatedAt < 120_000));
  if (!shown.length) return null;
  return <div className="col" style={{ padding: '10px 16px 0' }}>{shown.slice(0, 3).map((t) => <GenerationProgress key={t.id} task={t} />)}</div>;
}

export function ResultActions({ asset, onDeleted }: { asset: Asset; onDeleted: () => void }) {
  const { run } = useAction();
  const navigate = useNavigate();
  const folders = useFolders((s) => s.folders);
  return (
    <div className="row wrap" style={{ gap: 6 }}>
      <span className="badge ok">Saved in Assets</span>
      <button className="btn sm" onClick={() => void run(() => shareOrDownload(asset))}><Share2 size={13} /> {isNative() ? 'Share / Save' : 'Download'}</button>
      {folders.length > 0 && (
        <button className="btn sm" onClick={() => void run(async () => {
          const f = folders.length === 1 ? folders[0].id : await selectDialog('Export to folder', folders.map((x) => ({ value: x.id, label: x.name })));
          if (f) return assets.exportToFolder(asset, f);
        }, 'Exported to “ZinoAgent Exports”')}><FolderDown size={13} /> Export to folder</button>
      )}
      <button className="btn sm" onClick={() => void run(async () => {
        const c = await chatsRepo.create({ title: asset.name.replace(/\.[^.]+$/, '') });
        await messagesRepo.add({ chatId: c.id, role: 'assistant', content: `Brought **${asset.name}** from the studio. Ask me to edit or use it.`, assetIds: [asset.id] });
        await assets.attachToMessage(asset.id, c.id, (await messagesRepo.list(c.id))[0].id);
        if (asset.kind === 'model3d') {
          await scenes.open(c.id, asset);
          await chatsRepo.patchSettings(c.id, { dock: { tab: 'threeD', width: 440, sceneAssetId: asset.id } });
        }
        navigate(`/agent/${c.id}`);
      })}><MessageSquare size={13} /> Continue in chat</button>
      <button className="btn sm danger" onClick={async () => {
        if (await confirmDialog(`Delete ${asset.name}?`, 'The file is removed from Assets. Other versions are kept.', { danger: true, confirmLabel: 'Delete' })) await run(async () => (await assets.delete(asset.id), onDeleted()));
      }}><Trash2 size={13} /></button>
    </div>
  );
}

export function History({ kind, selected, onSelect }: { kind: Asset['kind']; selected: string | null; onSelect: (a: Asset) => void }) {
  const { data } = useLive(() => assets.list({ kind }), [kind], ['asset:created', 'asset:deleted', 'asset:changed']);
  if (!data?.length) return <div className="studio-history small faint">Your generation history appears here.</div>;
  return (
    <div className="studio-history">
      {data.slice(0, 60).map((a) => (
        <Thumb key={a.id} a={a} sel={a.id === selected} onClick={() => onSelect(a)} />
      ))}
    </div>
  );
}

function Thumb({ a, sel, onClick }: { a: Asset; sel: boolean; onClick: () => void }) {
  const url = useAssetUrl(a.kind === 'image' || a.kind === 'video' ? a : null);
  return (
    <div className={`thumb ${sel ? 'sel' : ''}`} onClick={onClick} title={a.name}>
      {a.kind === 'image' && url && <img src={url} alt="" />}
      {a.kind === 'video' && url && <video src={url} muted preload="metadata" />}
      {a.kind === 'model3d' && <span className="tiny" style={{ padding: 4, textAlign: 'center' }}>{a.name.slice(0, 24)}<br />v{a.version}</span>}
    </div>
  );
}

/** Picks an input image (from Assets, or imported from the device). */
export function InputImage({ value, onChange }: { value: string | null; onChange: (id: string | null) => void }) {
  const { run } = useAction();
  const { data: a } = useLive(async () => (value ? assets.get(value) : null), [value]);
  const url = useAssetUrl(a ?? null);
  const [, setTick] = useState(0);
  return (
    <div className="row" style={{ gap: 8 }}>
      {url ? <img src={url} alt="" style={{ width: 64, height: 64, objectFit: 'cover', borderRadius: 8 }} /> : <div className="thumb" style={{ width: 64, height: 64 }}><ImagePlus size={18} className="faint" /></div>}
      <div className="col" style={{ gap: 4 }}>
        <button className="btn sm" onClick={() => void run(async () => {
          const list = await assets.list({ kind: 'image' });
          const id = await selectDialog('Choose image', list.map((x) => ({ value: x.id, label: x.name })));
          if (id) onChange(id);
        })}>From Assets</button>
        {isNative() && (
          <button className="btn sm" onClick={() => void run(async () => {
            const r = await Files.importFiles({ types: ['public.image'], destDir: 'tmp/imports' });
            if (r.files[0]) {
              const x = await assets.fromAppFile(r.files[0].path, { name: r.files[0].name }, true);
              onChange(x.id);
              setTick((t) => t + 1);
            }
          })}>From device</button>
        )}
      </div>
      {value && <button className="btn icon sm ghost" onClick={() => onChange(null)} aria-label="Remove image"><X size={14} /></button>}
    </div>
  );
}

export function useLatestResult(tasks: GenerationTask[]) {
  const latest = tasks.find((t) => t.status === 'succeeded');
  return latest?.resultAssetIds[0] ?? null;
}

export { events };
