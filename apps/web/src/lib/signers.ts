'use client';
import { createContext, createElement, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { PERSON_FIELDS, type PersonField } from '@galley/ast/person';
import { get } from './api'; import { turn } from './motion';
/** One person's own signature, drawn by the compiler from the design as it is now. */
export interface Shown { id: string; name: string; title: string; office: string; country: string; assigned: boolean; missing: PersonField[]; /** The same, with details nobody has to have. */ without: PersonField[]; html: string; text: string; chars: number }
interface Answer { total: number; save_version: number; people: Shown[] }
export type MailSystem = 'google' | 'microsoft';
export interface Mail { system: MailSystem | null; from: string | null; /** Two sources name different systems, so someone has to choose. */ clash: boolean }
/** The company account, and the mail program that comes with it. */
export const SYSTEM: Record<MailSystem, string> = { google: 'Google', microsoft: 'Microsoft 365' }, MAIL: Record<MailSystem, string> = { google: 'Gmail', microsoft: 'Outlook' };
export type SourceName = 'hr' | 'entra' | 'google' | 'scim' | 'csv' | 'hand' | 'person' | 'admin';
export interface Signer { id: string; email: string; facts: Partial<Record<PersonField, string>>; country: string; groups: string[]; from: Partial<Record<PersonField | 'country', SourceName>>; sources: SourceName[]; left: boolean; missing_from_source: boolean; mail: Mail; pilot: boolean; link_expires_at: string | null; signature: { id: string; name: string } | null; missing: PersonField[] }
export const SHOW = { active: 'Everyone', unassigned: 'No signature', incomplete: 'Missing details', no_mail: 'No mail system', pilot: 'Pilot group', missing: 'No longer listed', left: 'Left' } as const;
export type Show = keyof typeof SHOW;
export interface SignersMeta { total: number; counts: Record<Show, number>; page: number; page_size: number }
export interface Office { name: string; address: string; country: string }
export interface PeopleSettings { offices: Office[]; self_fields: PersonField[]; self_field_options: PersonField[]; /** When each source was last read in full. */ synced_at: Partial<Record<SourceName, string>>; mail_rules: MailRule[]; directory_people: number; csv_columns: string[]; outlook: { directoryId: string; clientId: string } | null; outlook_ready: boolean; outlook_sandbox: boolean; outlook_script: string | null; sandbox_outlook: string | null; choices: Record<'domains' | 'departments' | 'offices' | 'countries' | 'groups', string[]> }
export interface SignatureRow { id: string; name: string; status: 'draft' | 'in_review' | 'approved' | 'deployed'; library_id: string; library: string; updated_at: string; content_hash: string; save_version: number; people: number; /** Why an approved one still cannot go out. */ blocked: string | null; waiting_on: string | null; released: { at: string; current: boolean } | null }
export type Match = Partial<Record<'departments' | 'offices' | 'countries' | 'groups', string[]>>;
export interface MailRule { system: MailSystem; match: Match & { domains?: string[] } }

export type SignaturePreviewMode = 'full' | 'reply' | 'inside' | 'dark' | 'text';
/** Ways to look at a signature. A reply and mail to colleagues are drawn by the server, exactly as Outlook would get them. */
export const PREVIEW_MODES: { value: SignaturePreviewMode; label: string; note: string }[] = [
  { value: 'full', label: 'New message', note: '' },
  { value: 'reply', label: 'Reply', note: 'What a reply or forward carries in Outlook.' },
  { value: 'inside', label: 'To colleagues', note: 'What Outlook uses when every recipient is a colleague.' },
  { value: 'dark', label: 'On dark', note: 'Your real colors on a dark page. Mail apps recolor in their own ways, so this is the hardest case for logos and dark text.' },
  { value: 'text', label: 'Plain text', note: 'For messages without formatting.' },
];
/** About what mail apps use behind a message in dark mode. */
export const DARK_PAGE = '#1F1F1F';

const PreviewCtx = createContext<{ mode: SignaturePreviewMode; setMode: (mode: SignaturePreviewMode) => void }>({ mode: 'full', setMode: () => undefined });
export function SignaturePreviewProvider({ children }: { children: ReactNode }) {
  const [mode, setMode] = useState<SignaturePreviewMode>('full'), value = useMemo(() => ({ mode, setMode }), [mode]);
  return createElement(PreviewCtx.Provider, { value }, children);
}
export const useSignaturePreview = () => useContext(PreviewCtx);

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const bodyOf = (html: string) => /<body[^>]*>([\s\S]*?)<\/body>/i.exec(html)?.[1] ?? html;
const sheet = (title: string, body: string, background = '#FFFFFF') => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body style="margin:0;padding:24px;background-color:${background};font:14px/1.55 system-ui,sans-serif;color:#1a211d">${body}</body></html>`;
/** The same drawing somewhere else. Nothing here changes the signature itself. */
function setting(p: Shown, mode: SignaturePreviewMode): string {
  if (mode === 'dark') return sheet('On a dark page', bodyOf(p.html), DARK_PAGE);
  if (mode === 'text') return sheet('Plain text', `<pre style="margin:0;font:13px/1.6 ui-monospace,Menlo,monospace;white-space:pre-wrap;word-break:break-word">${esc(p.text)}</pre>`);
  if (mode === 'reply') return sheet('A reply', `<p style="margin:0 0 12px">Thanks for sending this over. Thursday at two works for me.</p>${bodyOf(p.html)}<div style="margin-top:20px;padding-left:12px;border-left:2px solid #cbd5e1;color:#56615a;font-size:12px"><p style="margin:0 0 6px"><strong>On Tuesday, a client wrote:</strong></p><p style="margin:0">Hi ${esc(p.name.split(' ')[0] || 'there')}, could we go over the plan later this week?</p></div>`);
  return p.html;
}

export const labels = (f: PersonField[]) => f.map((x) => PERSON_FIELDS[x].toLowerCase()).join(', ');
export const initials = (n: string) => n.split(/[\s-]+/).map((x) => x[0]).filter(Boolean).slice(0, 2).join('').toUpperCase();
const REGION = typeof Intl !== 'undefined' ? new Intl.DisplayNames(['en'], { type: 'region' }) : null;
export const countryName = (c: string) => { try { return REGION?.of(c) ?? c; } catch { return c; } };
/** Every country the browser can name, by name. */
export const countries = (): { code: string; name: string }[] => { const out: { code: string; name: string }[] = []; for (const a of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') for (const b of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') { const code = a + b, name = countryName(code); if (name !== code && new Intl.Locale(`und-${code}`).region === code && !/^(EU|EZ|UN|XA|XB|QO|ZZ)$/.test(code)) out.push({ code, name }); } return out.filter((x, i) => out.findIndex((y) => y.name === x.name) === i).sort((p, q) => p.name.localeCompare(q.name)); };

const PAGE = 40;
/**
 * Everyone this design could be shown for, ready before they are asked for, so turning from one person to the next never
 * waits. `stamp` changes when the design does; the last people stay up until the new drawings arrive.
 */
export function useFlip(id: string | null, stamp: string, start = 0) {
  const { mode, setMode } = useSignaturePreview(), version = mode === 'reply' || mode === 'inside' ? mode : 'full';
  const [q, find] = useState(''), [day, setDay] = useState(''), [at, setAt] = useState(start), [way, setWay] = useState(1), [got, setGot] = useState<{ key: string; total: number; rows: Shown[] }>(), [error, setError] = useState<string>(), held = useRef(got); useEffect(() => { held.current = got; }, [got]);
  const key = `${id}|${stamp}|${q}|${day}|${version}`, page = Math.floor(at / PAGE), near = at % PAGE > PAGE - 10;
  useEffect(() => {
    if (!id) return; let on = true;
    const load = async (n: number) => { const now = held.current; if (now?.key === key && (now.rows[n * PAGE] || n * PAGE >= now.total)) return; const r = await get<Answer>(`/v1/signatures/${id}/people?limit=${PAGE}&offset=${n * PAGE}${q ? `&q=${encodeURIComponent(q)}` : ''}${day ? `&day=${day}` : ''}${version === 'full' ? '' : `&version=${version}`}`); if (!on) return; const rows = held.current?.key === key ? [...held.current.rows] : []; r.people.forEach((p, i) => { rows[n * PAGE + i] = p; }); held.current = { key, total: r.total, rows }; setGot(held.current); setError(undefined); };
    const t = setTimeout(() => void load(page).then(() => (near ? load(page + 1) : undefined)).catch((e: Error) => on && setError(e.message)), q ? 160 : 0); return () => { on = false; clearTimeout(t); };
  }, [id, key, page, near, q, day, version]);
  const total = got?.total ?? 0, now = Math.min(at, Math.max(0, total - 1)), rawPerson = got?.rows[now], last = useRef(rawPerson); useEffect(() => { if (rawPerson) last.current = rawPerson; }, [rawPerson]);
  const active = total ? rawPerson ?? last.current : undefined;
  const person = useMemo(() => (active ? { ...active, html: setting(active, mode) } : undefined), [active, mode]);
  const go = useCallback((n: number, to?: number) => { if (total) { setWay(n < 0 ? -1 : 1); setAt(to ?? (now + n + total) % total); } }, [now, total]);
  return { ready: !!got, error, total, at: now, person, rows: got?.rows ?? [], go, way, q, find: useCallback((x: string) => { find(x); setAt(0); }, []), day, setDay, mode, setMode };
}
export type Flip = ReturnType<typeof useFlip>;
/** Keeps one frame open and changes what is in it. Loading a new page for each person would blink. */
export function useTurning(html: string | undefined, way: number) {
  const [base, setBase] = useState(html), [tick, bump] = useState(0), frame = useRef<Document | null>(null), want = useRef(html), drawn = useRef<string | undefined>(undefined);
  useEffect(() => {
    want.current = html;
    if (html === undefined) return;
    if (!frame.current?.defaultView) { setBase(html); return; }
    if (drawn.current !== html) {
      const parsed = new DOMParser().parseFromString(html, 'text/html');
      const nextStyle = parsed.body.getAttribute('style') ?? '';
      if ((frame.current.body.getAttribute('style') ?? '') !== nextStyle) frame.current.body.setAttribute('style', nextStyle);
      turn(frame.current, html, way);
      drawn.current = html;
      bump((n) => n + 1);
    }
  }, [html, way]);
  const onDoc = useCallback((d: Document) => { frame.current = d; if (want.current !== undefined && want.current !== base) turn(d, want.current); drawn.current = want.current; bump((n) => n + 1); }, [base]);
  return useMemo(() => ({ html: base ?? html, onDoc, drawn: `t${tick}` }), [base, html, onDoc, tick]);
}
