import { useEffect, useState } from 'react';
import { Wand2, RotateCcw, Image as ImageIcon } from 'lucide-react';
import { useApp } from '@/state/app';
import { ModelSelector, useModelOption } from '@/components/ModelSelector';
import { Field, Seg, useAction, useLive, Empty, ErrorBox } from '@/components/ui';
import { generation, type ImageParams } from '@/services/generation';
import { assets } from '@/services/asset-manager';
import { requestApproval } from '@/services/permissions';
import { imageOptionsFor, STUDIO_CHAT_ID } from '../Studio/options';
import { ActiveTasks, History, InputImage, LocalNotice, ResultActions, useStudioTasks } from '../Studio/shared';
import { ImageView, AssetMeta } from '@/components/AssetView';
import type { Asset } from '@/types';

const RATIOS: Record<string, [number, number]> = { '1:1': [1, 1], '4:3': [4, 3], '3:4': [3, 4], '16:9': [16, 9], '9:16': [9, 16], '3:2': [3, 2], '2:3': [2, 3] };

export function ImageStudio() {
  const ref = useApp((s) => s.settings.studioModels.image);
  const setModel = useApp((s) => s.setStudioModel);
  const settings = useApp((s) => s.settings);
  const option = useModelOption('image', ref);
  const { data: opts, error: optErr } = useLive(() => imageOptionsFor(option), [option?.ref.modelId, option?.ref.providerId]);
  const [mode, setMode] = useState<ImageParams['mode']>('text');
  const [prompt, setPrompt] = useState('');
  const [neg, setNeg] = useState('');
  const [input, setInput] = useState<string | null>(null);
  const [size, setSize] = useState(0);
  const [ratio, setRatio] = useState('1:1');
  const [quality, setQuality] = useState<ImageParams['quality']>('auto');
  const [seed, setSeed] = useState<string>('');
  const [count, setCount] = useState(1);
  const [steps, setSteps] = useState(25);
  const [guidance, setGuidance] = useState(7.5);
  const [strength, setStrength] = useState(0.6);
  const [sel, setSel] = useState<Asset | null>(null);
  const tasks = useStudioTasks('image');
  const { run, busy } = useAction();

  useEffect(() => {
    if (opts && !opts.modes.includes(mode)) setMode(opts.modes[0] ?? 'text');
    if (opts?.qualities && !opts.qualities.includes(quality)) setQuality(opts.qualities[opts.qualities.length - 1] as ImageParams['quality']);
    if (opts?.aspectRatios && !opts.aspectRatios.includes(ratio)) setRatio(opts.aspectRatios[0]);
    setSize(0);
    if (opts?.steps) setSteps(opts.steps.default);
    if (opts?.guidance) setGuidance(opts.guidance.default);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opts]);
  useEffect(() => {
    const done = tasks.find((t) => t.status === 'succeeded');
    if (done?.resultAssetIds[0] && Date.now() - done.updatedAt < 5000) void assets.get(done.resultAssetIds[0]).then((a) => a && setSel(a));
  }, [tasks]);

  const generate = () =>
    run(async () => {
      if (!option) throw new Error('Choose a model first.');
      if (option.source === 'online' && input && settings.privacy.confirmAttachmentsOnline) {
        const r = await requestApproval({ chatId: STUDIO_CHAT_ID.image, kind: 'online-consent', title: `Upload the input image to ${option.providerName}?`, detail: 'The image leaves this device only with your permission.', rememberable: false });
        if (r.decision === 'deny') return;
      }
      let w = 1024;
      let h = 1024;
      if (opts?.sizes?.length) ({ w, h } = opts.sizes[size] ?? opts.sizes[0]);
      else {
        const [a, b] = RATIOS[ratio] ?? [1, 1];
        w = Math.round((a >= b ? 1024 : (1024 * a) / b) / 64) * 64;
        h = Math.round((b >= a ? 1024 : (1024 * b) / a) / 64) * 64;
      }
      await generation.start('image', option.ref, {
        prompt, negativePrompt: opts?.negativePrompt ? neg || undefined : undefined, mode, inputAssetId: mode !== 'text' ? input ?? undefined : undefined,
        width: w, height: h, aspectRatio: ratio, quality, seed: opts?.seed && seed ? Number(seed) : undefined, count, steps, guidance, strength,
      });
    });

  return (
    <div className="studio">
      <div className="studio-panel">
        <Field label="Model"><ModelSelector category="image" value={ref} onChange={(r) => setModel('image', r)} /></Field>
        <ErrorBox error={optErr} />
        <LocalNotice option={option} />
        {opts && opts.modes.length > 1 && (
          <Field label="Mode">
            <Seg value={mode} onChange={setMode} options={opts.modes.map((m) => ({ value: m, label: m === 'text' ? 'Text → Image' : m === 'image' ? 'Image → Image' : 'Edit' }))} />
          </Field>
        )}
        {mode !== 'text' && <Field label="Input image"><InputImage value={input} onChange={setInput} /></Field>}
        <Field label="Prompt"><textarea className="input" rows={5} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="Describe the image…" /></Field>
        {opts?.negativePrompt && <Field label="Negative prompt"><input className="input" value={neg} onChange={(e) => setNeg(e.target.value)} placeholder="What to avoid" /></Field>}
        {opts?.sizes && opts.sizes.length > 1 && (
          <Field label="Resolution"><Seg value={size} onChange={setSize} options={opts.sizes.map((s, i) => ({ value: i, label: `${s.w}×${s.h}` }))} /></Field>
        )}
        {opts?.sizes?.length === 1 && <div className="small muted" style={{ marginBottom: 12 }}>Resolution: {opts.sizes[0].w}×{opts.sizes[0].h} (this model’s native size)</div>}
        {opts?.aspectRatios && <Field label="Aspect ratio"><Seg value={ratio} onChange={setRatio} options={opts.aspectRatios.map((r) => ({ value: r, label: r }))} /></Field>}
        {opts?.qualities && opts.qualities.length > 1 && <Field label="Quality"><Seg value={quality} onChange={(v) => setQuality(v as ImageParams['quality'])} options={opts.qualities.map((q) => ({ value: q as ImageParams['quality'], label: q }))} /></Field>}
        {opts?.steps && (
          <>
            <Field label={`Steps: ${steps}`} hint="More steps = more detail, slower."><input type="range" min={opts.steps.min} max={opts.steps.max} value={steps} onChange={(e) => setSteps(Number(e.target.value))} /></Field>
            {opts.guidance && <Field label={`Guidance: ${guidance}`} hint="How closely to follow the prompt."><input type="range" min={opts.guidance.min} max={opts.guidance.max} step={0.5} value={guidance} onChange={(e) => setGuidance(Number(e.target.value))} /></Field>}
            {mode === 'image' && <Field label={`Strength: ${strength}`}><input type="range" min={0.1} max={1} step={0.05} value={strength} onChange={(e) => setStrength(Number(e.target.value))} /></Field>}
          </>
        )}
        {opts?.seed && <Field label="Seed" hint="Leave empty for random."><input className="input" inputMode="numeric" value={seed} onChange={(e) => setSeed(e.target.value.replace(/\D/g, ''))} /></Field>}
        {opts && opts.maxCount > 1 && <Field label={`Images: ${count}`}><input type="range" min={1} max={opts.maxCount} value={count} onChange={(e) => setCount(Number(e.target.value))} /></Field>}
        <button className="btn primary" style={{ width: '100%', height: 42 }} disabled={busy || !option || (!prompt.trim() && mode === 'text') || (mode !== 'text' && !input)} onClick={() => void generate()}>
          <Wand2 size={16} /> Generate
        </button>
        {option?.source === 'online' && option.paid && <div className="tiny faint" style={{ marginTop: 6 }}>Uses {option.providerName}; your account may be charged.</div>}
      </div>
      <div className="studio-main">
        <ActiveTasks tasks={tasks} />
        <div className="studio-canvas zoomable">
          {sel ? (
            <div className="col" style={{ alignItems: 'center', maxWidth: '100%', maxHeight: '100%' }}>
              <div style={{ maxHeight: 'calc(100% - 120px)', display: 'flex', justifyContent: 'center' }}><ImageView asset={sel} /></div>
              <ResultActions asset={sel} onDeleted={() => setSel(null)} />
              {typeof sel.metadata.prompt === 'string' && (
                <button className="btn sm ghost" onClick={() => (setPrompt(sel.metadata.prompt as string), sel.metadata.seed != null && setSeed(String(sel.metadata.seed)))}>
                  <RotateCcw size={13} /> Reuse prompt
                </button>
              )}
              <details className="small" style={{ maxWidth: 600 }}><summary>Generation details</summary><AssetMeta asset={sel} /></details>
            </div>
          ) : (
            <Empty icon={<ImageIcon size={30} />} title="Image Studio">Generate with an on-device model (Core ML or GGUF) or an online provider. Results are saved to Assets.</Empty>
          )}
        </div>
        <History kind="image" selected={sel?.id ?? null} onSelect={setSel} />
      </div>
    </div>
  );
}
