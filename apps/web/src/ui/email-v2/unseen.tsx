import type { ReactNode } from 'react';
import type { GmailAnnotation } from '@galley/ast';
import { Block, Tag } from '../kit';

export interface UnseenParts {
  text_version?: { text: string; custom: boolean } | null;
  gmail_annotation?: GmailAnnotation | null;
}

/** Links that the email platform fills in, said the way a reader would see them. */
const readable = (text: string) => text.replaceAll('{{system.unsubscribe}}', '[unsubscribe link]').replaceAll('{{system.view_in_browser}}', '[view in browser link]');

function Line({ name, children }: { name: string; children: ReactNode }) {
  return <div><dt className="text-xs font-semibold text-soft">{name}</dt><dd className="break-words">{children}</dd></div>;
}

/** What the inbox shows before anyone opens the email. It stands above the proof, where people look for it. */
export function Envelope({ subject, preheader, className = '' }: { subject: string; preheader: string; className?: string }) {
  return <dl className={`mx-auto max-w-[640px] space-y-0.5 text-sm ${className}`}>
    <div><dt className="inline text-soft">Subject: </dt><dd className="inline font-semibold">{subject || 'No subject line yet'}</dd></div>
    {preheader && <div><dt className="inline text-soft">Preheader: </dt><dd className="inline">{preheader}</dd></div>}
  </dl>;
}

/** What goes out with an email but isn't in the picture of it. An approval covers all of it. */
export function Unseen({ text_version: text, gmail_annotation: deal }: UnseenParts) {
  return (
    <Block title="Not in the picture">
      <p className="!-mt-2 text-sm text-soft">An approval covers this too.</p>
      {deal && (
        <dl className="text-sm">
          <Line name="Gmail deal">
            <span className="flex flex-wrap items-center gap-1.5">
              {deal.dealBadge && <Tag tone="go">{deal.dealBadge}</Tag>}
              {deal.promoCode && <span>Code <span className="font-mono">{deal.promoCode}</span></span>}
              {deal.expiresAt && <span className="text-soft">Ends {deal.expiresAt}</span>}
              {deal.logoUrl && <span className="text-soft">With a logo</span>}
            </span>
          </Line>
        </dl>
      )}
      {text && (
        <details open={text.custom} className="text-sm">
          <summary className="cursor-pointer font-semibold">Text version <span className="ml-1"><Tag tone={text.custom ? 'wait' : 'plain'}>{text.custom ? 'Written by hand' : 'Written by Galley'}</Tag></span></summary>
          <p className="mt-1.5 text-xs text-soft">Everyone whose inbox shows plain text gets this one, whatever their audience.</p>
          <pre tabIndex={0} role="region" aria-label="Text version" className="mt-2 max-h-96 overflow-auto rounded-lg bg-well p-3 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap">{readable(text.text)}</pre>
        </details>
      )}
    </Block>
  );
}
