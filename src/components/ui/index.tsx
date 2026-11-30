import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { create } from 'zustand';
import { X, Loader2, AlertTriangle } from 'lucide-react';
import { useApp } from '@/state/app';
import { events, type AppEvents } from '@/lib/events';
import { toAppError } from '@/lib/errors';

/* ---------- data hooks ---------- */

/** Loads async data and reloads when any of the given app events fire. */
export function useLive<T>(load: () => Promise<T>, deps: unknown[], on: (keyof AppEvents)[] = []): { data: T | undefined; error: string | null; loading: boolean; reload: () => void } {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    load()
      .then((d) => alive && (setData(d), setError(null)))
      .catch((e) => alive && setError(toAppError(e).message))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  useEffect(() => {
    const offs = on.map((e) => events.on(e, () => reload()));
    return () => offs.forEach((o) => o());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on.join(',')]);
  return { data, error, loading, reload };
}

/** Runs an action, shows errors as toasts and returns a busy flag. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const toast = useApp((s) => s.toast);
  const run = useCallback(
    async <T,>(fn: () => Promise<T>, success?: string): Promise<T | undefined> => {
      setBusy(true);
      try {
        const r = await fn();
        if (success) toast('success', success);
        return r;
      } catch (e) {
        const err = toAppError(e);
        if (err.code !== 'cancelled') toast('error', err.message, err.recovery);
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [toast],
  );
  return { busy, run };
}

/* ---------- primitives ---------- */

export function Spinner({ size = 16 }: { size?: number }) {
  return <Loader2 size={size} className="spin" />;
}

export function Toggle({ checked, onChange, disabled, label }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label?: string }) {
  return (
    <label className="toggle" aria-label={label}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span />
    </label>
  );
}

export function Seg<T extends string | number>({ value, options, onChange, disabled }: { value: T; options: { value: T; label: ReactNode; disabled?: boolean }[]; onChange: (v: T) => void; disabled?: boolean }) {
  return (
    <div className="seg" role="radiogroup">
      {options.map((o) => (
        <button key={String(o.value)} className={o.value === value ? 'on' : ''} disabled={disabled || o.disabled} onClick={() => onChange(o.value)} role="radio" aria-checked={o.value === value}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Field({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="field">
      <label>{label}</label>
      {children}
      {hint && <div className="hint">{hint}</div>}
    </div>
  );
}

export function SettingRow({ title, desc, children }: { title: ReactNode; desc?: ReactNode; children?: ReactNode }) {
  return (
    <div className="setting-row">
      <div className="grow">
        <div style={{ fontWeight: 500 }}>{title}</div>
        {desc && <div className="small muted">{desc}</div>}
      </div>
      {children}
    </div>
  );
}

export function Progress({ value, tone }: { value: number; tone?: 'warn' | 'danger' }) {
  return (
    <div className={`progress ${tone ?? ''}`}>
      <div style={{ width: `${Math.max(0, Math.min(100, value * 100))}%` }} />
    </div>
  );
}

export function Empty({ icon, title, children }: { icon?: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      {icon}
      <h3>{title}</h3>
      {children && <div className="small" style={{ marginTop: 6 }}>{children}</div>}
    </div>
  );
}

export function ErrorBox({ error }: { error: string | null | undefined }) {
  if (!error) return null;
  return (
    <div className="error-box row">
      <AlertTriangle size={16} />
      <span className="grow">{error}</span>
    </div>
  );
}

export function Modal({ title, onClose, children, footer, wide }: { title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true">
        <div className="modal-head">
          <h2 className="grow">{title}</h2>
          <button className="btn icon sm ghost" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

/* ---------- menu (three-dot) ---------- */

export interface MenuItem {
  label: string;
  icon?: ReactNode;
  danger?: boolean;
  onClick?: () => void;
  divider?: boolean;
  disabled?: boolean;
}

export function MenuButton({ items, children, className = 'btn icon sm ghost', label = 'More' }: { items: MenuItem[]; children: ReactNode; className?: string; label?: string }) {
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const ref = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={ref}
        className={`${className} menu-btn`}
        aria-label={label}
        onClick={(e) => {
          e.stopPropagation();
          const r = ref.current!.getBoundingClientRect();
          setPos({ x: Math.min(r.left, window.innerWidth - 220), y: r.bottom + 4 });
        }}
      >
        {children}
      </button>
      {pos && <FloatingMenu pos={pos} items={items} onClose={() => setPos(null)} />}
    </>
  );
}

function FloatingMenu({ pos, items, onClose }: { pos: { x: number; y: number }; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [y, setY] = useState(pos.y);
  useLayoutEffect(() => {
    const h = ref.current?.offsetHeight ?? 0;
    if (pos.y + h > window.innerHeight - 10) setY(Math.max(10, pos.y - h - 40));
  }, [pos.y]);
  return (
    <div className="overlay" style={{ background: 'transparent', display: 'block', padding: 0 }} onMouseDown={onClose} onClick={(e) => e.stopPropagation()}>
      <div ref={ref} className="menu" style={{ left: pos.x, top: y }} onMouseDown={(e) => e.stopPropagation()}>
        {items.map((it, i) =>
          it.divider ? (
            <hr key={i} />
          ) : (
            <button
              key={i}
              className={it.danger ? 'danger' : ''}
              disabled={it.disabled}
              onClick={() => {
                onClose();
                it.onClick?.();
              }}
            >
              {it.icon}
              {it.label}
            </button>
          ),
        )}
      </div>
    </div>
  );
}

/* ---------- imperative dialogs ---------- */

interface DialogReq {
  kind: 'confirm' | 'prompt' | 'select';
  title: string;
  message?: string;
  danger?: boolean;
  confirmLabel?: string;
  defaultValue?: string;
  placeholder?: string;
  options?: { value: string; label: string }[];
  resolve: (v: string | boolean | null) => void;
}
const useDialogs = create<{ q: DialogReq[] }>(() => ({ q: [] }));
function ask(d: Omit<DialogReq, 'resolve'>) {
  return new Promise<string | boolean | null>((resolve) => useDialogs.setState((s) => ({ q: [...s.q, { ...d, resolve }] })));
}
export const confirmDialog = (title: string, message?: string, opts: { danger?: boolean; confirmLabel?: string } = {}) =>
  ask({ kind: 'confirm', title, message, ...opts }) as Promise<boolean>;
export const promptDialog = (title: string, defaultValue = '', opts: { message?: string; placeholder?: string; confirmLabel?: string } = {}) =>
  ask({ kind: 'prompt', title, defaultValue, ...opts }) as Promise<string | null>;
export const selectDialog = (title: string, options: { value: string; label: string }[], message?: string) =>
  ask({ kind: 'select', title, options, message }) as Promise<string | null>;

export function DialogHost() {
  const q = useDialogs((s) => s.q);
  const d = q[0];
  const [val, setVal] = useState('');
  useEffect(() => setVal(d?.defaultValue ?? d?.options?.[0]?.value ?? ''), [d]);
  if (!d) return null;
  const done = (v: string | boolean | null) => {
    useDialogs.setState((s) => ({ q: s.q.slice(1) }));
    d.resolve(v);
  };
  return (
    <Modal
      title={d.title}
      onClose={() => done(d.kind === 'confirm' ? false : null)}
      footer={
        <>
          <button className="btn" onClick={() => done(d.kind === 'confirm' ? false : null)}>
            Cancel
          </button>
          <button className={`btn ${d.danger ? 'danger solid' : 'primary'}`} onClick={() => done(d.kind === 'confirm' ? true : val)} disabled={d.kind !== 'confirm' && !val.trim()}>
            {d.confirmLabel ?? (d.kind === 'confirm' ? 'Confirm' : 'OK')}
          </button>
        </>
      }
    >
      {d.message && <p className="muted">{d.message}</p>}
      {d.kind === 'prompt' && (
        <input
          className="input"
          autoFocus
          value={val}
          placeholder={d.placeholder}
          onChange={(e) => setVal(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && val.trim() && done(val)}
        />
      )}
      {d.kind === 'select' && (
        <select className="select" value={val} onChange={(e) => setVal(e.target.value)}>
          {d.options!.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      )}
    </Modal>
  );
}

export function Toasts() {
  const toasts = useApp((s) => s.toasts);
  const dismiss = useApp((s) => s.dismissToast);
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`} onClick={() => dismiss(t.id)}>
          <div style={{ fontWeight: 500 }}>{t.text}</div>
          {t.detail && <div className="small muted">{t.detail}</div>}
        </div>
      ))}
    </div>
  );
}

export function StatusDot({ tone }: { tone: 'ok' | 'warn' | 'danger' | 'off' }) {
  return <span className={`dot ${tone}`} />;
}
