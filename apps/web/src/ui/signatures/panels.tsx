'use client';
import { useMemo, useState, type ReactNode } from 'react'; import type { Element, ElementPatch, ModuleInstance, When } from '@galley/ast'; import { PERSON_FIELDS, PERSON_PHOTO, personFieldsIn, type PersonField } from '@galley/ast/person';
import { DARK_PAGE, PREVIEW_MODES, countries, countryName, labels, useSignaturePreview, type Flip } from '@/lib/signers'; import { Icon } from '../icons'; import { Button, IconButton, Note, Select, Text, useCan, LinkButton, useToast } from '../kit'; import { useSpace } from '../workspace'; import { Versions } from './versions';

/** What each detail puts into the text. Phones and addresses arrive as links, because that is what people expect of them. */
const PUT: [PersonField, string][] = [
  ['name', '{{person.name}}'], ['pronouns', ' ({{person.pronouns}})'], ['credentials', ', {{person.credentials}}'],
  ['title', '{{person.title}}'], ['department', '{{person.department}}'], ['license', '{{person.license}}'],
  ['email', '<a href="mailto:{{person.email}}">{{person.email}}</a>'], ['phone', '<a href="tel:{{person.phone}}">{{person.phone}}</a>'],
  ['mobile', '<a href="tel:{{person.mobile}}">{{person.mobile}}</a>'], ['office', '{{person.office}}'], ['address', '{{person.address}}'],
  ['booking', '<a href="{{person.booking}}">Book a time with me</a>'], ['calendarLabel', '{{person.calendarLabel}}'],
  ['linkedin', '<a href="{{person.linkedin}}">LinkedIn</a>'], ['website', '<a href="{{person.website}}">Website</a>'],
  ['twitter', '<a href="{{person.twitter}}">X</a>'], ['github', '<a href="{{person.github}}">GitHub</a>'],
];
/** Writes a person's detail into the text where the cursor is. */
export const Details = (put: (html: string) => void) => <div className="border-t border-line bg-well px-2 pt-1.5 pb-2 rounded-b-ctl"><p className="px-1 pb-1 text-xs text-soft">Add a detail from each person</p><div role="toolbar" aria-label="Details" className="flex flex-wrap gap-1">{PUT.map(([k, html]) => <button key={k} type="button" onMouseDown={(e) => { e.preventDefault(); put(html); }} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); put(html); } }} className="min-h-8 rounded-md bg-sheet px-2 text-sm shadow-ctl hover:bg-act-wash hover:text-act-dark">{PERSON_FIELDS[k]}</button>)}</div></div>;

const OWN = {
  '{{person.booking}}': 'Their booking link',
  '{{person.linkedin}}': 'Their LinkedIn page',
  '{{person.website}}': 'Their website',
  '{{person.twitter}}': 'Their X / Twitter page',
  '{{person.github}}': 'Their GitHub profile',
  'mailto:{{person.email}}': 'Their email address',
  'tel:{{person.phone}}': 'Their phone',
} as Record<string, string>;
/** A link is the same for everyone, or each person's own. Someone without that detail gets no link and no gap. */
export function LinkFrom({ value, disabled, onSave, children }: { value: string; disabled?: boolean; onSave: (v: string) => void; children: ReactNode }) {
  const own = value in OWN; return <><Select label="Link goes to" value={own ? value : ''} disabled={disabled} onChange={(v) => onSave(v || 'https://')} options={[{ value: '', label: 'The same address for everyone' }, ...Object.entries(OWN).map(([v, label]) => ({ value: v, label }))]} />{!own && children}</>;
}
export function PhotoFrom({ el, disabled, save }: { el: Extract<Element, { type: 'image' }>; disabled: boolean; save: (p: ElementPatch) => void }) {
  return el.src === PERSON_PHOTO ? <Note>Each person’s own photo goes here. Someone without one gets no picture and no gap.</Note> : disabled ? null : <Button small look="quiet" onClick={() => save({ src: PERSON_PHOTO, alt: 'Photo of {{person.name}}' })}>Use each person’s photo here</Button>;
}

const DAY = (d: string) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`));
/** In a few words, who sees a part and when. */
export const whenText = (w?: When) => (!w ? '' : [w.countries?.length ? w.countries.map(countryName).join(', ') : w.others ? 'Everywhere else' : '', w.from && w.to ? `${DAY(w.from)} to ${DAY(w.to)}` : w.from ? `From ${DAY(w.from)}` : w.to ? `Until ${DAY(w.to)}` : ''].filter(Boolean).join(', '));
/** Chosen entries as removable words, with a list to add from. */
export function Choices({ label, value, options, onChange, disabled, hint, empty }: { label: string; value: string[]; options: { value: string; label: string }[]; onChange: (v: string[]) => void; disabled?: boolean; hint?: string; /** Said when nothing is chosen. */ empty: string }) {
  const name = (v: string) => options.find((o) => o.value === v)?.label ?? v;
  return <div className="min-w-0 space-y-2"><Select label={label} hint={hint} value="" disabled={disabled} onChange={(c) => c && onChange([...value, c])} options={[{ value: '', label: value.length ? 'Add another' : empty }, ...options.filter((o) => !value.includes(o.value))]} />{value.length > 0 && <ul className="flex flex-wrap gap-1.5">{value.map((c) => <li key={c} className="flex max-w-full items-center gap-1 rounded-full bg-act-wash py-0.5 pr-1 pl-3 text-sm text-act-dark"><span className="min-w-0 truncate">{name(c)}</span><button type="button" aria-label={`Remove ${name(c)}`} disabled={disabled} onClick={() => onChange(value.filter((x) => x !== c))} className="grid size-7 shrink-0 place-items-center rounded-full hover:bg-act-line"><Icon n="close" size={10} /></button></li>)}</ul>}</div>;
}
export const useCountries = () => useMemo(() => countries().map((c) => ({ value: c.code, label: c.name })), []);
/** Which people and which days a part is for. It is part of the design, so the approval covers it. */
export function WhenPanel({ m }: { m: ModuleInstance }) {
  const { write, canEdit, doc } = useSpace(), all = useCountries(), w = m.when ?? {}, [picking, setPicking] = useState(false), who = w.countries?.length || picking ? 'some' : w.others ? 'others' : 'all', twins = doc.modules.filter((x) => x.key === m.key && x.id !== m.id);
  const save = (next: When) => { const clean = Object.fromEntries(Object.entries(next).filter(([, v]) => (Array.isArray(v) ? v.length : v))) as When; void write([{ op: 'set_when', moduleId: m.id, when: Object.keys(clean).length ? clean : null }]); }, dates = { ...(w.from ? { from: w.from } : {}), ...(w.to ? { to: w.to } : {}) };
  return <section className="space-y-4 border-t border-line pt-4"><h3 className="font-semibold">Who sees it</h3>
    <Select label="People" value={who} disabled={!canEdit} onChange={(v) => { setPicking(v === 'some'); if (v !== 'some') save({ ...dates, ...(v === 'others' ? { others: true } : {}) }); }} options={[{ value: 'all', label: 'Everyone' }, { value: 'some', label: 'Offices in chosen countries' }, { value: 'others', label: 'Everyone else' }]} hint={who === 'others' ? `People whose country no other “${m.name}” names, and people without a country.` : who === 'some' ? 'The country of the office, never of someone’s home.' : undefined} />
    {who === 'some' && <Choices label="Countries" empty="Choose a country" options={all} value={w.countries ?? []} disabled={!canEdit} onChange={(c) => { setPicking(!c.length); save({ ...dates, countries: c }); }} />}
    {who === 'all' && twins.length > 0 && <p className="text-sm text-soft">There is more than one “{m.name}” here, so everyone sees this one as well as their own.</p>}
    <div className="grid grid-cols-2 gap-3"><Text label="First day" type="date" value={w.from ?? ''} max={w.to} disabled={!canEdit} onChange={(e) => save({ ...w, from: e.target.value })} /><Text label="Last day" type="date" value={w.to ?? ''} min={w.from} disabled={!canEdit} onChange={(e) => save({ ...w, to: e.target.value })} /></div>
    <p className="text-xs text-soft">Leave the days empty to show it always. Outlook follows these days by itself. Gmail keeps what it was given, so roll out again after a banner ends.</p></section>;
}

/** Jumps the person flipper to an edge-case person (longest name, missing photo/phone, or minimal details). */
function findEdgeIndex(flip: Flip, kind: 'longest' | 'no_photo' | 'no_phone' | 'minimal'): number {
  const rows = flip.rows;
  if (!rows.length) return -1;
  if (kind === 'longest') {
    let best = -1, max = -1;
    rows.forEach((p, i) => { if (!p) return; const score = p.name.length + p.title.length; if (score > max) { max = score; best = i; } });
    return best;
  }
  if (kind === 'minimal') {
    let best = -1, max = -1;
    rows.forEach((p, i) => { if (!p) return; const score = p.without.length * 100 - p.text.length; if (score > max) { max = score; best = i; } });
    return best;
  }
  const match = kind === 'no_photo' ? (p: NonNullable<Flip['person']>) => p.without.includes('photo') : (p: NonNullable<Flip['person']>) => p.without.includes('phone') || p.missing.includes('phone');
  const after = rows.findIndex((p, i) => i > flip.at && p && match(p));
  if (after >= 0) return after;
  return rows.findIndex((p) => p && match(p));
}

function StressAndModePills({ flip, compact }: { flip: Flip; compact?: boolean }) {
  const toast = useToast(), rules = useSpace().doc.signatureMeta?.internalRules, modes = PREVIEW_MODES.filter((m) => m.value !== 'inside' || rules?.hideBanners || rules?.hideDisclaimers);
  const rows = flip.rows.filter(Boolean);
  const jump = (kind: 'longest' | 'no_photo' | 'no_phone' | 'minimal', label: string) => {
    const idx = findEdgeIndex(flip, kind);
    if (idx < 0) { toast(`No loaded person matches “${label}”.`); return; }
    flip.go(idx < flip.at ? -1 : 1, idx);
  };
  const pill = (active: boolean) => `min-h-7 rounded-full px-2.5 py-0.5 text-xs transition-colors duration-150 ${active ? 'bg-act-wash font-semibold text-act-dark shadow-[inset_0_0_0_1px_var(--color-act-line)]' : 'bg-well text-ink-2 hover:bg-desk hover:text-ink'}`;
  return <div className={compact ? 'space-y-2 border-t border-line pt-2' : 'space-y-3'}>
    {rows.length > 0 && <div className="space-y-1.5"><p className="text-xs font-semibold text-soft">Try it with</p><div role="group" aria-label="Try it with" className="flex flex-wrap gap-1.5">
      {([['longest', 'The longest name'], ['no_photo', 'No photo'], ['no_phone', 'No phone'], ['minimal', 'The fewest details']] as const).map(([k, label]) => (
        <button key={k} type="button" onClick={() => jump(k, label)} className={pill(false)}>{label}</button>
      ))}
    </div></div>}
    <div className="space-y-1.5"><p className="text-xs font-semibold text-soft">Show it as</p><div role="group" aria-label="Show it as" className="flex flex-wrap gap-1.5">
      {modes.map((m) => (
        <button key={m.value} type="button" aria-pressed={flip.mode === m.value} onClick={() => flip.setMode(m.value)} className={pill(flip.mode === m.value)}>{m.label}</button>
      ))}
    </div></div>
  </div>;
}

/** What the whole design asks of people, and how close it is to Gmail's limit. */
export function SignatureSettings({ flip }: { flip: Flip }) {
  const { doc } = useSpace(), can = useCan(), toast = useToast(), used = personFieldsIn(doc), rows = flip.rows.filter(Boolean), have = (f: PersonField) => rows.filter((p) => !p.without.includes(f)).length, needed = (f: PersonField) => rows.some((p) => p.missing.includes(f)), size = rows.length ? Math.max(...rows.map((p) => p.chars)) : 0;
  const jumpMissing = (f: PersonField) => {
    if (!rows.length) return;
    const nextIdx = flip.rows.findIndex((p, i) => i > flip.at && p?.without.includes(f));
    const idx = nextIdx >= 0 ? nextIdx : flip.rows.findIndex((p) => p?.without.includes(f));
    if (idx >= 0) {
      flip.go(idx < flip.at ? -1 : 1, idx);
      const who = flip.rows[idx]?.name;
      if (who) toast(`Showing ${who} (missing ${PERSON_FIELDS[f].toLowerCase()}).`);
    } else {
      toast(`Everyone loaded has ${PERSON_FIELDS[f].toLowerCase()}.`, 'go');
    }
  };
  return <div className="space-y-5"><div><h2 className="title text-xl">This signature</h2><p className="mt-1 text-sm text-soft">Click any part to change it. Double-click text to type on the page.</p></div>
    <section><h3 className="mb-2 flex justify-between gap-3 font-semibold">Details it uses<span className="text-xs font-normal text-soft">People who have it</span></h3>{used.length ? <ul className="divide-y divide-line overflow-hidden rounded-xl shadow-[0_0_0_1px_var(--color-line)]">{used.map((f) => { const n = have(f), missingSome = rows.length > 0 && n < rows.length; return <li key={f}><button type="button" onClick={() => jumpMissing(f)} title={missingSome ? `Jump to someone missing ${PERSON_FIELDS[f].toLowerCase()}` : `Everyone loaded has ${PERSON_FIELDS[f].toLowerCase()}`} className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm transition-colors duration-150 hover:bg-well"><span>{PERSON_FIELDS[f]}</span>{rows.length > 0 && <span className={`tabular-nums ${needed(f) ? 'font-semibold text-wait' : 'text-soft'}`}>{n === rows.length ? 'All' : n ? `${n} of ${rows.length}` : 'Nobody'}</span>}</button></li>; })}</ul> : <p className="text-sm">It does not use any details yet, so everyone would get the same text.</p>}<p className="mt-2 text-xs text-soft">Click a row to jump to someone missing that detail. Nobody gets an empty line.</p></section>
    <section className="border-t border-line pt-4"><StressAndModePills flip={flip} /></section>
    <Versions flip={flip} />
    {size > 7000 && <Note tone={size > 9500 ? 'stop' : 'wait'}>The longest one here is about {Math.round(size / 100) / 10} thousand characters. Gmail accepts 10 thousand.</Note>}
    {can('signature.people') && <LinkButton href="/signatures/people" icon="people" small>People and their details</LinkButton>}</div>;
}

/** The person whose details are on the page, and the way to the next one. */
export function FlipBar({ flip, dated }: { flip: Flip; dated: boolean }) {
  const { person: p, total, at, go } = flip, can = useCan(), [open, setOpen] = useState(false);
  if (flip.ready && !total && !flip.q) return <div className="mx-auto mb-4 max-w-[40rem]"><Note>These are sample details. {can('signature.people') ? <>Add people to see this signature with <a className="font-semibold text-act underline" href="/signatures/people">their own</a>.</> : 'Once an admin adds people, you can see each of them here.'}</Note></div>;
  return <section aria-label="Shown for" className="mx-auto mb-4 max-w-[40rem] rounded-2xl bg-sheet p-2 shadow-sheet"><div className="flex items-center gap-2"><IconButton icon="left" label="Previous person" disabled={total < 2} onClick={() => go(-1)} className="!size-10" />
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex min-w-0 flex-1 items-center gap-3 rounded-xl px-2 py-1 text-left hover:bg-well"><span className="min-w-0 flex-1" aria-live="polite" data-testid="shown-for"><span className="block truncate font-semibold">{p?.name ?? 'Nobody matches'}</span><span className="block truncate text-xs text-soft">{p ? [p.title, p.office].filter(Boolean).join(', ') || 'No job title yet' : 'Try another name'}</span></span><span className="shrink-0 text-xs text-soft tabular-nums">{total ? `${at + 1} of ${total}` : ''}</span><Icon n="search" size={14} className="text-soft" /></button>
    <IconButton icon="right" label="Next person" disabled={total < 2} onClick={() => go(1)} className="!size-10" /></div>
    {open && <div className="space-y-2 px-1 pt-2 pb-1"><div className="flex flex-wrap gap-2"><input type="search" autoFocus aria-label="Find someone" placeholder="Name, job title, department or office" className="field min-w-48 flex-1 !py-1.5 text-sm" value={flip.q} onChange={(e) => flip.find(e.target.value)} />{dated && <label className="flex items-center gap-2 text-sm">On<input type="date" aria-label="Show it on this day" className="field !w-auto !py-1.5 text-sm" value={flip.day} onChange={(e) => flip.setDay(e.target.value)} /></label>}</div>
      <StressAndModePills flip={flip} compact />
      <ul className="max-h-52 overflow-y-auto">{flip.rows.slice(0, 40).map((x, i) => x && <li key={x.id}><button type="button" aria-current={i === at || undefined} onClick={() => go(i < at ? -1 : 1, i)} className={`flex w-full items-baseline gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm ${i === at ? 'bg-act-wash font-semibold text-act-dark' : 'hover:bg-well'}`}><span className="min-w-0 flex-1 truncate">{x.name}</span><span className="min-w-0 truncate text-xs font-normal text-soft">{x.title}</span></button></li>)}</ul></div>}
    {flip.mode !== 'full' && <p className="flex flex-wrap items-baseline gap-x-2 px-3 pt-1 pb-1 text-xs text-soft">{PREVIEW_MODES.find((m) => m.value === flip.mode)?.note} <button type="button" className="font-semibold text-act underline underline-offset-2" onClick={() => flip.setMode('full')}>Back to editing</button></p>}
    {p && (p.missing.length > 0 || !p.assigned) && <p className="flex flex-wrap gap-x-3 px-3 pt-1 pb-1 text-xs">{p.missing.length > 0 && <span className="text-wait">Missing: {labels(p.missing)}</span>}{!p.assigned && <span className="text-soft">Does not get this signature today</span>}</p>}</section>;
}
/** The start of someone's email, so the signature is judged where it will be read. */
export function Letter({ name, width }: { name: string; width: number }) {
  const { mode } = useSignaturePreview();
  const dark = mode === 'dark';
  if (mode === 'reply') {
    return <div aria-hidden className="relative z-1 mx-auto -mb-1.5 w-full rounded-t-[6px] bg-white px-6 pt-4 pb-2 shadow-lift [clip-path:inset(-40px_-40px_0)] max-sm:px-4" style={{ maxWidth: width }}><p className="border-b border-line pb-2.5 text-xs text-soft">Re: Quarterly review · From <span className="text-ink">{name}</span></p></div>;
  }
  return <div aria-hidden className={`relative z-1 mx-auto -mb-1.5 w-full rounded-t-[6px] px-6 pt-5 pb-1 shadow-lift [clip-path:inset(-40px_-40px_0)] max-sm:px-4 ${dark ? 'text-white/80' : 'bg-white'}`} style={{ maxWidth: width, ...(dark ? { backgroundColor: DARK_PAGE } : {}) }}><p className={`border-b pb-3 text-xs ${dark ? 'border-white/15 text-white/60' : 'border-line text-soft'}`}>From <span className={dark ? 'text-white' : 'text-ink'}>{name}</span></p><div className="space-y-2 pt-4 pb-1">{[92, 97, 58].map((w) => <span key={w} className={`block h-2 rounded-full ${dark ? 'bg-white/15' : 'bg-desk'}`} style={{ width: `${w}%` }} />)}</div></div>;
}
export const isDated = (list: ModuleInstance[]) => list.some((m) => m.when?.from || m.when?.to);
