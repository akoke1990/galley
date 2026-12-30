'use client';
import { useState, type FormEvent } from 'react';
import type { SenderRecord, SenderReport } from '@galley/governance';
import { get } from '@/lib/api';
import { when } from '@/lib/doc';
import { Button, Panel, Tag, Text, useAction } from '../kit';
import { useSpace } from '../workspace';

const POLICY = { reject: 'Mail that fails is rejected.', quarantine: 'Mail that fails goes to spam.', none: '' };

/** Reads the public records mailbox providers use to check who sent an email. */
export function DomainAuthPanel() {
  const { email, lib } = useSpace(), [domain, setDomain] = useState(() => lib.brand.allowedDomains[0] ?? ''), [selectors, setSelectors] = useState(''), [report, setReport] = useState<SenderReport>(), { busy, run } = useAction();
  if (email.channel !== 'email') return null;
  const check = (e: FormEvent) => { e.preventDefault(); void run('dns', async () => setReport(await get<SenderReport>(`/v1/deliverability/domain?${new URLSearchParams({ domain: domain.trim(), ...(selectors.trim() ? { selectors: selectors.trim() } : {}) })}`))); };
  const keys = report?.dkim.selectors.filter((x) => x.state === 'found').map((x) => x.selector) ?? [];
  return <Panel title="Sender records"><div className="space-y-3.5">
    <p className="text-sm text-soft">Mailbox providers read these public records to check who sent an email. Reading them doesn’t show whether your mail reaches the inbox.</p>
    <form onSubmit={check} className="space-y-2.5">
      <Text label="Sending domain" placeholder="example.com" value={domain} onChange={(e) => setDomain(e.target.value)} />
      <Text label="DKIM selectors (optional)" placeholder="selector1, selector2" value={selectors} onChange={(e) => setSelectors(e.target.value)} />
      <Button type="submit" icon="shield" busy={busy === 'dns'} disabled={!domain.trim()}>Look up records</Button>
    </form>
    {report && <div className="border-t border-line pt-3">
      <p className="text-xs text-soft"><span className="font-mono text-ink">{report.domain}</span>, {when(report.checkedAt)}</p>
      <dl className="mt-1 divide-y divide-line">
        <Row name="SPF" what="Which servers may send" r={report.spf} />
        <Row name="DKIM" what="Keys that sign your mail" r={report.dkim} found={`Published at ${keys.join(', ')}.`} />
        <Row name="DMARC" what="What happens to mail that fails" r={report.dmarc} found={report.dmarc.policy && POLICY[report.dmarc.policy]} />
        <Row name="BIMI" what="Your logo in the inbox, optional" r={report.bimi} />
      </dl>
    </div>}
  </div></Panel>;
}
function Row({ name, what, r, found }: { name: string; what: string; r: Pick<SenderRecord, 'state' | 'problems' | 'notes'> & { record?: string }; found?: string | undefined }) {
  const [tone, says] = r.state === 'not_looked_up' ? ['plain', 'Not looked up'] as const : r.state === 'none' ? ['plain', 'None found'] as const : r.problems.length ? ['wait', 'Found, with problems'] as const : ['go', 'Found'] as const;
  return <div className="py-3"><dt className="flex flex-wrap items-center justify-between gap-2 text-sm"><span><span className="font-semibold">{name}</span> <span className="text-soft">{what}</span></span><Tag tone={tone}>{says}</Tag></dt>
    <dd className="mt-1 space-y-1 text-xs text-ink-2">{r.state === 'found' && found && <p>{found}</p>}{r.problems.map((x) => <p key={x} className="text-wait">{x}</p>)}{r.notes.map((x) => <p key={x} className="text-soft">{x}</p>)}{r.record && <p className="font-mono break-all text-soft">{r.record}</p>}</dd></div>;
}
