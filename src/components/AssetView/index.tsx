import { useEffect, useState } from 'react';
import { Download, Maximize2, FileText, Share2 } from 'lucide-react';
import type { Asset } from '@/types';
import { assets } from '@/services/asset-manager';
import { ModelPreview } from '../ThreeDViewer';
import { Modal, Spinner, useAction, useLive } from '../ui';
import { events } from '@/lib/events';
import { bytes } from '@/lib/format';
import { isNative } from '@/native';

export function useAssetUrl(a: Asset | null | undefined) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setUrl(null);
    if (a) void assets.url(a).then((u) => alive && setUrl(u)).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [a?.id]);
  return url;
}

export function ImageView({ asset, onOpen }: { asset: Asset; onOpen?: () => void }) {
  const url = useAssetUrl(asset);
  return url ? <img src={url} alt={asset.name} onClick={onOpen} style={{ cursor: onOpen ? 'zoom-in' : undefined }} /> : <div style={{ height: 180, display: 'grid', placeItems: 'center' }}><Spinner /></div>;
}

export function VideoView({ asset }: { asset: Asset }) {
  const url = useAssetUrl(asset);
  return url ? <video src={url} controls playsInline preload="metadata" /> : <div style={{ height: 180, display: 'grid', placeItems: 'center' }}><Spinner /></div>;
}

/** Renders any asset inline (chat messages, Assets, studios). 3D models are interactive and editable in the chat. */
export function AssetCard({ asset, chatId, compact }: { asset: Asset; chatId?: string; compact?: boolean }) {
  const [zoom, setZoom] = useState(false);
  const { run } = useAction();
  if (asset.kind === 'model3d')
    return (
      <ModelPreview
        asset={asset}
        height={compact ? 200 : 280}
        onEdit={chatId ? () => (events.emit('scene:open', { chatId, assetId: asset.id }), events.emit('dock:open', { chatId, tab: 'threeD' })) : undefined}
      />
    );
  return (
    <div className="asset-card">
      {asset.kind === 'image' ? <ImageView asset={asset} onOpen={() => setZoom(true)} /> : asset.kind === 'video' ? <VideoView asset={asset} /> : (
        <div className="row" style={{ padding: 16 }}><FileText size={20} /> {asset.name}</div>
      )}
      <div className="bar">
        <span className="ellipsis grow" title={asset.name}>{asset.name}</span>
        <span className="faint">{bytes(asset.sizeBytes)}</span>
        {asset.kind === 'image' && (
          <button className="btn icon sm ghost" title="Zoom" onClick={() => setZoom(true)}>
            <Maximize2 size={13} />
          </button>
        )}
        <button className="btn icon sm ghost" title={isNative() ? 'Share / save' : 'Download'} onClick={() => void run(() => shareOrDownload(asset))}>
          {isNative() ? <Share2 size={13} /> : <Download size={13} />}
        </button>
      </div>
      {zoom && <ZoomModal asset={asset} onClose={() => setZoom(false)} />}
    </div>
  );
}

export async function shareOrDownload(a: Asset) {
  if (isNative()) return assets.share(a);
  const url = await assets.url(a);
  const link = document.createElement('a');
  link.href = url;
  link.download = a.name;
  link.click();
}

function ZoomModal({ asset, onClose }: { asset: Asset; onClose: () => void }) {
  const url = useAssetUrl(asset);
  const [scale, setScale] = useState(1);
  return (
    <Modal title={asset.name} onClose={onClose} wide>
      <div style={{ overflow: 'auto', maxHeight: '70vh', touchAction: 'pinch-zoom' }} onWheel={(e) => setScale((s) => Math.min(6, Math.max(0.5, s - e.deltaY * 0.002)))}>
        {url && <img src={url} alt={asset.name} style={{ width: `${scale * 100}%`, display: 'block', margin: '0 auto' }} />}
      </div>
      <div className="row" style={{ marginTop: 8 }}>
        <input type="range" min={0.5} max={6} step={0.1} value={scale} onChange={(e) => setScale(Number(e.target.value))} />
        <span className="small faint">{Math.round(scale * 100)}%</span>
      </div>
      {Object.keys(asset.metadata).length > 0 && <AssetMeta asset={asset} />}
    </Modal>
  );
}

export function AssetMeta({ asset }: { asset: Asset }) {
  const m = asset.metadata;
  const rows = Object.entries(m).filter(([k, v]) => v != null && v !== '' && !['edits', 'stats'].includes(k) && typeof v !== 'object');
  return (
    <table className="small" style={{ marginTop: 10, width: '100%', borderCollapse: 'collapse' }}>
      <tbody>
        {rows.map(([k, v]) => (
          <tr key={k}>
            <td className="faint" style={{ padding: '3px 8px 3px 0', whiteSpace: 'nowrap', verticalAlign: 'top' }}>{k}</td>
            <td style={{ padding: 3, wordBreak: 'break-word' }} className="selectable">{String(v)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function InlineAssets({ ids, chatId }: { ids: string[]; chatId?: string }) {
  const { data } = useLive(() => assets.many(ids), [ids.join(',')], ['asset:changed', 'asset:deleted']);
  if (!data?.length) return null;
  return (
    <div className="inline-assets">
      {data.map((a) => (
        <AssetCard key={a.id} asset={a} chatId={chatId} />
      ))}
    </div>
  );
}
