'use client';
import { useCallback, useEffect, useRef, useState } from 'react'; import { ApiError } from './api'; import type { Declined } from '@galley/governance'; import { firstChoice, type Proposal } from './suggest';
/** One request to an AI route, kept so it can be asked again. */
export interface Ask { kind: 'propose' | 'fix' | 'audiences'; body: Record<string, unknown>; said?: string }
export interface Trouble { message: string; again: boolean }
export interface Suggest { asking: Ask | null; trouble: Trouble | null; open: (Proposal & { ask: Ask }) | null; chosen: ReadonlySet<string>; setChosen: (s: Set<string>) => void; ask: (a: Ask) => Promise<void>; stop: () => void; close: () => void; stale: boolean; saving: boolean; /** What the rules turned down while saving, or null when nothing was saved. */ save: () => Promise<Declined[] | null> }
/** Like `post`, but it can be called off. */
export async function askApi<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const r = await fetch(`/api${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal }), j = (await r.json().catch(() => null)) as { data?: T; error?: { code: string; message: string; details: unknown } } | null;
  if (r.status === 401) location.assign(`/login?next=${encodeURIComponent(location.pathname)}`);
  if (!r.ok || !j?.data) throw new ApiError(r.status, j?.error?.code ?? 'ERROR', r.status === 429 ? 'That is a lot of requests in a short time. Wait a few minutes, then ask again.' : r.status === 502 ? `The writer did not answer. ${j?.error?.message ?? ''}`.trim() : j?.error?.message ?? 'Something went wrong. Try again.', j?.error?.details);
  return j.data;
}
const OLD = 'These suggestions are out of date, because the campaign changed after they were written. Ask again to get new ones.';
/** `settle` waits for saves in progress and gives the version to ask about, or null when a save failed. `commit` writes accepted changes in one save. `refresh` loads a newer version someone else saved. */
export function useSuggest(id: string, version: number | undefined, settle: () => Promise<number | null>, commit: (p: Proposal, ops: unknown[]) => Promise<Declined[]>, refresh: () => Promise<number | null>): Suggest {
  const [asking, setAsking] = useState<Ask | null>(null), [trouble, setTrouble] = useState<Trouble | null>(null), [open, setOpen] = useState<Suggest['open']>(null), [chosen, setChosen] = useState<ReadonlySet<string>>(new Set()), [late, setLate] = useState(false), [saving, setSaving] = useState(false), run = useRef<AbortController | null>(null);
  const stop = useCallback(() => { run.current?.abort(); run.current = null; setAsking(null); }, []), close = useCallback(() => { setOpen(null); setTrouble(null); }, []);
  useEffect(() => () => run.current?.abort(), []);
  useEffect(() => { if (!open?.expires_at) return; const t = setTimeout(() => setLate(true), Math.max(0, Date.parse(open.expires_at) - Date.now())); return () => clearTimeout(t); }, [open]);
  const ask = async (a: Ask) => {
    stop(); const c = new AbortController(); run.current = c; setAsking(a); setTrouble(null); setOpen(null); setLate(false);
    try {
      let v = await settle(); if (c.signal.aborted) return; if (v === null) throw new Error('Your last change was not saved, so nothing was asked. Check the page, then ask again.');
      const go = (body: object) => askApi<Proposal>(`/v1/emails/${id}/ai/${a.kind}`, { ...body, save_version: v }, c.signal);
      // The page being shown can disappear from the result, for example when its only varying section goes.
      const r = await go(a.body).catch(async (e: unknown) => { if (e instanceof ApiError && e.status === 404 && a.body.preview_variant && /audience version/.test(e.message)) { const { preview_variant: _gone, ...rest } = a.body; return go(rest); } if (e instanceof ApiError && e.code === 'VERSION_CONFLICT') { v = await refresh(); if (v !== null && !c.signal.aborted) return go(a.body); } throw e; });
      if (c.signal.aborted) return; setChosen(firstChoice(r.changes)); setOpen({ ...r, ask: a });
    } catch (e) { if (!c.signal.aborted) setTrouble({ message: (e as Error).message, again: !(e instanceof ApiError) || ![403, 422].includes(e.status) }); } finally { if (run.current === c) { run.current = null; setAsking(null); } }
  };
  const save = async () => {
    if (!open) return null; setSaving(true); setTrouble(null);
    try { const no = await commit(open, open.changes.filter((c) => chosen.has(c.id)).map((c) => c.op)); setOpen(null); return no; }
    catch (e) { const x = e instanceof ApiError ? e : null; if (x?.status === 409) { setLate(true); if (x.code === 'VERSION_CONFLICT') void refresh(); setTrouble({ message: x.code === 'INVALID_STATE' ? x.message : OLD, again: true }); } else setTrouble({ message: x?.status === 403 ? `These could not be saved. ${x.message}` : (e as Error).message, again: false }); return null; } finally { setSaving(false); }
  };
  return { asking, trouble, open, chosen, setChosen, ask, stop, close, stale: !!open && (late || (version !== undefined && version !== open.save_version)), saving, save };
}
