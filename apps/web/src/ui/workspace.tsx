'use client';
import Link from 'next/link'; import { useParams, usePathname, useRouter } from 'next/navigation'; import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { Doc, Variant } from '@galley/ast'; import type { Declined, Op } from '@galley/governance';
import { ApiError, patch, post, useData } from '@/lib/api'; import { homeOf, nounOf } from '@/lib/doc'; import { longest, sentence, swap } from '@/lib/ops'; import { stagesOf } from '@/lib/stages'; import { nextStep } from '@/lib/steps'; import { useSuggest, type Suggest } from '@/lib/use-suggest'; import type { Proposal } from '@/lib/suggest'; import type { EmailFull, Library } from '@/lib/types'; import { same, useLeaveWarning } from '@/lib/unsaved'; import type { Sel } from './builder/canvas'; import { draftsOf, nameAt, valueAt, type Answer, type Drafts, type Edit, type Place, type Problem, type Turned } from './builder/drafts'; import { Details } from './details'; import { PresenceAvatars } from './email-v2/presence'; import { Icon, type IconName } from './icons'; import { useCommands } from './palette'; import { StageLine } from './stages'; import { Button, ChangeRow, Correction, IconButton, Loading, Menu, Modal, Note, StatusTag, linkLook, useCan, useMe, useToast } from './kit';

export type EditOp = Exclude<Op, { op: 'apply_segment_set' }> | { op: 'apply_segment_set'; moduleId: number; segmentSetId: string; segments: [] };

interface Written { email: EmailFull; applied: string[]; declined: Declined[] }
interface Space { email: EmailFull; doc: Doc; lib: Library; canEdit: boolean; /** True while an approved version is still shielded from accidental edits. */ approvalLocked: boolean; /** Asks confirmation before unlocking an approved version for editing. */ unlockApproved: () => Promise<boolean>; /** Everything the rules turned down that still stands, newest first, each with the edit that asked for it. */ declined: Turned[]; /** How many refusals there have been, so a screen can tell a new one. */ refusals: number; clearDeclined: () => void; /** Saves an edit. Given a function, the edit is made from the newest campaign at the moment it is saved. */ write: (edit: Edit) => Promise<boolean>; /** Words typed but not saved yet. */ drafts: Drafts; /** The ones that could not be saved. */ problems: Problem[]; undo?: () => void; redo?: () => void; reload: () => Promise<unknown>; saving: boolean; audience: Variant; setAudience: (k: string) => void; /** A screen with its own main action asks the header to make its next step quiet. */ hold: (on: boolean) => void; /** Changes suggested by AI, waiting for a person. */ suggest: Suggest; /** Saves chosen suggestions in one step that can be undone. Answers with what the rules turned down. */ commit: (p: Pick<Proposal, 'save_version' | 'proposal'>, ops: unknown[]) => Promise<Declined[]>; /** A part another screen asked the builder to open on. */ aim: Sel | null; setAim: (s: Sel | null) => void }
const Ctx = createContext<Space | null>(null), NONE: Turned[] = [];
export const useSpace = () => useContext(Ctx)!;
export function Workspace({ children }: { children: ReactNode }) {
  const { id } = useParams<{ id: string }>(), { data: email, error, reload } = useData<EmailFull>(`/v1/emails/${id}`), lib = useData<Library>(email ? `/v1/libraries/${email.library.id}` : null).data, toast = useToast(), can = useCan(), me = useMe(), path = usePathname(), router = useRouter();
  const [loose, setLoose] = useState(NONE), [bumps, bump] = useState(0), [saving, setSaving] = useState(0), [past, setPast] = useState<number[]>([]), [future, setFuture] = useState<number[]>([]), [stale, setStale] = useState(false), [info, setInfo] = useState(false), [audienceKey, setAudience] = useState<string | null>(null), [aim, setAim] = useState<Sel | null>(null), [head, setHead] = useState(88), [held, hold] = useState(false);
  const [unlockedKey, setUnlockedKey] = useState<string | null>(null), [unlockPrompt, setUnlockPrompt] = useState(false);
  const unlockWaiters = useRef<((ok: boolean) => void)[]>([]), unlockedRef = useRef<string | null>(null);
  const live = useRef(email), queue = useRef<Promise<unknown>>(Promise.resolve()), bar = useRef<HTMLElement>(null), broken = useRef(false); useEffect(() => { live.current = email; }, [email]);
  const lockKey = email ? `${email.id}:${email.save_version}` : null;
  useEffect(() => {
    if (!lockKey) return;
    try {
      const stored = sessionStorage.getItem(`galley.unlock.${id}`);
      const next = stored === lockKey ? lockKey : null;
      unlockedRef.current = next;
      setUnlockedKey(next);
    } catch { /* ignore storage errors */ }
  }, [id, lockKey]);
  const finishUnlock = useCallback((ok: boolean) => {
    setUnlockPrompt(false);
    if (ok && live.current) {
      const k = `${live.current.id}:${live.current.save_version}`;
      unlockedRef.current = k;
      setUnlockedKey(k);
      try { sessionStorage.setItem(`galley.unlock.${live.current.id}`, k); } catch { /* ignore */ }
    }
    const list = unlockWaiters.current.splice(0);
    for (const done of list) done(ok);
  }, []);
  const unlockApproved = useCallback(() => {
    const cur = live.current;
    if (!cur || cur.status !== 'approved') return Promise.resolve(true);
    const k = `${cur.id}:${cur.save_version}`;
    if (unlockedRef.current === k) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      unlockWaiters.current.push(resolve);
      setUnlockPrompt(true);
    });
  }, []);
  // A signature opened by a campaign's address moves to its own, where its screens are.
  const home = email ? homeOf(email) : null; useEffect(() => { if (home && !path.startsWith(home)) router.replace(home); }, [home, path, router]);
  const space = useMemo(() => (email && lib ? { email, lib } : null), [email, lib]), open = !!space;
  // The side panels stick below this header, whose height depends on the campaign's name.
  useEffect(() => { const el = bar.current; if (!el) return; const ro = new ResizeObserver(() => setHead(el.offsetHeight)); ro.observe(el); return () => ro.disconnect(); }, [open]);
  const refuse = useCallback((declined: Declined[], ops: EditOp[]) => { setLoose(declined.map((d) => ({ ...d, ops }))); if (declined.length) bump((n) => n + 1); }, []);
  // Typed words live here, not in the fields that show them. See drafts.ts.
  const drafts = useMemo(() => draftsOf(id), [id]), waiting = useSyncExternalStore(drafts.subscribe, drafts.state, () => '' as const), problems = useSyncExternalStore(drafts.subscribe, drafts.problems, drafts.problems), turned = useSyncExternalStore(drafts.subscribe, drafts.turned, drafts.turned);
  const declined = useMemo(() => [...loose, ...problems.flatMap((p) => p.declined ?? [])], [problems, loose]);
  // Saves run one at a time, each against the version the last one produced.
  const enqueue = useCallback(<T,>(f: () => Promise<T>, fail?: (e: unknown) => void): Promise<T | undefined> => {
    setSaving((n) => n + 1);
    const p = queue.current.then(f).then((x) => { broken.current = false; return x; }).catch((e: unknown) => {
      const no = e instanceof ApiError && e.declined.length > 0; broken.current = !no;
      if (late(e)) setStale(true); else if (!no) toast(reason(e), 'stop'); else if (!fail) refuse(e.declined, []);
      fail?.(e); return undefined;
    }).finally(() => setSaving((n) => n - 1));
    queue.current = p; return p;
  }, [toast, refuse]);
  const accept = useCallback(async (e: EmailFull) => { live.current = { ...live.current!, ...e, library: live.current!.library }; await reload().then((x) => { if (x) live.current = x; }); }, [reload]);
  const refresh = useCallback(async () => { const x = await reload(); if (!x) return null; live.current = x; broken.current = false; setPast([]); setFuture([]); setStale(false); return x.save_version; }, [reload]);
  /** `typed` is the place of words someone typed. Those are never given up on, and never silently put over somebody else's. */
  const save = useCallback(async (edit: Edit, typed?: Place): Promise<Answer> => {
    const cur = live.current;
    if (cur?.status === 'approved' && unlockedRef.current !== `${cur.id}:${cur.save_version}` && !(await unlockApproved())) return { ok: false, why: 'This version is signed, and you kept it that way.' };
    let ops: EditOp[] = [], answer: Answer = { ok: false };
    await enqueue(async () => {
      for (let left = 3; ; left--) {
        const at = live.current!, next = typeof edit === 'function' ? edit(at.doc) : edit; if (!next) { answer = { ok: true }; return; }
        ops = next; setLoose(NONE);
        try {
          const r = await patch<Written>(`/v1/emails/${id}/content`, { ops, save_version: at.save_version });
          if (r.applied.length) { setPast((p) => [...p.slice(-49), at.save_version]); setFuture([]); await accept(r.email); }
          answer = { ok: !r.declined.length, version: r.email.save_version, declined: r.declined, ops }; return;
        } catch (e) {
          if (!typed || !late(e) || !left || (await refresh()) === null) throw e;
          // Someone else saved first. Where they left this text alone, the words go on top of what they saved. Where they changed it too, the person chooses.
          const now = valueAt(live.current!.doc, typed); if (now === undefined) { toast('Someone removed the section you were typing in, so your words could not be saved.', 'stop'); answer = { ok: true }; return; }
          if (!same(now, valueAt(at.doc, typed))) { answer = { ok: false, why: 'Someone saved a newer version of this text.', other: 'Load their version' }; return; }
        }
      }
    }, (e) => { answer = e instanceof ApiError && e.declined.length ? { ok: false, declined: e.declined, ops } : { ok: false, why: reason(e) }; });
    // What a section's newer version turns down is listed before the update and replaced by it, so nothing is left unsaved.
    if (!typed && answer.declined?.length && !ops.every((o) => o.op === 'update_module_version')) refuse(answer.declined, ops);
    return answer;
  }, [enqueue, id, accept, refuse, refresh, toast, unlockApproved]);
  const write = useCallback(async (edit: Edit) => (await save(edit)).ok, [save]);
  // Suggestions are asked for outside the queue, so a slow answer never holds up saving, and accepted inside it, in one save.
  const settled = useCallback(async () => { let q; do { q = queue.current; await q; } while (q !== queue.current); const failed = broken.current; broken.current = false; return failed || !live.current ? null : live.current.save_version; }, []);
  const commit = useCallback((p: Pick<Proposal, 'save_version' | 'proposal'>, ops: unknown[]) => { setSaving((n) => n + 1); const job = queue.current.then(() => drafts.around(async () => { const r = await patch<Written>(`/v1/emails/${id}/content`, { ops, save_version: p.save_version, proposal: p.proposal }); if (r.applied.length) { setPast((l) => [...l.slice(-49), p.save_version]); setFuture([]); } refuse(r.declined, []); await accept(r.email); broken.current = false; return r.declined; }, 'A suggestion you accepted changed this text after you typed.', 'Keep the suggestion')).finally(() => setSaving((n) => n - 1)); queue.current = job.catch(() => undefined); return job; }, [id, accept, refuse, drafts]);
  const suggest = useSuggest(id, email?.save_version, settled, commit, refresh), choosing = !!suggest.open && suggest.open.ask.kind !== 'audiences', version = email?.save_version;
  useLayoutEffect(() => { drafts.connect(() => live.current?.doc, save); }, [drafts, save]);
  useLayoutEffect(() => { if (version !== undefined) drafts.loaded(version); }, [drafts, version]);
  useEffect(() => { if (open) drafts.hold(choosing); }, [drafts, choosing, open]);
  useLeaveWarning(saving > 0 || !!waiting);
  // Someone who leaves with words that cannot be saved would never know. The words wait here for them.
  const called = useRef(''); useEffect(() => { called.current = email?.name ?? ''; }, [email?.name]);
  useEffect(() => () => { drafts.hold(false); const name = called.current; void settled().then(() => { if (drafts.state()) toast(`“${name}” has words that are not saved. Open it again to see why.`, 'stop'); }); }, [drafts, settled, toast]);
  const jump = (list: number[], pop: (f: (p: number[]) => number[]) => void, push: (f: (p: number[]) => number[]) => void) => (list.length ? () => void enqueue(async () => { const now = live.current!.save_version, r = await post<Written>(`/v1/emails/${id}/restore`, { version: list.at(-1), save_version: now }); pop((p) => p.slice(0, -1)); push((p) => [...p, now]); setLoose(NONE); await accept(r.email); }) : undefined);
  const sig = email?.channel === 'signature', noun = nounOf(email ?? {}), mayRelease = can(sig ? 'signature.rollout' : 'email.deploy'), to = (at: string) => () => router.push(`${home}${at}`);
  useCommands('campaign', space ? [...stagesOf(space.email).filter((s) => s.key !== 'release' || mayRelease).map((s) => ({ label: s.label, group: `This ${noun}`, icon: 'right' as const, hint: s.note, run: to(s.at) })), { label: 'History', group: `This ${noun}`, icon: 'history', run: to('/history') }, ...(sig ? [] : [{ label: 'Translations', group: `This ${noun}`, icon: 'globe' as const, run: to('/translations') }]), { label: `${sig ? 'Signature' : 'Campaign'} details`, group: `This ${noun}`, icon: 'settings', run: () => setInfo(true) }] : []);
  if (!space) return <div className="p-10"><Loading error={error} what={path.startsWith('/signatures') ? 'Opening signature' : 'Opening campaign'} /></div>;
  const e = space.email, base = homeOf(e), stages = stagesOf(e), step = nextStep(e, can), extra: [string, string, IconName][] = [...(sig ? [] : [['/translations', e.source_id ? 'Translation' : 'Translations', 'globe'] as [string, string, IconName]]), ['/history', 'History', 'history']];
  const approvalLocked = e.status === 'approved' && unlockedKey !== `${e.id}:${e.save_version}`;
  const value: Space = { ...space, doc: e.doc, canEdit: can('email.edit') && e.status !== 'deployed', approvalLocked, unlockApproved, declined, refusals: bumps + turned, clearDeclined: () => setLoose(NONE), write, drafts, problems, undo: jump(past, setPast, setFuture), redo: jump(future, setFuture, setPast), reload, saving: saving > 0, audience: e.variants.find((v) => v.key === audienceKey) ?? (sig ? e.variants[0]! : e.variants.at(-1)!), setAudience, suggest, commit, hold, aim, setAim };
  const about = extra.map(([at, label, icon]) => ({ label, icon, href: base + at, here: path === base + at })), now = e.review?.stages.find((s) => !s.decision), solid = stages.some((s) => path === base + s.at) && !held && !suggest.open && (step?.tone !== 'wait' || now?.role === me.role), low = sig ? 'max-md:row-start-3' : 'max-md:row-start-2', chip = 'flex min-h-8 items-center gap-1.5 rounded-lg px-2 text-sm whitespace-nowrap transition-colors duration-150';
  const stageTab = (path.startsWith(base) ? path.slice(base.length).replace(/^\//, '').split('/')[0] : '') || 'build';
  return <Ctx.Provider value={value}><title>{`${e.name} · Galley`}</title><div style={{ '--head': `${head}px` } as React.CSSProperties}><header ref={bar} data-roof className="touch z-20 bg-sheet shadow-[0_1px_0_var(--color-line)] md:sticky md:top-0"><div className="grid grid-cols-[1fr_auto_auto] items-center gap-x-3 gap-y-1 px-5 max-md:px-4 max-md:pt-3 max-md:pb-1 md:flex md:h-12">{sig && <Link href="/signatures" className="flex items-center gap-1 text-sm text-soft hover:text-ink max-md:col-span-3 max-md:min-h-8"><Icon n="left" size={13} />Signatures</Link>}<h1 title={e.name} className="line-clamp-2 min-w-0 max-md:col-span-2 pb-0.5 text-xl md:line-clamp-1">{e.name}</h1><p className={`flex shrink-0 items-center gap-2.5 ${low}`}><StatusTag s={e.status} /><span role="status" className={`text-sm ${!saving && waiting === 'stuck' ? 'font-semibold text-stop' : 'text-soft'}`}>{saving ? 'Saving…' : waiting === 'stuck' ? 'Not saved' : waiting ? '' : 'Saved'}</span>{!saving && waiting === 'typing' && <span className="text-sm text-soft">Not saved yet</span>}</p>
      <div className="ml-auto flex shrink-0 items-center gap-0.5"><PresenceAvatars emailId={e.id} tab={stageTab} /><nav aria-label={`About this ${noun}`} className="flex items-center gap-0.5 max-lg:hidden">{about.map((x) => <Link key={x.href} href={x.href} aria-current={x.here ? 'page' : undefined} className={`${chip} ${x.here ? 'bg-well font-semibold' : 'text-soft hover:bg-well hover:text-ink'}`}><Icon n={x.icon} size={15} />{x.label}</Link>)}<button type="button" onClick={() => setInfo(true)} className={`${chip} text-soft hover:bg-well hover:text-ink`}><Icon n="settings" size={15} />Details</button></nav><Menu label={`More about this ${noun}`} className="max-md:size-11 lg:hidden" items={[...about, { label: 'Details', icon: 'settings', run: () => setInfo(true) }]} /></div>
      {e.status === 'deployed' && can('email.edit') ? <Button small className={`shrink-0 max-md:col-span-2 ${low}`} onClick={async () => { try { const r = await post<Written>('/v1/emails', { name: `${e.name} (copy)`, copy_of: id }); router.push(`/emails/${r.email.id}`); } catch (x) { toast((x as Error).message, 'stop'); } }}>Copy to edit</Button> : step && path !== step.href && !(path === base && step.label === 'Run checks') && <Link href={step.href} title={step.detail} className={`${linkLook(solid ? 'main' : 'plain', true)} shrink-0 max-md:col-span-2 ${low}`}>{step.label}<Icon n="right" size={13} /></Link>}</div>
    <div className="border-line px-5 max-md:px-1 md:border-t"><StageLine stages={stages} base={base} path={path} locked={mayRelease ? [] : ['release']} /></div></header>
    {stale && <div className="p-4 pb-0"><Note tone="wait" role="alert"><div className="flex flex-wrap items-center justify-between gap-3"><span>Someone saved a newer version, so your last change was not saved.</span><Button small onClick={() => void refresh()}>Load their version</Button></div></Note></div>}
    {children}</div><Details open={info} onClose={() => setInfo(false)} />
    <Modal open={unlockPrompt} onClose={() => finishUnlock(false)} title="Unlock signed version?">
      <div className="space-y-4">
        <Note tone="wait"><p>Everyone has signed this version. Editing ends those approvals and starts a new draft. Unlock to edit?</p></Note>
        <p className="text-sm text-soft">Version {e.save_version} (<span className="font-mono">{e.content_hash.slice(0, 10)}</span>) will remain in History if you need to restore it later.</p>
        <div className="flex flex-wrap justify-end gap-2 pt-1"><Button onClick={() => finishUnlock(false)}>Keep signed</Button><Button look="main" icon="shield" onClick={() => finishUnlock(true)}>Unlock to edit</Button></div>
      </div>
    </Modal></Ctx.Provider>;
}
const reason = (e: unknown) => (e instanceof ApiError ? e.message : 'Galley did not answer. Check your connection.');
/** Somebody else saved in the meantime. */
const late = (e: unknown) => e instanceof ApiError && e.code === 'VERSION_CONFLICT';
/** Why an edit was refused, and the way out: the refused value struck, what the rule allows, and one press to use it. Locked content reads differently, because no other value would work. Typed words stay where they are until they are changed or put back, so their reason cannot be waved away. */
export function NotSaved({ list, swatches, where }: { list: Turned[]; /** The allowed colors stand just below. */ swatches?: boolean; /** Names the place, when it is not in view. */ where?: string }) {
  const { clearDeclined, drafts } = useSpace(), lock = list.every((d) => d.code === 'LOCKED_CONTENT'), box = useRef<HTMLDivElement>(null), key = list[0]?.key;
  // The field may be out of sight in a long panel, so the reason brings itself into view.
  useEffect(() => { const t = requestAnimationFrame(() => box.current?.scrollIntoView({ block: 'nearest' })); return () => cancelAnimationFrame(t); }, [list.length]);
  return <div ref={box} role="alert" className={`scroll-my-24 rounded-ctl py-2.5 pr-1.5 pl-3 motion-safe:animate-pop ${lock ? 'bg-wait-wash shadow-[inset_3px_0_0_var(--color-wait)]' : 'bg-stop-wash shadow-[inset_3px_0_0_var(--color-stop)]'}`}><div className={`flex items-start gap-1.5 text-sm font-semibold tracking-[-0.01em] ${lock ? 'text-wait' : 'text-stop'}`}><Icon n={lock ? 'lock' : 'alert'} size={15} className="mt-0.5" /><p className="min-w-0 flex-1">{lock ? 'Locked by your admin' : 'Not saved: this breaks a brand rule'}{where && <span className="block font-normal text-ink-2">In {where}</span>}</p>{!key && <IconButton icon="close" label="Dismiss" onClick={clearDeclined} className="-my-1 !size-7" />}</div><ul className="space-y-3">{list.map((d, i) => <li key={i} className="pt-1 pr-1.5"><Refused d={d} swatches={!!swatches} /></li>)}</ul>{key && <Button small look="quiet" className="mt-1.5 -ml-2.5" onClick={() => drafts.drop(key)}>Put the saved text back</Button>}</div>;
}
/** Refusals that have no field of their own on this screen. Typed words are grouped by place, and the place is named. */
export function DeclinedList({ list }: { /** Leaves out what is explained at its own field. */ list?: Turned[] }) {
  const { declined, problems, doc } = useSpace(), show = list ?? declined, own = show.filter((d) => !d.key), keys = [...new Set(show.flatMap((d) => d.key ?? []))];
  return <>{own.length > 0 && <NotSaved list={own} />}{keys.map((k) => { const p = problems.find((x) => x.key === k); return p && <NotSaved key={k} list={show.filter((d) => d.key === k)} where={nameAt(doc, p.place)} />; })}</>;
}
const isHex = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v), chip = (v: unknown) => <span className="mr-1 inline-block size-3.5 translate-y-0.5 rounded-full shadow-[inset_0_0_0_1px_#0000001f]" style={{ background: String(v) }} />;
/** The values that would make a refused edit acceptable, each ready to apply. Empty when no single swap would do it. */
function useOffers(d?: Turned) {
  const { lib, write, drafts } = useSpace(); if (!d) return [];
  // Typed words are fixed where they stand, whatever was typed since. The edit that was refused may be older than that.
  const way = (x: Turned, v: unknown) => { const now = x.key ? drafts.get(x.key) : undefined, words = now && swap(now.value, x, v); if (now && words !== null) return () => drafts.fix(now.key, words); const ops = x.ops.length === 1 && !now ? swap(x.ops, x, v) : null; return ops && (() => void write(ops)); };
  const term = d.rule === 'prohibited-term', list = Array.isArray(d.allowed) && d.allowed.length < 12 ? (d.allowed as (string | number)[]) : [];
  return (term ? (typeof d.allowed === 'string' && d.allowed ? [d.allowed] : []) : d.rule === 'link-domain' ? [] : list).flatMap((v) => { const use = way(d, v); return use ? [{ v, name: isHex(v) ? lib.brand.palette.find((p) => p.hex.toLowerCase() === v.toLowerCase())?.name ?? v : d.rule.includes('size') ? `${v}px` : String(v), use }] : []; });
}
/** The same choices, fanned out at the element that was refused, so the fix is where the eyes already are. */
export function FixFan() {
  const { declined } = useSpace(), d = declined[0], offers = useOffers(d); if (!d || !offers.length) return null; const colors = offers.every((o) => isHex(o.v));
  return <div role="group" aria-label="Allowed here" className="w-max max-w-[min(30rem,80vw)] rounded-2xl bg-sheet p-3 shadow-lift motion-safe:animate-pop"><p className="mb-2 flex flex-wrap items-center gap-x-2 px-1 text-sm">{colors ? <span aria-hidden className="relative size-5 rounded-full" style={{ background: String(d.attempted) }}><span className="absolute top-1/2 -left-1 h-0.5 w-7 -rotate-45 rounded-full bg-stop shadow-[0_0_0_1px_#fff]" /></span> : <del className="text-stop">{String(d.attempted)}</del>}Not saved. Use {offers.length > 1 ? 'one of these' : 'this'}:</p>
    <div className={`flex flex-wrap ${colors ? 'gap-1' : 'gap-2'}`}>{offers.map((o, i) => (colors ? <button key={String(o.v)} type="button" aria-label={`Fix with ${o.name}`} onClick={o.use} className="group/s grid w-14 justify-items-center gap-1 rounded-xl py-1.5 text-xs hover:bg-act-wash motion-safe:animate-fan" style={{ '--from': `${-i * 58}px`, animationDelay: `${i * 16}ms` } as React.CSSProperties}><span className="size-9 rounded-full shadow-[inset_0_0_0_1px_#00000024] transition-transform duration-150 group-hover/s:scale-110" style={{ background: String(o.v) }} />{o.name}</button> : <button key={String(o.v)} type="button" aria-label={`Fix with ${o.name}`} onClick={o.use} className="flex items-center gap-2 rounded-xl bg-mint px-3.5 py-2 text-left font-semibold text-deep transition-transform duration-150 hover:scale-[1.02] motion-safe:animate-write" style={{ animationDelay: `${120 + i * 40}ms` }}><Icon n="check" size={15} />{o.name}</button>))}</div></div>;
}
function Refused({ d, swatches }: { d: Turned; swatches: boolean }) {
  const refused = d.ops, offer = useOffers(d), term = d.rule === 'prohibited-term', list = Array.isArray(d.allowed) && d.allowed.length < 12 ? (d.allowed as (string | number)[]) : [];
  const said = term ? sentence(refused, String(d.attempted)) : null, long = d.rule === 'max-chars' && typeof d.allowed === 'number' ? longest(refused) : '', cut = long && typeof d.attempted === 'number' && long.length === d.attempted ? d.allowed as number : 0;
  // A color says itself in the sentence, so it is struck there and not written twice.
  const inline = isHex(d.attempted) && d.message.startsWith(d.attempted), before = inline ? undefined : cut ? <>{long.slice(cut)}</> : d.attempted !== undefined && typeof d.attempted !== 'number' ? <>{isHex(d.attempted) && chip(d.attempted)}{said?.[1] ?? String(d.attempted)}</> : undefined, to = term && typeof d.allowed === 'string' ? d.allowed : undefined;
  return <ChangeRow why={inline ? <>{chip(d.attempted)}<del className="font-semibold text-stop">{String(d.attempted)}</del>{d.message.slice(String(d.attempted).length)}</> : d.message}>{before !== undefined && <p className="order-first leading-loose break-words">{cut ? long.slice(0, cut) : said?.[0]}<Correction from={before} to={to} />{!cut && said?.[2]}</p>}{d.rule === 'link-domain' && list.length > 0 && <p className="text-sm">Links here can point to {list.join(', ')}.</p>}
    {offer.length > 0 && (swatches && isHex(d.attempted) ? <p className="text-sm text-ink-2">Use one of the approved colors below.</p> : <div className="flex flex-wrap gap-2 pt-1">{offer.map((o) => <button key={String(o.v)} type="button" className={`${linkLook('plain', true)} text-left !whitespace-normal`} onClick={o.use}>{isHex(o.v) ? chip(o.v) : term && <Icon n="check" size={14} className="text-act" />}Use {term ? `“${o.name}”` : o.name}</button>)}</div>)}</ChangeRow>;
}
