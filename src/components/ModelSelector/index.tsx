import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Cpu, Cloud, Sparkles, Search, Settings2, Star } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import type { Category, ModelRef } from '@/types';
import { AUTO_MODEL, isAutoRef, CATEGORY_LABEL } from '@/types';
import { modelOptions, type ModelOption } from '@/services/ai-router/models';
import { resourceManager, useResources } from '@/services/resources';
import { providers } from '@/services/provider-manager';
import { useApp } from '@/state/app';
import { useLive, confirmDialog, StatusDot, Spinner } from '../ui';
import { bytes, num } from '@/lib/format';

const sameRef = (a: ModelRef | null | undefined, b: ModelRef | null | undefined) =>
  !!a && !!b && a.source === b.source && a.providerId === b.providerId && a.modelId === b.modelId;

const CAP_LABEL: Record<string, string> = {
  chat: 'Chat', reasoning: 'Reasoning', vision: 'Vision', toolCalling: 'Tools', image: 'Text→Image', imageEdit: 'Edit', imageToImage: 'Img→Img',
  textTo3D: 'Text→3D', imageTo3D: 'Img→3D', textToVideo: 'Text→Video', imageToVideo: 'Img→Video',
};

export function compatTone(o: ModelOption): 'ok' | 'warn' | 'danger' | 'off' {
  if (o.status === 'error' || o.status === 'unavailable') return 'danger';
  if (o.compatibility?.status === 'limited' || o.compatibility?.status === 'experimental') return 'warn';
  if (o.status === 'load') return 'off';
  return 'ok';
}

export function ModelSelector({
  category,
  value,
  onChange,
  allowAuto = true,
  compact,
}: {
  category: Category;
  value: ModelRef | null;
  onChange: (ref: ModelRef) => void;
  allowAuto?: boolean;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [tab, setTab] = useState<'all' | 'offline' | 'online'>('all');
  const btn = useRef<HTMLButtonElement>(null);
  const navigate = useNavigate();
  const online = useApp((s) => s.online);
  const loaded = useResources((s) => s.loaded);
  const { data: options, loading } = useLive(() => modelOptions(category), [category, loaded.length], ['providers:changed', 'models:changed']);
  const current = useMemo(() => options?.find((o) => sameRef(o.ref, value)), [options, value]);
  const auto = isAutoRef(value) || !value;

  const filtered = (options ?? []).filter(
    (o) =>
      (tab === 'all' || o.source === tab) &&
      (!q || `${o.modelName} ${o.providerName} ${o.capabilities.join(' ')}`.toLowerCase().includes(q.toLowerCase())),
  );

  const choose = async (o: ModelOption | 'auto') => {
    const ref = o === 'auto' ? AUTO_MODEL : o.ref;
    if (sameRef(ref, value)) return setOpen(false);
    if (resourceManager.busy(category)) {
      const ok = await confirmDialog('Switch model during generation?', 'A generation is running. It keeps running with the current model; the new model is used for the next request.', { confirmLabel: 'Switch' });
      if (!ok) return;
    }
    if (o !== 'auto' && o.source === 'offline') {
      const conflicts = resourceManager.conflicts(category, useApp.getState().settings.resources.oneHeavyModel).concat(useResources.getState().loaded.filter((l) => l.category === category && l.modelId !== o.ref.modelId));
      if (conflicts.length) {
        const ok = await confirmDialog('Unload the current model?', `Using ${o.modelName} will unload ${conflicts.map((c) => c.name).join(', ')} to free memory. Conversations and assets are kept.`, { confirmLabel: 'Continue' });
        if (!ok) return;
      }
    }
    if (o !== 'auto' && o.source === 'online' && o.paid) {
      // explicit user choice of a paid provider — no further prompt, but it is labelled in the list
    }
    onChange(ref);
    setOpen(false);
  };

  const rect = btn.current?.getBoundingClientRect();
  const label = auto ? 'Auto' : current ? current.modelName : value ? 'Unavailable model' : 'Choose model';

  return (
    <>
      <button ref={btn} className="ms-trigger" onClick={() => setOpen((v) => !v)} aria-haspopup="listbox" title="Choose model">
        {auto ? <Sparkles size={15} /> : current?.source === 'online' ? <Cloud size={15} /> : <Cpu size={15} />}
        {!compact && current && !auto && <span className="faint small ellipsis hide-narrow" style={{ maxWidth: 90 }}>{current.providerName}</span>}
        <span className="ellipsis" style={{ fontWeight: 500 }}>{label}</span>
        {current && <StatusDot tone={compatTone(current)} />}
        <ChevronDown size={14} className="faint" />
      </button>
      {open &&
        rect &&
        createPortal(
          <div className="overlay" style={{ background: 'transparent', display: 'block', padding: 0 }} onMouseDown={() => setOpen(false)}>
            <div
              className="popover ms-panel"
              style={{ left: Math.max(8, Math.min(rect.left, window.innerWidth - 530)), top: Math.min(rect.bottom + 6, window.innerHeight - 200) }}
              onMouseDown={(e) => e.stopPropagation()}
              role="listbox"
            >
              <div style={{ padding: 10, borderBottom: '1px solid var(--border)' }} className="col">
                <div className="row">
                  <Search size={15} className="faint" />
                  <input className="input" autoFocus placeholder={`Search ${CATEGORY_LABEL[category]} models`} value={q} onChange={(e) => setQ(e.target.value)} />
                </div>
                <div className="row between">
                  <div className="seg">
                    {(['all', 'offline', 'online'] as const).map((t) => (
                      <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
                        {t === 'all' ? 'All' : t === 'offline' ? 'On device' : 'Online'}
                      </button>
                    ))}
                  </div>
                  {!online && <span className="badge warn">Offline</span>}
                </div>
              </div>
              <div className="scroll" style={{ padding: 6, flex: 1 }}>
                {allowAuto && (tab === 'all' || tab === 'offline') && (
                  <div className={`ms-item ${auto ? 'sel' : ''}`} onClick={() => void choose('auto')}>
                    <Sparkles size={18} />
                    <div className="grow">
                      <div style={{ fontWeight: 500 }}>Auto</div>
                      <div className="small muted">Picks an on-device model by task, RAM and availability. Never uses a paid or online model without your permission.</div>
                    </div>
                  </div>
                )}
                {loading && !options && (
                  <div className="row" style={{ padding: 12 }}>
                    <Spinner /> Loading models…
                  </div>
                )}
                {options && !filtered.length && (
                  <div className="empty small">
                    No {tab === 'online' ? 'online' : tab === 'offline' ? 'on-device' : ''} models yet.
                    <div className="row" style={{ justifyContent: 'center', marginTop: 8 }}>
                      <button className="btn sm" onClick={() => (setOpen(false), navigate(`/models?tab=${category}`))}>
                        Install models
                      </button>
                      <button className="btn sm" onClick={() => (setOpen(false), navigate(`/settings?tab=providers&cat=${category}`))}>
                        Add provider
                      </button>
                    </div>
                  </div>
                )}
                {filtered.map((o) => {
                  const disabled = o.status === 'unavailable' || (o.source === 'online' && !online);
                  return (
                    <div key={`${o.ref.providerId}/${o.ref.modelId}`} className={`ms-item ${sameRef(o.ref, value) ? 'sel' : ''} ${disabled ? 'disabled' : ''}`} onClick={() => !disabled && void choose(o)}>
                      {o.source === 'online' ? <Cloud size={18} /> : <Cpu size={18} />}
                      <div className="grow" style={{ minWidth: 0 }}>
                        <div className="row" style={{ gap: 6 }}>
                          <span style={{ fontWeight: 500 }} className="ellipsis">{o.modelName}</span>
                          {o.isDefault && <Star size={12} className="faint" />}
                          <StatusDot tone={compatTone(o)} />
                        </div>
                        <div className="small muted ellipsis">
                          {o.providerName}
                          {o.paid && o.source === 'online' ? ' · paid' : ''}
                          {o.contextLength ? ` · ${num(o.contextLength)} ctx` : ''}
                          {o.ramBytes ? ` · ≈${bytes(o.ramBytes)} RAM` : ''}
                          {o.statusText ? ` · ${o.statusText}` : ''}
                        </div>
                        <div className="row wrap" style={{ gap: 4, marginTop: 4 }}>
                          {o.compatibility && o.compatibility.status !== 'compatible' && (
                            <span className={`badge ${o.compatibility.status === 'unsupported' ? 'danger' : 'warn'}`}>{o.compatibility.status}</span>
                          )}
                          {o.capabilities.map((c) => (
                            <span key={c} className="badge">{CAP_LABEL[c] ?? c}</span>
                          ))}
                        </div>
                        {o.compatibility?.reasons?.[0] && o.compatibility.status !== 'compatible' && <div className="tiny faint" style={{ marginTop: 3 }}>{o.compatibility.reasons[0]}</div>}
                      </div>
                      {o.source === 'online' && !o.isDefault && (
                        <button
                          className="btn sm ghost"
                          title="Make default for this provider"
                          onClick={(e) => {
                            e.stopPropagation();
                            void providers.update(o.ref.providerId, { defaultModel: o.ref.modelId });
                          }}
                        >
                          <Star size={13} />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
              <div className="row between" style={{ padding: 8, borderTop: '1px solid var(--border)' }}>
                <button className="btn sm ghost" onClick={() => (setOpen(false), navigate(`/models?tab=${category}`))}>
                  <Cpu size={14} /> On-device models
                </button>
                <button className="btn sm ghost" onClick={() => (setOpen(false), navigate(`/settings?tab=providers&cat=${category}`))}>
                  <Settings2 size={14} /> Providers
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

/** Keeps the selected option object for a ref in sync. */
export function useModelOption(category: Category, ref: ModelRef | null) {
  const [opt, setOpt] = useState<ModelOption | null>(null);
  const loaded = useResources((s) => s.loaded);
  const { data } = useLive(() => modelOptions(category), [category, loaded.length], ['providers:changed', 'models:changed']);
  useEffect(() => setOpt(data?.find((o) => sameRef(o.ref, ref)) ?? null), [data, ref]);
  return opt;
}
