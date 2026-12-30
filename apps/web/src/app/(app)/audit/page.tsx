'use client';
import Link from 'next/link';
import { useState } from 'react';
import { get, post, useData } from '@/lib/api';
import { when, words } from '@/lib/doc';
import type { AuditRow } from '@/lib/types';
import { AuditList } from '@/ui/audit';
import { Button, FilePick, Loading, Note, Panel, Picker, Tag, linkLook, useAction, useCan, useToast } from '@/ui/kit';
import { Page } from '@/ui/shell';

interface ChainVerify {
  valid: boolean;
  entries: number;
  head: string;
  brokenAt?: number;
  reason?: string;
}

interface AnchorReceipt {
  tenantId: string;
  seq: number;
  hash: string;
  entries: number;
  valid: boolean;
  anchoredAt: string;
  signature: string;
}

type ReceiptCheck = { genuine: false; reason: string } | { genuine: true; anchoredAt: string; entries: number; matches: boolean; since: number };

const NOT_ONE = 'That isn’t a receipt. Choose the file you downloaded here, or one that the anchor script stored.';
const opened = async (f: File): Promise<Record<string, unknown>> => {
  const x: unknown = f.size < 100_000 ? await f.text().then(JSON.parse).catch(() => null) : null;
  if (!x || typeof x !== 'object' || Array.isArray(x)) throw new Error(NOT_ONE);
  return x as Record<string, unknown>;
};
const count = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

interface OverdueStageSummary {
  reviewId: string;
  emailId: string;
  emailName: string;
  stageKey: string;
  stageName: string;
  role: string;
  dueAt: string;
}

interface SlaCheckResult {
  checked: number;
  notified: number;
  overdueStages: OverdueStageSummary[];
}

export default function Audit() {
  const can = useCan();
  const toast = useToast();
  const [kind, setKind] = useState('');
  const [before, setBefore] = useState<number[]>([]);
  const { data, error } = useData<AuditRow[]>(
    `/v1/audit?limit=100${kind ? `&action=${kind}` : ''}${before.length ? `&before=${before.at(-1)}` : ''}`,
    true,
  );
  const { busy, run } = useAction();
  const [chain, setChain] = useState<ChainVerify | null>(null);
  const [anchor, setAnchor] = useState<AnchorReceipt | null>(null);
  const [checked, setChecked] = useState<{ file: string; is: ReceiptCheck } | null>(null);
  const [sla, setSla] = useState<SlaCheckResult | null>(null);

  const canCheckSla = can('settings.manage') || can('review.request');

  const receipt = anchor ? JSON.stringify(anchor, null, 2) : '';
  const saveReceipt = () => {
    if (!anchor) return;
    const a = document.createElement('a'), url = URL.createObjectURL(new Blob([receipt], { type: 'application/json' }));
    a.href = url;
    a.download = `galley-audit-receipt-${anchor.anchoredAt.slice(0, 10)}.json`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };
  const copyReceipt = () => {
    if (!anchor) return;
    void navigator.clipboard.writeText(receipt).then(
      () => toast('Receipt copied.', 'go'),
      () => toast('Could not copy to clipboard.', 'stop'),
    );
  };

  return (
    <Page
      title="Audit log"
      lead="Every entry is linked to the one before it by a hash, so a changed or missing entry shows."
      action={
        <div className="flex flex-wrap gap-2">
          <Button look="main" busy={busy === 'v'} onClick={() => void run('v', async () => setChain(await get('/v1/audit/verify')))}>
            Verify log
          </Button>
          <Button
            icon="shield"
            busy={busy === 'anchor'}
            onClick={() => void run('anchor', async () => setAnchor(await get<AnchorReceipt>('/v1/audit/anchor')))}
          >
            Signed receipt
          </Button>
          <FilePick
            label="Check a receipt"
            text="Check a receipt"
            icon="file"
            accept=".json"
            file={checked?.file}
            busy={busy === 'check'}
            onPick={(f) => {
              if (f)
                void run('check', async () => {
                  setChecked(null);
                  setChecked({ file: f.name, is: await post<ReceiptCheck>('/v1/audit/anchor/check', await opened(f)) });
                });
            }}
          />
          {canCheckSla && (
            <Button
              icon="half"
              busy={busy === 'sla'}
              onClick={() => void run('sla', async () => setSla(await post<SlaCheckResult>('/v1/scheduler/sla-check', {})))}
            >
              Check overdue reviews
            </Button>
          )}
          <a className={linkLook()} href="/api/v1/audit/export?format=csv" download>
            Export CSV
          </a>
          <a className={linkLook()} href="/api/v1/audit/export?format=json" download>
            Export JSON
          </a>
        </div>
      }
    >
      {chain && (
        <Note role="status" tone={chain.valid ? 'go' : 'stop'}>
          {chain.valid ? (
            <>
              All {chain.entries} entries are intact. Latest hash <span className="font-mono break-all">{chain.head}</span>
            </>
          ) : (
            `Entry ${chain.brokenAt} does not check out. ${chain.reason}`
          )}
        </Note>
      )}

      {checked && !checked.is.genuine && (
        <Note role="alert" tone="stop">
          {checked.is.reason}
        </Note>
      )}
      {checked?.is.genuine && (
        <Note role={checked.is.matches ? 'status' : 'alert'} tone={checked.is.matches ? 'go' : 'stop'}>
          <p className="font-semibold">
            {checked.is.matches ? 'The log still says everything it said then.' : 'The log was changed after this receipt was made. Entries it covers were edited, removed or replaced.'}
          </p>
          <p>
            This workspace issued the receipt on {when(checked.is.anchoredAt)}, when the log had {count(checked.is.entries, 'entry', 'entries')}.
            {checked.is.matches && (checked.is.since ? ` ${count(checked.is.since, 'has', 'have')} been added since.` : ' Nothing has been added since.')}
          </p>
        </Note>
      )}

      {anchor && (
        <Panel
          title="Signed receipt"
          action={
            <div className="flex flex-wrap items-center gap-2">
              <Tag tone={anchor.valid ? 'go' : 'stop'} icon={anchor.valid ? 'check' : 'alert'}>
                {anchor.valid ? 'Log intact' : 'Log broken'}
              </Tag>
              <Button small onClick={saveReceipt}>
                Download
              </Button>
              <Button small icon="copy" onClick={copyReceipt}>
                Copy
              </Button>
            </div>
          }
        >
          <div className="space-y-3">
            <p className="text-sm text-soft">
              The log had {count(anchor.entries, 'entry', 'entries')} on {when(anchor.anchoredAt)}. Keep this somewhere Galley can’t change it. If
              anyone rewrites the log later, checking the receipt here shows it.
            </p>
            <pre className="max-h-72 overflow-auto rounded-xl bg-well p-3 font-mono text-xs break-all whitespace-pre-wrap">{receipt}</pre>
          </div>
        </Panel>
      )}

      {sla && (
        <Note role="status" tone={sla.overdueStages.length ? 'wait' : 'go'}>
          <div className="space-y-2">
            <p>
              Checked <strong>{sla.checked}</strong> open review {sla.checked === 1 ? 'stage' : 'stages'}:{' '}
              <strong>{sla.overdueStages.length}</strong> overdue, <strong>{sla.notified}</strong>{' '}
              {sla.notified === 1 ? 'reminder' : 'reminders'} dispatched.
            </p>
            {sla.overdueStages.length > 0 && (
              <ul className="space-y-1 text-xs">
                {sla.overdueStages.map((st) => (
                  <li key={`${st.reviewId}:${st.stageKey}`} className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <Link href={`/emails/${st.emailId}/review`} className="font-semibold text-act underline underline-offset-4">
                      {st.emailName}
                    </Link>
                    <span>
                      {st.stageName} ({words(st.role)}) · due {when(st.dueAt)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Note>
      )}

      <div className="flex items-center gap-2 text-sm">
        <span aria-hidden>Show</span>
        <Picker
          label="Show"
          className="!w-52"
          value={kind}
          onChange={(v) => {
            setKind(v);
            setBefore([]);
          }}
          options={[
            ['', 'Everything'],
            ['email.', 'Campaign changes'],
            ['guardrail.', 'Refused edits'],
            ['ai.', 'Model drafts'],
            ['qa.', 'Checks'],
            ['review.', 'Reviews'],
            ['email.deploy', 'Deployments'],
            ['brand.', 'Brand Books'],
            ['module.', 'Modules'],
            ['user.', 'People'],
            ['connection.', 'Connections'],
          ].map(([value, label]) => ({ value: value!, label: label! }))}
        />
      </div>

      <Panel>
        {data ? <AuditList rows={data} /> : <Loading error={error} />}
        <div className="mt-3 flex gap-2">
          {before.length > 0 && (
            <Button small onClick={() => setBefore((b) => b.slice(0, -1))}>
              Newer
            </Button>
          )}
          {data?.length === 100 && (
            <Button small onClick={() => setBefore((b) => [...b, data.at(-1)!.seq])}>
              Older
            </Button>
          )}
        </div>
      </Panel>
    </Page>
  );
}
