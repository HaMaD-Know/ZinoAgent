import { useShallow } from 'zustand/react/shallow';
import { useState } from 'react';
import { useApp } from '@/state/app';
import { useSearchParams } from 'react-router-dom';
import { Download, Upload, Trash2, Power, Gauge, Pause, Play, RotateCcw, X, Link2, HardDrive, Cpu } from 'lucide-react';
import type { Category } from '@/types';
import { CATEGORY_LABEL } from '@/types';
import { localModels, physicalMemory, type LocalModel } from '@/services/local-models';
import { modelSets, type SetInfo } from '@/services/local-models/sets';
import { ROLE_LABEL } from '@/services/local-models/roles';
import { downloads, useDownloads } from '@/services/download-manager';
import { CATALOG, catalogBytes, hfResolveUrl } from '@/services/local-models/catalog';
import { useResources } from '@/services/resources';
import { useLive, useAction, confirmDialog, selectDialog, Seg, SettingRow, Toggle, Progress, Empty, Field, Modal, Spinner } from '@/components/ui';
import { MemoryDashboard } from '@/components/MemoryDashboard';
import { bytes, num } from '@/lib/format';
import { isNative, Llama, GgufGen } from '@/native';
import { quantLabel } from '@/services/local-models/compatibility';
import type { GgufInfo } from '@/native';

type Tab = Category | 'resources';
const NOTES: Record<Category, string> = {
  chat: 'GGUF models run with llama.cpp and Metal. Pick Q4_K_M/Q5_K_M quants of 1–8B models for an 8 GB iPad.',
  image: 'GGUF or safetensors models (Stable Diffusion 1.x, 2.x, XL, 3.x, SDXS, FLUX.1, FLUX.2 Klein, Z-Image) run on the GPU. Core ML Stable Diffusion folders run on the Neural Engine. Large models may not fit in 8 GB.',
  threeD: 'TripoSR (fast, simple) and TRELLIS.2 (slow, detailed, textured) GGUF models turn a picture into a 3D model on this iPad. With an on-device image model you can also start from text. Other 3D model types have no engine here yet and are refused with the reason.',
  video: 'Wan 2.1 and 2.2 GGUF models make short clips on this iPad. This is experimental: expect small, slow videos, and larger models will not fit in memory. A model needs its text encoder and VAE too; the catalog downloads everything.',
};

export function ModelsPage() {
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as Tab) ?? 'chat';
  return (
    <div className="page">
      <div className="page-header">
        <h1 className="grow">Models</h1>
        <Seg
          value={tab}
          onChange={(t) => setParams({ tab: t })}
          options={[
            ...(['chat', 'image', 'threeD', 'video'] as Category[]).map((c) => ({ value: c as Tab, label: CATEGORY_LABEL[c] })),
            { value: 'resources' as Tab, label: 'Resources' },
          ]}
        />
      </div>
      <div className="page-body">
        {tab === 'resources' ? (
          <div className="section"><h2>Memory, thermal & storage</h2><MemoryDashboard /></div>
        ) : (
          <CategoryModels category={tab} />
        )}
      </div>
    </div>
  );
}

function CategoryModels({ category }: { category: Category }) {
  const { data: models, loading } = useLive(() => localModels.list(category), [category], ['models:changed']);
  const items = useDownloads(useShallow((s) => s.items.filter((d) => d.category === category)));
  const { run, busy } = useAction();
  const [custom, setCustom] = useState(false);
  const { data: runtime } = useLive(async () => (category === 'chat' ? Llama.runtimeInfo() : GgufGen.runtimeInfo()), [category]);
  const { data: spare } = useLive(() => modelSets.spareFiles(), [], ['models:changed']);
  const toast = useApp((s) => s.toast);
  const catalog = CATALOG.filter((c) => c.category === category);
  return (
    <>
      <div className="info-box small" style={{ marginBottom: 14 }}>{NOTES[category]}</div>
      {!isNative() && <div className="warn-box small" style={{ marginBottom: 14 }}>Web preview: on-device inference, imports and downloads need the iPad build.</div>}
      {isNative() && runtime && !runtime.compiledIn && (
        <div className="warn-box small" style={{ marginBottom: 14 }}>This build does not include the {category === 'chat' ? 'llama.cpp' : 'GGUF image, video and 3D'} runtime. Rebuild with GitHub Actions (see BUILD.md).</div>
      )}
      <div className="row" style={{ marginBottom: 12 }}>
        <h2 className="grow">Installed</h2>
        <button className="btn" disabled={busy || !isNative()} onClick={() => void run(async () => {
          const text = await localModels.importFromFiles(category);
          if (text) toast('success', text);
        })}><Upload size={15} /> Import from Files</button>
        <button className="btn" disabled={!isNative()} onClick={() => setCustom(true)}><Link2 size={15} /> Download from URL</button>
      </div>
      {loading && !models && <Spinner />}
      {models && !models.length && <Empty icon={<Cpu size={28} />} title={`No ${CATEGORY_LABEL[category]} models installed`}>Import your own model or download one from the catalog below.</Empty>}
      <div className="grid grid-2">
        {models?.map((m) => <ModelCard key={m.id} m={m} />)}
      </div>
      {category !== 'chat' && !!spare?.length && (
        <>
          <div className="section-title">Unused parts</div>
          <div className="col">
            {spare.map((f) => (
              <div key={f.id} className="card row small">
                <span className="grow ellipsis"><strong>{f.name}</strong> · {f.info.label} · {bytes(f.sizeBytes)}</span>
                <button className="btn sm danger" aria-label={`Delete ${f.name}`} onClick={async () => (await confirmDialog(`Delete ${f.name}?`, `Frees ${bytes(f.sizeBytes)}. No model uses it.`, { danger: true, confirmLabel: 'Delete' })) && run(() => modelSets.deleteFile(f.id, physicalMemory()), 'File deleted')}><Trash2 size={13} /></button>
              </div>
            ))}
          </div>
        </>
      )}
      {items.length > 0 && (
        <>
          <div className="section-title">Downloads</div>
          <div className="col">{items.map((d) => <DownloadRow key={d.id} id={d.id} />)}</div>
        </>
      )}
      {catalog.length > 0 && (
        <>
          <div className="section-title">Trusted catalog</div>
          <div className="grid grid-2">
            {catalog.map((c) => (
              <div key={c.id} className="card col" style={{ gap: 6 }}>
                <div className="row"><strong className="grow">{c.name}</strong><span className="badge">{bytes(catalogBytes(c))}</span></div>
                <div className="small muted">{c.description}</div>
                <div className="tiny faint">License: {c.license} · {c.attribution} · {c.hf.repo}</div>
                <div className="row">
                  <span className="grow tiny faint">{c.extra ? `${c.extra.length + 1} files · ` : ''}SHA-256 verified after download</span>
                  <button className="btn sm primary" disabled={!isNative() || items.some((d) => d.meta.catalogId === c.id && !['failed', 'cancelled'].includes(d.state)) || models?.some((m) => m.sourceUrl === hfResolveUrl(c) && !(m.info as unknown as SetInfo).missing?.length)}
                    onClick={() => void run(() => downloads.startCatalog(c), 'Download started')}><Download size={13} /> Download</button>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
      {custom && <CustomDownload category={category} onClose={() => setCustom(false)} />}
    </>
  );
}

function ModelCard({ m }: { m: LocalModel }) {
  const loaded = useResources((s) => s.loaded.some((l) => l.modelId === m.id));
  const { run, busy } = useAction();
  const [ctx, setCtx] = useState(m.config.contextLength ?? 4096);
  const g = m.info as unknown as GgufInfo & { quant?: string };
  const tone = m.compatibility.status === 'compatible' ? 'ok' : m.compatibility.status === 'unsupported' ? 'danger' : 'warn';
  const set = m.format === 'gguf-gen' ? (m.info as unknown as SetInfo) : null;
  const canLoad = !set && (m.category === 'chat' || m.category === 'image');
  return (
    <div className="card col" style={{ gap: 8 }}>
      <div className="row">
        <strong className="grow ellipsis" title={m.name}>{m.name}</strong>
        <span className={`badge ${set?.missing.length ? 'warn' : tone}`}>{set?.missing.length ? 'incomplete' : m.compatibility.status}</span>
        {loaded && <span className="badge accent">loaded</span>}
      </div>
      <div className="small muted row wrap" style={{ gap: 10 }}>
        <span><HardDrive size={12} /> {bytes(m.sizeBytes)}</span>
        {m.compatibility.estimatedRamBytes && <span>≈{bytes(m.compatibility.estimatedRamBytes)} RAM</span>}
        {set && <span>{set.familyLabel}{set.quant ? ` · ${set.quant}` : ''}</span>}
        {m.category === 'chat' && <span>{g.architecture} · {g.quant ?? quantLabel(g)}{g.parameterCount ? ` · ${(g.parameterCount / 1e9).toFixed(1)}B` : ''} · trained ctx {num(g.contextLength)}</span>}
      </div>
      {m.compatibility.reasons.map((r, i) => <div key={i} className="tiny faint">• {r}</div>)}
      {m.category === 'chat' && (
        <Field label={`Context length: ${num(ctx)} tokens`} hint="Larger context uses more memory (KV cache). Changes apply on next load.">
          <input type="range" min={1024} max={Math.min(g.contextLength ?? 32768, 32768)} step={1024} value={ctx} onChange={(e) => setCtx(Number(e.target.value))}
            onPointerUp={() => void run(() => localModels.setConfig(m.id, { contextLength: ctx }))} onKeyUp={() => void run(() => localModels.setConfig(m.id, { contextLength: ctx }))} />
        </Field>
      )}
      {set && <SetParts m={m} set={set} />}
      {m.benchmark && !set && <div className="small">Measured: prompt {m.benchmark.promptTps?.toFixed(1)} tok/s · generation {m.benchmark.genTps?.toFixed(1)} tok/s</div>}
      {m.license && <div className="tiny faint">License: {m.license}</div>}
      <div className="row wrap">
        {canLoad && (loaded ? (
          <button className="btn sm" disabled={busy} onClick={() => void run(() => localModels.unload(m.category), 'Unloaded')}><Power size={13} /> Unload</button>
        ) : (
          <button className="btn sm primary" disabled={busy || m.compatibility.status === 'unsupported' || !isNative()} onClick={() => void run(() => localModels.load(m.id), 'Model loaded')}>{busy ? <Spinner size={13} /> : <Power size={13} />} Load</button>
        ))}
        {m.category === 'chat' && <button className="btn sm" disabled={busy || m.compatibility.status === 'unsupported' || !isNative()} onClick={() => void run(() => localModels.benchmark(m.id), 'Benchmark complete')}><Gauge size={13} /> Benchmark</button>}
        <span className="grow" />
        <button className="btn sm danger" onClick={async () => (await confirmDialog(`Delete ${m.name}?`, `Frees ${bytes(m.sizeBytes)}. ${set && set.parts.length ? 'Parts that other models use are kept. ' : ''}Chats and assets are kept.`, { danger: true, confirmLabel: 'Delete' })) && run(() => localModels.delete(m.id), 'Model deleted')}><Trash2 size={13} /></button>
      </div>
    </div>
  );
}

/** The files a model needs, with a way to fill or change each one. */
function SetParts({ m, set }: { m: LocalModel; set: SetInfo }) {
  const { run, busy } = useAction();
  const toast = useApp((s) => s.toast);
  const choose = (role: SetInfo['parts'][number]['role'], hint: string) =>
    run(async () => {
      const files = await modelSets.candidates(m.id, role);
      const pick = files.length
        ? await selectDialog(`Choose ${ROLE_LABEL[role]}`, [...files.map((f) => ({ value: f.id, label: `${f.name} (${bytes(f.sizeBytes)})` })), { value: 'import', label: 'Import another file…' }])
        : 'import';
      if (!pick) return;
      if (pick !== 'import') return modelSets.attach(m.id, role, pick, physicalMemory());
      const text = await localModels.importFromFiles(m.category);
      if (!text) return;
      const added = (await modelSets.candidates(m.id, role)).find((f) => !files.some((x) => x.id === f.id));
      if (added) await modelSets.attach(m.id, role, added.id, physicalMemory());
      toast(added ? 'success' : 'error', added ? text : `${text} It is not the part this model needs (${hint}).`);
    });
  return (
    <>
      {set.parts.map((p) => (
        <div key={p.role} className="row small">
          <span className="grow ellipsis"><span className="muted">{p.label}:</span> {p.fileName ?? <span style={{ color: p.optional ? undefined : 'var(--warn)' }}>{p.optional ? 'optional' : 'needed'} ({p.hint})</span>}</span>
          <button className="btn sm ghost" disabled={busy || !isNative()} onClick={() => void choose(p.role, p.hint)}>{p.fileId ? 'Change' : 'Add'}</button>
        </div>
      ))}
      <SettingRow title="Use GPU" desc="Turn off only if generation fails. The CPU is slower.">
        <Toggle label="Use GPU" checked={m.config.gpu !== false} onChange={(gpu) => void run(() => localModels.setConfig(m.id, { gpu }))} />
      </SettingRow>
    </>
  );
}

function DownloadRow({ id }: { id: string }) {
  const d = useDownloads((s) => s.items.find((x) => x.id === id))!;
  const { run } = useAction();
  const p = d.totalBytes ? d.receivedBytes / d.totalBytes : 0;
  return (
    <div className="card col" style={{ gap: 6 }}>
      <div className="row">
        <strong className="grow ellipsis">{d.name}</strong>
        <span className={`badge ${d.state === 'completed' ? 'ok' : d.state === 'failed' ? 'danger' : ''}`}>{d.state}</span>
      </div>
      {['downloading', 'paused', 'queued', 'verifying', 'extracting'].includes(d.state) && <Progress value={d.state === 'verifying' || d.state === 'extracting' ? 1 : p} />}
      <div className="row small muted">
        <span className="grow">{bytes(d.receivedBytes)}{d.totalBytes ? ` of ${bytes(d.totalBytes)}` : ''}{d.state === 'downloading' && d.bytesPerSecond ? ` · ${bytes(d.bytesPerSecond)}/s` : ''}{d.sha256 ? ' · checksum will be verified' : ' · no checksum provided'}</span>
        {d.state === 'downloading' && <button className="btn sm" onClick={() => void run(() => downloads.pause(id))}><Pause size={13} /> Pause</button>}
        {d.state === 'paused' && <button className="btn sm" onClick={() => void run(() => downloads.resume(id))}><Play size={13} /> Resume</button>}
        {(d.state === 'failed' || d.state === 'cancelled') && <button className="btn sm" onClick={() => void run(() => downloads.retry(id))}><RotateCcw size={13} /> Retry</button>}
        {['downloading', 'paused', 'queued'].includes(d.state) && <button className="btn sm" onClick={() => void run(() => downloads.cancel(id))}><X size={13} /> Cancel</button>}
        {['completed', 'failed', 'cancelled'].includes(d.state) && <button className="btn sm ghost" onClick={() => void run(() => downloads.remove(id))}>Clear</button>}
      </div>
      {d.error && <div className="small" style={{ color: 'var(--danger)' }}>{d.error}</div>}
    </div>
  );
}

function CustomDownload({ category, onClose }: { category: Category; onClose: () => void }) {
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [sha, setSha] = useState('');
  const { run, busy } = useAction();
  return (
    <Modal title={`Download ${CATEGORY_LABEL[category]} model`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !url} onClick={() => void run(async () => (await downloads.startCustom(category, url, name, sha), onClose()), 'Download started')}>Download</button></>}>
      <Field label="HTTPS URL" hint={category === 'chat' ? 'A direct link to a .gguf file.' : 'A direct link to a .gguf or .safetensors file, or a .zip of a Core ML folder.'}><input className="input" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://huggingface.co/…/resolve/main/model.gguf" /></Field>
      <Field label="Name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <Field label="SHA-256 (recommended)" hint="Without a checksum the file cannot be verified."><input className="input mono" value={sha} onChange={(e) => setSha(e.target.value)} /></Field>
      <div className="tiny faint">Model files are stored as data in app-private storage and never executed.</div>
    </Modal>
  );
}
