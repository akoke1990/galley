'use client';
import { useEffect, useRef, useState } from 'react';
import type { Declined } from '@galley/governance';
import { langName } from '@/lib/lang';
import { choose, type Change, type Target, type Writer } from '@/lib/suggest';
import { askApi } from '@/lib/use-suggest';
import { Icon } from '../icons';
import { Button, Check, Note, Panel, SaveDock, Tag, Text, Working, useAction, useToast } from '../kit';
import { Flags, Wrote } from '../suggest';
import { useSpace } from '../workspace';

interface Long { target: Target; sourceChars: number; translatedChars: number; ratio: number; maxChars?: number; severity: 'high' | 'medium'; reason: 'expansion_ratio' | 'near_max_chars' | 'button_mobile_wrap' }
interface Term { source: string; expected: string; target: Target; matched: boolean }
interface Answer {
  proposal: string | null; save_version: number; writer: Writer; changes: Change[];
  /** Changes to copy nobody has translated yet. The others would replace somebody's work. */ untranslated: string[];
  refused: (Declined & { target: Target | null })[]; cannot: string[]; expansion_flags: Long[]; glossary_checks: Term[]; disclaimer_review: { notes: { message: string }[] };
}
/** Whether the words still fit, for the parts where they might not. Longer alone is normal, so it is mentioned only when nothing more useful is known. */
const fit = (list: Long[]) => {
  const has = (r: Long['reason']) => list.find((f) => f.reason === r), full = has('near_max_chars'), long = has('expansion_ratio');
  return [full && `Nearly full: ${full.translatedChars} of ${full.maxChars} characters.`, has('button_mobile_wrap') && 'May take two lines on a phone.', !full && long?.severity === 'high' && `${Math.round((long.ratio - 1) * 100)}% longer than the original.`].filter((x): x is string => !!x);
};

/** AI drafts a translation of this version. A person picks what to keep, and only that is saved. */
export function TranslatePanel({ from, next, onSaved }: { /** The original's language. */ from: string; /** Whether this is the next thing to do here. */ next: boolean; onSaved: () => Promise<unknown> }) {
  const { email, approvalLocked, unlockApproved, commit } = useSpace(), { busy, run } = useAction(), toast = useToast(), to = email.lang;
  const [terms, setTerms] = useState<{ source: string; target: string }[]>([]), [got, setGot] = useState<Answer | null>(null), [on, setOn] = useState<ReadonlySet<string>>(new Set()), [declined, setDeclined] = useState<Declined[]>([]);
  const asked = useRef<AbortController | null>(null), head = useRef<HTMLHeadingElement>(null); useEffect(() => () => asked.current?.abort(), []); useEffect(() => { if (got) head.current?.focus(); }, [got]);
  const ask = () => run('ask', async () => {
    const c = new AbortController(), glossary = terms.map((t) => ({ source: t.source.trim(), target: t.target.trim() })).filter((t) => t.source && t.target); asked.current = c; setGot(null); setDeclined([]);
    try { const a = await askApi<Answer>(`/v1/emails/${email.id}/ai/localize`, { target_lang: to, save_version: email.save_version, ...(glossary.length ? { glossary } : {}) }, c.signal); setGot(a); setOn(new Set(a.changes.filter((x) => a.untranslated.includes(x.id) && !x.flags.length).map((x) => x.id))); } catch (e) { if (!c.signal.aborted) throw e; }
  });
  const save = () => run('save', async () => {
    if (!got?.proposal || (approvalLocked && !(await unlockApproved()))) return; const n = on.size, no = await commit(got as { save_version: number; proposal: string }, got.changes.filter((c) => on.has(c.id)).map((c) => c.op));
    setGot(null); setDeclined(no); await onSaved(); if (n > no.length) toast(`${n - no.length} ${n - no.length === 1 ? 'translation' : 'translations'} saved. You can undo this in Build.`, 'go');
  });
  const stale = !!got && got.save_version !== email.save_version, all = got?.changes ?? [], kept = all.filter((c) => !got!.untranslated.includes(c.id)).length, turned = (list: { message: string; target?: Target | null }[]) => <ul className="mt-1 list-disc space-y-1 pl-4">{list.map((d, i) => <li key={i}>{d.target ? `${d.target.label}: ` : ''}{d.message}</li>)}</ul>;
  return <Panel title="Translate with AI"><div className="space-y-4">
    <p className="text-soft">Galley suggests {langName(to)} for each part, and you choose what to keep. Numbers, links and merge tags stay as they are.</p>
    <details className="group/fold rounded-ctl bg-well" open={terms.length > 0 || undefined}><summary className="flex min-h-10 list-none items-center justify-between gap-3 rounded-ctl px-3.5 text-sm font-semibold hover:bg-desk [&::-webkit-details-marker]:hidden"><span>Words to translate one way{terms.length > 0 && ` (${terms.length})`}</span><Icon n="chevron" size={14} className="text-soft transition-transform duration-150 group-open/fold:rotate-180" /></summary>
      <div className="space-y-3 px-3.5 pt-1 pb-3.5"><p className="text-sm text-soft">For product names and terms your company always translates the same way.</p>{terms.map((t, i) => { const set = (x: Partial<typeof t>) => setTerms((l) => l.map((y, n) => (n === i ? { ...y, ...x } : y))); return <div key={i} className="grid items-end gap-2 sm:grid-cols-[1fr_1fr_auto]"><Text label={`Word ${i + 1} in the original`} lang={from} autoFocus={!t.source} value={t.source} onChange={(e) => set({ source: e.target.value })} /><Text label={`Always as`} aria-label={`Word ${i + 1}, always as`} lang={to} value={t.target} onChange={(e) => set({ target: e.target.value })} /><Button look="quiet" onClick={() => setTerms((l) => l.filter((_, n) => n !== i))}>Remove</Button></div>; })}<Button small icon="plus" onClick={() => setTerms((l) => [...l, { source: '', target: '' }])}>Add a word</Button></div></details>
    {!got && <Button look={next ? 'main' : 'plain'} icon="spark" busy={busy === 'ask'} onClick={() => void ask()}>Suggest translations</Button>}
    {busy === 'ask' && <Working what={`Translating into ${langName(to)}`} action={<Button small onClick={() => asked.current?.abort()}>Stop</Button>}>Every suggestion is checked against the brand rules before you see it.</Working>}
    {declined.length > 0 && <Note tone="stop" role="alert"><p className="font-semibold">{declined.length} not saved</p>{turned(declined)}</Note>}
    {got && <section aria-label="Suggested translations" className="space-y-4 border-t border-line pt-4">
      <div className="space-y-1"><h3 ref={head} tabIndex={-1} className="font-semibold outline-none">{all.length ? `${all.length} suggested ${all.length === 1 ? 'translation' : 'translations'}` : 'Nothing to suggest'}</h3><Wrote w={got.writer}>{all.length > 0 && 'Nothing is saved until you save it.'}</Wrote></div>
      {stale && <Note tone="wait" role="alert">This version changed after these were written. Ask again to get new ones.</Note>}
      {kept > 0 && <Note>{kept === 1 ? 'One part has' : `${kept} parts have`} been translated already. Those are not ticked, so your words stay.</Note>}
      {got.cannot.length > 0 && !got.writer.sample && <Note>{got.cannot.length === 1 ? got.cannot[0] : <ul className="list-disc space-y-1 pl-4">{got.cannot.map((c, i) => <li key={i}>{c}</li>)}</ul>}</Note>}
      {all.length > 1 && <div className="flex flex-wrap gap-2"><Button small onClick={() => setOn(new Set(all.map((c) => c.id)))}>Tick all</Button><Button small onClick={() => setOn(new Set())}>Tick none</Button></div>}
      {all.length > 0 && <ul className="divide-y divide-line border-y border-line">{all.map((c) => { const same = (t: Target | null) => t?.label === c.target.label, tight = fit(got.expansion_flags.filter((f) => same(f.target))), missed = got.glossary_checks.filter((g) => !g.matched && same(g.target));
        return <li key={c.id} className="grid gap-x-6 gap-y-2 py-4 sm:grid-cols-2"><div className="flex flex-wrap items-center gap-x-3 gap-y-1 sm:col-span-2"><Check label={<span className="font-semibold">{c.target.label}</span>} checked={on.has(c.id)} onChange={(x) => setOn((s) => choose(all, s, c.id, x))} />{!got.untranslated.includes(c.id) && <Tag>Already translated</Tag>}</div>
          <p lang={got.untranslated.includes(c.id) ? from : to} className="text-sm break-words whitespace-pre-line text-soft"><span className="sr-only">Now: </span>{c.before || 'Empty'}</p><p lang={to} className="break-words whitespace-pre-line"><span className="sr-only">Suggested: </span>{c.after}</p>
          {(c.flags.length > 0 || tight.length > 0 || missed.length > 0) && <div className="space-y-1.5 sm:col-span-2"><Flags list={c.flags} />{[...missed.map((g) => `“${g.source}” should be “${g.expected}” here.`), ...tight].map((t) => <p key={t} className="flex gap-1.5 text-sm text-wait"><Icon n="alert" size={14} className="mt-0.5" />{t}</p>)}</div>}</li>; })}</ul>}
      {got.refused.length > 0 && <Note tone="stop"><p className="font-semibold">{got.refused.length} left out, because a rule turned {got.refused.length === 1 ? 'it' : 'them'} down</p>{turned(got.refused)}</Note>}
      {got.disclaimer_review.notes.length > 0 && <Note tone="wait"><p className="font-semibold">Legal text is not translated here</p><ul className="mt-1 list-disc space-y-1 pl-4">{got.disclaimer_review.notes.map((n, i) => <li key={i}>{n.message}</li>)}</ul></Note>}
      <SaveDock dirty={false} note={`${on.size} of ${all.length} ticked`}><Button look="quiet" onClick={() => setGot(null)}>Discard</Button>{stale || !all.length ? <Button look="main" busy={busy === 'ask'} onClick={() => void ask()}>Ask again</Button> : <Button look="main" busy={busy === 'save'} disabled={!on.size} onClick={() => void save()}>{on.size ? `Save ${on.size} ${on.size === 1 ? 'translation' : 'translations'}` : 'Save translations'}</Button>}</SaveDock>
    </section>}
  </div></Panel>;
}
