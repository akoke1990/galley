'use client';
import { useState, type FormEvent } from 'react';
import { post, useData } from '@/lib/api';
import type { Connection } from '@/lib/types';
import { Button, Field, Modal, Note, Panel, Select, useAction, useToast } from '../kit';
import { useSpace } from '../workspace';

interface TestSendResult {
  accepted: string[];
  connection: string;
  /** Went to the practice mailbox, so nobody received anything. */
  practice: boolean;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/, MOST = 20;
const TEST_PROVIDERS = new Set(['resend', 'postmark', 'mailgun', 'smtp']);

/** Sends one audience version to colleagues. */
export function SendTestPanel() {
  const { email, audience, canEdit } = useSpace();
  const { busy, run } = useAction(), toast = useToast();
  const [open, setOpen] = useState(false);
  const [recipients, setRecipients] = useState('');
  const [variantKey, setVariantKey] = useState(audience.key);
  const [connId, setConnId] = useState('');
  const [problem, setProblem] = useState('');
  const [last, setLast] = useState<TestSendResult | null>(null);
  const conns = useData<Connection[]>(open ? '/v1/connections' : null).data;

  if (email.channel !== 'email' || !canEdit) return null;

  const through = (conns ?? []).filter((c) => TEST_PROVIDERS.has(c.provider) && (!c.library_ids.length || c.library_ids.includes(email.library.id)));
  const to = [...new Set(recipients.split(/[\s,;]+/).filter(Boolean).map((x) => x.toLowerCase()))];
  const invalid = to.find((x) => !EMAIL_RE.test(x));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setProblem('');
    void run('send', async () => {
      let r: TestSendResult;
      try {
        r = await post<TestSendResult>(`/v1/emails/${email.id}/send-test`, { to, variant_key: variantKey, ...(connId ? { connection_id: connId } : {}) });
      } catch (e) {
        setProblem((e as Error).message);
        return;
      }
      setLast(r);
      setOpen(false);
      toast(r.practice ? 'Practice send done. No real email went out.' : `${r.connection} accepted the test email.`, 'go');
    });
  };

  return (
    <Panel title="Send test email">
      <div className="space-y-3">
        <p className="text-sm text-soft">Send yourself or a colleague a copy. Its subject starts with [Test].</p>
        <Button icon="send" onClick={() => { setVariantKey(audience.key); setProblem(''); setOpen(true); }}>Send test email</Button>
        {last && (
          <Note tone={last.practice ? 'plain' : 'go'} role="status">
            <p className="font-semibold">{last.practice ? 'No real email went out' : `Accepted by ${last.connection}`}</p>
            <p className="break-words">{last.practice ? `${last.connection} is for practice. It kept the copy for ${last.accepted.join(', ')}.` : `For ${last.accepted.join(', ')}. It can still bounce or land in spam, so check the inbox.`}</p>
          </Note>
        )}
      </div>
      <Modal open={open} onClose={() => setOpen(false)} title="Send test email">
        <form onSubmit={submit} className="space-y-4">
          <Field
            label="Recipients"
            hint={`People with a Galley account, or addresses at your company’s domains. Up to ${MOST}, separated by commas or new lines.`}
            error={invalid ? `${invalid} is not a complete address.` : to.length > MOST ? `Send to at most ${MOST} addresses at once.` : undefined}
          >
            {(a) => <textarea {...a} rows={3} value={recipients} onChange={(e) => { setRecipients(e.target.value); setProblem(''); }} className="field" />}
          </Field>
          {email.variants.length > 1 && (
            <Select label="Audience version" value={variantKey} onChange={setVariantKey} options={email.variants.map((v) => ({ value: v.key, label: v.label }))} />
          )}
          {through.length > 1 && (
            <Select
              label="Send through"
              value={connId}
              onChange={(id) => { setConnId(id); setProblem(''); }}
              hint="The test comes from the address set on the connection."
              options={[{ value: '', label: 'Choose for me' }, ...through.map((c) => ({ value: c.id, label: c.name }))]}
            />
          )}
          {problem && <Note tone="stop" role="alert">{problem}</Note>}
          <div className="flex justify-end gap-2 pt-1">
            <Button onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" look="main" icon="send" busy={busy === 'send'} disabled={!to.length || to.length > MOST || !!invalid}>Send test</Button>
          </div>
        </form>
      </Modal>
    </Panel>
  );
}
