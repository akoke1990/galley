'use client';
import Link from 'next/link'; import { useRouter } from 'next/navigation'; import { useEffect, useState } from 'react';
import { plainSignature } from '@galley/ast/signature-start'; import { get, post, useData, useList } from '@/lib/api'; import { day } from '@/lib/doc'; import type { SignatureRow, SignersMeta } from '@/lib/signers'; import type { Doc, EmailFull, Library, LibraryBrief, ModuleRow } from '@/lib/types'; import { Button, Empty, Loading, Modal, Select, StatusTag, Text, useAction, useCan } from '@/ui/kit'; import { Miniature, PageThumb } from '@/ui/miniature'; import { Area } from '@/ui/signatures/area';

export default function Signatures() {
  const list = useList<SignatureRow, { counts: SignersMeta['counts'] | null }>('/v1/signatures'), can = useCan(), [open, setOpen] = useState(false), rows = list.data?.data, counts = list.data?.meta.counts, add = can('email.edit') && <Button look="main" icon="plus" onClick={() => setOpen(true)}>New signature</Button>;
  const say = (r: SignatureRow) => [r.people ? `${r.people} ${r.people === 1 ? 'person' : 'people'}` : 'Nobody yet', r.waiting_on ? `waiting for ${r.waiting_on}` : r.released ? (r.released.current ? `released ${day(r.released.at)}` : 'an earlier version is in use') : ''].filter(Boolean).join(', ');
  return <Area title="Signatures" lead="One design, filled in with each person’s own details, approved once and sent to everyone." action={rows?.length !== 0 && add}>
    {!rows ? <Loading error={list.error} what="Opening signatures" /> : <>{counts && <Health c={counts} />}
      {rows.length ? <ul className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">{rows.map((r) => <li key={r.id} className="group sheet relative min-w-0 overflow-hidden transition-shadow duration-200 hover:shadow-lift"><div className="flex h-52 items-start justify-center overflow-hidden bg-desk px-6 pt-6"><PageThumb id={r.id} hash={r.content_hash} width={320} height={220} className="transition-transform duration-200 group-hover:-translate-y-1" /></div><div className="space-y-2 p-5"><Link href={`/signatures/${r.id}`} className="title block text-xl outline-none after:absolute after:inset-0 after:rounded-sheet focus-visible:after:outline-2 focus-visible:after:outline-act">{r.name}</Link><div className="flex flex-wrap items-center gap-x-3 gap-y-1"><StatusTag s={r.status} /><span className="text-sm text-soft">{say(r)}</span></div><p className="text-xs text-soft">{r.library}, changed {day(r.updated_at)}</p></div></li>)}</ul>
        : <Empty title="No signatures yet" action={add}>Start from a template, or from the parts your admin made for signatures.</Empty>}</>}
    <Modal open={open} onClose={() => setOpen(false)} title="New signature" wide><Start /></Modal></Area>;
}
/** How many people are covered, and the two lists worth looking at. */
function Health({ c }: { c: SignersMeta['counts'] }) {
  if (!c.active) return <div className="sheet flex flex-wrap items-center justify-between gap-4 p-5"><p className="max-w-[60ch]">Nobody is here to give a signature to yet. Bring people in from your HR system, your directory or a file. They do not get a Galley account.</p><Link className="font-semibold text-act underline underline-offset-4" href="/signatures/people">Add people</Link></div>;
  const one = (n: number, label: string, href: string, tone = '') => <Link href={href} className="min-w-0 flex-1 rounded-xl px-4 py-2 hover:bg-well"><span className={`title block text-3xl tabular-nums ${n ? tone : 'text-soft'}`}>{n}</span><span className="text-sm text-soft">{label}</span></Link>;
  return <section aria-label="Coverage" className="sheet flex flex-wrap gap-2 p-3">{one(c.active - c.unassigned, 'have a signature', '/signatures/people')}{one(c.unassigned, 'have none', '/signatures/people?show=unassigned', 'text-stop')}{one(c.incomplete, 'miss a detail', '/signatures/people?show=incomplete', 'text-wait')}</section>;
}
/** A library with nothing for signatures gets one plain part. It is an ordinary module, so the same rules and checks apply to it. */
async function addPlainPart(lib: Library) {
  const taken = new Set((await get<ModuleRow[]>('/v1/modules')).map((m) => m.key)); let key = 'signature_details'; for (let i = 2; taken.has(key); i++) key = `signature_details_${i}`;
  await post('/v1/modules', plainSignature(key, lib.brand)); await post(`/v1/modules/${key}/publish`, { update_policy: 'optional', library_ids: [lib.id] }); return key;
}
function Start() {
  const router = useRouter(), can = useCan(), { busy, run } = useAction(), libs = useData<LibraryBrief[]>('/v1/libraries'), [libId, setLib] = useState(''), [name, setName] = useState(''), [pick, setPick] = useState('');
  const id = libId || libs.data?.[0]?.id, lib = useData<Library>(id ? `/v1/libraries/${id}` : null).data, kits = lib?.templates.filter((t) => t.channel === 'signature') ?? [], parts = lib?.modules.filter((m) => m.channels.includes('signature')) ?? [], chosen = kits.find((t) => t.id === pick) ?? kits[0];
  // Most companies keep signatures in one library, so the form opens on the first that has a template for them.
  useEffect(() => { let on = true; void (async () => { for (const l of libs.data ?? []) { const x = await get<Library>(`/v1/libraries/${l.id}`).catch(() => null); if (!on) return; if (x?.templates.some((t) => t.channel === 'signature')) { setLib((v) => v || l.id); return; } } })(); return () => { on = false; }; }, [libs.data]);
  if (!libs.data) return <Loading error={libs.error} />;
  const makes = !parts.length && can('module.manage');
  const submit = () => run('go', async () => {
    const r = await post<{ email: EmailFull }>('/v1/emails', chosen ? { name, template_id: chosen.id } : { name, library_id: lib!.id, channel: 'signature', modules: [parts[0]?.key ?? await addPlainPart(lib!)] });
    router.push(`/signatures/${r.email.id}`);
  });
  return <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
    <div className="grid gap-4 sm:grid-cols-2">
      <Text label="Name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Company signature" required maxLength={255} />
      {libs.data.length > 1 && <Select label="Library" value={id!} onChange={(v) => { setLib(v); setPick(''); }} options={libs.data.map((l) => ({ value: l.id, label: l.name }))} />}
    </div>
    {!lib ? <Loading /> : kits.length ? <fieldset><legend className="mb-2 text-sm font-semibold">Start from</legend><div className="space-y-2">{kits.map((t) => <label key={t.id} className={`flex min-w-0 cursor-pointer items-start gap-3 overflow-hidden rounded-xl p-3 transition-colors duration-150 ${chosen?.id === t.id ? 'bg-act-wash shadow-[inset_0_0_0_1.5px_var(--color-act)]' : 'shadow-[inset_0_0_0_1px_var(--color-line)] hover:bg-well'}`}><input type="radio" name="start-from" className="mt-1 size-4 shrink-0 accent-act" checked={chosen?.id === t.id} onChange={() => setPick(t.id)} /><Peek id={t.id} lib={lib} /><span className="min-w-0 flex-1"><span className="block font-semibold">{t.name}</span><span className="block text-sm text-soft">{t.description}</span></span></label>)}</div></fieldset>
      : <p className="max-w-[60ch] text-sm">{parts.length ? 'This library has no signature template yet, so you start with one part and add others.' : makes ? 'This library has nothing for signatures yet. Galley will add one plain part to it: name, job title, phone and email, in its Brand Book’s font. You can change it under Modules.' : 'This library has no parts for signatures yet. An admin can make one under Modules, or choose another library.'}</p>}
    <Button type="submit" look="main" busy={busy === 'go'} disabled={!lib || (!chosen && !parts.length && !makes)}>Create signature</Button></form>;
}
function Peek({ id, lib }: { id: string; lib: Library }) { const doc = useData<{ doc: Doc }>(`/v1/templates/${id}`).data?.doc; return <span className="block h-20 w-28 shrink-0 overflow-hidden rounded-md bg-white p-1 shadow-sheet max-sm:hidden">{doc && <Miniature modules={doc.modules} brand={lib.brand} width={104} wide={330} />}</span>; }

