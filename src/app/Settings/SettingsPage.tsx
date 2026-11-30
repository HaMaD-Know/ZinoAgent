import { useSearchParams } from 'react-router-dom';
import { useApp } from '@/state/app';
import type { Category, EffortLevel } from '@/types';
import { CATEGORIES, CATEGORY_LABEL, EFFORT_LEVELS } from '@/types';
import { Seg, Toggle, SettingRow, Field, useLive, useAction, confirmDialog } from '@/components/ui';
import { ProvidersSettings } from './Providers';
import { SkillsSettings, PluginsSettings } from './Extensions';
import { MemoryDashboard } from '@/components/MemoryDashboard';
import { EFFORT_LABEL } from '@/components/EffortSelector';
import { providers } from '@/services/provider-manager';
import { DEFAULT_SETTINGS } from '@/services/settings';
import { log } from '@/lib/log';
import { auditLog } from '@/services/permissions';
import { relTime } from '@/lib/format';
import { isNative } from '@/native';

const TABS = [
  ['general', 'General'], ['providers', 'Providers & keys'], ['effort', 'Effort'], ['context', 'Context engine'], ['resources', 'RAM & resources'],
  ['privacy', 'Privacy & Auto'], ['skills', 'Skills'], ['plugins', 'Plugins & MCP'], ['about', 'About'],
] as const;

export function SettingsPage() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'general';
  return (
    <div className="page">
      <div className="page-header"><h1>Settings</h1></div>
      <div className="page-body flush">
        <nav style={{ width: 210, borderRight: '1px solid var(--border)', padding: 10, background: 'var(--bg-elev)', overflow: 'auto', flexShrink: 0 }}>
          {TABS.map(([id, label]) => (
            <button key={id} className={`nav-item ${tab === id ? 'active' : ''}`} onClick={() => setParams({ tab: id })}>{label}</button>
          ))}
        </nav>
        <div className="scroll" style={{ flex: 1, padding: 18 }}>
          {tab === 'general' && <General />}
          {tab === 'providers' && <ProvidersSettings />}
          {tab === 'effort' && <Effort />}
          {tab === 'context' && <ContextSettings />}
          {tab === 'resources' && <ResourcesSettings />}
          {tab === 'privacy' && <Privacy />}
          {tab === 'skills' && <SkillsSettings />}
          {tab === 'plugins' && <PluginsSettings />}
          {tab === 'about' && <About />}
        </div>
      </div>
    </div>
  );
}

function General() {
  const s = useApp((x) => x.settings);
  const up = useApp((x) => x.updateSettings);
  return (
    <div className="section">
      <h2>General</h2>
      <SettingRow title="Appearance">
        <Seg value={s.theme} onChange={(theme) => up((x) => ({ ...x, theme }))} options={[{ value: 'system', label: 'System' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]} />
      </SettingRow>
      <SettingRow title="Suggest chat titles automatically"><Toggle checked={s.agent.autoTitle} onChange={(v) => up((x) => ({ ...x, agent: { ...x.agent, autoTitle: v } }))} /></SettingRow>
      <SettingRow title="Max tool steps per message" desc="Stops runaway tool loops.">
        <input className="input" style={{ width: 80 }} type="number" min={1} max={40} value={s.agent.maxToolRounds} onChange={(e) => up((x) => ({ ...x, agent: { ...x.agent, maxToolRounds: Math.max(1, Math.min(40, Number(e.target.value) || 1)) } }))} />
      </SettingRow>
      <Field label="Default system prompt">
        <textarea className="input" rows={5} value={s.agent.systemPrompt} onChange={(e) => up((x) => ({ ...x, agent: { ...x.agent, systemPrompt: e.target.value } }))} />
      </Field>
      <button className="btn sm" onClick={() => up((x) => ({ ...x, agent: { ...x.agent, systemPrompt: DEFAULT_SETTINGS.agent.systemPrompt } }))}>Reset prompt</button>
    </div>
  );
}

function EffortPick({ value, onChange, allowInherit }: { value: EffortLevel | null | undefined; onChange: (v: EffortLevel | null) => void; allowInherit?: boolean }) {
  return (
    <select className="select" style={{ width: 170 }} value={value ?? ''} onChange={(e) => onChange((e.target.value || null) as EffortLevel | null)}>
      {allowInherit && <option value="">Inherit</option>}
      {EFFORT_LEVELS.map((l) => <option key={l} value={l}>{EFFORT_LABEL[l]}</option>)}
    </select>
  );
}

function Effort() {
  const s = useApp((x) => x.settings);
  const up = useApp((x) => x.updateSettings);
  const overrides = Object.entries(s.effort.perModel);
  return (
    <>
      <div className="section">
        <h2>Effort defaults</h2>
        <p className="small muted">Order of precedence: chat → model override → studio → offline/online default → global. Each provider only receives settings its API really supports; models without reasoning controls only get an output budget.</p>
        <SettingRow title="Global default"><EffortPick value={s.effort.global} onChange={(v) => up((x) => ({ ...x, effort: { ...x.effort, global: v ?? 'medium' } }))} /></SettingRow>
        <SettingRow title="On-device models" desc="Output length, sampling, retrieval depth, summary verification."><EffortPick allowInherit value={s.effort.offline} onChange={(v) => up((x) => ({ ...x, effort: { ...x.effort, offline: v } }))} /></SettingRow>
        <SettingRow title="Online models" desc="reasoning_effort / effort / thinking budget / thinkingLevel where supported."><EffortPick allowInherit value={s.effort.online} onChange={(v) => up((x) => ({ ...x, effort: { ...x.effort, online: v } }))} /></SettingRow>
        {CATEGORIES.map((c: Category) => (
          <SettingRow key={c} title={`${CATEGORY_LABEL[c]} studio`}>
            <EffortPick allowInherit value={s.effort.perStudio[c]} onChange={(v) => up((x) => ({ ...x, effort: { ...x.effort, perStudio: { ...x.effort.perStudio, [c]: v ?? undefined } } }))} />
          </SettingRow>
        ))}
      </div>
      <div className="section">
        <h2>Model overrides</h2>
        {!overrides.length && <div className="small faint">None. Set one below for a specific model.</div>}
        {overrides.map(([k, v]) => (
          <SettingRow key={k} title={<span className="mono small">{k}</span>}>
            <EffortPick value={v} onChange={(nv) => up((x) => { const pm = { ...x.effort.perModel }; if (nv) pm[k] = nv; else delete pm[k]; return { ...x, effort: { ...x.effort, perModel: pm } }; })} allowInherit />
          </SettingRow>
        ))}
        <OverrideAdder />
      </div>
    </>
  );
}

function OverrideAdder() {
  const up = useApp((x) => x.updateSettings);
  const { data } = useLive(async () => {
    const ps = await providers.list();
    const ms = await providers.models();
    return ms.map((m) => ({ key: `online:${m.providerId}:${m.id}`, label: `${ps.find((p) => p.id === m.providerId)?.name ?? ''} · ${m.displayName}` }));
  }, [], ['providers:changed']);
  return (
    <div className="row" style={{ marginTop: 8 }}>
      <select className="select" id="ov-model" style={{ flex: 1 }}>{data?.map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}</select>
      <button className="btn sm" disabled={!data?.length} onClick={() => {
        const k = (document.getElementById('ov-model') as HTMLSelectElement).value;
        up((x) => ({ ...x, effort: { ...x.effort, perModel: { ...x.effort.perModel, [k]: 'high' } } }));
      }}>Add override</button>
    </div>
  );
}

function ContextSettings() {
  const s = useApp((x) => x.settings);
  const up = useApp((x) => x.updateSettings);
  const c = s.context;
  const set = (p: Partial<typeof c>) => up((x) => ({ ...x, context: { ...x.context, ...p } }));
  return (
    <div className="section">
      <h2>SmartContextEngine</h2>
      <p className="small muted">Makes small local context windows more useful by summarising older batches, verifying summaries and recalling original messages when needed. It never deletes original messages and never claims to increase a model’s native context limit.</p>
      <SettingRow title="Batch size" desc="Adaptive groups ~5 messages, adjusted by tokens, importance and context size."><Seg value={c.batchMode} onChange={(v) => set({ batchMode: v })} options={[{ value: 'adaptive', label: 'Adaptive' }, { value: 'fixed', label: 'Fixed' }]} /></SettingRow>
      <SettingRow title={`Reference batch size: ${c.targetBatchSize}`}><input type="range" min={2} max={12} value={c.targetBatchSize} onChange={(e) => set({ targetBatchSize: Number(e.target.value) })} style={{ width: 200 }} /></SettingRow>
      <SettingRow title="History retrieval" desc="Smart restores original batches for complex questions."><Seg value={c.retrieval} onChange={(v) => set({ retrieval: v })} options={[{ value: 'smart', label: 'Smart' }, { value: 'recent-only', label: 'Summaries only' }]} /></SettingRow>
      <SettingRow title="Preserve original messages" desc="Always on: originals stay in the local database, linked to their batch and summary."><Toggle checked disabled onChange={() => undefined} /></SettingRow>
      <SettingRow title="Summary verification" desc="Checks names, numbers, files, instructions and open tasks; retries or preserves originals verbatim."><Toggle checked={c.verifySummaries} onChange={(v) => set({ verifySummaries: v })} /></SettingRow>
      <SettingRow title={`Compact at ${Math.round(c.compactionThreshold * 100)}% of usable context`}><input type="range" min={0.7} max={0.95} step={0.01} value={c.compactionThreshold} onChange={(e) => set({ compactionThreshold: Number(e.target.value) })} style={{ width: 200 }} /></SettingRow>
      <SettingRow title={`Recent messages kept verbatim: ${c.keepRecent}`}><input type="range" min={2} max={20} value={c.keepRecent} onChange={(e) => set({ keepRecent: Number(e.target.value) })} style={{ width: 200 }} /></SettingRow>
      <SettingRow title={`Reserved for the reply: ${c.reserveForOutput} tokens`}><input type="range" min={256} max={8192} step={256} value={c.reserveForOutput} onChange={(e) => set({ reserveForOutput: Number(e.target.value) })} style={{ width: 200 }} /></SettingRow>
      <SettingRow title={`Default on-device context: ${s.llama.defaultContext} tokens`} desc="Per-model context is set in Models."><input type="range" min={1024} max={32768} step={1024} value={s.llama.defaultContext} onChange={(e) => up((x) => ({ ...x, llama: { ...x.llama, defaultContext: Number(e.target.value) } }))} style={{ width: 200 }} /></SettingRow>
    </div>
  );
}

function ResourcesSettings() {
  const s = useApp((x) => x.settings);
  const up = useApp((x) => x.updateSettings);
  const r = s.resources;
  const set = (p: Partial<typeof r>) => up((x) => ({ ...x, resources: { ...x.resources, ...p } }));
  return (
    <>
      <div className="section">
        <h2>Resource policy</h2>
        <SettingRow title="One heavy model at a time" desc="Unloads other on-device models before loading a new one (asks first)."><Toggle checked={r.oneHeavyModel} onChange={(v) => set({ oneHeavyModel: v })} /></SettingRow>
        <SettingRow title={`Unload idle models after ${r.autoUnloadIdleMinutes || 'never'} ${r.autoUnloadIdleMinutes ? 'min' : ''}`}><input type="range" min={0} max={60} step={5} value={r.autoUnloadIdleMinutes} onChange={(e) => set({ autoUnloadIdleMinutes: Number(e.target.value) })} style={{ width: 200 }} /></SettingRow>
        <SettingRow title="Pause queued on-device generation when hot"><Seg value={r.pauseQueueOnThermal} onChange={(v) => set({ pauseQueueOnThermal: v })} options={[{ value: 'serious', label: 'Serious' }, { value: 'critical', label: 'Critical' }, { value: 'never', label: 'Never' }]} /></SettingRow>
        <SettingRow title="Metal GPU acceleration (llama.cpp)"><Toggle checked={s.llama.gpu} onChange={(v) => up((x) => ({ ...x, llama: { ...x.llama, gpu: v } }))} /></SettingRow>
        <p className="small muted" style={{ marginTop: 8 }}>ZinoAgent never lowers image, video or 3D quality on its own. If a configuration cannot run on this device it explains why and only offers a cloud alternative when you ask.</p>
      </div>
      <div className="section"><h2>Live monitor</h2><MemoryDashboard /></div>
    </>
  );
}

function Privacy() {
  const s = useApp((x) => x.settings);
  const up = useApp((x) => x.updateSettings);
  const { data: provs } = useLive(() => providers.list(), [], ['providers:changed']);
  const { data: audit } = useLive(() => auditLog(undefined, 50), []);
  const p = s.privacy;
  const setP = (v: Partial<typeof p>) => up((x) => ({ ...x, privacy: { ...x.privacy, ...v } }));
  return (
    <>
      <div className="section">
        <h2>Privacy</h2>
        <SettingRow title="Ask before sending file contents to online models"><Toggle checked={p.confirmFileContentOnline} onChange={(v) => setP({ confirmFileContentOnline: v })} /></SettingRow>
        <SettingRow title="Ask before sending web page text/screenshots to online models"><Toggle checked={p.confirmBrowserContentOnline} onChange={(v) => setP({ confirmBrowserContentOnline: v })} /></SettingRow>
        <SettingRow title="Ask before uploading attachments"><Toggle checked={p.confirmAttachmentsOnline} onChange={(v) => setP({ confirmAttachmentsOnline: v })} /></SettingRow>
        <p className="small muted">Cloud models never get direct file-system access; the on-device executor performs every file operation. No telemetry is collected.</p>
      </div>
      <div className="section">
        <h2>Auto mode</h2>
        <SettingRow title="Auto may use online models" desc="Off: Auto only uses on-device models and asks before any online model."><Toggle checked={s.auto.allowOnline} onChange={(v) => up((x) => ({ ...x, auto: { ...x.auto, allowOnline: v } }))} /></SettingRow>
        {s.auto.allowOnline && provs?.filter((x) => x.category === 'chat').map((pv) => (
          <SettingRow key={pv.id} title={pv.name} desc={pv.paid ? 'Paid' : 'Free / local'}>
            <Toggle checked={s.auto.approvedProviderIds.includes(pv.id)} onChange={(v) => up((x) => ({ ...x, auto: { ...x.auto, approvedProviderIds: v ? [...x.auto.approvedProviderIds, pv.id] : x.auto.approvedProviderIds.filter((i) => i !== pv.id) } }))} />
          </SettingRow>
        ))}
      </div>
      <div className="section">
        <h2>Tool audit log</h2>
        {audit?.map((a) => <div key={a.id} className="small row" style={{ padding: '3px 0' }}><span className={`badge ${a.decision === 'allowed' ? (a.ok ? 'ok' : 'danger') : 'warn'}`}>{a.decision}</span><span className="grow ellipsis">{a.summary}</span><span className="faint tiny">{relTime(a.created_at)}</span></div>)}
        {!audit?.length && <div className="small faint">No tool calls yet.</div>}
      </div>
    </>
  );
}

function About() {
  const { run } = useAction();
  const entries = log.entries().slice(-80).reverse();
  return (
    <>
      <div className="section">
        <h2>ZinoAgent 3.0</h2>
        <p className="small muted">AI workspace for iPad — Capacitor + React + TypeScript with native Swift plugins (llama.cpp/Metal, Core ML, Keychain, security-scoped folders, WKWebView). {isNative() ? 'Running natively.' : 'Running in the web preview: native features are unavailable here.'}</p>
        <p className="small muted">Open-source components: React, Three.js, Capacitor, sql.js, isomorphic-git, Model Context Protocol SDK, llama.cpp, Apple ml-stable-diffusion. Model licences are listed with each model.</p>
        <button className="btn sm danger" onClick={async () => (await confirmDialog('Reset settings?', 'Restores default settings. Chats, models, assets and keys are kept.', { danger: true })) && run(async () => useApp.getState().updateSettings(() => DEFAULT_SETTINGS), 'Settings reset')}>Reset settings</button>
      </div>
      <div className="section">
        <h2>Diagnostics log</h2>
        <div className="mono selectable" style={{ maxHeight: 360, overflow: 'auto', whiteSpace: 'pre-wrap' }}>
          {entries.map((e, i) => <div key={i} style={{ color: e.level === 'error' ? 'var(--danger)' : e.level === 'warn' ? 'var(--warn)' : undefined }}>{new Date(e.t).toLocaleTimeString()} [{e.area}] {e.msg}</div>)}
          {!entries.length && 'No log entries.'}
        </div>
      </div>
    </>
  );
}
