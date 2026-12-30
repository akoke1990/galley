'use client';
import { useState, type FormEvent } from 'react';
import type { RichBlock } from '@galley/ast';
import { planFor, type ArmReading, type Reading } from '@galley/governance/experiment';
import { patch, post, useData } from '@/lib/api';
import { day, plain, when } from '@/lib/doc';
import type { Flag, Writer } from '@/lib/suggest';
import type { Connection } from '@/lib/types';
import { Icon } from '../icons';
import { Button, Loading, Modal, Note, Panel, Segmented, Select, Tag, Text, Working, useAction, useCan, useConfirm, useToast } from '../kit';
import { Flags, Wrote } from '../suggest';
import { useSpace } from '../workspace';

type What = 'subject' | 'preheader' | 'headline' | 'cta';
interface Metrics { sent: number; opens: number; clicks: number; source: string; sandbox: boolean; syncedAt: string }
interface Version { key: string; label: string; hypothesis?: string; subject?: string; preheader?: string; ops?: { patch?: { label?: string; content?: RichBlock[] } }[]; externalId?: string; metrics?: Metrics }
interface Test { id: string; name: string; focus: What | 'mixed'; status: 'draft' | 'running' | 'completed'; connection_id: string | null; variants: Version[]; reading: Reading; winner_key: string | null; created_at: string }
interface Idea { target: string; before: string; after: string; hypothesis: string; op: unknown; flags: Flag[] }
interface Ideas { variants: Idea[]; refused: { message: string }[]; cannot: string[]; writer: Writer }
type Platform = Connection & { results: { id: string; hint?: string } };

const NAMES: Record<What, string> = { subject: 'Subject line', preheader: 'Preview text', headline: 'Headline', cta: 'Button' };
const TONE = { no_data: 'plain', unusable: 'stop', collecting: 'wait', no_clear_winner: 'plain', winner: 'go', control_wins: 'go' } as const;
const count = (n: number) => n.toLocaleString('en-US'), share = (x: number) => `${(x * 100).toFixed(1)}%`, points = (x: number) => (x * 100).toFixed(1).replace('-', '−'), signed = (x: number) => `${x > 0 ? '+' : ''}${points(x)}`;

/** Split tests for this email. Numbers come only from the platform that sent it, and a person picks the winner. */
export function AbTestsPanel() {
  const { email, canEdit } = useSpace(), { data: tests, error, reload } = useData<Test[]>(`/v1/emails/${email.id}/ab-tests`), conns = useData<Connection[]>('/v1/connections'), [adding, setAdding] = useState(false);
  if (email.channel !== 'email') return null;
  const platforms = (conns.data ?? []).filter((c): c is Platform => !!c.results && (!c.library_ids.length || c.library_ids.includes(email.library.id)));
  return <Panel title="A/B tests" action={canEdit && !!tests?.length && <Button small icon="plus" onClick={() => setAdding(true)}>New test</Button>}>
    {!tests ? <Loading error={error} what="Loading A/B tests" /> : !tests.length ? <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-4"><p className="max-w-xl text-soft">Send two or more versions to see which gets more clicks. Galley works out how many people you need, checks every version against the brand rules, and says when the difference is real.</p>{canEdit && <Button icon="plus" onClick={() => setAdding(true)}>New test</Button>}</div>
      : <ul className="divide-y divide-line">{tests.map((t) => <li key={t.id} className="py-7 first:pt-2 last:pb-1"><Result test={t} platforms={platforms} reload={reload} /></li>)}{tests.some((t) => t.reading.arms.some((a) => a.rate !== null)) && <li className="py-5 text-sm text-soft last:pb-0">The numbers in brackets show where the true difference probably lies. If they include 0, it could be luck. Opens don’t decide a test, because some mail apps open every message by themselves.</li>}</ul>}
    {adding && <NewTest onClose={() => setAdding(false)} onDone={async () => { setAdding(false); await reload(); }} />}
  </Panel>;
}

/** The words a version changes. Anything that is the same in every version is left out. */
const says = (v: Version, all: Version[]) => [...(['subject', 'preheader'] as const).flatMap((k) => (v[k] && new Set(all.map((x) => x[k])).size > 1 ? [v[k]] : [])), ...(v.ops ?? []).flatMap((o) => o.patch?.label ?? (o.patch?.content ? [plain(o.patch.content)] : []))];

function Result({ test, platforms, reload }: { test: Test; platforms: Platform[]; reload: () => Promise<unknown> }) {
  const { email, reload: reopen } = useSpace(), can = useCan()('email.edit'), { busy, run } = useAction(), toast = useToast(), confirm = useConfirm(), [asking, setAsking] = useState(false), [picking, setPicking] = useState(false);
  const at = `/v1/emails/${email.id}/ab-tests/${test.id}`, r = test.reading, control = test.variants[0]!, from = test.variants.find((v) => v.metrics)?.metrics, winner = test.variants.find((v) => v.key === test.winner_key), ready = platforms.some((p) => p.id === test.connection_id) && test.variants.every((v) => v.externalId);
  const choose = async (v: Version | null) => {
    // Someone may know something the numbers don't, so choosing against them is allowed, but never by accident.
    if (v && r.verdict !== 'no_clear_winner' && r.best !== v.key && !(await confirm({ title: r.verdict === 'no_data' ? `Choose ${v.label} without results?` : `Choose ${v.label} anyway?`, body: r.verdict === 'no_data' ? 'Nothing here shows which version did better. Galley records that you chose it yourself.' : `${r.summary} Galley records your choice with these numbers.`, yes: `Choose ${v.label}` }))) return;
    await run(`choose:${v?.key ?? ''}`, async () => { await patch(at, { winner_key: v?.key ?? null }); setPicking(false); await reload(); });
  };
  const fetchAgain = () => (ready ? void run('get', async () => { await post(`${at}/sync-metrics`, {}); await reload(); }) : setAsking(true));
  const use = () => run('use', async () => { await post(`${at}/use`, { save_version: email.save_version }); await reopen(); toast(`${winner!.label} is in the email now. It needs approval again.`, 'go'); });
  const spans = r.arms.flatMap((a) => (a.interval ? a.interval.map(Math.abs) : [])), span = spans.length ? Math.max(0.001, ...spans) * 1.08 : 0;
  return <article aria-label={test.name} className="space-y-4">
    <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1"><h3 className="title text-xl">{test.name}</h3><p className="flex items-center gap-2 text-sm text-soft">{from ? <>{from.sandbox && <Tag>Sandbox</Tag>}{from.source}, {when(from.syncedAt)}</> : `Made ${day(test.created_at)}`}</p></header>
    <Note tone={winner ? 'go' : TONE[r.verdict]}>{winner && <strong className="block">{winner.label} was chosen.</strong>}{r.verdict === 'no_data' ? 'No results yet. Set up each version as its own message where you send email, then get the results here.' : r.summary}{r.verdict === 'collecting' && r.missing < r.needed && <span aria-hidden className="mt-2.5 mb-1 block h-1.5 max-w-md overflow-hidden rounded-full bg-sheet"><span className="block h-full rounded-full bg-wait" style={{ width: `${((r.needed - r.missing) / r.needed) * 100}%` }} /></span>}</Note>
    <div className="overflow-x-auto"><table className="w-full text-left"><thead><tr className="border-b border-line text-xs text-soft"><th scope="col" className="py-2 pr-4 font-medium">Version</th>{from && <><th scope="col" className="px-3 py-2 text-right font-medium max-md:hidden">People</th><th scope="col" className="px-3 py-2 text-right font-medium max-md:hidden">Opened</th><th scope="col" className="py-2 pl-3 text-right font-medium md:pr-6">Clicked</th></>}{span > 0 && <th scope="col" className="w-[34%] py-2 font-medium max-lg:hidden"><span aria-hidden className="grid grid-cols-3 whitespace-nowrap"><span>Fewer clicks</span><span className="text-center">Same as {control.label}</span><span className="text-right">More clicks</span></span><span className="sr-only">Against {control.label}</span></th>}</tr></thead>
      <tbody>{test.variants.map((v, i) => { const a = r.arms[i]!, copy = says(v, test.variants); return <tr key={v.key} className="border-b border-line align-middle last:border-0"><th scope="row" className="py-3.5 pr-4 font-normal"><span className="flex flex-wrap items-center gap-x-2 gap-y-1"><strong>{v.label}</strong>{test.winner_key === v.key ? <Tag tone="go" icon="check">Chosen</Tag> : r.best === v.key && <Tag tone="go">Did best</Tag>}</span>{copy.length ? copy.map((c, n) => <span key={n} className="block text-ink-2">{c}</span>) : <span className="block text-soft">The email as it was</span>}{v.hypothesis && <span className="block text-sm text-soft">{v.hypothesis}</span>}</th>
        {from && <><td className="px-3 text-right max-md:hidden">{a.sent === null ? '' : count(a.sent)}</td><td className="px-3 text-right text-soft max-md:hidden">{v.metrics?.sent ? share(v.metrics.opens / v.metrics.sent) : ''}</td><td className="py-3.5 pl-3 text-right whitespace-nowrap md:pr-6"><span className="title block text-xl">{a.rate === null ? 'No results' : share(a.rate)}</span>{a.interval && <span className="block text-xs text-soft">{signed(a.difference!)} points ({points(a.interval[0])} to {points(a.interval[1])})</span>}</td></>}
        {span > 0 && <td className="relative h-20 max-lg:hidden">{a.interval ? <Range a={a} span={span} early={r.verdict === 'collecting'} /> : <Same />}</td>}</tr>; })}</tbody></table></div>
    {can && <footer className="flex flex-wrap items-center gap-2">{test.status === 'completed' && winner ? <>{winner.key !== control.key && (email.status === 'deployed' ? <p className="mr-2 text-sm text-soft">This email is already released. Copy it to use these words next time.</p> : <Button look="main" icon="check" busy={busy === 'use'} onClick={() => void use()}>Put {winner.label} in the email</Button>)}<Button look="quiet" busy={busy === 'choose:'} onClick={() => void choose(null)}>Choose again</Button></>
      : <>{!!platforms.length && <Button look={from ? 'plain' : 'main'} icon="insights" busy={busy === 'get'} onClick={fetchAgain}>{from ? 'Check for new results' : 'Get results'}</Button>}{from && ready && <Button look="quiet" onClick={() => setAsking(true)}>Change where they come from</Button>}
        {from || picking || !platforms.length ? <div role="group" aria-label="Choose the winner" className="flex flex-wrap items-center gap-2 md:ml-auto"><span className="text-sm text-soft">{platforms.length || from ? 'Choose the winner:' : 'No connected platform counts clicks for each person. Read the results there, then choose:'}</span>{test.variants.map((v) => <Button key={v.key} small look={r.best === v.key ? 'main' : 'plain'} busy={busy === `choose:${v.key}`} onClick={() => void choose(v)}>{v.label}</Button>)}</div> : <Button look="quiet" onClick={() => setPicking(true)}>Choose without results</Button>}</>}</footer>}
    {asking && <GetResults test={test} platforms={platforms} onClose={() => setAsking(false)} onDone={async () => { setAsking(false); await reload(); }} />}
  </article>;
}
const Same = () => <span aria-hidden className="absolute inset-y-0 left-1/2 border-l-[1.5px] border-dashed border-edge" />;
/** Where the true difference probably lies. The dot is solid once the test is big enough and the whole range is on one side of the line. */
function Range({ a, span, early }: { a: ArmReading; span: number; early: boolean }) {
  const [lo, hi] = a.interval!, at = (x: number) => `${50 + (x / span) * 50}%`, clear = !early && (lo > 0 || hi < 0);
  return <><Same /><span aria-hidden className="absolute top-1/2 h-[3px] -translate-y-1/2 rounded-full bg-act" style={{ left: at(lo), width: `${((hi - lo) / span) * 50}%` }} /><span aria-hidden className={`absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-act ring-2 ring-sheet ${clear ? 'bg-act' : 'bg-sheet'}`} style={{ left: at(a.difference!) }} /><span className="sr-only">{clear ? (lo > 0 ? 'More clicks' : 'Fewer clicks') : early ? 'Too early to say' : 'Could be luck'}</span></>;
}

function GetResults({ test, platforms, onClose, onDone }: { test: Test; platforms: Platform[]; onClose: () => void; onDone: () => Promise<void> }) {
  const { email } = useSpace(), [id, setId] = useState(platforms.find((p) => p.id === test.connection_id)?.id ?? platforms[0]!.id), [ids, setIds] = useState<Record<string, string>>(Object.fromEntries(test.variants.map((v) => [v.key, v.externalId ?? '']))), [error, setError] = useState(''), [busy, setBusy] = useState(false), p = platforms.find((x) => x.id === id)!;
  const go = async (e: FormEvent) => { e.preventDefault(); setBusy(true); setError(''); try { await post(`/v1/emails/${email.id}/ab-tests/${test.id}/sync-metrics`, { connection_id: id, external_ids: ids }); await onDone(); } catch (x) { setError((x as Error).message); setBusy(false); } };
  return <Modal open onClose={onClose} title="Get results"><form onSubmit={(e) => void go(e)} className="space-y-5"><Select label="Where did you send it?" value={id} onChange={setId} options={platforms.map((x) => ({ value: x.id, label: x.name }))} {...(p.sandbox ? { hint: 'A practice platform with made-up sends. Try practice-a and practice-b.' } : p.results.hint ? { hint: p.results.hint } : {})} />
    <div className="space-y-4">{test.variants.map((v) => <Text key={v.key} label={`${v.label}: ${p.results.id.charAt(0).toLowerCase()}${p.results.id.slice(1)}`} value={ids[v.key] ?? ''} onChange={(e) => setIds((o) => ({ ...o, [v.key]: e.target.value }))} required maxLength={200} autoComplete="off" spellCheck={false} />)}</div>
    {error && <Note tone="stop" role="alert">{error}</Note>}<div className="flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button><Button type="submit" look="main" busy={busy}>Get results</Button></div></form></Modal>;
}

interface Row { id: number; text: string; why?: string; op?: unknown; flags?: Flag[] }
function NewTest({ onClose, onDone }: { onClose: () => void; onDone: () => Promise<void> }) {
  const { email, doc } = useSpace(), toast = useToast(), [what, setWhat] = useState<What>('subject'), [rows, setRows] = useState<Row[]>([{ id: 1, text: '' }]), [goal, setGoal] = useState(''), [ideas, setIdeas] = useState<Ideas | null>(null), [people, setPeople] = useState('20000'), [rate, setRate] = useState('3'), [error, setError] = useState(''), [busy, setBusy] = useState<'ideas' | 'save' | null>(null);
  const typed = what === 'subject' || what === 'preheader', now = typed ? doc.settings[what] : ideas?.variants[0]?.before, filled = rows.filter((r) => r.text.trim()), rivals = Math.max(1, filled.length), name = NAMES[what].toLowerCase();
  const baseline = Math.min(0.9, Math.max(0.001, Number(rate) / 100 || 0.03)), { each, plan } = planFor(Number(people) || 0, baseline, rivals), lift = plan?.lift ?? null;
  const turn = (w: What) => { setWhat(w); setIdeas(null); setError(''); setRows(w === 'subject' || w === 'preheader' ? [{ id: Date.now(), text: '' }] : []); };
  const tryIt = async (key: 'ideas' | 'save', f: () => Promise<void>) => { setBusy(key); setError(''); try { await f(); } catch (e) { setError((e as Error).message); } finally { setBusy(null); } };
  const write = () => tryIt('ideas', async () => { const r = await post<Ideas>(`/v1/emails/${email.id}/ai/ab-variants`, { focus: what, count: 3, ...(goal.trim() ? { goal: goal.trim() } : {}), save_version: email.save_version }); setIdeas(r); setRows((old) => [...old.filter((x) => x.text.trim() && !x.op), ...r.variants.map((v, i) => ({ id: Date.now() + i, text: v.after, why: v.hypothesis, op: v.op, flags: v.flags }))].slice(0, 5)); if (!r.variants.length) setError(r.cannot[0] ?? `Nothing that fits the brand rules came back for the ${name}. Try again with a different goal.`); });
  const save = () => tryIt('save', async () => {
    const letter = (i: number) => String.fromCharCode(66 + i);
    await post(`/v1/emails/${email.id}/ab-tests`, { name: `${NAMES[what]} test`, focus: what, plan: plan ?? { baseline, lift: 5 }, variants: [{ key: 'a', label: 'Control', subject: doc.settings.subject, preheader: doc.settings.preheader }, ...filled.map((r, i) => ({ key: letter(i).toLowerCase(), label: `Version ${letter(i)}`, ...(r.why ? { hypothesis: r.why } : {}), subject: doc.settings.subject, preheader: doc.settings.preheader, ...(typed ? { [what]: r.text.trim() } : { ops: [r.op] }) }))] });
    await onDone(); toast('Test saved. The email itself hasn’t changed.', 'go');
  });
  return <Modal open onClose={onClose} title="New A/B test" wide><form onSubmit={(e) => { e.preventDefault(); void save(); }} className="space-y-7">
    <section className="space-y-3"><h3 className="text-sm font-semibold">What do you want to test?</h3><Segmented label="What do you want to test?" value={what} onChange={turn} options={(Object.keys(NAMES) as What[]).map((k) => ({ value: k, label: NAMES[k] }))} className="max-w-xl max-sm:grid max-sm:grid-cols-2" /></section>
    <section className="space-y-3">{now && <div className="rounded-ctl bg-well px-4 py-3"><span className="block text-xs font-semibold text-soft">Control: what the email says now</span><span className="text-lg">{now}</span></div>}
      {rows.map((r, i) => <div key={r.id} className="space-y-2">{r.flags && <Flags list={r.flags} />}<div className="flex items-end gap-2"><div className="min-w-0 flex-1">{typed ? <Text label={`Version ${String.fromCharCode(66 + i)}`} value={r.text} maxLength={255} onChange={(e) => setRows((l) => l.map((x) => (x.id === r.id ? { id: x.id, text: e.target.value, ...(x.why ? { why: x.why } : {}) } : x)))} {...(r.why ? { hint: r.why } : {})} /> : <div className="rounded-ctl px-4 py-3 shadow-ctl"><span className="block text-xs font-semibold text-soft">Version {String.fromCharCode(66 + i)}</span><span className="text-lg">{r.text}</span>{r.why && <span className="block text-xs text-soft">{r.why}</span>}</div>}</div>{(rows.length > 1 || !typed) && <Button small look="quiet" className={r.why && typed ? 'mb-[1.65rem]' : 'mb-1'} onClick={() => setRows((l) => l.filter((x) => x.id !== r.id))}>Remove<span className="sr-only"> version {String.fromCharCode(66 + i)}</span></Button>}</div></div>)}
      <div className="flex flex-wrap items-end gap-x-3 gap-y-3 pt-1"><div className="min-w-56 flex-1"><Text label="What should the new versions do better? (optional)" placeholder="Make the benefit clearer" value={goal} maxLength={300} onChange={(e) => setGoal(e.target.value)} /></div><Button icon="spark" busy={busy === 'ideas'} onClick={() => void write()}>{ideas ? 'Write more ideas with AI' : 'Write ideas with AI'}</Button>{typed && rows.length < 5 && <Button icon="plus" onClick={() => setRows((l) => [...l, { id: Date.now(), text: '' }])}>Add a version</Button>}</div>
      {busy === 'ideas' ? <Working what={`Writing ${name} ideas`}>Each one is checked against the brand rules before you see it.</Working> : ideas && !!ideas.variants.length && <Wrote w={ideas.writer}>{ideas.refused.length ? `${ideas.refused.length} more broke a brand rule and ${ideas.refused.length === 1 ? 'was' : 'were'} left out.` : ''}</Wrote>}</section>
    <section className="space-y-3"><h3 className="text-sm font-semibold">Can this test tell you anything?</h3><div className="grid gap-4 sm:grid-cols-2"><Text label="People you can send to, in all" type="number" inputMode="numeric" min={2} max={100_000_000} required value={people} onChange={(e) => setPeople(e.target.value)} /><Text label="People who usually click, out of 100" type="number" inputMode="decimal" min={0.1} max={90} step={0.1} required value={rate} onChange={(e) => setRate(e.target.value)} /></div>
      <Note tone={lift === null || lift > 0.6 ? 'wait' : 'plain'}>{lift === null ? <>About {count(each)} people in each version is too few to learn anything. Send everyone the version you like best.</> : <><strong>About {count(each)} people in each version can show a change from {share(baseline)} to {share(Math.min(1, baseline * (1 + lift)))} or more.</strong> {lift > 0.6 ? 'Few emails improve that much, so expect “no clear winner”. Fewer versions or more people would help.' : 'Anything smaller would look like luck.'} This allows for 1 in 10 messages not arriving.</>}</Note></section>
    {error && <Note tone="stop" role="alert">{error}</Note>}
    <div className="sticky -bottom-6 -mb-6 flex flex-wrap items-center justify-between gap-3 bg-sheet pt-3 pb-6"><p className="flex items-center gap-1.5 text-sm text-soft"><Icon n="shield" size={14} />Every version has to pass the brand rules.</p><div className="ml-auto flex gap-2"><Button onClick={onClose}>Cancel</Button><Button type="submit" look="main" busy={busy === 'save'} disabled={!filled.length || busy === 'ideas'}>Save the test</Button></div></div>
  </form></Modal>;
}
