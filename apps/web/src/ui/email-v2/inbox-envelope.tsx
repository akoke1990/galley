'use client';
import { useEffect, useState } from 'react';
import type { GmailAnnotation } from '@galley/ast';
import type { InboxPreviewMeta } from '@galley/governance';
import { useData } from '@/lib/api';
import { Icon } from '../icons';
import { Button, Loading, Modal, Note, Tag, Text, useToast } from '../kit';
import { DeclinedList, useSpace } from '../workspace';

/** Roughly how the subject and preheader look in an inbox, and the deal Gmail may show above the email. */
export function InboxEnvelopeModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { email, doc, lib, write, canEdit, saving, declined } = useSpace(), toast = useToast();
  const [sender, setSender] = useState(lib.brand.name);
  const [dealBadge, setDealBadge] = useState(doc.settings.gmailAnnotation?.dealBadge ?? '');
  const [promoCode, setPromoCode] = useState(doc.settings.gmailAnnotation?.promoCode ?? '');
  const [expiresAt, setExpiresAt] = useState(doc.settings.gmailAnnotation?.expiresAt ?? '');

  useEffect(() => {
    if (!open) return;
    setDealBadge(doc.settings.gmailAnnotation?.dealBadge ?? '');
    setPromoCode(doc.settings.gmailAnnotation?.promoCode ?? '');
    setExpiresAt(doc.settings.gmailAnnotation?.expiresAt ?? '');
  }, [open, doc.settings.gmailAnnotation]);

  const qs = sender.trim() ? `?sender_name=${encodeURIComponent(sender.trim())}&v=${email.save_version}` : `?v=${email.save_version}`;
  const { data, error } = useData<InboxPreviewMeta>(open ? `/v1/emails/${email.id}/inbox-preview${qs}` : null, true);

  const deal = doc.settings.gmailAnnotation;
  const saveDeal = async () => {
    const ann: GmailAnnotation = {
      // Set by an assistant or through the API. The form has no field for it.
      ...(deal?.logoUrl ? { logoUrl: deal.logoUrl } : {}),
      ...(dealBadge.trim() ? { dealBadge: dealBadge.trim() } : {}),
      ...(promoCode.trim() ? { promoCode: promoCode.trim() } : {}),
      ...(expiresAt.trim() ? { expiresAt: expiresAt.trim() } : {}),
    };
    const ok = await write([{ op: 'update_settings', gmailAnnotation: Object.keys(ann).length ? ann : null }]);
    if (ok) toast(Object.keys(ann).length ? 'Gmail deal saved.' : 'Gmail deal removed.', 'go');
  };
  const removeDeal = async () => {
    setDealBadge(''); setPromoCode(''); setExpiresAt('');
    const ok = await write([{ op: 'update_settings', gmailAnnotation: null }]);
    if (ok) toast('Gmail deal removed.', 'go');
  };

  return (
    <Modal open={open} onClose={onClose} title="Inbox preview" wide>
      {!data ? <Loading error={error} what="Loading the inbox preview" /> : (
        <div className="space-y-6">
          <div className="flex flex-wrap items-end justify-between gap-4 rounded-xl bg-well p-3.5">
            <div className="flex flex-wrap gap-4 text-sm">
              <div>
                <p className="text-xs text-soft">Subject</p>
                <p className="font-mono font-semibold tabular-nums">{data.subject.length} chars · {data.subject.words} {data.subject.words === 1 ? 'word' : 'words'}</p>
              </div>
              <div>
                <p className="text-xs text-soft">Preheader</p>
                <p className="font-mono font-semibold tabular-nums">{data.preheader.length} chars · {data.preheader.words} {data.preheader.words === 1 ? 'word' : 'words'}</p>
              </div>
              {data.hasEmoji && (
                <div>
                  <p className="text-xs text-soft">Emoji</p>
                  <p className="text-sm">{data.emojis.join(' ')} ({data.emojis.length})</p>
                </div>
              )}
            </div>
            <div className="w-52 max-sm:w-full">
              <Text label="Preview sender name" value={sender} onChange={(e) => setSender(e.target.value)} />
            </div>
          </div>

          {data.tips.length > 0 && (
            <Note tone="wait">
              <p className="font-semibold">Suggestions</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-sm">
                {data.tips.map((tip, i) => <li key={i}>{tip}</li>)}
              </ul>
            </Note>
          )}

          <section className="space-y-3">
            <div><h3 className="text-sm font-semibold">Roughly how it looks in an inbox</h3><p className="mt-0.5 max-w-[65ch] text-xs text-soft">{data.basis}</p></div>
            <div className="grid gap-3 md:grid-cols-2">
              {data.clients.map((c) => {
                const mobile = c.key === 'apple_mail_ios' || c.key === 'outlook_mobile';
                return (
                  <article key={c.key} className="overflow-hidden rounded-xl border border-line bg-sheet shadow-sheet">
                    <header className="flex items-center justify-between gap-2 border-b border-line bg-well px-3.5 py-2">
                      <span className="flex items-center gap-1.5 text-xs font-semibold">
                        <Icon n={mobile ? 'phone' : 'desktop'} size={13} className="text-soft" />
                        {c.client}
                      </span>
                      <span className="flex items-center gap-1">
                        {c.subjectTruncated && <Tag tone="wait">Subject likely cut</Tag>}
                        {c.preheaderTruncated && <Tag>Preheader likely cut</Tag>}
                        {!c.subjectTruncated && !c.preheaderTruncated && <Tag>Likely fits</Tag>}
                      </span>
                    </header>
                    <div className="flex items-start gap-2.5 px-3.5 py-3">
                      <span aria-hidden className="mt-1.5 size-2 shrink-0 rounded-full bg-act" />
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-baseline justify-between gap-2">
                          <p className="truncate text-sm font-semibold">{c.senderName}</p>
                          <span className="shrink-0 text-xs text-soft">10:24 AM</span>
                        </div>
                        <p className="text-sm font-semibold break-words">
                          {c.subject || <span className="font-normal text-soft">No subject line yet</span>}
                        </p>
                        <p className="text-xs text-soft break-words">
                          {c.preheader || 'No preheader yet'}
                        </p>
                        {c.key === 'gmail_desktop' && (dealBadge.trim() || promoCode.trim()) && (
                          <div className="flex flex-wrap items-center gap-1.5 pt-1">
                            {dealBadge.trim() && <span className="rounded bg-go-wash px-1.5 py-0.5 text-xs font-semibold text-act-dark">{dealBadge.trim()}</span>}
                            {promoCode.trim() && <span className="rounded border border-line bg-well px-1.5 py-0.5 font-mono text-xs">{promoCode.trim()}</span>}
                            {expiresAt.trim() && <span className="text-xs text-soft">Ends {expiresAt.trim()}</span>}
                          </div>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          </section>

          <section className="space-y-3 border-t border-line pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold">Gmail deal</h3>
                <p className="text-xs text-soft">Gmail may show a deal above the email in its Promotions tab. It decides whether to. Reviewers approve it with the email.{deal?.logoUrl && ' This one also has a logo, which stays when you save.'}</p>
              </div>
              {deal && <Tag tone="go">On</Tag>}
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <Text label="Deal badge" placeholder="e.g. 20% off" value={dealBadge} disabled={!canEdit} onChange={(e) => setDealBadge(e.target.value)} />
              <Text label="Promo code" placeholder="e.g. SAVE20" value={promoCode} disabled={!canEdit} onChange={(e) => setPromoCode(e.target.value)} />
              <Text label="Ends on" type="date" value={expiresAt.slice(0, 10)} disabled={!canEdit} onChange={(e) => setExpiresAt(e.target.value)} />
            </div>
            <DeclinedList list={declined.filter((d) => d.path.startsWith('settings.gmailAnnotation'))} />
            {canEdit && (
              <div className="flex flex-wrap items-center gap-2">
                <Button small look="main" busy={saving} onClick={() => void saveDeal()}>Save deal</Button>
                {deal && <Button small look="quiet" disabled={saving} onClick={() => void removeDeal()}>Remove deal</Button>}
              </div>
            )}
          </section>
        </div>
      )}
    </Modal>
  );
}
