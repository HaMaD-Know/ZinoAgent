import { useShallow } from 'zustand/react/shallow';
import { Cpu, Thermometer, HardDrive, MemoryStick, Activity, Power } from 'lucide-react';
import { useResources, resourceManager } from '@/services/resources';
import { useDownloads } from '@/services/download-manager';
import { useTasks } from '@/services/generation';
import { bytes, pct } from '@/lib/format';
import { Progress, useAction } from '../ui';
import { Resources } from '@/native';

/** RAM / thermal / storage dashboard backed by ResourceManager.swift (iOS process metrics). */
export function MemoryDashboard() {
  const snap = useResources((s) => s.snapshot);
  const loaded = useResources((s) => s.loaded);
  const active = useResources((s) => s.activeTasks);
  const history = useResources((s) => s.history);
  const queued = useTasks(useShallow((s) => s.tasks.filter((t) => t.status === 'queued')));
  const dls = useDownloads(useShallow((s) => s.items.filter((d) => d.state === 'downloading')));
  const { run, busy } = useAction();
  if (!snap) return <div className="small faint">Reading device metrics…</div>;
  const usable = snap.appFootprint + snap.availableMemory;
  const thermalTone = snap.thermalState === 'serious' || snap.thermalState === 'critical' ? 'danger' : snap.thermalState === 'fair' ? 'warn' : 'ok';
  const max = Math.max(1, ...history.map((h) => h.footprint));
  return (
    <div className="col" style={{ gap: 12 }}>
      <div className="grid grid-3">
        <div className="card stat"><span className="k row"><MemoryStick size={14} /> Device RAM</span><span className="v">{snap.physicalMemory ? bytes(snap.physicalMemory) : 'n/a'}</span><span className="k">{snap.deviceModel}</span></div>
        <div className="card stat"><span className="k row"><Activity size={14} /> App footprint</span><span className="v">{bytes(snap.appFootprint)}</span>
          <span className="k">{snap.availableMemory ? `${bytes(snap.availableMemory)} more available to the app` : 'available memory unknown'}</span></div>
        <div className="card stat"><span className="k row"><Thermometer size={14} /> Thermal</span><span className="v"><span className={`badge ${thermalTone}`}>{snap.thermalState}</span></span><span className="k">Memory pressure: {snap.memoryPressure}{snap.lowPowerMode ? ' · Low Power Mode' : ''}</span></div>
      </div>
      {usable > 0 && (
        <div>
          <div className="row between small"><span>App memory use</span><span className="faint">{Math.round(pct(snap.appFootprint, usable))}% of what iPadOS currently allows</span></div>
          <Progress value={snap.appFootprint / usable} tone={snap.appFootprint / usable > 0.85 ? 'danger' : snap.appFootprint / usable > 0.65 ? 'warn' : undefined} />
          <div className="tiny faint" style={{ marginTop: 4 }}>iPadOS decides how much memory an app may use; ZinoAgent never assumes it can use all {bytes(snap.physicalMemory)}.</div>
        </div>
      )}
      {history.length > 2 && (
        <svg viewBox={`0 0 ${history.length} 40`} preserveAspectRatio="none" style={{ width: '100%', height: 48 }} aria-label="App memory over time">
          <polyline fill="none" stroke="var(--accent)" strokeWidth="1.5" vectorEffect="non-scaling-stroke" points={history.map((h, i) => `${i},${40 - (h.footprint / max) * 38}`).join(' ')} />
        </svg>
      )}
      <div className="section-title" style={{ margin: '4px 0' }}>Loaded models</div>
      {!loaded.length && <div className="small faint">No heavy model loaded.</div>}
      {loaded.map((l) => (
        <div key={l.category} className="row card">
          <Cpu size={16} />
          <div className="grow">
            <div style={{ fontWeight: 500 }}>{l.name}</div>
            <div className="small faint">{l.category} · ≈{bytes(l.estimatedRamBytes)} · idle {Math.round((Date.now() - l.lastUsedAt) / 60000)} min</div>
          </div>
          <button className="btn sm" disabled={resourceManager.busy(l.category)} onClick={() => void run(() => resourceManager.unload(l.category), 'Model unloaded')}><Power size={13} /> Unload</button>
        </div>
      ))}
      <div className="section-title" style={{ margin: '4px 0' }}>Activity</div>
      <div className="small">{active.length ? active.map((a) => a.label).join(', ') : 'Idle'}{queued.length ? ` · ${queued.length} queued` : ''}{dls.length ? ` · ${dls.length} downloading` : ''}</div>
      <div className="row">
        <HardDrive size={15} />
        <span className="small grow">Storage: {bytes(snap.freeDiskBytes)} free of {bytes(snap.totalDiskBytes)}</span>
        <button className="btn sm" disabled={busy} onClick={() => void run(async () => {
          const r = await Resources.clearCaches();
          return r;
        }, 'Temporary caches cleared (models and assets untouched)')}>Clear caches</button>
      </div>
    </div>
  );
}
