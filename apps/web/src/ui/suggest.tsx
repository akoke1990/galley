'use client';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'; import type { Variant } from '@galley/ast'; import type { Declined } from '@galley/governance';
import { morph } from '@/lib/motion'; import { choose, compose, isSetup, spot, wordDiff, type Change, type Flag, type Proposal, type Writer } from '@/lib/suggest'; import type { Suggest } from '@/lib/use-suggest'; import { prefillAsk } from './ask'; import type { Mark, Sel } from './builder/canvas'; import { Icon } from './icons'; import { Button, ChangeRow, Note, Pin, Segmented, Working, useToast } from './kit'; import { useWide } from '@/lib/wide'; import { useSpace } from './workspace';
type Open = NonNullable<Suggest['open']>;
const KIND: Record<Flag['kind'], string> = { number: 'number', percentage: 'percentage', price: 'price', date: 'date', claim: 'claim', name: 'name' };
/** Facts a suggestion brought in or lost. Red and first, because this is what a tired reader misses. */
export const Flags = ({ list }: { list: Flag[] }) => (list.length ? <ul className="order-first space-y-1.5">{list.map((f, i) => <li key={i} className="flex gap-2 rounded-ctl bg-stop-wash px-3 py-2 text-sm shadow-[inset_3px_0_0_var(--color-stop)]"><Icon n="alert" size={15} className="mt-0.5 text-stop" /><span><strong className="block text-stop">{f.type === 'added' ? 'New' : 'Missing'} {KIND[f.kind]}: {f.text}</strong>{f.message}</span></li>)}</ul> : null);
/** A rewrite with only the changed words marked, read out as two whole sentences. */
export function Diff({ before, after }: { before: string; after: string }) { const d = wordDiff(before, after); return <p className="text-[1.0625rem] leading-relaxed break-words whitespace-pre-line"><span className="sr-only">Now: {before || 'empty'}. Suggested: {after || 'nothing'}.</span><span aria-hidden>{(d ?? [{ t: before, k: 'out' as const }, { t: after, k: 'in' as const }]).map((x, i) => (!x.t ? null : x.k === 'same' ? <span key={i}>{x.t}</span> : x.k === 'out' ? <del key={i} className="text-soft decoration-soft/70">{x.t}</del> : <ins key={i} className={`rounded-[5px] bg-act-wash box-decoration-clone px-1 py-0.5 font-semibold text-act-dark ${d ? '' : 'mt-1.5 block w-fit'}`}>{x.t}</ins>))}</span></p>; }
/** The writer's name, and the plain truth when it is the built-in stand-in. */
export const Wrote = ({ w, children }: { w: Writer; children?: ReactNode }) => <p className="text-sm text-soft">{w.sample ? 'From the built-in sample writer, which follows set patterns and understands little. ' : `Written by ${w.label}. `}{children}</p>;
const propOf = (c: Change) => { const o = c.op as { background?: string; variation?: string; patch?: { visible?: boolean; style?: Record<string, unknown> } }; return o.background ? 'background' : o.variation !== undefined ? 'style' : o.patch?.visible !== undefined ? 'shown or hidden' : ({ color: 'text color', fontSize: 'size', background: 'fill color', align: 'alignment' } as Record<string, string>)[Object.keys(o.patch?.style ?? {})[0] ?? ''] ?? 'style'; };
const whereOf = (c: Change) => (c.kind === 'style' ? `${c.target.label}, ${propOf(c)}` : c.kind === 'module' ? (c.op.op === 'add_module' ? 'New section' : c.op.op === 'delete_module' ? 'Section removed' : `${c.target.label}, moved`) : c.target.label);
function What({ c }: { c: Change }) { return c.kind === 'module' || c.kind === 'style' ? <p className="flex flex-wrap items-center gap-x-2 text-[1.0625rem]">{c.before && <><span className="sr-only">Now: </span><del className="text-soft decoration-soft/70">{c.before}</del></>}{c.after && <><span className="sr-only">Suggested: </span><ins className="rounded-[5px] bg-act-wash px-1.5 py-0.5 font-semibold text-act-dark">{c.after}</ins></>}</p> : <Diff before={c.before} after={c.after} />; }

function refinePromptForChange(c: Change, said?: string): { label: string; prompt: string } {
  const dropped = c.flags.filter((f) => f.type === 'dropped').map((f) => `"${f.text}"`);
  const added = c.flags.filter((f) => f.type === 'added').map((f) => `"${f.text}"`);
  const place = whereOf(c);
  if (dropped.length) {
    return {
      label: 'Retry keeping facts',
      prompt: `${said ? `${said}. ` : ''}Rewrite ${place} while keeping ${dropped.join(' and ')}.`,
    };
  }
  return {
    label: 'Adjust this',
    prompt: `${said ? `${said}. ` : ''}Rewrite ${place} without introducing ${added.join(' and ')}.`,
  };
}

function refinePromptForRefused(d: Declined & { target: Proposal['refused'][number]['target']; text?: string }): string {
  const where = d.target?.label ? ` in ${d.target.label}` : '';
  if (d.rule === 'prohibited-term' && typeof d.allowed === 'string' && d.allowed) {
    return `Rewrite${where} using "${d.allowed}" instead of "${String(d.attempted ?? '')}".`;
  }
  if (d.rule === 'max-chars' && typeof d.allowed === 'number') {
    return `Shorten${where} to under ${d.allowed} characters.`;
  }
  return `Adjust${where} so it satisfies: ${d.message}`;
}

const arrive = (el: HTMLElement | null) => el?.focus({ preventScroll: true });
/** Draws the open suggestions on the page itself: chosen changes in place, each one numbered, with a way back to the page as it is. */
export function useProof(html: string | undefined, only: Suggest['open'], active: string | null, setActive: (id: string | null) => void, v: Variant) {
  const { doc, suggest: { chosen, setChosen } } = useSpace(), wide = useWide(), [mode, setMode] = useState<'before' | 'after'>('after'), [base, setBase] = useState(html), [tick, bump] = useState(0), frame = useRef<Document | null>(null), drawn = useRef<string | undefined>(undefined), from = useRef(html), sent = useRef(html);
  const fits = !!only?.preview && only.preview.variant === v.key, made = useMemo(() => (only && html && fits ? compose(html, only.preview!.html, doc, only.doc, only.changes, chosen, v) : null), [only, html, fits, doc, chosen, v]);
  const want = only && mode === 'after' && made ? made.html : html;
  useEffect(() => { if (!want) return; const put = (x: string) => { sent.current = x; setBase(x); }; if (from.current !== html) { from.current = html; put(want); return; } if (want === drawn.current || !frame.current) return; if (morph(frame.current, want)) { drawn.current = want; bump((n) => n + 1); } else if (sent.current !== want) put(want); }, [want, html, tick]);
  const onDoc = useCallback((d: Document) => { frame.current = d; drawn.current = sent.current; bump((n) => n + 1); }, []);
  const ids = useMemo(() => new Set([...(want ?? '').matchAll(/data-g-mod="(\d+)"/g)].map((m) => Number(m[1]))), [want]), here = (c: Change) => !c.target.audienceId || Object.values(v.selection).includes(c.target.audienceId), where = (c: Change) => (here(c) ? spot(c, doc, ids) : null), list = only?.changes ?? [], now = list.find((c) => c.id === active), at = now && where(now);
  const marks: Mark[] = list.flatMap((c, i) => { const s = where(c); return s ? [{ ...s, n: i + 1, tone: !chosen.has(c.id) ? 'skip' as const : c.flags.length ? 'stop' as const : 'pencil' as const, label: `Change ${i + 1}: ${whereOf(c)}`, ring: c.id !== active }] : []; });
  const pick = (s: Sel | null) => { const all = s ? list.filter((c) => { const x = where(c); return x?.moduleId === s.moduleId && (s.elementId === undefined || x.elementId === undefined || x.elementId === s.elementId); }) : []; setActive((all[all.findIndex((c) => c.id === active) + 1] ?? all[0])?.id ?? null); }, n = now ? list.indexOf(now) : -1;
  // Beside a visible list the change is only marked. Where the list is on another screen, the choice has to be here.
  const callout = now && at && !wide ? { at, body: <div key={now.id} ref={arrive} tabIndex={-1} role="group" aria-label={`Change ${n + 1} on the page`} className="outline-none w-[21rem] max-w-[80vw] space-y-2.5 rounded-2xl bg-sheet p-3.5 text-sm shadow-lift motion-safe:animate-pop"><Flags list={now.flags} /><What c={now} /><div className="flex items-center gap-1.5"><Button small look={chosen.has(now.id) || now.flags.length ? 'plain' : 'main'} onClick={() => setChosen(choose(list, chosen, now.id, !chosen.has(now.id)))}>{chosen.has(now.id) ? 'Skip this' : 'Accept this'}</Button><span className="flex-1" />{list.length > 1 && <Button small look="quiet" onClick={() => setActive(list[(n + 1) % list.length]!.id)}>Next<Icon n="right" size={13} /></Button>}<Button small look="quiet" onClick={() => { setActive(null); const row = document.querySelector<HTMLElement>(`[data-row="${now.id}"] button`); (row?.offsetParent ? row : document.querySelector<HTMLElement>(`button[aria-label^="Change ${n + 1}:"]`))?.focus({ preventScroll: true }); }}>Close</Button></div></div> } : undefined;
  const say = !only || !only.changes.length ? null : !only.preview ? 'The result is not drawn here. Each change is marked where it would go.' : !fits ? `The result is drawn for ${only.preview.label}. Show that audience to see it.` : !made ? 'This page could not show the changes one by one. Each is marked where it would go.' : made.rough ? 'Part of this choice cannot be drawn on its own, so the page is close but not exact.' : null;
  // Changes for an audience whose version is not the one drawn.
  const away = only && list.length > 0 && !list.some((c) => here(c)) ? list[0]!.target : null;
  return { away: away?.audienceId ? { id: away.audienceId, name: away.audience! } : null, html: base ?? html, onDoc, marks, callout, pick, selected: at ?? null, drawn: `${tick}`, mode, setMode, say, inbox: list.filter((c) => c.target.setting) };
}
export const Compare = ({ p }: { p: ReturnType<typeof useProof> }) => <Segmented label="Compare" value={p.mode} onChange={p.setMode} options={[{ value: 'before', label: 'Before' }, { value: 'after', label: 'After' }]} />;
/** What the page cannot show, and the way to see it. */
export function Aside({ p }: { p: ReturnType<typeof useProof> }) {
  const { email, setAudience, suggest: { open, ask } } = useSpace(), v = p.away && email.variants.find((x) => Object.values(x.selection).includes(p.away!.id)); if (!open) return null;
  if (p.away) return <div role="note" className="mx-auto mb-4 flex max-w-[40rem] flex-wrap items-center justify-between gap-3 rounded-xl bg-sheet px-4 py-3 text-sm shadow-sheet"><span className="min-w-0 flex-1">These changes are for <strong>{p.away.name}</strong>, which is not the version shown here.</span>{v && open.ask.kind === 'propose' && <Button small onClick={() => { setAudience(v.key); void ask({ ...open.ask, body: { ...open.ask.body, preview_variant: v.key, target: { ...(open.ask.body.target as object | undefined), audience: p.away!.id } } }); }}>Ask again for {p.away.name}</Button>}</div>;
  return p.say ? <p role="note" className="mx-auto mb-4 max-w-[40rem] text-center text-sm text-soft">{p.say}</p> : null;
}
/** Subject and preheader have no place on the page, so they are shown where they will be read. */
export function Inbox({ p }: { p: ReturnType<typeof useProof> }) { const { doc, suggest: { open, chosen } } = useSpace(); if (!p.inbox.length || !open) return null; const text = (k: 'subject' | 'preheader' | 'title') => { const c = p.inbox.find((x) => x.target.setting === k); return c && p.mode === 'after' && chosen.has(c.id) ? c.after : doc.settings[k]; }, row = (k: 'subject' | 'preheader' | 'title', none: string, look: string) => { const c = p.inbox.find((x) => x.target.setting === k); return <p className={`flex items-center gap-2 ${look}`}><span className="min-w-0 flex-1 truncate">{text(k) || none}</span>{c && <Pin n={open.changes.indexOf(c) + 1} />}</p>; };
  return <div aria-label="In the inbox" role="group" className="mx-auto mb-5 max-w-[40rem] space-y-1 rounded-xl bg-sheet px-4 py-3 shadow-sheet"><p className="text-xs text-soft">In the inbox</p>{doc.channel === 'email' ? <>{row('subject', 'No subject line yet', 'font-bold')}{row('preheader', 'No preheader yet', 'text-sm text-soft')}</> : row('title', 'No title yet', 'font-bold')}</div>; }

const lone = (d: Declined & { text?: string }) => d.code === 'LOCKED_CONTENT';
/** Suggestions the rules turned down, and parts nobody could do. */
export function TurnedDown({ p, onRefine }: { p: Proposal; /** Pre-fills Ask Galley with a follow-up prompt. */ onRefine?: (prompt: string) => void }) {
  return <>{p.refused.length > 0 && <section className="space-y-3"><h3 className="text-sm font-semibold text-stop">{p.refused.length} not allowed by a rule</h3><ul className="space-y-4">{p.refused.map((d, i) => <li key={i} className={`rounded-xl px-3.5 py-3 ${lone(d) ? 'bg-wait-wash' : 'bg-stop-wash'}`}><ChangeRow where={d.target?.label} why={<>{lone(d) && <Icon n="lock" size={13} className="mr-1.5 inline text-wait" />}{d.message}</>} {...(!lone(d) && (d.text || typeof d.attempted === 'string') ? { before: (d.text ?? String(d.attempted)).replace(/^#+ /, '') } : {})}>{onRefine && !lone(d) && <div className="pt-1"><Button small look="quiet" icon="spark" className="-ml-2" onClick={() => onRefine(refinePromptForRefused(d))}>Adjust this</Button></div>}</ChangeRow></li>)}</ul></section>}
    {p.cannot.length > 0 && <section className="space-y-1.5"><h3 className="text-sm font-semibold">Not done</h3><ul className="space-y-1.5 text-sm text-ink-2">{p.cannot.map((x, i) => <li key={i} className="flex gap-2"><span aria-hidden className="mt-[0.55rem] h-px w-2.5 shrink-0 bg-edge" />{x}</li>)}</ul></section>}</>;
}
/** What the checks say with everything accepted. The server ran them; nothing here is estimated. */
function Proven({ p, all }: { p: Open; all: boolean }) {
  const { before: a, after: b, introduced } = p.quality; if (p.ask.kind !== 'fix' && a.blocking === b.blocking && !introduced.length) return null;
  return <section aria-label="Check result" className="rounded-sheet bg-act-wash p-4"><p className="flex items-baseline gap-3"><span className="sr-only">{a.blocking} to fix now, {b.blocking} with every suggestion.</span><span aria-hidden className="title text-4xl text-soft line-through decoration-2">{a.blocking}</span><Icon n="send" size={18} className="self-center text-act" /><span aria-hidden className="title text-5xl text-act-dark">{b.blocking}</span><span className="text-sm font-semibold">to fix before review</span></p><p className="mt-1.5 text-sm">{all ? 'Every check was run on the page with these changes in it.' : 'That counts every suggestion. You left some out, so the result will differ.'}</p>{introduced.length > 0 && <ul className="mt-2 space-y-1 text-sm text-stop">{introduced.map((x, i) => <li key={i} className="flex gap-2"><Icon n="alert" size={14} className="mt-0.5" />New issue: {x.message}</li>)}</ul>}</section>;
}
/** The one place suggestions are saved from, and everything a person should know before they do. */
export function SaveBar({ said, onSay, onSaved, className = '' }: { said: string; onSay: (s: string) => void; onSaved?: (kind: string) => void; className?: string }) {
  const { email, suggest } = useSpace(), { open, chosen, setChosen, save, saving, ask, trouble } = suggest, toast = useToast(); if (!open) return null;
  const list = open.changes.filter((c) => !isSetup(c)), n = list.length, k = list.filter((c) => chosen.has(c.id)).length, all = n > 0 && k === n, stale = suggest.stale && !saving, flagged = list.filter((c) => c.flags.length), out = flagged.filter((c) => !chosen.has(c.id)).length, ends = open.ends_review || email.status !== 'draft';
  if (!n && !stale && !trouble) return null;
  return <footer className={`sticky bottom-0 z-10 space-y-3 bg-sheet px-5 py-4 shadow-[0_-1px_0_var(--color-line),0_1.25rem_0_var(--color-sheet)] max-md:px-4 ${className}`}>{stale ? <Note tone="wait" role="alert">{trouble?.message ?? (open.save_version === email.save_version ? 'These suggestions are more than an hour old. Ask again to get new ones.' : 'The campaign changed after these were written, so they can no longer be saved. Ask again to get new ones.')}</Note> : trouble ? <Note tone="stop" role="alert">{trouble.message}</Note> : null}
    {!stale && flagged.length > 0 && <p className="text-sm">{out ? <><strong>{out} left out</strong> because {out === 1 ? 'it adds or loses' : 'they add or lose'} a fact. Read {out === 1 ? 'it' : 'them'} first.</> : 'You accepted a new or missing fact. Make sure it is right.'}</p>}{!stale && n > 0 && ends && <Note tone="wait">{email.status === 'approved' ? 'Everyone has signed this version.' : 'This version is in review.'} Saving ends the review, and every stage has to sign again.</Note>}
    <p role="status" className="text-sm text-soft empty:hidden">{said}</p>
    {stale ? <Button look="main" onClick={() => void ask(open.ask)}>Ask again</Button> : n > 0 && <div className="flex flex-wrap gap-2"><Button look="main" icon="check" className="flex-1" busy={saving} disabled={!k} onClick={() => void save().then((no) => { if (!no) return; if (no.length) toast(`Not everything was saved. The rules turned down ${no.length} ${no.length === 1 ? 'part' : 'parts'}.`, 'stop'); else toast(`${k} ${k === 1 ? 'change' : 'changes'} saved. You can undo ${k === 1 ? 'it' : 'them'} in Build.`, 'go'); onSaved?.(open.ask.kind); suggest.close(); refocus(); })}>{all ? `Accept all ${n}` : `Accept chosen (${k})`}{ends && ' and end the review'}</Button>{!all && <Button onClick={() => { setChosen(new Set(open.changes.filter((c) => !isSetup(c) || open.changes.some((x) => x.requires.includes(c.id))).map((c) => c.id))); onSay(`All ${n} chosen.`); }}>Choose all</Button>}</div>}</footer>;
}
const refocus = () => requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-return]')?.focus({ preventScroll: true }));
/** Chooses or leaves out one change, and says what else that brought along. */
export function useChoice() {
  const { suggest: { open, chosen, setChosen } } = useSpace(), [said, setSaid] = useState(''), list = open?.changes ?? [], no = (id: string) => list.findIndex((c) => c.id === id) + 1;
  const set = (id: string, on: boolean) => { const next = choose(list, chosen, id, on), also = list.filter((c) => c.id !== id && !isSetup(c) && next.has(c.id) !== chosen.has(c.id)).map((c) => no(c.id)); setChosen(next); setSaid(also.length ? `${on ? 'Also accepted' : 'Also skipped'}: change ${also.join(', ')}, because ${on ? `change ${no(id)} needs it` : `it needs change ${no(id)}`}.` : `${list.filter((c) => !isSetup(c) && next.has(c.id)).length} of ${list.filter((c) => !isSetup(c)).length} chosen.`); };
  return { said, setSaid, set, no, list };
}
/** The list beside the page: every change with its own yes or no, then one save. */
export function Ledger({ active, onActive, onSaved, onPick }: { active: string | null; onActive: (id: string | null) => void; onSaved?: (kind: string) => void; onPick?: (s: Sel, variants: string[]) => void }) {
  const { suggest, canEdit, email } = useSpace(), wide = useWide(), { open, chosen, close } = suggest, { said, setSaid, set, no, list } = useChoice(), head = useRef<HTMLHeadingElement>(null), rows = useRef<HTMLOListElement>(null);
  // On a small screen this panel is brought forward a moment after it is made, and a hidden heading cannot take focus, so it tries for a few frames.
  useEffect(() => { let t = 0, tries = 0; const go = () => { head.current?.focus({ preventScroll: true }); if (document.activeElement !== head.current && ++tries < 30) t = requestAnimationFrame(go); else if (innerWidth < 1024) scrollTo(0, 0); }; go(); return () => cancelAnimationFrame(t); }, []); useEffect(() => { if (active) rows.current?.querySelector(`[data-row="${active}"]`)?.scrollIntoView({ block: 'nearest' }); }, [active]);
  // Choosing a mark on the page goes to its row. Choosing from the list stays put.
  useEffect(() => { const li = active && wide ? rows.current?.querySelector<HTMLElement>(`[data-row="${active}"]`) : null; if (li && !li.contains(document.activeElement)) li.focus({ preventScroll: true }); }, [active, wide]); if (!open) return null;
  const n = list.length, all = n > 0 && chosen.size === n, person = open.issues?.filter((i) => i.outcome === 'needs_person') ?? [], solves = (c: Change) => open.issues?.filter((i) => i.changes.includes(c.id)) ?? [], solved = (x: { changes: string[] }) => x.changes.every((id) => chosen.has(id));
  const refine = canEdit && email.channel !== 'signature' ? (prompt: string) => { prefillAsk(prompt); close(); } : undefined;
  return <section aria-label="Suggested changes" className="flex min-h-full flex-col"><div className="flex-1 space-y-5 pb-5"><header className="space-y-1.5"><div className="flex items-start justify-between gap-2"><h2 ref={head} tabIndex={-1} className="title text-2xl outline-none">{n ? `${n} suggested ${n === 1 ? 'change' : 'changes'}` : 'No changes to suggest'}</h2><Button small look="quiet" className="-mr-2" onClick={() => { close(); refocus(); }}>{n ? 'Discard' : 'Close'}</Button></div>{open.ask.said && <p className="line-clamp-3 text-sm text-ink-2" title={open.ask.said}>You asked: “{open.ask.said}”</p>}<Wrote w={open.writer}>{n > 0 && 'Nothing is saved until you accept it.'}</Wrote></header>
      {open.ask.kind === 'fix' && <Proven p={open} all={all} />}
      {n > 0 && <ol ref={rows} className="divide-y divide-line">{list.map((c, i) => { const on = chosen.has(c.id), chip = c.flags.length > 0 && refine ? refinePromptForChange(c, open.ask.said) : null; return <li key={c.id} data-row={c.id} tabIndex={-1} className={`-mx-2 rounded-lg px-2 py-4 outline-none transition-colors duration-150 ${active === c.id ? 'bg-well shadow-[inset_3px_0_0_var(--color-act)]' : ''}`}><ChangeRow n={i + 1} tone={c.flags.length ? 'stop' : 'act'} {...(c.target.setting ? {} : { onPin: () => onActive(c.id) })} chosen={on} accept={{ label: 'Accept', run: () => set(c.id, true) }} skip={{ label: 'Skip', run: () => set(c.id, false) }}><p className="order-first text-xs font-semibold text-ink-2">{whereOf(c)}</p><Flags list={c.flags} /><What c={c} /><p className="text-sm text-soft">{c.reason}</p>{c.notes.map((x, j) => <p key={j} className="text-sm text-soft">{x}</p>)}{c.requires.length > 0 && <p className="text-sm text-soft">Needs change {c.requires.map(no).join(', ')}.</p>}{solves(c).map((x, j) => <p key={j} className={`flex gap-1.5 text-sm ${solved(x) ? 'text-go' : 'text-stop'}`}><Icon n={solved(x) ? 'check' : 'alert'} size={14} className="mt-0.5" /><span><strong>{solved(x) ? 'Fixed' : 'Not fixed'}:</strong> {x.message}</span></p>)}{chip && <div className="pt-0.5"><Button small look="quiet" icon="spark" className="-ml-2" onClick={() => refine!(chip.prompt)}>{chip.label}</Button></div>}</ChangeRow></li>; })}</ol>}
      {person.length > 0 && <section className="space-y-2"><h3 className="flex items-center gap-2 font-semibold"><Icon n="people" className="text-wait" />{person.length} {person.length === 1 ? 'needs' : 'need'} a person</h3><ul className="divide-y divide-line overflow-hidden rounded-xl shadow-[0_0_0_1px_var(--color-line)]">{person.map((x, i) => <li key={i} className="space-y-1 px-3.5 py-3 text-sm"><p className="font-medium">{x.message}</p><p className="text-soft">{x.why}</p>{onPick && x.moduleId !== undefined && <Button small look="quiet" className="-ml-2.5" onClick={() => { close(); onPick({ moduleId: x.moduleId!, ...(x.elementId ? { elementId: x.elementId } : {}) }, x.variants); }}>Close these and open it</Button>}</li>)}</ul></section>}
      {open.ask.kind !== 'fix' && <Proven p={open} all={all} />}<TurnedDown p={open} onRefine={refine} /></div>
    <SaveBar said={said} onSay={setSaid} onSaved={onSaved} className="-mx-4 !px-4 max-lg:bottom-(--tabs,3.6rem) lg:-bottom-3.5 lg:-mb-3.5" /></section>;
}
/** Waiting for an answer, or why there is none. */
export function Waiting({ kinds, what, children }: { kinds: string[]; what: string; children?: ReactNode }) {
  const { suggest: { asking, trouble, open, stop } } = useSpace(); if (asking && kinds.includes(asking.kind)) return <Working what={what} action={<Button small onClick={stop}>Cancel</Button>}>{children}</Working>;
  return trouble && !open ? <Note tone="stop" role="alert">{trouble.message}</Note> : null;
}
/** Asks for fixes to what the checks found. Shown only when there is something to fix and this person may fix it. */
export function FixButton({ variant, main }: { variant: string; /** Fixing is the next step on this screen. */ main?: boolean }) {
  const { email, canEdit, suggest } = useSpace(), n = email.qa && !email.qa.stale ? email.qa.issues.length : 0; if (!canEdit || !n) return null;
  return <div className="space-y-2.5"><Button look={main ? 'main' : 'plain'} icon="spark" className="w-full" disabled={!!suggest.asking} onClick={() => void suggest.ask({ kind: 'fix', body: { preview_variant: variant } })}>Suggest fixes</Button><Waiting kinds={['fix']} what="Working on fixes">Each fix is checked again before you see it. Nothing is saved.</Waiting></div>;
}
