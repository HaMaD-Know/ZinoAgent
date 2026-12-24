import { useEffect, useState } from 'react';
import { Wand2, Box } from 'lucide-react';
import { useApp } from '@/state/app';
import { ModelSelector, useModelOption } from '@/components/ModelSelector';
import { Field, Seg, Toggle, useAction, useLive, ErrorBox, SettingRow } from '@/components/ui';
import { generation, type ThreeDParams } from '@/services/generation';
import { assets } from '@/services/asset-manager';
import { scenes, useScenes } from '@/services/scene';
import { requestApproval } from '@/services/permissions';
import { threeDOptionsFor, STUDIO_CHAT_ID } from '../Studio/options';
import { ActiveTasks, History, InputImage, LocalNotice, ResultActions, useStudioTasks } from '../Studio/shared';
import { ThreeDEditor } from '@/components/ThreeDViewer';
import type { Asset } from '@/types';
import { Files, isNative } from '@/native';

const SID = STUDIO_CHAT_ID.threeD;

export function ThreeDStudio() {
  const ref = useApp((s) => s.settings.studioModels.threeD);
  const setModel = useApp((s) => s.setStudioModel);
  const settings = useApp((s) => s.settings);
  const option = useModelOption('threeD', ref);
  const { data: opts, error } = useLive(() => threeDOptionsFor(option), [option?.ref.modelId, option?.ref.providerId]);
  const [mode, setMode] = useState<ThreeDParams['mode']>('text');
  const [prompt, setPrompt] = useState('');
  const [input, setInput] = useState<string | null>(null);
  const [quality, setQuality] = useState<ThreeDParams['geometryQuality']>('medium');
  const [poly, setPoly] = useState<string>('');
  const [pbr, setPbr] = useState(true);
  const [texture, setTexture] = useState(true);
  const [cutOut, setCutOut] = useState(true);
  const [steps, setSteps] = useState(0);
  const [texSize, setTexSize] = useState<ThreeDParams['textureResolution']>(2048);
  const doc = useScenes((s) => s.docs[SID]);
  const tasks = useStudioTasks('threeD');
  const { run, busy } = useAction();
  const [current, setCurrent] = useState<Asset | null>(null);

  useEffect(() => {
    if (opts?.modes.length && !opts.modes.includes(mode)) setMode(opts.modes[0]);
    setSteps(opts?.steps?.default ?? 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opts]);
  useEffect(() => {
    const done = tasks.find((t) => t.status === 'succeeded');
    if (done?.resultAssetIds[0] && Date.now() - done.updatedAt < 5000)
      void assets.get(done.resultAssetIds[0]).then((a) => a && (setCurrent(a), scenes.open(SID, a)));
  }, [tasks]);
  useEffect(() => {
    if (doc) void assets.get(doc.assetId).then((a) => a && setCurrent(a));
  }, [doc?.assetId]);

  const needsSource = mode === 'refine' || mode === 'retexture';
  const generate = () =>
    run(async () => {
      if (!option) throw new Error('Choose a model first.');
      if (option.source === 'online' && input && mode === 'image' && settings.privacy.confirmAttachmentsOnline) {
        const r = await requestApproval({ chatId: SID, kind: 'online-consent', title: `Upload the image to ${option.providerName}?`, detail: 'Needed for image-to-3D.', rememberable: false });
        if (r.decision === 'deny') return;
      }
      await generation.start('threeD', option.ref, {
        prompt, mode, inputAssetId: mode === 'image' ? input ?? undefined : undefined, sourceAssetId: needsSource ? current?.id : undefined,
        geometryQuality: quality, targetPolycount: poly ? Number(poly) : undefined, textureResolution: opts?.steps ? texSize : 2048, pbr, texture, removeBackground: opts?.removeBackground ? cutOut : undefined, steps: steps || undefined,
      });
    });

  return (
    <div className="studio">
      <div className="studio-panel">
        <Field label="Model"><ModelSelector category="threeD" value={ref} onChange={(r) => setModel('threeD', r)} /></Field>
        <ErrorBox error={error} />
        <LocalNotice option={option} />
        {opts && (
          <Field label="Mode">
            <Seg value={mode} onChange={setMode} options={opts.modes.map((m) => ({ value: m, label: m === 'text' ? 'Text' : m === 'image' ? 'Image' : m === 'refine' ? 'Refine' : 'Retexture', disabled: (m === 'refine' || m === 'retexture') && !current?.metadata.remoteJobId }))} />
          </Field>
        )}
        {needsSource && <div className="small muted" style={{ marginBottom: 10 }}>Applies to the open model: {current?.name ?? '—'}</div>}
        {mode === 'image' && <Field label="Input image"><InputImage value={input} onChange={setInput} /></Field>}
        <Field label={mode === 'retexture' ? 'Texture style' : mode === 'image' ? 'Name or description (optional)' : 'Prompt'}><textarea className="input" rows={4} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="e.g. a 1:64 scale die-cast muscle car, glossy red paint" /></Field>
        <Field label="Geometry detail" hint="Higher detail = more polygons. ZinoAgent never lowers this on its own.">
          <Seg value={quality} onChange={setQuality} options={(['low', 'medium', 'high', 'ultra'] as const).map((q) => ({ value: q, label: q }))} />
        </Field>
        {opts?.polycount && <Field label="Target polygons (optional)" hint={`${opts.polycount.min.toLocaleString()}–${opts.polycount.max.toLocaleString()}`}><input className="input" inputMode="numeric" value={poly} onChange={(e) => setPoly(e.target.value.replace(/\D/g, ''))} /></Field>}
        {opts?.steps && (
          <>
            <Field label={`Steps: ${steps}`} hint="12 is the normal setting. Fewer is faster, but can leave parts missing."><input type="range" min={opts.steps.min} max={opts.steps.max} value={steps} onChange={(e) => setSteps(Number(e.target.value))} /></Field>
            <Field label="Texture size"><Seg value={String(texSize)} onChange={(v) => setTexSize(Number(v) as ThreeDParams['textureResolution'])} options={opts.textureResolutions.map((n) => ({ value: String(n), label: `${n} px` }))} /></Field>
          </>
        )}
        {opts?.pbr && <SettingRow title="PBR materials" desc="Metallic/roughness/normal maps"><Toggle checked={pbr} onChange={setPbr} /></SettingRow>}
        {mode === 'image' && option?.source === 'online' && <SettingRow title="Generate texture"><Toggle checked={texture} onChange={setTexture} /></SettingRow>}
        {opts?.removeBackground && <SettingRow title="Remove background" desc="Keeps only the main object. Pictures that are already cut out are left as they are."><Toggle checked={cutOut} onChange={setCutOut} /></SettingRow>}
        {opts?.note && <div className="small muted" style={{ marginTop: 8 }}>{opts.note}</div>}
        <button className="btn primary" style={{ width: '100%', height: 42, marginTop: 10 }} disabled={busy || !option || (!prompt.trim() && mode !== 'image') || (mode === 'image' && !input)} onClick={() => void generate()}>
          <Wand2 size={16} /> Generate 3D model
        </button>
        <div className="divider" />
        <div className="row wrap">
          <button className="btn sm" onClick={() => void run(async () => {
            const list = await assets.list({ kind: 'model3d' });
            const { selectDialog } = await import('@/components/ui');
            const id = await selectDialog('Open model', list.map((a) => ({ value: a.id, label: `${a.name} (v${a.version})` })));
            const a = list.find((x) => x.id === id);
            if (a) await scenes.open(SID, a);
          })}><Box size={13} /> Open from Assets</button>
          {isNative() && (
            <button className="btn sm" onClick={() => void run(async () => {
              const r = await Files.importFiles({ types: ['org.khronos.gltf.binary', 'org.khronos.gltf', 'public.geometry-definition-format', 'public.standard-tesselated-geometry-format', 'public.item'], destDir: 'tmp/imports' });
              if (r.files[0]) {
                const a = await assets.fromAppFile(r.files[0].path, { name: r.files[0].name }, true);
                await scenes.open(SID, a);
              }
            }, 'Imported (original file untouched)')}>Import file…</button>
          )}
        </div>
      </div>
      <div className="studio-main">
        <ActiveTasks tasks={tasks} />
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          <ThreeDEditor chatId={SID} onSaved={(a) => setCurrent(a)} />
        </div>
        {current && <div style={{ padding: '8px 12px', borderTop: '1px solid var(--border)' }}><ResultActions asset={current} onDeleted={() => (scenes.close(SID), setCurrent(null))} /></div>}
        <History kind="model3d" selected={current?.id ?? null} onSelect={(a) => void run(() => scenes.open(SID, a))} />
      </div>
    </div>
  );
}
