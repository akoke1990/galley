'use client';
import { useRef, useState, type FormEvent } from 'react';
import { api, post, useData } from '@/lib/api';
import { covers, day, nounOf } from '@/lib/doc';
import { Block, Button, Note, Select, Tag, Text, useAction, useCan, useMe, useToast } from '../kit';
import { useSpace } from '../workspace';

interface GuestLink {
  id: string;
  reviewer_name: string;
  reviewer_email: string;
  stage_key: string | null;
  can_comment: boolean;
  can_approve: boolean;
  expires_at: string;
  revoked_at: string | null;
  decided_at: string | null;
  active: boolean;
  /** What the link can do right now, worked out by the server. */
  standing: 'comment_only' | 'ready' | 'not_yet' | 'signed' | 'outdated' | 'withdrawn';
  signs_for: string | null;
}
type Power = 'look' | 'notes' | 'sign';

/** Links for people without an account. Only a reviewer whose turn it is can let a guest sign, and only for their own step. */
export function GuestReviewLinkBlock() {
  const { email, lib, reload } = useSpace(), me = useMe(), can = useCan(), toast = useToast(), { busy, run } = useAction();
  const allowed = can('email.edit') || can('review.decide'), links = useData<GuestLink[]>(allowed ? `/v1/emails/${email.id}/external-review?type=links` : null);
  const [name, setName] = useState(''), [address, setAddress] = useState(''), [power, setPower] = useState<Power>('notes'), [days, setDays] = useState('14'), [made, setMade] = useState<{ url: string; name: string } | null>(null), box = useRef<HTMLInputElement>(null);
  if (!allowed) return null;

  const r = email.review, now = r?.status === 'open' && covers(email) ? r.stages.find((s) => !s.decision) : undefined, step = now && now.role === me.role && r!.requestedBy !== me.id && can('review.decide') ? now : undefined;
  const chosen: Power = power === 'sign' && !step ? 'notes' : power, noun = nounOf(email), guest = name.trim() || 'this person', signer = lib.config.approvalChain.some((s) => s.role === me.role);
  const POWERS: { value: Power; label: string; about: string }[] = [
    { value: 'look', label: 'Look at it', about: `They see this ${noun} and nothing else.` },
    { value: 'notes', label: 'Leave notes', about: 'Your team can read and answer them. They never see your team’s own notes.' },
    ...(step ? [{ value: 'sign' as const, label: `Leave notes and sign ${step.name} for you`, about: 'They approve it or ask for changes in your place.' }] : []),
  ];

  const create = (e: FormEvent) => { e.preventDefault(); void run('create', async () => {
    const x = await post<{ review_url: string }>(`/v1/emails/${email.id}/external-review`, { reviewer_name: name.trim(), reviewer_email: address.trim(), can_comment: chosen !== 'look', can_approve: chosen === 'sign', ...(chosen === 'sign' ? { stage_key: step!.key } : {}), expires_in_days: Number(days) });
    setMade({ url: x.review_url, name: name.trim() }); setName(''); setAddress(''); setPower('notes'); await links.reload(); setTimeout(() => { box.current?.scrollIntoView({ block: 'center' }); box.current?.select(); });
  }); };
  const cancel = (l: GuestLink) => run(l.id, async () => { await api('DELETE', `/v1/emails/${email.id}/external-review/${l.id}`); await Promise.all([links.reload(), reload()]); toast(`${l.reviewer_name}’s link no longer works.`, 'go'); });
  const copy = () => { box.current?.select(); void navigator.clipboard.writeText(made!.url).then(() => toast('Link copied.', 'go'), () => toast('Your browser did not allow that. The link is selected, so copy it from there.', 'stop')); };

  /** Where one link stands, in a sentence. */
  const says = (l: GuestLink) => {
    const sign = lib.config.approvalChain.find((s) => s.key === l.stage_key)?.name ?? 'a step', whose = l.signs_for ?? 'someone who has left', until = `until ${day(l.expires_at)}`;
    if (l.standing === 'signed') return `Decided ${sign} for ${whose} on ${day(l.decided_at!)}.`;
    if (l.revoked_at) return 'Cancelled.'; if (!l.active) return `Ended ${day(l.expires_at)}.`;
    if (l.standing === 'ready') return `Can sign ${sign} for ${whose} ${until}.`;
    if (l.standing === 'not_yet') return `Can sign ${sign} for ${whose} when that step’s turn comes, ${until}.`;
    if (l.standing === 'outdated') return `Can no longer sign ${sign}, because the ${noun} or its review changed.`;
    if (l.standing === 'withdrawn') return `Can no longer sign ${sign}, because ${whose} can’t.`;
    return `Can ${l.can_comment ? 'leave notes' : 'look'} ${until}.`;
  };
  const live = links.data?.filter((l) => l.active).length ?? 0;

  return <div className="touch"><Block folded title={<span className="flex items-center gap-2">Guest links{live > 0 && <Tag>{live}</Tag>}</span>}><div className="space-y-5">
    <p className="text-sm text-soft">For someone without an account, such as outside counsel. The link opens this {noun} and nothing else.</p>
    {made && <Note tone="go" role="status"><p className="font-semibold">Send this link to {made.name}</p><p className="mt-0.5">Copy it now, because it is shown only once. Anyone who has it can use it.</p><input ref={box} readOnly aria-label={`Link for ${made.name}`} value={made.url} onFocus={(e) => e.target.select()} className="field mt-2.5 font-mono text-xs" /><div className="mt-2.5 flex gap-2"><Button small look="main" icon="copy" onClick={copy}>Copy link</Button><Button small look="quiet" onClick={() => setMade(null)}>Done</Button></div></Note>}

    <form onSubmit={create} className="space-y-4">
      <Text label="Their name" autoComplete="off" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} required />
      <Text label="Their email" type="email" autoComplete="off" hint="Kept with the record. You send the link yourself." value={address} onChange={(e) => setAddress(e.target.value)} required />
      <fieldset><legend className="text-sm font-semibold">What they can do</legend><div className="mt-1.5 divide-y divide-line overflow-hidden rounded-xl shadow-[0_0_0_1px_var(--color-line)]">{POWERS.map((p) => <label key={p.value} className="flex cursor-pointer gap-2.5 px-3 py-2.5 text-sm hover:bg-well has-checked:bg-act-wash has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-act"><input type="radio" name="guest-power" checked={chosen === p.value} onChange={() => setPower(p.value)} className="mt-0.5 size-4 shrink-0 accent-act outline-none" /><span><span className="block font-semibold">{p.label}</span><span className="block text-soft">{p.about}</span></span></label>)}</div>
        {!step && signer && <p className="mt-2 text-xs text-soft">{r?.status === 'open' && r.requestedBy === me.id ? 'You asked for this review, so you can’t sign it or let a guest sign for you.' : 'When it is your turn to sign, you can let a guest sign for you here.'}</p>}</fieldset>
      {chosen === 'sign' && step && <Note tone="wait"><p className="font-semibold">You are handing over your decision</p><p className="mt-0.5">{guest === 'this person' ? 'This person' : guest} can approve version {email.save_version} or ask for changes, once. It counts as the {step.name} sign-off, is kept under both your names, and can’t be taken back.</p><p className="mt-1.5">Until they do, you can still sign it yourself or cancel the link. If the {noun} changes, their link can no longer sign.</p></Note>}
      <Select label="The link works for" value={days} onChange={setDays} options={[['3', '3 days'], ['7', '1 week'], ['14', '2 weeks'], ['30', '30 days'], ['90', '90 days']].map(([value, label]) => ({ value: value!, label: label! }))} />
      <Button type="submit" icon="link" className="w-full" busy={busy === 'create'} disabled={!name.trim() || !address.trim()}>{chosen === 'sign' ? 'Create signing link' : 'Create link'}</Button>
    </form>

    {!!links.data?.length && <section className="space-y-2"><h3 className="text-sm font-semibold">Links so far</h3><ul className="divide-y divide-line border-y border-line">{links.data.map((l) => <li key={l.id} className={`flex items-start justify-between gap-3 py-2.5 text-sm ${l.active || l.standing === 'signed' ? '' : 'text-soft'}`}><div className="min-w-0"><p className="font-semibold">{l.reviewer_name}</p><p className="break-words text-soft">{l.reviewer_email}</p><p className="mt-0.5">{says(l)}</p></div>{l.active && <Button small busy={busy === l.id} aria-label={`Cancel the link for ${l.reviewer_name}`} onClick={() => void cancel(l)}>Cancel</Button>}</li>)}</ul></section>}
  </div></Block></div>;
}
