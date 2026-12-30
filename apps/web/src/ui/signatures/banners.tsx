'use client';
import Link from 'next/link'; import { useState } from 'react';
import { ApiError, api, patch, post, useData } from '@/lib/api'; import { when } from '@/lib/doc'; import { countryName, type Match, type PeopleSettings } from '@/lib/signers'; import type { LibraryBrief } from '@/lib/types';
import { ImagePicker } from '../builder/images'; import { Icon } from '../icons';
import { Button, Empty, Field, Loading, Menu, Modal, Note, Select, Tag, Text, useAction, useCan, useConfirm, useToast, type Tone } from '../kit';
import { Area } from './area'; import { Choices } from './panels';

interface Stage { key: string; name: string; signed_by: string | null; signed_at: string | null; now: boolean }
/** `live` is the version people approved and signatures show. Everything beside it is the copy being worked on. */
export interface Banner {
  id: string; name: string; library: { id: string; name: string } | null; status: 'draft' | 'active' | 'paused' | 'archived'; hash: string;
  image_asset_id: string | null; alt_text: string; target_url: string; variant_b_asset_id: string | null; variant_b_alt_text: string | null; variant_b_target_url: string | null;
  from_date: string | null; to_date: string | null; targeting: Match; utm_campaign: string | null; running: boolean; missing: string[];
  live: { same: boolean; from: string | null; to: string | null; approved_at: string; signed: { stage: string; by: string; at: string }[] } | null;
  review: { asked_by: string; asked_at: string; sent_back: { stage: string; by: string; note: string } | null; stages: Stage[] } | null;
  yours: boolean; shown_in: { id: string; name: string; approved: boolean }[]; loads: number; clicks: number;
}
const DAY = (d: string) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`));
const days = (from: string | null, to: string | null) => (from && to ? `${DAY(from)} to ${DAY(to)}` : from ? `From ${DAY(from)}` : to ? `Until ${DAY(to)}` : 'Any day');
const list = (names: string[]) => new Intl.ListFormat('en-US', { type: 'conjunction' }).format(names), many = (n: number, one: string) => `${n.toLocaleString('en-US')} ${one}${n === 1 ? '' : 's'}`;
const reach = (m: Match) => [m.departments?.length && list(m.departments), m.offices?.length && `the ${list(m.offices)} office${m.offices.length > 1 ? 's' : ''}`, m.countries?.length && list(m.countries.map(countryName)), m.groups?.length && `the group${m.groups.length > 1 ? 's' : ''} ${list(m.groups)}`].filter(Boolean).join(', only in ') || 'Everyone';
const asking = (b: Banner) => !!b.review && !b.review.sent_back && !b.live?.same;
function stateOf(b: Banner): [string, Tone] {
  if (b.status === 'archived') return ['Archived', 'plain']; if (b.running) return ['Running', 'go']; if (b.status === 'paused') return ['Paused', 'wait'];
  if (b.live) return b.live.from && b.live.from > new Date().toISOString().slice(0, 10) ? [`Starts ${DAY(b.live.from)}`, 'plain'] : ['Ended', 'plain'];
  return b.review?.sent_back ? ['Sent back', 'stop'] : b.review ? ['In review', 'wait'] : ['Draft', 'plain'];
}

export function BannersView() {
  const all = useData<Banner[]>('/v1/signatures/banners'), can = useCan(), edit = can('signature.people'), [form, open] = useState<Banner | 'new' | null>(null), [numbers, show] = useState<Banner | null>(null);
  return <Area title="Banners" lead="Pictures that change in people’s signatures without a new rollout. Each one needs the same approvals as a signature." action={edit && <Button look="main" icon="plus" onClick={() => open('new')}>New banner</Button>}>
    {!all.data ? <Loading error={all.error} what="Finding banners" /> : !all.data.length ? <Empty title="No banners yet">A banner sits above the legal text in Outlook, for as long as you choose.{edit && ' Start one, then ask for approval.'}</Empty> : <ul className="space-y-5">{all.data.map((b) => <li key={b.id}><BannerCard b={b} onChange={all.reload} onEdit={edit ? () => open(b) : undefined} onNumbers={edit ? () => show(b) : undefined} /></li>)}</ul>}
    <p className="text-sm text-soft">Outlook picks a banner up by itself. Gmail keeps the signature it was given, so it never shows one.</p>
    <Modal open={!!form} onClose={() => open(null)} title={form === 'new' ? 'New banner' : 'Edit banner'} wide>{form && <BannerForm b={form === 'new' ? null : form} onDone={async () => { open(null); await all.reload(); }} />}</Modal>
    <Modal open={!!numbers} onClose={() => show(null)} title={numbers?.name ?? 'Numbers'} wide>{numbers && <Numbers b={numbers} />}</Modal>
  </Area>;
}

/** Banners someone has been asked to approve, for the page where people sign. */
export function BannerReviews() {
  const all = useData<Banner[]>('/v1/signatures/banners?waiting=1'), waiting = [...(all.data ?? [])].sort((x, y) => Number(y.yours) - Number(x.yours)); if (!waiting.length) return null;
  return <section className="space-y-3"><h2>{waiting[0]!.yours ? 'Banners waiting on you' : 'Banners in review'}</h2><ul className="space-y-5">{waiting.map((b) => <li key={b.id}><BannerCard b={b} onChange={all.reload} /></li>)}</ul></section>;
}

/** Everything an approver signs for is on the card, so nobody approves a banner by its name. */
function BannerCard({ b, onChange, onEdit, onNumbers }: { b: Banner; onChange: () => Promise<unknown>; onEdit?: () => void; onNumbers?: () => void }) {
  const { busy, run } = useAction(), toast = useToast(), confirm = useConfirm(), [back, setBack] = useState(false), [note, write] = useState(''), [state, tone] = stateOf(b), two = !!b.variant_b_asset_id, open = asking(b), changed = !!b.live && !b.live.same;
  const go = (key: string, f: () => Promise<unknown>, said: string) => run(key, async () => { await f(); toast(said, 'go'); await onChange(); }), at = `/v1/signatures/banners/${b.id}`;
  const decide = (decision: 'approved' | 'changes_requested') => go(decision, async () => { await post(`${at}/review/decision`, { decision, hash: b.hash, ...(note.trim() ? { note: note.trim() } : {}) }); setBack(false); write(''); }, decision === 'approved' ? `You signed “${b.name}”.` : `“${b.name}” was sent back.`);
  const status = (to: 'active' | 'paused' | 'archived', said: string) => void go(to, () => post(`${at}/status`, { status: to }), said);
  const remove = async () => { if (await confirm({ title: `Delete “${b.name}”?`, body: b.live ? 'In mail already sent, its picture goes blank and its link stops working. Archive it instead to keep the link.' : 'It was never shown to anyone.', yes: 'Delete', stop: true })) void go('delete', () => api('DELETE', at), `“${b.name}” was deleted.`); };
  const more = [...(b.live && onNumbers ? [{ label: 'See numbers', icon: 'insights' as const, run: onNumbers }] : []), ...(b.live && b.status !== 'archived' ? [{ label: 'Archive', run: () => status('archived', `“${b.name}” no longer shows. Links in mail already sent still work.`) }] : []), { label: 'Delete', icon: 'trash' as const, stop: true, run: () => void remove() }];
  const fact = (label: string, value: React.ReactNode) => <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-3 max-sm:grid-cols-1 max-sm:gap-0"><dt className="text-soft">{label}</dt><dd className="min-w-0 break-words">{value}</dd></div>;
  return <article aria-label={b.name} className="sheet space-y-4 p-6 max-md:p-5">
    <header className="flex flex-wrap items-start justify-between gap-3"><div className="min-w-0"><h3 className="title text-xl">{b.name}</h3><p className="mt-0.5 text-sm text-soft">{b.library?.name ?? 'No library yet'}</p></div><Tag tone={tone}>{state}</Tag></header>
    <div className={`grid gap-4 ${two ? 'md:grid-cols-2' : ''}`}>{([['a', b.image_asset_id, b.alt_text, b.target_url], ...(two ? [['b', b.variant_b_asset_id, b.variant_b_alt_text || b.alt_text, b.variant_b_target_url || b.target_url]] : [])] as [string, string | null, string, string][]).map(([k, asset, alt, url]) => <figure key={k} className="min-w-0 space-y-2">
      <div className="grid min-h-24 place-items-center rounded-xl bg-desk p-4">{asset ? <img src={`/api/a/${asset}`} alt={alt} className="max-h-28 max-w-full object-contain" /> : <span className="flex items-center gap-1.5 text-sm text-soft"><Icon n="image" size={15} />No picture yet</span>}</div>
      <figcaption><dl className="space-y-1 text-sm">{two && fact('Shown to', k === 'a' ? 'Half of the people' : 'The other half')}{fact('Leads to', url || <span className="text-soft">No link yet</span>)}{fact('Read aloud as', alt || <span className="text-soft">No description yet</span>)}</dl></figcaption></figure>)}</div>
    <dl className="space-y-1 border-t border-line pt-3 text-sm">{fact('Who has it', reach(b.targeting))}{fact('Days', days(b.from_date, b.to_date))}{b.utm_campaign && fact('Campaign tag', b.utm_campaign)}{fact('Shown in', b.shown_in.length ? <>{b.shown_in.map((e, i) => <span key={e.id}>{i > 0 && ', '}<Link href={`/signatures/${e.id}`} className="text-act underline underline-offset-2">{e.name}</Link>{!e.approved && ' (once it is approved)'}</span>)}</> : <span className="text-wait">No signature{b.library ? ` in ${b.library.name}` : ''} shows banners yet. Turn them on in a design, under “Replies, colleagues and banners”.</span>)}</dl>
    {changed && b.status !== 'archived' && <Note>People still see the version approved on {when(b.live!.approved_at)}. This one replaces it once it is approved.</Note>}
    {b.review?.sent_back && !b.live?.same && <Note tone="stop"><p className="font-semibold">{b.review.sent_back.by} sent this back for {b.review.sent_back.stage}</p><p className="whitespace-pre-line">{b.review.sent_back.note}</p></Note>}
    {open && <ol aria-label="Approvals" className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-x-5 gap-y-3">{b.review!.stages.map((s) => <li key={s.key} className={`border-t-[3px] pt-2 text-sm ${s.signed_by ? 'border-act' : s.now ? 'border-[#d9a520]' : 'border-line'}`}><span className="block text-xs text-soft">{s.name}</span><span className={s.signed_by || s.now ? 'font-semibold' : 'text-soft'}>{s.signed_by ?? (s.now ? (b.yours ? 'Your turn' : 'Has it now') : 'After that')}</span></li>)}</ol>}
    {b.live?.same && b.status !== 'archived' && <p className="text-sm text-soft">Signed by {list(b.live.signed.map((x) => x.by))}. Approved {when(b.live.approved_at)}.</p>}
    {b.yours && (back ? <form className="space-y-3 border-t border-line pt-4" onSubmit={(e) => { e.preventDefault(); if (note.trim()) void decide('changes_requested'); }}><Field label="What needs to change?">{(a) => <textarea {...a} autoFocus rows={3} maxLength={2000} className="field" value={note} onChange={(e) => write(e.target.value)} />}</Field><div className="flex flex-wrap gap-2"><Button type="submit" look="main" busy={busy === 'changes_requested'} disabled={!note.trim()}>Send back</Button><Button onClick={() => setBack(false)}>Cancel</Button></div></form> : <div className="flex flex-wrap gap-2 border-t border-line pt-4"><Button look="main" icon="check" busy={busy === 'approved'} onClick={() => void decide('approved')}>Approve banner</Button><Button onClick={() => setBack(true)}>Send back…</Button></div>)}
    {onEdit && <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
      {b.status !== 'archived' && !open && !b.live?.same && (b.missing.length ? <p className="mr-auto text-sm text-soft">Before you can ask for approval, it needs {list(b.missing)}.</p> : <Button look="main" busy={busy === 'ask'} onClick={() => void go('ask', () => post(`${at}/review`), 'Sent for approval.')}>Ask for approval</Button>)}
      {b.status !== 'archived' && <Button onClick={onEdit}>Edit</Button>}
      {b.status === 'active' && <Button busy={busy === 'paused'} onClick={() => status('paused', `“${b.name}” is paused. New mail goes out without it.`)}>Pause</Button>}
      {b.live && (b.status === 'paused' || b.status === 'archived') && <Button busy={busy === 'active'} onClick={() => status('active', `“${b.name}” is on again.`)}>{b.status === 'paused' ? 'Resume' : 'Use it again'}</Button>}
      {b.live && onNumbers && <button type="button" className="px-2 text-sm text-soft underline underline-offset-2 hover:text-ink" onClick={onNumbers}>{many(b.loads, 'load')}, {many(b.clicks, 'click')}</button>}
      <Menu label={`More for ${b.name}`} className="ml-auto" items={more} /></div>}
  </article>;
}

function BannerForm({ b, onDone }: { b: Banner | null; onDone: () => Promise<void> }) {
  const libs = useData<LibraryBrief[]>('/v1/libraries').data, choices = useData<PeopleSettings>('/v1/people/settings').data?.choices, { busy, run } = useAction(), toast = useToast();
  const [x, set] = useState({ name: b?.name ?? '', library: b?.library?.id ?? '', asset: b?.image_asset_id ?? null, alt: b?.alt_text ?? '', url: b?.target_url ?? '', bAsset: b?.variant_b_asset_id ?? null, bAlt: b?.variant_b_alt_text ?? '', bUrl: b?.variant_b_target_url ?? '', from: b?.from_date ?? '', to: b?.to_date ?? '', utm: b?.utm_campaign ?? '', who: b?.targeting ?? ({} as Match) }), put = (y: Partial<typeof x>) => set((old) => ({ ...old, ...y }));
  const [two, setTwo] = useState(!!b?.variant_b_asset_id), [pick, choose] = useState<'a' | 'b' | null>(null), [wrong, refuse] = useState<Record<string, string>>({}), library = x.library || (libs?.length === 1 ? libs[0]!.id : '');
  const save = () => run('save', async () => {
    if (!library) return refuse({ library: 'Choose a library.' }); refuse({}); const who = Object.fromEntries(Object.entries(x.who).filter(([, v]) => v?.length));
    const body = { name: x.name.trim(), library_id: library, image_asset_id: x.asset, alt_text: x.alt, target_url: x.url.trim(), variant_b_asset_id: two ? x.bAsset : null, variant_b_alt_text: two && x.bAlt.trim() ? x.bAlt : null, variant_b_target_url: two && x.bUrl.trim() ? x.bUrl.trim() : null, from_date: x.from || null, to_date: x.to || null, targeting: who, utm_campaign: x.utm.trim() || null };
    try { await (b ? patch(`/v1/signatures/banners/${b.id}`, body) : post('/v1/signatures/banners', body)); } catch (e) { const said = e instanceof ApiError ? e.declined.filter((d) => /^(first|second)\.(alt|url)$/.test(d.path)) : []; if (!said.length) throw e; refuse(Object.fromEntries(said.map((d) => [d.path, d.message]))); return; }
    toast(b ? 'Saved.' : 'Saved as a draft.', 'go'); await onDone();
  });
  const side = (k: 'a' | 'b') => { const asset = k === 'a' ? x.asset : x.bAsset, f = k === 'a' ? 'first' : 'second'; return <div className="grid gap-4 sm:grid-cols-[minmax(0,15rem)_minmax(0,1fr)]">
    <div className="space-y-2"><div className="grid min-h-28 place-items-center rounded-xl bg-desk p-3">{asset ? <img src={`/api/a/${asset}`} alt="" className="max-h-24 max-w-full object-contain" /> : <span className="text-sm text-soft">No picture yet</span>}</div><Button small icon="image" onClick={() => choose(k)}>{asset ? 'Choose another picture' : 'Choose a picture'}</Button></div>
    <div className="space-y-4"><Text label="What the picture says" placeholder="Read our year-end planning guide" maxLength={250} value={k === 'a' ? x.alt : x.bAlt} error={wrong[`${f}.alt`]} hint={k === 'b' ? 'Leave empty to use the first one’s.' : 'Read aloud to people who cannot see it, and shown when pictures are off.'} onChange={(e) => put(k === 'a' ? { alt: e.target.value } : { bAlt: e.target.value })} /><Text label="Leads to" type="url" placeholder="https://" maxLength={1000} value={k === 'a' ? x.url : x.bUrl} error={wrong[`${f}.url`]} hint={k === 'b' ? 'Leave empty to lead to the same place.' : undefined} onChange={(e) => put(k === 'a' ? { url: e.target.value } : { bUrl: e.target.value })} /></div></div>; };
  return <form className="space-y-6" onSubmit={(e) => { e.preventDefault(); void save(); }}>
    <div className="grid gap-4 sm:grid-cols-2"><Text label="Name" hint="Only people here see this." required maxLength={160} value={x.name} onChange={(e) => put({ name: e.target.value })} />{(libs?.length ?? 0) > 1 && <Select label="Library" hint="Its signatures show the banner, and its approvers sign it." error={wrong.library} value={library} onChange={(v) => put({ library: v })} options={[...(library ? [] : [{ value: '', label: 'Choose one' }]), ...libs!.map((l) => ({ value: l.id, label: l.name }))]} />}</div>
    {side('a')}
    <section className="space-y-4 border-t border-line pt-5"><div className="flex flex-wrap items-center justify-between gap-3"><div><h3 className="font-semibold">Second version</h3><p className="text-sm text-soft">Half of the people get this one instead, and always the same one.</p></div><Button small onClick={() => setTwo(!two)}>{two ? 'Take it out' : 'Add one'}</Button></div>{two && side('b')}</section>
    <section className="space-y-4 border-t border-line pt-5"><h3 className="font-semibold">Who has it, and when</h3>
      {choices && <div className="grid gap-4 sm:grid-cols-3"><Choices label="Departments" empty="All departments" options={choices.departments.map((v) => ({ value: v, label: v }))} value={x.who.departments ?? []} onChange={(departments) => put({ who: { ...x.who, departments } })} /><Choices label="Offices" empty="All offices" options={choices.offices.map((v) => ({ value: v, label: v }))} value={x.who.offices ?? []} onChange={(offices) => put({ who: { ...x.who, offices } })} /><Choices label="Countries" empty="All countries" options={choices.countries.map((v) => ({ value: v, label: countryName(v) }))} value={x.who.countries ?? []} onChange={(countries) => put({ who: { ...x.who, countries } })} /></div>}
      <div className="grid gap-4 sm:grid-cols-3"><Text label="First day, if any" type="date" value={x.from} max={x.to || undefined} onChange={(e) => put({ from: e.target.value })} /><Text label="Last day, if any" type="date" value={x.to} min={x.from || undefined} onChange={(e) => put({ to: e.target.value })} /><Text label="Campaign tag, if any" hint="Added to the link as utm_campaign." maxLength={120} value={x.utm} onChange={(e) => put({ utm: e.target.value })} /></div></section>
    {b?.live && <Note>People keep seeing the approved version until this one is approved too.</Note>}
    <Button type="submit" look="main" busy={busy === 'save'} disabled={!libs}>{b ? 'Save' : 'Save as a draft'}</Button>
    <ImagePicker open={!!pick} onClose={() => choose(null)} onPick={(i) => { put(pick === 'b' ? { bAsset: i.id, bAlt: x.bAlt || (i.alt ?? '') } : { asset: i.id, alt: x.alt || (i.alt ?? '') }); choose(null); }} />
  </form>;
}

interface Tally { loads: number; clicks: number }
interface Stats { counted: boolean; totals: Tally; by_variant: { a: Tally; b: Tally }; by_day: ({ key: string } & Tally)[]; by_department: ({ key: string } & Tally)[]; by_country: ({ key: string } & Tally)[] }
function Numbers({ b }: { b: Banner }) {
  const { data: s, error } = useData<Stats>(`/v1/signatures/banners/${b.id}/analytics`); if (!s) return <Loading error={error} what="Adding up" />;
  const table = (title: string, first: string, rows: ({ key: string } & Tally)[]) => rows.length > 0 && <section className="min-w-0"><h3 className="mb-1 font-semibold">{title}</h3><table className="w-full text-left text-sm"><thead className="text-soft"><tr><th scope="col" className="border-b border-line py-1.5 font-medium">{first}</th><th scope="col" className="border-b border-line py-1.5 text-right font-medium">Loads</th><th scope="col" className="border-b border-line py-1.5 text-right font-medium">Clicks</th></tr></thead><tbody>{rows.map((r) => <tr key={r.key} className="border-b border-line last:border-0"><th scope="row" className="py-1.5 font-normal">{r.key}</th><td className="py-1.5 text-right">{r.loads.toLocaleString('en-US')}</td><td className="py-1.5 text-right">{r.clicks.toLocaleString('en-US')}</td></tr>)}</tbody></table></section>;
  const { a, b: second } = s.by_variant;
  return <div className="space-y-6"><p className="title text-2xl">{many(s.totals.loads, 'load')}, {many(s.totals.clicks, 'click')}</p>
    {!s.counted && <Note tone="wait">Galley runs at an address only this computer can open, so mail apps cannot load banners from it and nothing is counted.</Note>}
    <Note>A load is not a person. Some mail apps fetch pictures before anyone looks, and others keep a copy. People who send more mail also bring in more of both, so treat these as a rough guide.</Note>
    {(second.loads > 0 || second.clicks > 0 || !!b.variant_b_asset_id) && table('Each version', 'Version', [{ key: 'First', ...a }, { key: 'Second', ...second }])}
    <div className="grid gap-6 md:grid-cols-2">{table('Sender’s department', 'Department', s.by_department)}{table('Sender’s country', 'Country', s.by_country.map((r) => ({ ...r, key: countryName(r.key) })))}</div>{table('Last 14 days with activity', 'Day', s.by_day.slice(-14).reverse().map((r) => ({ ...r, key: DAY(r.key) })))}</div>;
}
