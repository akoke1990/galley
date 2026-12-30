'use client';
import Link from 'next/link'; import { useRouter } from 'next/navigation'; import { useState } from 'react';
import type { Declined } from '@galley/governance'; import { post, useData } from '@/lib/api'; import { langName } from '@/lib/lang'; import type { EmailBrief, Written } from '@/lib/types';
import { TranslatePanel } from '@/ui/email-v2/localize-ai'; import { Icon } from '@/ui/icons'; import { Button, Check, Loading, Note, Panel, StatusTag, Tag, useAction, useCan, useToast } from '@/ui/kit'; import { useSpace } from '@/ui/workspace';

/** `moduleId` is 0 for the subject line and other settings. */
interface Spot { moduleId: number; elementId?: number; audienceId?: string; setting?: string; name: string }
interface Drift { sourceId: string; sourceName: string; sourceLang: string; inSync: boolean; changes: { name: string; kind: 'added' | 'removed' | 'changed' }[]; untranslated: Spot[]; /** Translated already, but the original says something else now. */ outdated: Spot[] }
const link = 'font-semibold underline decoration-line underline-offset-4 hover:decoration-act', KIND = { added: 'new', removed: 'taken out', changed: 'changed' };

export default function Translations() { const { email } = useSpace(); return <div className="touch mx-auto max-w-3xl space-y-5 p-5 max-sm:px-4">{email.source_id ? <Translation /> : <Original />}</div>; }

/** The original only makes translations and shows how they stand. Nothing here writes into it. */
function Original() {
  const { email, lib } = useSpace(), can = useCan(), toast = useToast(), { data, error, reload } = useData<EmailBrief[]>(`/v1/emails?source_id=${email.id}&page_size=50`), [on, setOn] = useState<string[]>([]), { busy, run } = useAction(); if (!data) return <Loading error={error} what="Finding translations" />;
  const left = lib.config.languages.filter((l) => l !== email.lang && !data.some((x) => x.lang === l)), make = () => run('make', async () => { const made = await post<EmailBrief[]>(`/v1/emails/${email.id}/localize`, { languages: on }); setOn([]); await reload(); toast(`${made.map((x) => langName(x.lang)).join(' and ')} ready to translate.`, 'go'); });
  return <><Panel title="Translations"><p className="text-soft">This is the original, in {langName(email.lang)}. {data.length ? 'Open a translation to work on it. Each has its own checks and approvals.' : 'A translation is a campaign of its own. It keeps these sections, and tells you when this one changes.'}</p>{data.length > 0 && <ul className="mt-2 divide-y divide-line border-t border-line">{data.map((x) => <Row key={x.id} x={x} />)}</ul>}</Panel>
    {can('email.edit') && (left.length > 0 ? <Panel title="Add languages"><div className="flex flex-wrap gap-x-6 gap-y-3 max-sm:flex-col max-sm:gap-y-0">{left.map((l) => <Check key={l} label={langName(l)} checked={on.includes(l)} onChange={(c) => setOn((p) => (c ? [...p, l] : p.filter((y) => y !== l)))} />)}</div><Button look="main" className="mt-4" busy={busy === 'make'} disabled={!on.length} onClick={() => void make()}>{on.length > 1 ? `Create ${on.length} translations` : 'Create translation'}</Button></Panel>
      : <p className="px-1 text-sm text-soft">{data.length ? 'There is a translation for every language in this library.' : 'This library has one language. An admin can add more under Libraries.'}</p>)}</>;
}
function Row({ x }: { x: EmailBrief }) {
  const d = useData<Drift>(`/v1/emails/${x.id}/drift`).data, left = d?.untranslated.length ?? 0;
  return <li className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-3 last:pb-0"><div className="min-w-0 flex-1 basis-56"><Link href={`/emails/${x.id}/translations`} className={`${link} inline-flex items-center max-md:min-h-11`}>{langName(x.lang)}</Link><p className="truncate text-sm text-soft">{x.name}</p></div><span className="flex flex-wrap gap-1.5"><StatusTag s={x.status} />{d && !d.inSync && <Tag tone="wait">The original changed</Tag>}{left > 0 && <Tag>{left} to translate</Tag>}</span></li>;
}

function Translation() {
  const { email, reload, canEdit } = useSpace(), d = useData<Drift>(`/v1/emails/${email.id}/drift`), { busy, run } = useAction(), [again, setAgain] = useState<Spot[]>([]), [unfit, setUnfit] = useState<Declined[]>([]); if (!d.data) return <Loading error={d.error} what="Comparing with the original" />;
  const x = d.data, left = x.untranslated;
  // Once they match, nothing on the server remembers which translated words the change affected, so they stay listed here.
  const match = () => run('sync', async () => { const stale = x.outdated, r = await post<Written>(`/v1/emails/${email.id}/sync`, { save_version: email.save_version }); await reload(); await d.reload(); setAgain(stale); setUnfit(r.declined); });
  return <><p className="px-1">This is the {langName(email.lang)} version of <Link className={link} href={`/emails/${x.sourceId}/translations`}>{x.sourceName}</Link>. {x.inSync && 'Its sections match the original.'}</p>
    {!x.inSync && <Panel title="The original changed"><div className="space-y-3"><ul className="list-disc space-y-1 pl-5">{x.changes.map((c, i) => <li key={i}>{c.name}: {KIND[c.kind]}</li>)}</ul><p className="text-sm text-soft">Matching it brings in new sections and anything nobody has translated yet. Words you translated stay, unless a newer version of a section doesn’t allow them. You’ll see those here.</p><Button look="main" busy={busy === 'sync'} disabled={!canEdit} onClick={() => void match()}>Match the original</Button></div></Panel>}
    {unfit.length > 0 && <Panel title="These words no longer fit" action={<Button small look="quiet" onClick={() => setUnfit([])}>Done</Button>}><div role="alert" className="space-y-3"><p className="text-soft">A section has a newer version, and it turned these down. The original’s words are there for now.</p><ul className="divide-y divide-line border-t border-line">{unfit.map((u, i) => <li key={i} className="space-y-1 py-2.5"><p className="text-sm">{u.message}</p>{typeof u.attempted === 'string' && <p className="text-sm text-soft">You had: <span lang={email.lang} className="text-ink">{u.attempted}</span></p>}</li>)}</ul></div></Panel>}
    {again.length > 0 && <Panel title="Read these again" action={<Button small look="quiet" onClick={() => setAgain([])}>Done</Button>}><p className="text-soft">The original says something new here. Your translation did not change.</p><Spots list={again} /></Panel>}
    {canEdit ? <TranslatePanel from={x.sourceLang} next={x.inSync && left.length > 0} onSaved={d.reload} /> : email.status === 'deployed' && <Note>This version is live, so its words cannot change. Copy it to edit.</Note>}
    <Panel title={left.length ? `${left.length} still to translate` : 'Everything is translated'}>{left.length ? <><p className="text-soft">These still read as they do in the original.</p><Spots list={left} /></> : <p className="text-soft">Have a fluent reader check it before you ask for review.</p>}</Panel></>;
}
/** Parts of this version, each opening in the builder. */
function Spots({ list }: { list: Spot[] }) {
  const { email, setAim, setAudience } = useSpace(), router = useRouter();
  const open = (s: Spot) => { const v = s.audienceId && email.variants.find((y) => Object.values(y.selection).includes(s.audienceId!)); if (v) setAudience(v.key); setAim(s.moduleId ? { moduleId: s.moduleId, ...(s.elementId ? { elementId: s.elementId } : {}) } : null); router.push(`/emails/${email.id}`); };
  return <ul className="mt-2 divide-y divide-line border-t border-line">{list.map((s) => <li key={`${s.moduleId}:${s.elementId}:${s.audienceId}:${s.setting}`}><button type="button" onClick={() => open(s)} className="group flex min-h-10 w-full items-center gap-2 py-1.5 text-left hover:text-act-dark"><span className="min-w-0 flex-1">{s.name}</span><Icon n="right" size={14} className="text-soft group-hover:text-act" /></button></li>)}</ul>;
}
