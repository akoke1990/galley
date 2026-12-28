'use client';
import Link from 'next/link';
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react';
import type { Me, Status } from '@/lib/types';
const LOOK = { main: 'bg-act text-white hover:bg-act-dark disabled:bg-edge', plain: 'bg-sheet border border-edge hover:bg-well disabled:text-soft disabled:bg-well', quiet: 'hover:bg-act-wash text-act font-semibold disabled:text-soft', stop: 'bg-sheet border border-stop text-stop hover:bg-stop-wash' };
export type Look = keyof typeof LOOK;
const BTN = 'inline-flex items-center justify-center gap-1.5 rounded-[5px] font-semibold whitespace-nowrap transition-colors';
export function Button({ look = 'plain', small, busy, className = '', children, ...x }: ButtonHTMLAttributes<HTMLButtonElement> & { look?: Look; small?: boolean; busy?: boolean }) { return <button type="button" {...x} disabled={x.disabled || busy} aria-busy={busy || undefined} className={`${BTN} ${small ? 'px-2 py-1 text-sm' : 'px-3.5 py-2'} ${LOOK[look]} ${className}`}>{busy ? 'Working…' : children}</button>; }
export function LinkButton({ href, look = 'plain', children, small, ...x }: { href: string; look?: Look; small?: boolean; children: ReactNode; target?: string; download?: boolean }) { return <Link href={href} {...x} className={`${BTN} ${small ? 'px-2 py-1 text-sm' : 'px-3.5 py-2'} ${LOOK[look]}`}>{children}</Link>; }
export function Field({ label, hint, error, count, children }: { label: string; hint?: ReactNode; error?: string; count?: [number, number]; children: (a: { id: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean }) => ReactNode }) {
  const id = useId(), over = count && count[1] > 0 && count[0] > count[1], note = error ?? hint;
  return <div className="space-y-1"><div className="flex items-baseline justify-between gap-2"><label htmlFor={id} className="text-sm font-semibold">{label}</label>{count && count[1] > 0 && <span className={`font-mono text-xs ${over ? 'font-semibold text-stop' : 'text-soft'}`}>{count[0]}/{count[1]}</span>}</div>{children({ id, ...(note ? { 'aria-describedby': `${id}n` } : {}), ...(error || over ? { 'aria-invalid': true } : {}) })}{note && <p id={`${id}n`} className={`text-xs ${error ? 'text-stop' : 'text-soft'}`}>{note}</p>}</div>;
}
export function Text({ label, hint, error, count, ...x }: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: ReactNode; error?: string; count?: [number, number] }) { return <Field label={label} hint={hint} error={error} count={count}>{(a) => <input {...a} {...x} className={`field ${x.className ?? ''}`} />}</Field>; }
export function Select({ label, hint, value, onChange, options, disabled }: { label: string; hint?: ReactNode; value: string; onChange: (v: string) => void; options: { value: string; label: string }[]; disabled?: boolean }) { return <Field label={label} hint={hint}>{(a) => <select {...a} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} className="field">{options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>}</Field>; }
export function Check({ label, checked, onChange, disabled }: { label: ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) { return <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-0.5 size-4 accent-act" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} /><span>{label}</span></label>; }
const TONE = { go: 'bg-go-wash text-go', wait: 'bg-wait-wash text-wait', stop: 'bg-stop-wash text-stop', plain: 'bg-well text-soft border border-line', act: 'bg-act-wash text-act-dark' };
export function Tag({ tone = 'plain', children }: { tone?: keyof typeof TONE; children: ReactNode }) { return <span className={`inline-block rounded-[4px] px-1.5 py-0.5 text-xs font-semibold whitespace-nowrap ${TONE[tone]}`}>{children}</span>; }
export const STATUS: Record<Status, [string, keyof typeof TONE]> = { draft: ['Draft', 'plain'], in_review: ['In review', 'wait'], approved: ['Approved', 'go'], deployed: ['Deployed', 'act'] };
export const StatusTag = ({ s }: { s: Status }) => <Tag tone={STATUS[s][1]}>{STATUS[s][0]}</Tag>;
export function Note({ tone = 'plain', children, role }: { tone?: 'plain' | 'stop' | 'go' | 'wait'; children: ReactNode; role?: 'alert' | 'status' }) { const c = { plain: 'bg-well border-line', stop: 'bg-stop-wash border-stop/40', go: 'bg-go-wash border-go/40', wait: 'bg-wait-wash border-wait/40' }[tone]; return <div role={role} className={`rounded-[5px] border px-3 py-2 text-sm ${c}`}>{children}</div>; }
export function Panel({ title, action, children, className = '' }: { title?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) { return <section className={`rounded-md border border-line bg-sheet ${className}`}>{title && <header className="flex items-center justify-between gap-3 border-b border-line px-4 py-2.5"><h2>{title}</h2>{action}</header>}<div className="p-4">{children}</div></section>; }
export function Loading({ error, what = 'Loading' }: { error?: string; what?: string }) { return error ? <Note tone="stop" role="alert">{error}</Note> : <p role="status" className="py-8 text-center text-soft">{what}…</p>; }
/** The proof slug: what this is, which version, and the hash approvals are bound to. */
export function Slug({ parts, hash }: { parts: (string | false | null | undefined)[]; hash?: string }) { return <p className="font-mono text-xs text-soft">{parts.filter(Boolean).join('  /  ')}{hash && <>{'  /  '}<abbr title={`Content hash ${hash}`} className="no-underline">{hash.slice(0, 10)}</abbr></>}</p>; }
export function Modal({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null), id = useId();
  useEffect(() => { const d = ref.current; if (open && !d?.open) d?.showModal(); if (!open && d?.open) d.close(); }, [open]);
  return <dialog ref={ref} aria-labelledby={id} onClose={onClose} onClick={(e) => { if (e.target === ref.current) onClose(); }} className={`max-h-[85vh] w-[calc(100vw-2rem)] rounded-lg border border-edge p-0 shadow-xl backdrop:bg-ink/40 ${wide ? 'max-w-4xl' : 'max-w-lg'}`}>{open && <div className="space-y-4 p-5"><header className="flex items-start justify-between gap-4"><h2 id={id} className="text-lg">{title}</h2><Button small look="quiet" onClick={onClose}>Close</Button></header>{children}</div>}</dialog>;
}
const Toasts = createContext<(m: string, tone?: 'plain' | 'stop' | 'go') => void>(() => undefined);
export const useToast = () => useContext(Toasts);
export function ToastHost({ children }: { children: ReactNode }) {
  const [list, set] = useState<{ id: number; m: string; tone: 'plain' | 'stop' | 'go' }[]>([]), n = useRef(0);
  const add = useCallback((m: string, tone: 'plain' | 'stop' | 'go' = 'plain') => { const id = ++n.current; set((l) => [...l.slice(-2), { id, m, tone }]); setTimeout(() => set((l) => l.filter((x) => x.id !== id)), tone === 'stop' ? 9000 : 4500); }, []);
  return <Toasts.Provider value={add}>{children}<div aria-live="polite" className="fixed bottom-4 left-1/2 z-50 flex w-full max-w-md -translate-x-1/2 flex-col gap-2 px-4">{list.map((t) => <div key={t.id} className="shadow-lg"><Note tone={t.tone}>{t.m}</Note></div>)}</div></Toasts.Provider>;
}
/** Runs an action with a busy flag and shows its error. */
export function useAction() { const toast = useToast(), [busy, set] = useState<string | null>(null); return { busy, run: async <T,>(key: string, f: () => Promise<T>): Promise<T | undefined> => { set(key); try { return await f(); } catch (e) { toast((e as Error).message, 'stop'); return undefined; } finally { set(null); } } }; }
export const MeContext = createContext<Me | null>(null);
export const useMe = () => useContext(MeContext)!;
export const useCan = () => { const me = useMe(); return (p: Me['permissions'][number]) => me.permissions.includes(p); };
