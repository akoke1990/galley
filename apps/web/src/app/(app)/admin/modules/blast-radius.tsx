'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useData } from '@/lib/api';
import type { ModuleRow, Status } from '@/lib/types';
import { Button, Loading, Modal, Note, Panel, Select, StatusTag, Tag } from '@/ui/kit';

interface Issue { moduleId: number; key: string; rule: string; message: string; blocking: boolean }
interface Work { id: string; name: string; status: Status; library_id: string; channel?: string; issues?: Issue[]; missing_disclaimers?: string[] }
interface Impact {
  compared: { libraries: string[]; campaigns: number; signatures: number; modules: boolean; disclaimers: string[]; uses?: { campaigns: number; signatures: number } };
  outdated_campaigns: Work[]; missing_disclaimer_campaigns: Work[]; affected_signatures: Work[]; not_checked: Work[]; total_affected: number;
}
const count = (n: number, one: string) => `${n || 'no'} ${one}${n === 1 ? '' : 's'}`;

/** What was looked at, in one breath, so an empty list can't be read as more than it is. */
function scope({ compared: c }: Impact, name?: string) {
  const all = `${count(c.campaigns, 'campaign')} and ${count(c.signatures, 'signature')} in ${c.libraries.length === 1 ? c.libraries[0] : `${c.libraries.length} libraries`}`;
  if (c.uses) return `Galley looked through ${all}. ${name} is in ${count(c.uses.campaigns, 'campaign')} and ${count(c.uses.signatures, 'signature')}. Disclaimers and archived work weren’t part of this.`;
  return `Galley compared ${all} with the latest published modules${c.disclaimers.length ? `, and searched the campaigns for ${c.disclaimers.length === 1 ? 'the disclaimer' : `the ${c.disclaimers.length} disclaimers`} their Brand Books require` : '. No Brand Book here requires a disclaimer'}. Archived work wasn’t part of this${c.disclaimers.length ? ', and signatures weren’t searched for disclaimers' : ''}.`;
}
function List({ title, rows, onOpen }: { title: string; rows: Work[]; onOpen: () => void }) {
  if (!rows.length) return null;
  return <Panel title={`${title} (${rows.length})`}><ul className="divide-y divide-line">{rows.map((r) => <li key={r.id} className="space-y-1.5 py-3">
    <div className="flex flex-wrap items-center gap-2"><Link href={`/${r.channel ? 'emails' : 'signatures'}/${r.id}`} onClick={onOpen} className="font-semibold text-act underline underline-offset-4">{r.name}</Link><StatusTag s={r.status} />{r.channel === 'landing_page' && <Tag>Landing page</Tag>}</div>
    {!!r.issues?.length && <ul className="space-y-1 text-sm">{r.issues.map((i, n) => <li key={n} className="flex flex-wrap items-center gap-2">{r.status !== 'deployed' && <Tag tone={i.blocking ? 'stop' : 'wait'}>{i.blocking ? 'Blocks release' : 'Optional'}</Tag>}<span className="text-ink-2">{i.message}</span></li>)}</ul>}
    {!!r.missing_disclaimers?.length && <p className="text-sm text-ink-2">Missing: {r.missing_disclaimers.join(', ')}</p>}
  </li>)}</ul></Panel>;
}

/** Work on an older or removed module, or without a disclaimer its Brand Book requires. */
export function BlastRadiusModal({ open, onClose, modules }: { open: boolean; onClose: () => void; modules: ModuleRow[] }) {
  const [key, setKey] = useState(''), { data, error, stale, reload } = useData<Impact>(open ? `/v1/governance/blast-radius${key ? `?module_key=${encodeURIComponent(key)}` : ''}` : null);
  const nameOf = (m?: ModuleRow) => (m?.published ?? m?.draft)?.name ?? key, c = data?.compared, looked = c ? c.campaigns + c.signatures : 0;
  const clear = !c || data.total_affected ? null : !looked ? 'There is nothing to compare yet.' : c.uses ? (c.uses.campaigns + c.uses.signatures ? 'All of them use the latest version.' : 'Nothing uses it.') : `Every module in use is the latest version${c.disclaimers.length ? ', and no required disclaimer is missing' : ''}.`;
  return <Modal open={open} onClose={onClose} title="Impact check" wide>
    <div className="space-y-5">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-56 flex-1"><Select label="Look for" value={key} onChange={setKey} options={[{ value: '', label: 'All modules and required disclaimers' }, ...modules.map((m) => ({ value: m.key, label: nameOf(m) === key ? m.key : nameOf(m) }))]} /></div>
        <Button small onClick={() => void reload()}>Check again</Button>
      </div>
      {!data || stale ? <Loading error={error} what="Comparing campaigns and signatures" /> : <>
        <p className="max-w-[70ch] text-sm text-soft">{scope(data, nameOf(modules.find((m) => m.key === key)))}</p>
        {clear && <Note tone={looked && (!c!.uses || c!.uses.campaigns + c!.uses.signatures) && !data.not_checked.length ? 'go' : 'plain'}>{clear}</Note>}
        <List title="Campaigns on an older or removed module" rows={data.outdated_campaigns} onOpen={onClose} />
        <List title="Campaigns missing a required disclaimer" rows={data.missing_disclaimer_campaigns} onOpen={onClose} />
        <List title="Signatures on an older or removed module" rows={data.affected_signatures} onOpen={onClose} />
        <List title="Galley couldn’t read these, so they aren’t counted" rows={data.not_checked} onOpen={onClose} />
      </>}
    </div>
  </Modal>;
}
