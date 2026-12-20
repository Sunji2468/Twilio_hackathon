import { createContext, useCallback, useContext, useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, X } from 'lucide-react';
import { errorMessage } from '../lib/api';
import type { Tone } from '../lib/format';

const TONES: Record<Tone, string> = {
  green: 'bg-emerald-100 text-emerald-900 ring-emerald-300',
  amber: 'bg-amber-100 text-amber-900 ring-amber-300',
  blue: 'bg-sky-100 text-sky-900 ring-sky-300',
  red: 'bg-red-100 text-red-900 ring-red-300',
  ember: 'bg-orange-100 text-orange-900 ring-orange-300',
  neutral: 'bg-sage-100 text-forest-800 ring-sage-300',
};
export function Pill({ tone = 'neutral', children, className = '' }: { tone?: Tone; children: ReactNode; className?: string }) {
  return <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ring-inset ${TONES[tone]} ${className}`}>{children}</span>;
}
export const SimBadge = ({ label = 'Simulated' }: { label?: string }) => <Pill tone="neutral" className="uppercase tracking-wide">{label}</Pill>;

type Variant = 'primary' | 'ember' | 'secondary' | 'ghost' | 'danger';
export function Button({ variant = 'primary', small, loading, icon, children, className = '', ...rest }:
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; small?: boolean; loading?: boolean; icon?: ReactNode }) {
  return (
    <button {...rest} disabled={rest.disabled || loading} className={`btn-${variant} ${small ? 'btn-sm' : ''} ${className}`}>
      {loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : icon}{children}
    </button>
  );
}

export const Card = ({ children, className = '' }: { children: ReactNode; className?: string }) => <section className={`card ${className}`}>{children}</section>;
export function CardHeader({ title, subtitle, action }: { title: ReactNode; subtitle?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-2 border-b border-sage-200 px-5 py-4">
      <div><h2 className="text-lg font-semibold">{title}</h2>{subtitle && <p className="mt-0.5 text-sm text-forest-800/75">{subtitle}</p>}</div>
      {action}
    </div>
  );
}

export function Stat({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: 'ember' }) {
  return (
    <div className={`card p-4 ${tone === 'ember' ? 'border-ember-400 bg-orange-50' : ''}`}>
      <div className="text-xs font-semibold uppercase tracking-wide text-forest-800/75">{label}</div>
      <div className="mt-1 font-display text-3xl font-semibold">{value}</div>
      {hint && <div className="mt-1 text-xs text-forest-800/75">{hint}</div>}
    </div>
  );
}

export function PageHeader({ title, subtitle, actions, crumbs }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; crumbs?: string }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        {crumbs && <div className="mb-1 text-xs font-medium text-forest-800/75">{crumbs}</div>}
        <h1 className="text-3xl font-semibold">{title}</h1>
        {subtitle && <p className="mt-1 max-w-2xl text-sm text-forest-800/80">{subtitle}</p>}
      </div>
      <div className="flex flex-wrap gap-2">{actions}</div>
    </div>
  );
}

export function Field({ label, hint, error, children, className = '' }: { label: string; hint?: string; error?: string; children: ReactNode; className?: string }) {
  return (
    <label className={`block ${className}`}>
      <span className="label">{label}</span>{children}
      {hint && !error && <span className="mt-1 block text-xs text-forest-800/75">{hint}</span>}
      {error && <span className="mt-1 block text-xs font-medium text-red-700" role="alert">{error}</span>}
    </label>
  );
}

export function Spinner({ label = 'Loading' }: { label?: string }) {
  return <div className="flex items-center gap-2 p-6 text-sm text-forest-800/75" role="status"><Loader2 className="h-4 w-4 animate-spin" />{label}…</div>;
}
export function EmptyState({ title, body, action }: { title: string; body?: string; action?: ReactNode }) {
  return <div className="p-8 text-center"><div className="font-display text-lg font-semibold">{title}</div>{body && <p className="mx-auto mt-1 max-w-md text-sm text-forest-800/75">{body}</p>}{action && <div className="mt-4">{action}</div>}</div>;
}
export function ErrorNote({ message }: { message: string | null }) {
  if (!message) return null;
  return <div role="alert" className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{message}</div>;
}
/** Shown instead of a page's content when its main data could not be loaded, so a failure never looks like an empty list. */
export function LoadFailed({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return <div className="space-y-3"><ErrorNote message={`${message} The data could not be loaded.`} />{onRetry && <Button variant="secondary" small onClick={onRetry}>Retry</Button>}</div>;
}
export function Notice({ tone = 'amber', title, children }: { tone?: 'amber' | 'blue' | 'green' | 'ember'; title?: string; children: ReactNode }) {
  const c = { amber: 'border-amber-300 bg-amber-50 text-amber-950', blue: 'border-sky-300 bg-sky-50 text-sky-950', green: 'border-emerald-300 bg-emerald-50 text-emerald-950', ember: 'border-ember-400 bg-orange-50 text-orange-950' }[tone];
  return <div className={`rounded-xl border p-3 text-sm ${c}`}>{title && <div className="font-semibold">{title}</div>}{children}</div>;
}

export function ProgressBar({ value, max, segments, label }: { value?: number; max: number; segments?: { value: number; className: string; label: string }[]; label?: string }) {
  const segs = segments ?? [{ value: value ?? 0, className: 'bg-forest-700', label: 'value' }];
  const now = segs.reduce((s, x) => s + x.value, 0);
  return (
    <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-sage-100" role="progressbar" aria-label={label ?? 'Progress'} aria-valuemin={0} aria-valuemax={max} aria-valuenow={now}
      aria-valuetext={segments ? `${segs.map((s) => `${s.label} ${s.value}`).join(', ')} of ${max}` : undefined}>
      {segs.map((s, i) => <div key={i} title={`${s.label}: ${s.value}`} className={`${s.className} transition-all duration-500`} style={{ width: `${max ? (s.value / max) * 100 : 0}%` }} />)}
    </div>
  );
}

export function Modal({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    ref.current?.focus();
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-forest-950/50 p-0 sm:items-center sm:p-4" onMouseDown={onClose}>
      <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title} onMouseDown={(e) => e.stopPropagation()}
        className={`max-h-[92vh] w-full overflow-y-auto rounded-t-2xl bg-cream-50 shadow-xl animate-fadeUp sm:rounded-2xl ${wide ? 'sm:max-w-2xl' : 'sm:max-w-lg'}`}>
        <div className="flex items-center justify-between border-b border-sage-200 px-5 py-4">
          <h2 className="text-lg font-semibold">{title}</h2>
          <button onClick={onClose} aria-label="Close" className="rounded-full p-1 hover:bg-sage-100"><X className="h-5 w-5" /></button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}

interface Toast { id: number; kind: 'ok' | 'err'; text: string }
const ToastCtx = createContext<{ ok: (t: string) => void; err: (e: unknown) => void }>({ ok: () => undefined, err: () => undefined });
export const useToast = () => useContext(ToastCtx);
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const push = useCallback((kind: Toast['kind'], text: string) => {
    const id = Date.now() + Math.random();
    setItems((x) => [...x, { id, kind, text }]);
    setTimeout(() => setItems((x) => x.filter((i) => i.id !== id)), kind === 'err' ? 7000 : 3500);
  }, []);
  const value = { ok: (t: string) => push('ok', t), err: (e: unknown) => push('err', errorMessage(e)) };
  return (
    <ToastCtx.Provider value={value}>
      {children}
      <div className="pointer-events-none fixed bottom-4 right-4 z-[60] flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={`pointer-events-auto flex items-start gap-2 rounded-xl border p-3 text-sm shadow-lg animate-fadeUp ${t.kind === 'ok' ? 'border-emerald-300 bg-emerald-50 text-emerald-950' : 'border-red-300 bg-red-50 text-red-900'}`}>
            {t.kind === 'ok' ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" /> : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />}{t.text}
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

/** Runs an async action with loading state and toast feedback. */
export function useAction() {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const run = useCallback(async <T,>(key: string, fn: () => Promise<T>, success?: string): Promise<T | undefined> => {
    setBusy(key);
    try { const r = await fn(); if (success) toast.ok(success); return r; } catch (e) { toast.err(e); return undefined; } finally { setBusy(null); }
  }, [toast]);
  return { busy, run };
}
