import { useEffect, useState } from 'react';
import { Wand2, Film } from 'lucide-react';
import { useApp } from '@/state/app';
import { ModelSelector, useModelOption } from '@/components/ModelSelector';
import { Field, Seg, useAction, useLive, Empty, ErrorBox } from '@/components/ui';
import { generation, type VideoParams } from '@/services/generation';
import { assets } from '@/services/asset-manager';
import { requestApproval } from '@/services/permissions';
import { videoOptionsFor, STUDIO_CHAT_ID } from '../Studio/options';
import { ActiveTasks, History, InputImage, LocalNotice, ResultActions, useStudioTasks } from '../Studio/shared';
import { VideoView, AssetMeta } from '@/components/AssetView';
import type { Asset } from '@/types';
import { bytes } from '@/lib/format';
import { useResources } from '@/services/resources';

export function VideoStudio() {
  const ref = useApp((s) => s.settings.studioModels.video);
  const setModel = useApp((s) => s.setStudioModel);
  const settings = useApp((s) => s.settings);
  const option = useModelOption('video', ref);
  const { data: opts, error } = useLive(() => videoOptionsFor(option), [option?.ref.modelId, option?.ref.providerId]);
  const [mode, setMode] = useState<VideoParams['mode']>('text');
  const [prompt, setPrompt] = useState('');
  const [neg, setNeg] = useState('');
  const [input, setInput] = useState<string | null>(null);
  const [duration, setDuration] = useState(0);
  const [res, setRes] = useState('');
  const [ratio, setRatio] = useState('');
  const [fps, setFps] = useState(0);
  const [steps, setSteps] = useState(0);
  const [sel, setSel] = useState<Asset | null>(null);
  const tasks = useStudioTasks('video');
  const free = useResources((s) => s.snapshot?.freeDiskBytes ?? 0);
  const { run, busy } = useAction();

  useEffect(() => {
    if (!opts) return;
    if (opts.modes.length && !opts.modes.includes(mode)) setMode(opts.modes[0]);
    setDuration(opts.durations[0] ?? 0);
    setRes(opts.resolutions[0] ?? '');
    setRatio(opts.aspectRatios[0] ?? '');
    setFps(opts.fps?.[0] ?? 0);
    setSteps(opts.steps?.default ?? 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opts]);
  useEffect(() => {
    const done = tasks.find((t) => t.status === 'succeeded');
    if (done?.resultAssetIds[0] && Date.now() - done.updatedAt < 5000) void assets.get(done.resultAssetIds[0]).then((a) => a && setSel(a));
  }, [tasks]);

  const generate = () =>
    run(async () => {
      if (!option) throw new Error('Choose a model first.');
      if (free > 0 && free < 500 * 1024 * 1024) throw new Error(`Only ${bytes(free)} free. Videos need storage; free space in Models or Assets.`);
      if (option.source === 'online' && mode === 'image' && input && settings.privacy.confirmAttachmentsOnline) {
        const r = await requestApproval({ chatId: STUDIO_CHAT_ID.video, kind: 'online-consent', title: `Upload the image to ${option.providerName}?`, detail: 'Needed for image-to-video.', rememberable: false });
        if (r.decision === 'deny') return;
      }
      await generation.start('video', option.ref, {
        prompt, negativePrompt: opts?.negativePrompt ? neg || undefined : undefined, mode, inputAssetId: mode === 'image' ? input ?? undefined : undefined,
        durationSeconds: duration, resolution: res, aspectRatio: ratio, fps: fps || undefined, steps: steps || undefined,
      });
    });

  return (
    <div className="studio">
      <div className="studio-panel">
        <Field label="Model"><ModelSelector category="video" value={ref} onChange={(r) => setModel('video', r)} /></Field>
        <ErrorBox error={error} />
        <LocalNotice option={option} />
        {opts && opts.modes.length > 1 && <Field label="Mode"><Seg value={mode} onChange={setMode} options={opts.modes.map((m) => ({ value: m, label: m === 'text' ? 'Text → Video' : 'Image → Video' }))} /></Field>}
        {opts?.modes.length === 1 && <div className="small muted" style={{ marginBottom: 10 }}>This model supports {opts.modes[0] === 'image' ? 'image → video' : 'text → video'} only.</div>}
        {mode === 'image' && <Field label="Start image"><InputImage value={input} onChange={setInput} /></Field>}
        <Field label="Prompt"><textarea className="input" rows={4} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="Describe the scene and motion…" /></Field>
        {opts?.negativePrompt && <Field label="Negative prompt"><input className="input" value={neg} onChange={(e) => setNeg(e.target.value)} /></Field>}
        {opts && opts.durations.length > 0 && <Field label="Duration"><Seg value={duration} onChange={setDuration} options={opts.durations.map((d) => ({ value: d, label: `${d}s` }))} /></Field>}
        {opts && opts.resolutions.length > 1 && <Field label="Resolution"><Seg value={res} onChange={setRes} options={opts.resolutions.map((r) => ({ value: r, label: r }))} /></Field>}
        {opts && opts.aspectRatios.length > 1 && <Field label="Aspect ratio"><Seg value={ratio} onChange={setRatio} options={opts.aspectRatios.map((r) => ({ value: r, label: r }))} /></Field>}
        {opts?.fps && <Field label="Frame rate"><Seg value={fps} onChange={setFps} options={opts.fps.map((f) => ({ value: f, label: `${f} fps` }))} /></Field>}
        {opts?.steps && <Field label={`Steps: ${steps}`} hint="More steps = cleaner motion, but slower. Start low to test."><input type="range" min={opts.steps.min} max={opts.steps.max} value={steps} onChange={(e) => setSteps(Number(e.target.value))} /></Field>}
        <button className="btn primary" style={{ width: '100%', height: 42 }} disabled={busy || !option || !prompt.trim() || (mode === 'image' && !input)} onClick={() => void generate()}>
          <Wand2 size={16} /> Generate video
        </button>
        <div className="tiny faint" style={{ marginTop: 6 }}>{option?.source === 'offline' ? 'Runs on this iPad. Keep ZinoAgent open: iPadOS stops GPU work when the app is in the background.' : 'Video jobs run at the provider and keep going if you leave this screen or the app restarts.'}</div>
      </div>
      <div className="studio-main">
        <ActiveTasks tasks={tasks} />
        <div className="studio-canvas">
          {sel ? (
            <div className="col" style={{ alignItems: 'center', width: '100%', maxWidth: 900 }}>
              <div className="asset-card" style={{ width: '100%' }}><VideoView asset={sel} /></div>
              <ResultActions asset={sel} onDeleted={() => setSel(null)} />
              <details className="small"><summary>Generation details</summary><AssetMeta asset={sel} /></details>
            </div>
          ) : (
            <Empty icon={<Film size={30} />} title="Video Studio">Generate short videos online with Veo, Sora, Runway or Grok, or on this iPad with a Wan GGUF model. Results are saved to Assets.</Empty>
          )}
        </div>
        <History kind="video" selected={sel?.id ?? null} onSelect={setSel} />
      </div>
    </div>
  );
}
