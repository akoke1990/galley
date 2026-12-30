'use client';
import { useState } from 'react';
import { useData } from '@/lib/api';
import { Button, Field, Loading, Note, Panel, Tag, useAction, useToast } from '../kit';
import { useSpace } from '../workspace';

interface TextVersion {
  text: string;
  custom: boolean;
}

/** Where the rules report on the text version. It explains its own refusals, next to the text. */
export const TEXT_VERSION = 'settings.plainTextOverride';

/** What people read when their inbox shows no HTML. Galley writes it, or a person can. */
export function PlainTextPanel() {
  const { email, canEdit, write, declined } = useSpace();
  const [open, setOpen] = useState(false);
  const { data, error, stale } = useData<TextVersion>(open ? `/v1/emails/${email.id}/plain-text?v=${email.save_version}` : null, true);
  // Typed words stay through any other save, until they are saved themselves and have come back.
  const [typed, setTyped] = useState<{ text: string; saved?: boolean } | null>(null), draft = typed && (!typed.saved || stale) ? typed.text : (data?.text ?? '');
  const refused = declined.filter((d) => d.path === TEXT_VERSION);
  const { busy, run } = useAction(), toast = useToast();

  if (email.channel !== 'email') return null;

  const save = (key: string, plainText: string | null, done: string) =>
    run(key, async () => {
      if (!(await write([{ op: 'update_settings', plainTextOverride: plainText }]))) return;
      setTyped(plainText === null ? null : { text: plainText, saved: true });
      toast(done, 'go');
    });

  return (
    <Panel
      title="Text version"
      action={
        <div className="flex items-center gap-2">
          {data && <Tag tone={data.custom ? 'wait' : 'go'}>{data.custom ? 'Written by hand' : 'Written by Galley'}</Tag>}
          <Button small look="quiet" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{open ? 'Hide' : canEdit ? 'Read or edit' : 'Read'}</Button>
        </div>
      }
    >
      {!open ? (
        <p className="text-sm text-soft">What people read when their inbox shows plain text. Galley writes it from the email, and reviewers approve it too.</p>
      ) : !data ? (
        <Loading error={error} what="Writing the text version" />
      ) : (
        <div className="space-y-3">
          {data.custom && <Note tone="wait">This was written by hand, so it doesn’t change when the email does.</Note>}
          <Field label="Text" hint={<>Keep <span className="font-mono">{'{{system.unsubscribe}}'}</span> in it. It becomes each person’s unsubscribe link.</>}>
            {(a) => (
              <textarea
                {...a}
                rows={14}
                value={draft}
                readOnly={!canEdit}
                onChange={(e) => setTyped({ text: e.target.value })}
                className="field font-mono text-xs leading-relaxed"
              />
            )}
          </Field>
          {refused.length > 0 && (
            <Note tone="stop" role="alert">
              <p className="font-semibold">Not saved</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-4">{refused.map((d, i) => <li key={i} className="break-words">{d.message}{typeof d.attempted === 'string' && !d.message.toLowerCase().includes(d.attempted.toLowerCase()) && <span className="font-mono text-xs"> {d.attempted}</span>}</li>)}</ul>
            </Note>
          )}
          {canEdit && (
            <div className="flex flex-wrap items-center gap-2">
              <Button small busy={busy === 'save'} disabled={draft === data.text || !draft.trim()} onClick={() => void save('save', draft, 'Text version saved.')}>Save</Button>
              {data.custom && <Button small look="quiet" busy={busy === 'reset'} onClick={() => void save('reset', null, 'Galley writes the text version again.')}>Use Galley’s version</Button>}
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}
