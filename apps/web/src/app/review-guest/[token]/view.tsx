'use client';
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ApiError } from '@/lib/api';
import type { Condition } from '@galley/ast';
import { conditionText, day, when } from '@/lib/doc';
import type { Status } from '@/lib/types';
import { Canvas, type Sel } from '@/ui/builder/canvas';
import { Icon, Mark } from '@/ui/icons';
import { Envelope, Unseen, type UnseenParts } from '@/ui/email-v2/unseen';
import { Block, Button, Field, Loading, Note, Picker, Segmented, Select, SidePanel, StatusTag, Tag, ToastHost, useDock, useToast } from '@/ui/kit';

interface GuestComment {
  id: string;
  parent_id: string | null;
  module_id: number | null;
  element_id: number | null;
  variant: string | null;
  body: string;
  author: string;
  /** Written by the person holding this link. */
  mine: boolean;
  resolved_at: string | null;
  created_at: string;
}

interface GuestStage {
  key: string;
  name: string;
  decision: 'approved' | 'changes_requested' | null;
  note: string | null;
  /** Signed with this link. */
  mine: boolean;
  decided_by: string | null;
  decided_at: string | null;
  due_at: string;
  overdue: boolean;
}

interface GuestPayload {
  email: {
    name: string;
    channel: string;
    lang: string;
    status: Status;
    save_version: number;
    content_hash: string;
    subject: string;
    preheader: string;
  } & Pick<UnseenParts, 'text_version' | 'gmail_annotation'>;
  /** Who sent the link, and the company they work for. */
  from: { name: string | null; company: string | null };
  sections: { id: number; name: string; parts: { id: number; name: string }[] }[];
  /** `who` is the rule for each group of audiences. Null means everyone the other rules leave out. */
  variants: { key: string; label: string; rules: string[]; who: (Condition | null)[]; html: string }[];
  comments: GuestComment[];
  review: { status: 'open' | 'approved' | 'changes_requested' | 'superseded'; save_version: number; content_hash: string; stages: GuestStage[] } | null;
  reviewer: {
    name: string;
    stage_key: string | null;
    can_comment: boolean;
    /** What this link can do right now. The server decides, and checks again when someone signs. */
    standing: 'comment_only' | 'ready' | 'not_yet' | 'signed' | 'outdated' | 'withdrawn';
    signs_for: string | null;
    decided_at: string | null;
    expires_at: string;
  };
}

async function ask<T>(path: string, body?: object): Promise<T> {
  const r = await fetch(`/api${path}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}).catch(() => { throw new ApiError(0, 'OFFLINE', 'Galley did not answer. Check your connection.', null); });
  const j = (await r.json().catch(() => null)) as { data?: T; error?: { code?: string; message?: string } } | null;
  if (!r.ok || !j?.data) throw new ApiError(r.status, j?.error?.code ?? 'ERROR', j?.error?.message ?? 'Something went wrong. Try again.', null);
  return j.data;
}

export function GuestReview({ token }: { token: string }) {
  return <ToastHost><Guest token={token} /></ToastHost>;
}

const whoGets = (v: GuestPayload['variants'][number]) => (v.who.length ? v.who.map((c) => (c ? conditionText(c) : 'everyone else')) : v.rules).join('; ');

/** A page of its own for when there is no proof to show. */
const Alone = ({ title, children }: { title?: string; children: ReactNode }) => (
  <main className="touch mx-auto max-w-lg space-y-5 px-5 py-16 max-md:py-8">
    <p className="flex items-center gap-2.5 font-title text-xl font-medium"><Mark />Galley</p>
    {title && <h1>{title}</h1>}
    {children}
  </main>
);

function Guest({ token }: { token: string }) {
  const base = `/v1/ext-review/${encodeURIComponent(token)}`, toast = useToast(), dock = useDock();
  const [data, setData] = useState<GuestPayload | null>(null), [failed, setFailed] = useState<ApiError | null>(null), [busy, setBusy] = useState<string | null>(null);
  const [shown, setShown] = useState(''), [all, setAll] = useState(false), [sel, setSel] = useState<Sel | null>(null);
  const [note, setNote] = useState(''), [reply, setReply] = useState<{ id: string; text: string } | null>(null), [verdict, setVerdict] = useState(''), [just, setJust] = useState(false);
  const decide = useRef<HTMLElement>(null), notes = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => { try { setData(await ask<GuestPayload>(base)); setFailed(null); } catch (e) { setFailed(e as ApiError); } }, [base]);
  // Someone who comes back to this tab sees the answers and signatures that arrived meanwhile.
  useEffect(() => { void load(); const back = () => { if (document.visibilityState === 'visible') void load(); }; document.addEventListener('visibilitychange', back); return () => document.removeEventListener('visibilitychange', back); }, [load]);

  if (failed?.status === 404) return <Alone title="This link no longer works"><p className="text-soft">It may have run out, or someone cancelled it. Ask the person who sent it for a new one.</p></Alone>;
  if (!data) return failed ? <Alone title="This page did not open"><p className="text-soft">{failed.message}</p><Button onClick={() => void load()}>Try again</Button></Alone> : <Alone><Loading what="Opening the proof" /></Alone>;

  const { email, from, sections, variants, comments, review, reviewer: me } = data, noun = email.channel === 'signature' ? 'signature' : email.channel === 'landing_page' ? 'page' : 'email';
  const active = variants.find((v) => v.key === shown) ?? variants[0], host = from.name ?? 'The person who sent this link', signing = me.standing !== 'comment_only', ready = me.standing === 'ready';
  const roots = comments.filter((c) => !c.parent_id), pins = roots.filter((c) => !c.resolved_at && c.module_id !== null);
  const nameOf = (s: Sel) => { const m = sections.find((x) => x.id === s.moduleId), e = s.elementId ? m?.parts.find((x) => x.id === s.elementId) : undefined; return m ? (e ? `${m.name}, ${e.name}` : m.name) : 'a part that was removed'; };
  const pinOf = (c: GuestComment): Sel | null => (c.module_id === null ? null : { moduleId: c.module_id, ...(c.element_id ? { elementId: c.element_id } : {}) });
  /** Whatever happened, the page then shows how things stand now. */
  const act = async (key: string, f: () => Promise<unknown>, done: string) => { setBusy(key); try { await f(); toast(done, 'go'); } catch (e) { toast((e as Error).message, 'stop'); } finally { await load(); setBusy(null); } };
  const say = (body: string, parent?: string) => ask(`${base}/comments`, { body: body.trim(), ...(parent ? { parent_id: parent } : sel ? { module_id: sel.moduleId, ...(sel.elementId ? { element_id: sel.elementId } : {}) } : {}), ...(active && variants.length > 1 && !all ? { variant: active.label } : {}) });
  const sign = (decision: 'approved' | 'changes_requested') => act(decision, async () => { await ask(`${base}/approve`, { decision, content_hash: email.content_hash, ...(verdict.trim() ? { note: verdict.trim() } : {}) }); setVerdict(''); setJust(true); }, decision === 'approved' ? 'Signed. Thank you.' : 'Sent. Thank you.');
  const go = (to: HTMLElement | null) => { to?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); to?.querySelector<HTMLElement>('h2, textarea')?.focus({ preventScroll: true }); };

  return <div style={{ '--head': '61px' } as React.CSSProperties} className="min-h-screen bg-ground">
    <title>{`${email.name} · ${from.company ?? 'Galley'}`}</title>
    <header className="z-20 bg-sheet px-6 py-2.5 shadow-[0_1px_0_var(--color-line)] max-md:px-4 lg:sticky lg:top-0 lg:h-(--head)">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1.5">
        <div className="flex min-w-0 items-center gap-3">
          <Mark size={28} />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2.5"><h1 title={email.name} className="line-clamp-2 text-lg leading-tight lg:line-clamp-1">{email.name}</h1><StatusTag s={email.status} /></div>
            <p className="text-xs text-soft">{[from.company, `Version ${email.save_version}`].filter(Boolean).join(' · ')}</p>
          </div>
        </div>
        <p className="text-sm text-soft">{from.name ? `${from.name} shared this with ${me.name}.` : `Shared with ${me.name}.`} The link works until {day(me.expires_at)}.</p>
      </div>
    </header>

    <main className="lg:grid lg:grid-cols-[minmax(0,1fr)_22.5rem] xl:grid-cols-[minmax(0,1fr)_24rem]">
      <section aria-label="Proof" className="min-w-0 bg-desk lg:min-h-[calc(100vh-var(--head))] lg:pb-16">
        {email.channel === 'email' && <Envelope subject={email.subject} preheader={email.preheader} className="px-6 pt-4 max-md:px-4 lg:px-0" />}
        {variants.length > 1 && <div className="touch flex flex-wrap items-center justify-center gap-3 px-6 pt-4 max-md:px-4">
          {!all && (variants.length <= 4
            ? <Segmented label="Audience" value={active?.key ?? ''} onChange={setShown} className="max-w-full overflow-x-auto !bg-sheet shadow-sheet [&>button[aria-pressed=true]]:bg-act-wash [&>button[aria-pressed=true]]:text-act-dark [&>button[aria-pressed=true]]:shadow-none" options={variants.map((v) => ({ value: v.key, label: v.label }))} />
            : <Picker small label="Audience" icon="segments" className="!w-56" value={active?.key ?? ''} onChange={setShown} options={variants.map((v) => ({ value: v.key, label: v.label }))} />)}
          <Button small onClick={() => setAll((x) => !x)}>{all ? 'Show one at a time' : `Show all ${variants.length} versions`}</Button>
        </div>}
        <div className="overflow-hidden px-8 pt-4 pb-8 max-sm:px-4">
          {all ? <div className="mx-auto max-w-[680px] space-y-8">{variants.map((v) => <article key={v.key} className="space-y-2.5"><div className="flex flex-wrap items-baseline justify-between gap-2"><h2 className="title text-lg">{v.label}</h2>{whoGets(v) && <p className="text-xs text-soft">{whoGets(v)}</p>}</div><Canvas title={`Proof for ${v.label}`} html={v.html} width={640} fit /></article>)}</div>
            : active && <>{whoGets(active) && <p className="mx-auto mb-3 max-w-[640px] text-center text-xs text-soft">Who gets this one: {whoGets(active)}</p>}
              <Canvas title="Proof" html={active.html} width={640} fit selected={sel} onSelect={me.can_comment ? setSel : undefined} marks={pins.map((c, i) => ({ ...pinOf(c)!, n: i + 1, tone: 'pencil' as const }))} />
              {me.can_comment && <p className="mt-6 text-center text-sm text-soft">Select any part of it to pin a note there.</p>}</>}
        </div>
        {/* The panel sits below a long page on a phone, so the next step stays within reach. */}
        {(ready || me.can_comment) && <div ref={dock} className="touch sticky bottom-0 z-10 flex gap-2 bg-sheet p-3 shadow-[0_-1px_0_var(--color-line)] lg:hidden">
          {ready && <Button look="main" className="flex-1" onClick={() => go(decide.current)}>Sign</Button>}
          {me.can_comment && <Button look={ready ? 'plain' : 'main'} className="min-w-0 flex-1" onClick={() => go(notes.current)}><span className="truncate">{sel ? `Note on ${nameOf(sel)}` : 'Add a note'}</span></Button>}
        </div>}
      </section>

      <SidePanel label="Your review" className="touch max-lg:shadow-[0_-1px_0_var(--color-line)]">
        <section ref={decide} className="scroll-mt-4 p-4 pb-0">
          {ready ? <Sign stage={review!.stages.find((s) => s.key === me.stage_key)!} me={me.name} host={host} version={email.save_version} versions={variants.length} noun={noun} note={verdict} setNote={setVerdict} busy={busy} onSign={sign} />
            : <Standing data={data} host={host} noun={noun} />}
        </section>

        {signing && review && review.status !== 'superseded' && <Block title="Who signs"><ol>{review.stages.map((s, i) => {
          const now = review.status === 'open' && s === review.stages.find((x) => !x.decision), good = s.decision === 'approved';
          return <li key={s.key} className="relative flex gap-3 pb-3 last:pb-0">{i < review.stages.length - 1 && <span aria-hidden className={`absolute top-6 bottom-0 left-[11px] w-0.5 ${good ? 'bg-go' : 'bg-line'}`} />}
            <span aria-hidden className={`grid size-6 shrink-0 place-items-center rounded-full border-2 text-xs font-bold ${good ? 'border-go bg-go text-white' : s.decision ? 'border-stop bg-stop text-white' : now ? 'border-wait bg-wait-wash text-wait' : 'border-line bg-sheet text-soft'}`}>{good ? <Icon n="check" size={12} /> : i + 1}</span>
            <div className="min-w-0 flex-1"><div className="flex min-h-6 flex-wrap items-center justify-between gap-2"><span className="text-sm font-semibold">{s.name}</span>{good ? <span className="sr-only">Approved</span> : s.decision ? <Tag tone="stop" icon="alert">Changes requested</Tag> : now ? <Tag tone={s.overdue ? 'stop' : 'wait'} icon="half">{s.key === me.stage_key && ready ? 'Your turn' : s.overdue ? 'Overdue' : 'Waiting'}</Tag> : <Tag>Not started</Tag>}</div>
              {s.decision ? <p className={`flex flex-wrap items-baseline justify-between gap-x-3 border-b pb-1.5 ${good ? 'border-act-line' : 'border-stop-line'}`}><span className={`title text-lg ${just && s.mine ? 'motion-safe:animate-write' : ''}`}>{s.mine ? me.name : s.decided_by ?? 'A reviewer'}</span>{s.decided_at && <span className="text-xs text-soft">{when(s.decided_at)}</span>}</p> : <p className="text-xs text-soft">Due {day(s.due_at)}</p>}
              {s.mine && <p className="mt-1 text-xs text-soft">For {host}</p>}{s.note && <p className="mt-2 rounded-lg bg-well px-3 py-2 text-sm">{s.note}</p>}</div></li>;
        })}</ol></Block>}

        {(email.text_version || email.gmail_annotation) && <Unseen text_version={email.text_version} gmail_annotation={email.gmail_annotation} />}
        {(me.can_comment || roots.length > 0) && <Block title="Notes"><div ref={notes} className="scroll-mt-4 space-y-4">
          {me.can_comment && <form className="space-y-3" onSubmit={(e: FormEvent) => { e.preventDefault(); if (note.trim()) void act('note', async () => { await say(note); setNote(''); setSel(null); }, 'Note sent.'); }}>
            <Select label="About" value={sel ? `${sel.moduleId}:${sel.elementId ?? ''}` : ''} onChange={(v) => { const [m, e] = v.split(':').map(Number); setAll(false); setSel(v ? { moduleId: m!, ...(e ? { elementId: e } : {}) } : null); }} options={[{ value: '', label: `The whole ${noun}` }, ...sections.flatMap((m) => [{ value: `${m.id}:`, label: m.name }, ...(sel?.moduleId === m.id && sel.elementId ? [{ value: `${m.id}:${sel.elementId}`, label: nameOf(sel) }] : [])])]} />
            <Field label="Add a note" hint={`${host} and their team can read it and answer.`}>{(a) => <textarea {...a} rows={3} maxLength={4000} className="field" value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
            <Button type="submit" busy={busy === 'note'} disabled={!note.trim()}>Send note</Button>
          </form>}
          {roots.length > 0 && <ul className="space-y-2">{roots.map((c) => { const pin = pinOf(c), n = pins.findIndex((x) => x.id === c.id) + 1; return <li key={c.id} className="space-y-2 rounded-xl bg-well p-3.5">
            <Said c={c} about={pin ? nameOf(pin) : `the whole ${noun}`} pin={pin && n > 0 ? <button type="button" aria-label={`Show note ${n} on the page`} onClick={() => { setAll(false); setSel(pin); }} className="grid size-7 shrink-0 place-items-center rounded-full rounded-bl-[4px] bg-act text-xs font-bold text-white">{n}</button> : undefined} />
            {comments.filter((x) => x.parent_id === c.id).map((x) => <div key={x.id} className="border-l-2 border-line pl-3"><Said c={x} /></div>)}
            {me.can_comment && !c.resolved_at && (reply?.id === c.id
              ? <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); if (reply.text.trim()) void act(`reply:${c.id}`, async () => { await say(reply.text, c.id); setReply(null); }, 'Answer sent.'); }}><textarea aria-label="Your answer" rows={2} autoFocus maxLength={4000} value={reply.text} onChange={(e) => setReply({ id: c.id, text: e.target.value })} className="field" /><div className="flex gap-2"><Button small type="submit" busy={busy === `reply:${c.id}`} disabled={!reply.text.trim()}>Send</Button><Button small look="quiet" onClick={() => setReply(null)}>Cancel</Button></div></form>
              : <Button small look="quiet" className="-ml-2.5" onClick={() => setReply({ id: c.id, text: '' })}>Answer</Button>)}
          </li>; })}</ul>}
        </div></Block>}
      </SidePanel>
    </main>
  </div>;
}

/** One note or answer. */
function Said({ c, about, pin }: { c: GuestComment; about?: string; pin?: ReactNode }) {
  return <div className="flex items-start gap-2">{pin}<div className="min-w-0 flex-1"><p className="text-xs text-soft"><strong className="text-ink">{c.mine ? 'You' : c.author}</strong>{about && ` on ${about}`}{c.variant && ` · ${c.variant}`} · {when(c.created_at)}{c.resolved_at && ' · Resolved'}</p><p className="mt-0.5 text-sm break-words whitespace-pre-wrap">{c.body}</p></div></div>;
}

/** The decision itself: which sign-off it is, for whom, and what it covers. */
function Sign({ stage, me, host, version, versions, noun, note, setNote, busy, onSign }: { stage: GuestStage; me: string; host: string; version: number; versions: number; noun: string; note: string; setNote: (v: string) => void; busy: string | null; onSign: (d: 'approved' | 'changes_requested') => void }) {
  return <div className="space-y-4 rounded-sheet bg-act-wash p-5">
    <div className="space-y-1.5"><h2 tabIndex={-1} className="title text-2xl outline-none">Your turn to sign</h2>
      <p>You are giving the <strong>{stage.name}</strong> sign-off for <strong>{host}</strong>.</p>
      <p className="text-sm">It covers version {version} of this {noun}{versions > 1 ? `, in all ${versions} audience versions` : ''}. You can sign once, and it is kept under both names.</p></div>
    <Field label="Note" hint="Required if you ask for changes">{(a) => <textarea {...a} rows={2} maxLength={4000} className="field" value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
    <p className="flex flex-wrap items-baseline justify-between gap-x-3 border-b border-act-line pb-1.5"><span className="title text-lg">{me}</span><span className="text-xs text-ink-2">for {host}</span></p>
    <div className="flex flex-wrap gap-2"><Button look="main" icon="check" className="flex-1" busy={busy === 'approved'} disabled={!!busy} onClick={() => onSign('approved')}>Approve</Button><Button look="stop" className="flex-1" busy={busy === 'changes_requested'} disabled={!!busy || !note.trim()} onClick={() => onSign('changes_requested')}>Request changes</Button></div>
  </div>;
}

/** Why this link does or does not ask for a signature, in the reader's words. */
function Standing({ data, host, noun }: { data: GuestPayload; host: string; noun: string }) {
  const { reviewer: me, review, email } = data, step = review?.stages.find((s) => s.key === me.stage_key), first = review?.stages.find((s) => !s.decision), mine = review?.stages.find((s) => s.mine);
  const say = (tone: 'plain' | 'go' | 'wait', title: string, text: ReactNode) => <Note tone={tone} role="status"><h2 className="text-base">{title}</h2><p className="mt-1">{text}</p></Note>;
  switch (me.standing) {
    case 'not_yet': return say('wait', 'Not your turn yet', <><strong>{first?.name}</strong> signs before <strong>{step?.name}</strong>. Open this link again after that. It works until {day(me.expires_at)}.</>);
    case 'signed': return mine && (mine.decision !== 'approved' || review!.content_hash === email.content_hash)
      ? mine.decision === 'approved' ? say('go', 'You approved this', <>You gave the {mine.name} sign-off for {host} on {when(me.decided_at!)}. There is nothing more to do.</>) : say('go', 'You asked for changes', <>You sent this back for {host} on {when(me.decided_at!)}. They will send a new link if they need you again.</>)
      : say('wait', 'This changed after you signed', <>You signed an earlier version on {when(me.decided_at!)}. If this one needs your signature too, {host} will send a new link.</>);
    case 'outdated': return step?.decision && !step.mine
      ? say('plain', 'Already signed', <>{step.decided_by ?? 'Someone'} gave the {step.name} sign-off, so nobody needs yours.</>)
      : say('wait', 'This link can no longer sign', <>The {noun} or its review changed after the link was made. If your signature is still needed, ask {host} for a new link.</>);
    case 'withdrawn': return say('wait', 'This link can no longer sign', <>{host} can no longer give {step ? `the ${step.name}` : 'this'} sign-off, so you can’t give it for them.{me.can_comment && ' You can still leave notes.'}</>);
    default: return say('plain', me.can_comment ? 'Read it and leave notes' : 'This is for you to read', me.can_comment ? 'You are not asked to sign anything.' : 'You don’t need to do anything here.');
  }
}
