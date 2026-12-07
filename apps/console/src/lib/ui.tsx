/**
 * Small, shared building blocks for console screens: loading data, showing errors, forms, dialogs and badges.
 *
 * Why it exists: every screen should look and behave the same (one error style, one dialog, one date format) without
 *   pulling in a component framework the team would then have to keep up to date.
 * Purpose: `useLoad` (fetch with reload), `ErrorNote`, `Field`, `Dialog`, `Badge`, `when` (date), `Empty`.
 * Must never: swallow an API error, or render HTML from data (React escapes all text).
 * Dependencies: react, next/navigation, ./api. Consumers: every console screen.
 */
'use client';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Problem } from './api';

export function useLoad<T>(load: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const counter = useRef(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(load, deps);
  const reload = useCallback(() => {
    const ticket = ++counter.current;
    setLoading(true);
    run().then(
      (value) => { if (ticket === counter.current) { setData(value); setError(null); setLoading(false); } },
      (problem) => { if (ticket === counter.current) { setError(problem); setLoading(false); } },
    );
  }, [run]);
  useEffect(reload, [reload]);
  return { data, error, loading, reload, setData };
}

export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  const problem = error instanceof Problem ? error : null;
  return (
    <div className="error" role="alert">
      <strong>{problem ? problem.message : 'Something went wrong.'}</strong>
      {problem?.fieldErrors.length ? (
        <ul>{problem.fieldErrors.map((f) => <li key={f.field}>{f.field}: {f.message}</li>)}</ul>
      ) : null}
    </div>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="field">
      <label><span className="label">{label}</span>{children}</label>
      {hint ? <span className="hint">{hint}</span> : null}
    </div>
  );
}

export function Dialog({ title, open, onClose, children }: { title: string; open: boolean; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog ref={ref} onClose={onClose} aria-label={title}>
      <header className="dialog-head"><h2>{title}</h2><button type="button" className="ghost" onClick={onClose} aria-label="Close">×</button></header>
      {open ? children : null}
    </dialog>
  );
}

export function Badge({ value }: { value: string }) {
  return <span className={`badge badge-${value.replace(/[^a-z_]/gi, '')}`}>{value.replace(/_/g, ' ')}</span>;
}

export const when = (value: string | null | undefined) =>
  value ? new Date(value).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—';

export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>;
}

/** Runs a form action: tracks busy state and the error, and calls onDone with the result. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const run = useCallback(async <T,>(action: () => Promise<T>, onDone?: (result: T) => void) => {
    setBusy(true);
    setError(null);
    try {
      const result = await action();
      onDone?.(result);
      return result;
    } catch (problem) {
      setError(problem);
      return undefined;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, run, setError };
}

/**
 * One query-string parameter, kept in step with client-side navigation (a search result for the screen already open
 * changes only the query). Needs a <Suspense> boundary above it (the Shell provides one) for the static export.
 */
export function useQueryParam(name: string): [string | null, (value: string | null) => void] {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const value = params.get(name);
  const update = useCallback((next: string | null) => {
    const search = new URLSearchParams(params.toString());
    if (next) search.set(name, next); else search.delete(name);
    const text = search.toString();
    router.replace(`${pathname}${text ? `?${text}` : ''}`, { scroll: false });
  }, [name, params, pathname, router]);
  return [value, update];
}
