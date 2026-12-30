'use client';
import { useLayoutEffect, useSyncExternalStore } from 'react';
import type { RichBlock } from '@galley/ast';
import { banned, plain } from '@/lib/doc';
import { Button, Field, Note } from '../kit';
import { NotSaved, useSpace } from '../workspace';
import { keyOf, valueAt, type Place, type Problem } from './drafts';

/** One place to type: the words in it, saved or not. Leaving the field in any way sends them, whether by a click, another section, another screen, or an answer that takes over the panel. */
export function useField<T>(at: Place) {
  const { doc, drafts } = useSpace(), key = keyOf(at), draft = useSyncExternalStore(drafts.subscribe, () => drafts.get(key), () => undefined);
  useLayoutEffect(() => () => void drafts.send(key), [drafts, key]);
  return { key, value: (draft ? draft.value : valueAt(doc, at)) as T, type: (v: T) => drafts.type(at, v), send: () => void drafts.send(key), no: draft?.no };
}
/** What a field says right now, for a preview beside it. */
export function useTyped(at: Place): string { const { doc, drafts } = useSpace(), key = keyOf(at), draft = useSyncExternalStore(drafts.subscribe, () => drafts.get(key), () => undefined); return String(draft ? draft.value : valueAt(doc, at) ?? ''); }

/** Why words were not saved, at the place they are kept, and the ways out. */
export function Unsaved({ no }: { no?: Problem }) {
  const { doc, drafts } = useSpace(); if (!no) return null; if (no.declined) return <NotSaved list={no.declined} />;
  const now = no.other ? valueAt(doc, no.place) : undefined, says = Array.isArray(now) ? plain(now as RichBlock[]) : String(now ?? '');
  return <Note tone="wait" role="alert"><p className="font-semibold">Not saved</p><p>{no.why} Your words are still here.</p>{no.other && <p className="mt-1 line-clamp-4">Saved now: {says ? `“${says}”` : 'nothing'}</p>}<div className="mt-2 flex flex-wrap gap-1.5"><Button small onClick={() => void drafts.send(no.key, true)}>{no.other ? 'Save mine on top' : 'Try again'}</Button><Button small onClick={() => drafts.drop(no.key)}>{no.other ?? 'Put the saved text back'}</Button></div></Note>;
}
/** The same for a table or another part whose fields are too small to hold a reason of their own. */
export function UnsavedIn({ at }: { at: Place }) { const { problems } = useSpace(), base = `${keyOf(at)}.`; return problems.filter((p) => p.key.startsWith(base)).map((p) => <Unsaved key={p.key} no={p} />); }

/** A line of words. It saves on blur or Enter, so each field is one undo step. */
export function Line({ at, label, max = 0, hint, disabled, long, type }: { at: Place; label: string; max?: number; hint?: string; disabled?: boolean; long?: boolean; type?: string }) {
  const { lib } = useSpace(), f = useField<string>(at), text = f.value ?? '', no = type === 'url' || f.no?.declined ? undefined : banned(text, lib.brand.prohibited), bad = f.no ? true : undefined;
  return <><Unsaved no={f.no} /><Field label={label} hint={hint} error={no} count={max ? [text.length, max] : undefined}>{(a) => (long ? <textarea {...a} aria-invalid={a['aria-invalid'] ?? bad} rows={3} className="field" value={text} disabled={disabled} onChange={(e) => f.type(e.target.value)} onBlur={f.send} /> : <input {...a} aria-invalid={a['aria-invalid'] ?? bad} type={type} className="field" value={text} disabled={disabled} onChange={(e) => f.type(e.target.value)} onBlur={f.send} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />)}</Field></>;
}
/** One cell of a table. */
export function TableCell({ at, label, disabled, strong }: { at: Place; label: string; disabled: boolean; strong?: boolean }) {
  const f = useField<string>(at); return <input aria-label={label} aria-invalid={f.no ? true : undefined} className={`field px-1.5 py-1 text-sm ${strong ? 'font-semibold' : ''}`} value={f.value ?? ''} disabled={disabled} onChange={(e) => f.type(e.target.value)} onBlur={f.send} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />;
}
