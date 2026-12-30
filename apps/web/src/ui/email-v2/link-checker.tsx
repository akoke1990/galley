'use client';
import { useState } from 'react';
import type { LinkResult, LinkState, LinkSummary } from '@galley/governance';
import { post } from '@/lib/api';
import { when } from '@/lib/doc';
import { Icon } from '../icons';
import { Button, Note, Panel, Picker, Tag, useAction } from '../kit';
import { useSpace } from '../workspace';

interface Report { summary: LinkSummary; links: LinkResult[]; checked_at: string; variant: string; variant_label: string; content_hash: string }
const SAYS: Record<LinkState, ['go' | 'stop' | 'plain', string]> = { works: ['go', 'Opened'], broken: ['stop', 'Broken'], not_checked: ['plain', 'Not checked'] };
/** Galley's own stand-in for a link the email platform adds later, such as unsubscribe, means nothing to a person. */
const named = (url: string) => (url.startsWith('data:') ? 'A picture inside the email' : url.startsWith('https://preview.galley.invalid/') ? `Your platform’s “${url.split('/').at(-1)!.replaceAll('_', ' ')}” link` : url ? '' : 'No address');
/** Worst news first, then what nobody knows yet. */
const ORDER: LinkState[] = ['broken', 'not_checked', 'works'];

/** Opens each link and picture once and says what answered. */
export function LinkCheckerPanel() {
  const { email, audience } = useSpace(), [variant, setVariant] = useState(audience.key), [report, setReport] = useState<Report>(), { busy, run } = useAction();
  const check = () => run('links', async () => setReport(await post<Report>(`/v1/emails/${email.id}/check-links`, { variant_key: variant })));
  const x = report?.summary, old = report && report.content_hash !== email.content_hash;
  return <Panel title="Links and pictures" action={x && <Tag tone={x.broken ? 'stop' : x.notChecked || !x.total ? 'plain' : 'go'}>{x.broken ? `${x.broken} broken` : `${x.works} of ${x.total} opened`}</Tag>}>
    <div className="space-y-3.5">
      <p className="text-sm text-soft">Galley opens each link and picture once and says what answered. It doesn’t read the pages.</p>
      <div className="flex flex-wrap items-center gap-2">
        {email.variants.length > 1 && <Picker small label="Audience" icon="segments" className="!w-52 max-sm:!w-full" value={variant} onChange={setVariant} options={email.variants.map((v) => ({ value: v.key, label: v.label }))} />}
        <Button icon="link" busy={busy === 'links'} onClick={() => void check()}>{report ? 'Check again' : 'Check links'}</Button>
      </div>
      {report && x && <div className="space-y-3">
        {old && <Note tone="wait">The content has changed since this check. Check again.</Note>}
        <p className="text-sm">{[`${x.works} opened`, `${x.broken} broken`, `${x.notChecked} not checked`].join(', ')}. <span className="text-soft">{email.variants.length > 1 && `${report.variant_label}, `}{when(report.checked_at)}</span></p>
        {!x.total ? <Note>There are no links or pictures in this version.</Note> : <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line">{report.links.toSorted((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state)).map((r) => <li key={`${r.kind}:${r.url}`} className="space-y-1.5 px-3.5 py-3 text-sm">
          <div className="flex items-start gap-2"><Icon n={r.kind === 'image' ? 'image' : 'link'} size={14} className="mt-1 text-soft" /><span className={`min-w-0 flex-1 leading-5 ${named(r.url) ? '' : 'font-mono text-xs break-all'}`}>{named(r.url) || r.url}</span><Tag tone={SAYS[r.state][0]}>{SAYS[r.state][1]}</Tag></div>
          {r.finalUrl !== r.url && <p className="pl-5.5 font-mono text-xs break-all text-soft">→ {r.finalUrl}</p>}
          {r.why && <p className={`pl-5.5 text-xs ${r.state === 'broken' ? 'text-stop' : 'text-ink-2'}`}>{r.why}</p>}
          {r.missingTracking.length > 0 && <p className="pl-5.5 text-xs text-wait">Missing tracking: {r.missingTracking.join(', ')}</p>}
          {!r.domainAllowed && <p className="pl-5.5 text-xs text-stop">This site isn’t on your list of approved sites.</p>}
        </li>)}</ul>}
      </div>}
    </div>
  </Panel>;
}
