'use client';
import { useState } from 'react';
import { api, post, useData } from '@/lib/api';
import { when } from '@/lib/doc';
import type { Connection } from '@/lib/types';
import { Button, Check, Loading, Modal, Note, Panel, Select, Tag, useAction, useConfirm, useToast } from '@/ui/kit';

type NotificationEvent =
  | 'review_requested'
  | 'review_approved'
  | 'changes_requested'
  | 'comment_mention'
  | 'signature_drift'
  | 'rollout_complete';

interface ChannelRow {
  id: string;
  connection_id: string;
  connection_name: string;
  provider: string;
  events: NotificationEvent[];
  enabled: boolean;
  last_sent_at: string | null;
  last_error: string | null;
  created_at: string;
}

const EVENTS: [NotificationEvent, string][] = [
  ['review_requested', 'Review requested'],
  ['review_approved', 'Review approved'],
  ['changes_requested', 'Changes requested'],
  ['comment_mention', 'Comment mention'],
  ['signature_drift', 'Signature drift'],
  ['rollout_complete', 'Rollout complete'],
];

const EVENT_LABEL = Object.fromEntries(EVENTS) as Record<NotificationEvent, string>;

/** Slack & Microsoft Teams notification channels section for /admin/settings. Uses zero solid green buttons on the main screen. */
export function NotificationChannels({ chatConns }: { chatConns: Connection[] }) {
  const channels = useData<ChannelRow[]>('/v1/notifications/channels');
  const [addOpen, setAddOpen] = useState(false);
  const { busy, run } = useAction();
  const confirm = useConfirm();
  const toast = useToast();

  const sendTest = (channelId?: string) => run(channelId ? `test-${channelId}` : 'test-all', async () => {
    try {
      const r = await post<{ sent: number; failed: number }>('/v1/notifications/test', channelId ? { channel_id: channelId } : {});
      if (r.failed) toast(r.sent ? `${r.sent} arrived and ${r.failed} didn’t. The reason is under each channel.` : 'The test didn’t arrive. The reason is under each channel.', 'stop');
      else toast(r.sent === 1 ? 'The test arrived.' : `${r.sent} tests arrived.`, 'go');
    } finally { await channels.reload(); }
  });

  const remove = async (ch: ChannelRow) => {
    if (!(await confirm({ title: `Remove ${ch.connection_name} notifications?`, body: 'Galley will stop posting alerts to this channel. The underlying connection stays active.', yes: 'Remove channel', stop: true }))) return;
    await run(`del-${ch.id}`, async () => {
      await api('DELETE', `/v1/notifications/channels/${ch.id}`);
      await channels.reload();
      toast('Notification channel removed.', 'go');
    });
  };

  return <Panel
    title="Slack & Teams notifications"
    action={<div className="flex flex-wrap gap-2">
      {(channels.data?.length ?? 0) > 0 && <Button small busy={busy === 'test-all'} onClick={() => void sendTest()}>Test all</Button>}
      <Button small onClick={() => setAddOpen(true)}>Add channel</Button>
    </div>}
  >
    <p className="mb-3 max-w-[65ch] text-sm text-soft">Send structured alerts to Slack or Microsoft Teams when reviews open, approvals land, or signature drift is detected.</p>
    {!channels.data ? <Loading error={channels.error} /> : channels.data.length ? (
      <ul className="-mx-5 divide-y divide-line">
        {channels.data.map((ch) => (
          <li key={ch.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
            <div className="min-w-0 flex-1 space-y-1">
              <p className="flex flex-wrap items-center gap-2 font-semibold">
                <span>{ch.connection_name}</span>
                <Tag>{ch.provider === 'teams' ? 'Microsoft Teams' : 'Slack'}</Tag>
                <Tag tone={ch.enabled ? 'go' : 'plain'}>{ch.enabled ? 'Active' : 'Paused'}</Tag>
              </p>
              <div className="flex flex-wrap gap-1.5">{ch.events.map((ev) => <Tag key={ev}>{EVENT_LABEL[ev] ?? ev}</Tag>)}</div>
              {ch.last_error ? <p className="text-sm font-medium text-stop">The last alert didn’t arrive. {ch.last_error}</p> : ch.last_sent_at && <p className="text-sm text-soft">Last alert: {when(ch.last_sent_at)}</p>}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <Button small busy={busy === `test-${ch.id}`} onClick={() => void sendTest(ch.id)}>Send test</Button>
              <Button small look="quiet" busy={busy === `del-${ch.id}`} onClick={() => void remove(ch)}>Remove</Button>
            </div>
          </li>
        ))}
      </ul>
    ) : <p className="text-sm text-soft">No notification channels subscribed yet.</p>}

    <Modal open={addOpen} onClose={() => setAddOpen(false)} title="Add notification channel">
      <AddChannelForm
        chatConns={chatConns}
        onDone={async () => { setAddOpen(false); await channels.reload(); toast('Notification channel added.', 'go'); }}
        onCancel={() => setAddOpen(false)}
      />
    </Modal>
  </Panel>;
}

function AddChannelForm({ chatConns, onDone, onCancel }: { chatConns: Connection[]; onDone: () => Promise<void>; onCancel: () => void }) {
  const [connId, setConnId] = useState(chatConns[0]?.id ?? '');
  const [selected, setSelected] = useState<NotificationEvent[]>(['review_requested', 'review_approved', 'changes_requested', 'signature_drift']);
  const { busy, run } = useAction();

  if (!chatConns.length) {
    return <div className="space-y-4">
      <Note>Connect a Slack or Microsoft Teams platform first using “Connect a platform” at the top of this page.</Note>
      <Button onClick={onCancel}>Close</Button>
    </div>;
  }

  return <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run('add', async () => { await post('/v1/notifications/channels', { connection_id: connId, events: selected, enabled: true }); await onDone(); }); }}>
    <Select
      label="Slack or Teams connection"
      value={connId}
      onChange={setConnId}
      options={chatConns.map((c) => ({ value: c.id, label: `${c.name} (${c.provider === 'teams' ? 'Microsoft Teams' : 'Slack'})` }))}
    />
    <fieldset className="space-y-2">
      <legend className="text-sm font-semibold">Events to send</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {EVENTS.map(([ev, label]) => (
          <Check
            key={ev}
            label={label}
            checked={selected.includes(ev)}
            onChange={(on) => setSelected(on ? [...selected, ev] : selected.filter((x) => x !== ev))}
          />
        ))}
      </div>
    </fieldset>
    <div className="flex flex-wrap gap-2">
      <Button type="submit" look="main" busy={busy === 'add'} disabled={!connId || !selected.length}>Subscribe channel</Button>
      <Button onClick={onCancel}>Cancel</Button>
    </div>
  </form>;
}
