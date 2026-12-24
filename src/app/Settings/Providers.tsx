import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Plus, KeyRound, Trash2, RefreshCw, PlugZap, Pencil, Star } from 'lucide-react';
import type { Category } from '@/types';
import { CATEGORY_LABEL, CATEGORIES } from '@/types';
import { providers, type ProviderKey } from '@/services/provider-manager';
import { adaptersFor, adapter, PRESETS } from '@/providers/registry';
import type { ProviderConfig, ProviderKind } from '@/providers/types';
import { useLive, useAction, Seg, Field, Modal, Toggle, SettingRow, confirmDialog, promptDialog, StatusDot, Empty, Spinner } from '@/components/ui';
import { relTime, num } from '@/lib/format';
import { isNative } from '@/native';

export function ProvidersSettings() {
  const [params, setParams] = useSearchParams();
  const cat = (params.get('cat') as Category) ?? 'chat';
  const [adding, setAdding] = useState(false);
  const { data } = useLive(() => providers.list(cat), [cat], ['providers:changed']);
  return (
    <div>
      <div className="row" style={{ marginBottom: 12 }}>
        <Seg value={cat} onChange={(c) => setParams({ tab: 'providers', cat: c })} options={CATEGORIES.map((c) => ({ value: c, label: `${CATEGORY_LABEL[c]} API` }))} />
        <span className="grow" />
        <button className="btn primary" onClick={() => setAdding(true)}><Plus size={15} /> Add provider</button>
      </div>
      <div className="info-box small" style={{ marginBottom: 12 }}>
        API keys are stored in the iOS Keychain{isNative() ? '' : ' (web preview: kept in memory only for this session)'} — never in the database, logs or chat history. Requests go directly from your iPad to the provider.
      </div>
      {data && !data.length && <Empty title={`No ${CATEGORY_LABEL[cat]} providers`}>Add a provider and an API key to use online {CATEGORY_LABEL[cat].toLowerCase()} models.</Empty>}
      <div className="col">{data?.map((p) => <ProviderCard key={p.id} p={p} />)}</div>
      {adding && <AddProvider category={cat} onClose={() => setAdding(false)} />}
    </div>
  );
}

function AddProvider({ category, onClose }: { category: Category; onClose: () => void }) {
  const kinds = adaptersFor(category);
  const presets = PRESETS.filter((x) => x.category === category);
  const [choice, setChoice] = useState<string>(kinds[0]?.kind ?? 'openai');
  const preset = presets.find((x) => x.id === choice);
  const kind = preset?.kind ?? (choice as ProviderKind);
  const [name, setName] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [key, setKey] = useState('');
  const { run, busy } = useAction();
  const a = adapter(kind);
  const save = () =>
    run(async () => {
      const p = await providers.create({
        kind, category, name: name || preset?.label, baseUrl: baseUrl || null, config: preset ? { customModels: [preset.model] } : undefined,
      });
      if (preset) await providers.update(p.id, { defaultModel: preset.model });
      if (key.trim()) await providers.addKey(p.id, key, 'Key 1');
      const t = await providers.test(p.id);
      if (t.ok) await providers.refreshModels(p.id).catch(() => undefined);
      onClose();
      return t;
    });
  return (
    <Modal title={`Add ${CATEGORY_LABEL[category]} provider`} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || (a.needsBaseUrl && !baseUrl) || (!a.keyOptional && !key.trim())} onClick={() => void save()}>{busy ? <Spinner size={14} /> : null} Add & test</button></>}>
      <Field label="Provider">
        <select className="select" value={choice} onChange={(e) => setChoice(e.target.value)}>
          {kinds.map((k) => <option key={k.kind} value={k.kind}>{k.label}</option>)}
          {presets.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
        </select>
      </Field>
      <Field label="Display name"><input className="input" value={name} placeholder={preset?.label ?? a.label} onChange={(e) => setName(e.target.value)} /></Field>
      {(a.needsBaseUrl || kind === 'openai' || kind === 'anthropic' || kind === 'xai') && (
        <Field label={a.needsBaseUrl ? 'Base URL' : 'Base URL (optional)'} hint={a.needsBaseUrl ? 'e.g. https://openrouter.ai/api/v1, http://192.168.1.5:11434/v1 (Ollama), http://192.168.1.5:1234/v1 (LM Studio)' : `Default: ${a.defaultBaseUrl}${kind === 'xai' ? ' (https://api.x.ai/v1 also works)' : ''}`}>
          <input className="input" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} autoCapitalize="off" autoCorrect="off" />
        </Field>
      )}
      <Field label={`API key${a.keyOptional ? ' (optional)' : ''}`} hint={a.keyHelp}>
        <input className="input mono" type="password" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" autoCapitalize="off" />
      </Field>
    </Modal>
  );
}

function ProviderCard({ p }: { p: ProviderConfig }) {
  const { run, busy } = useAction();
  const [open, setOpen] = useState(false);
  const { data: keys } = useLive(() => providers.keys(p.id), [p.id], ['providers:changed']);
  const { data: models } = useLive(() => providers.models(p.id), [p.id], ['providers:changed']);
  const a = adapter(p.kind);
  const tone = p.status === 'ok' ? 'ok' : p.status === 'error' ? 'danger' : 'off';
  return (
    <div className="section" style={{ marginBottom: 0 }}>
      <div className="row">
        <StatusDot tone={tone} />
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="row"><strong>{p.name}</strong><span className="badge">{a.label}</span>{p.paid && <span className="badge warn">paid</span>}{!p.enabled && <span className="badge">disabled</span>}</div>
          <div className="small muted ellipsis">{p.statusMessage ?? 'Not tested'}{p.lastTestedAt ? ` · ${relTime(p.lastTestedAt)}` : ''}</div>
        </div>
        <button className="btn sm" disabled={busy} onClick={() => void run(() => providers.test(p.id).then((r) => { if (!r.ok) throw new Error(r.message); return r; }), 'Connection OK')}><PlugZap size={13} /> Test</button>
        <button className="btn sm" disabled={busy} onClick={() => void run(() => providers.refreshModels(p.id), 'Model list refreshed')}><RefreshCw size={13} /> Models</button>
        <button className="btn sm" onClick={() => setOpen((o) => !o)}>{open ? 'Close' : 'Manage'}</button>
      </div>
      {open && (
        <div style={{ marginTop: 12 }}>
          <SettingRow title="Enabled"><Toggle checked={p.enabled} onChange={(v) => void providers.update(p.id, { enabled: v })} /></SettingRow>
          <SettingRow title="Paid service" desc="Auto mode never uses paid providers without your approval."><Toggle checked={p.paid} onChange={(v) => void providers.update(p.id, { paid: v })} /></SettingRow>
          {(a.needsBaseUrl || p.baseUrl || p.kind === 'xai') && (
            <SettingRow title="Base URL" desc={p.baseUrl ?? a.defaultBaseUrl}>
              <button className="btn sm" onClick={async () => { const u = await promptDialog('Base URL', p.baseUrl ?? ''); if (u !== null) await providers.update(p.id, { baseUrl: u || null }); }}><Pencil size={13} /></button>
            </SettingRow>
          )}
          {p.kind === 'openai-compatible' && (
            <SettingRow title="Assume tool calling" desc="Used when the server does not report model capabilities."><Toggle checked={p.config.toolCalling !== false} onChange={(v) => void providers.update(p.id, { config: { ...p.config, toolCalling: v } })} /></SettingRow>
          )}
          {p.kind === 'anthropic' && (
            <SettingRow title="Server-side refusal fallback" desc="If the model declines, let Anthropic retry on its fallback model (different model may answer). Off by default.">
              <Toggle checked={p.config.refusalFallback === true} onChange={(v) => void providers.update(p.id, { config: { ...p.config, refusalFallback: v } })} />
            </SettingRow>
          )}
          <div className="section-title">API keys</div>
          {keys?.map((k) => <KeyRow key={k.id} k={k} active={p.activeKeyId === k.id} />)}
          <button className="btn sm" onClick={async () => {
            const s = await promptDialog('Add API key', '', { placeholder: 'Paste key', message: a.keyHelp });
            if (s) await run(() => providers.addKey(p.id, s, `Key ${(keys?.length ?? 0) + 1}`), 'Key saved to Keychain');
          }}><KeyRound size={13} /> Add key</button>
          <div className="section-title">Models ({models?.length ?? 0})</div>
          {!models?.length && <div className="small faint">Tap “Models” to fetch the list from the provider.</div>}
          <div className="col" style={{ gap: 4, maxHeight: 300, overflow: 'auto' }}>
            {models?.map((m) => (
              <div key={m.id} className="row small">
                <button className="btn icon sm ghost" title="Default model" onClick={() => void providers.update(p.id, { defaultModel: m.id })}><Star size={13} style={{ opacity: p.defaultModel === m.id ? 1 : 0.3 }} /></button>
                <span className="grow ellipsis">{m.displayName}</span>
                {m.contextLength && <span className="faint">{num(m.contextLength)} ctx</span>}
                <span className="faint tiny">{m.capabilities.join(', ')}</span>
                {m.info?.custom === true && (
                  <>
                    <span className="badge">typed</span>
                    <button className="btn icon sm ghost" aria-label={`Remove ${m.id}`} onClick={() => void run(() => providers.removeCustomModel(p.id, m.id))}><Trash2 size={13} /></button>
                  </>
                )}
              </div>
            ))}
          </div>
          <button className="btn sm" style={{ marginTop: 8 }} disabled={busy} onClick={async () => {
            const m = await promptDialog('Add a model ID', '', { placeholder: p.kind === 'xai' ? 'grok-build-0.1' : 'model-id', message: 'Use this when a model you have access to is missing from the list. It is sent exactly as typed.' });
            if (m) await run(() => providers.addCustomModel(p.id, m), 'Model added');
          }}><Plus size={13} /> Add model ID</button>
          <div className="row" style={{ marginTop: 12 }}>
            <a className="small" href={a.docsUrl} target="_blank" rel="noreferrer">Provider docs</a>
            <span className="grow" />
            <button className="btn sm danger" onClick={async () => (await confirmDialog(`Remove ${p.name}?`, 'Its keys are deleted from the Keychain. Chats are kept.', { danger: true, confirmLabel: 'Remove' })) && run(() => providers.remove(p.id))}><Trash2 size={13} /> Remove provider</button>
          </div>
        </div>
      )}
    </div>
  );
}

function KeyRow({ k, active }: { k: ProviderKey; active: boolean }) {
  const { run } = useAction();
  const { data: present } = useLive(() => providers.keyPresent(k.id), [k.id, k.hint]);
  return (
    <div className="row small" style={{ padding: '4px 0' }}>
      <KeyRound size={13} />
      <span className="grow">{k.label} <span className="mono faint">{k.hint}</span> {present === false && <span className="badge danger">missing — re-enter</span>}</span>
      {active ? <span className="badge accent">active</span> : <button className="btn sm ghost" onClick={() => void providers.update(k.providerId, { activeKeyId: k.id })}>Use</button>}
      <button className="btn sm ghost" onClick={async () => { const s = await promptDialog('Replace key', '', { placeholder: 'Paste new key' }); if (s) await run(() => providers.replaceKeySecret(k.id, s), 'Key updated'); }}><Pencil size={13} /></button>
      <button className="btn sm ghost danger" onClick={async () => (await confirmDialog('Delete this key?', 'It is removed from the Keychain.', { danger: true })) && run(() => providers.removeKey(k.id))}><Trash2 size={13} /></button>
    </div>
  );
}
