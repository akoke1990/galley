'use client';
import Link from 'next/link'; import { useEffect, useState } from 'react';
import { post, put, useData } from '@/lib/api'; import { when } from '@/lib/doc'; import type { Connection } from '@/lib/types';
import { Button, Check, Loading, Note, Panel, Select, Tag, useAction, useCan, useToast } from '../kit';

interface Found {
  ran_at: string; scheduled: boolean; total_changes: number; drift_count: number; /** When Galley last looked in the mailboxes. */ looked_at?: string | null;
  auto_rollout?: { enabled: boolean; started: boolean; reason?: string }; results: { connection_id: string; name: string; counts: Record<string, number>; error?: string }[]; /** Why the whole run was called off. */ error?: string;
}
interface Schedule { enabled: boolean; interval_minutes: number; auto_rollout: boolean; connection_ids: string[]; last_run_at: string | null; last_summary: Found | null }
const EVERY: [number, string][] = [[60, 'hour'], [360, '6 hours'], [720, '12 hours'], [1440, 'day'], [10080, 'week']];
const every = (m: number) => `Every ${EVERY.find(([n]) => n === m)?.[1] ?? `${m} minutes`}`, n = (k: number, one: string, many: string) => `${k.toLocaleString('en-US')} ${k === 1 ? one : many}`;
const KINDS: [string, string][] = [['new', 'new'], ['update', 'with new details'], ['back', 'back again'], ['left', 'left'], ['missing', 'not listed any more'], ['problem', 'with a problem']];
const said = (counts: Record<string, number>) => KINDS.filter(([k]) => counts[k]).map(([k, word]) => `${counts[k]} ${word}`).join(', ') || 'Nothing new';

/** Compares the people systems with Galley on a schedule. It changes no one, so its own buttons stay quiet beside the rollout's. */
export function SyncSchedule({ peopleConns }: { peopleConns: Connection[] }) {
  const allowed = useCan()('signature.people'), { data, error, setData } = useData<Schedule>(allowed ? '/v1/signatures/sync-schedule' : null), [x, set] = useState<Pick<Schedule, 'enabled' | 'interval_minutes' | 'auto_rollout' | 'connection_ids'> | null>(null), { busy, run } = useAction(), toast = useToast();
  useEffect(() => { if (data) set({ enabled: data.enabled, interval_minutes: data.interval_minutes, auto_rollout: data.auto_rollout, connection_ids: data.connection_ids }); }, [data]);
  if (!allowed) return null; if (!data || !x) return <Panel title="Keep it up to date"><Loading error={error} what="Opening the schedule" /></Panel>;
  const dirty = (Object.keys(x) as (keyof typeof x)[]).some((k) => JSON.stringify(x[k]) !== JSON.stringify(data[k])), found = data.last_summary, auto = found?.auto_rollout, one = peopleConns.length > 1;
  const save = () => run('save', async () => { setData(await put<Schedule>('/v1/signatures/sync-schedule', x)); toast('Schedule saved.', 'go'); }), compare = () => run('now', async () => setData(await post<Schedule>('/v1/signatures/sync-schedule/run')));
  return <Panel title="Keep it up to date" action={<Tag tone={data.enabled ? 'go' : 'plain'}>{data.enabled ? every(data.interval_minutes) : 'Off'}</Tag>}><div className="space-y-4">
    <p className="text-sm text-soft">Galley can compare your people systems with its own list, and look for signatures changed by hand in Gmail. New details wait for you under People. Nobody changes until you apply them.</p>
    <div className="grid items-start gap-4 sm:grid-cols-2"><div className="space-y-2.5"><Check label="Compare on a schedule" checked={x.enabled} onChange={(enabled) => set({ ...x, enabled })} /><Check label={<>Send new signatures by itself<span className="block text-xs text-soft">Only approved ones, and only to people whose own is missing or out of date. It leaves alone anyone whose earlier signature you put back or who changed theirs.</span></>} checked={x.auto_rollout} disabled={!x.enabled} onChange={(auto_rollout) => set({ ...x, auto_rollout })} /></div>
      <Select label="How often" value={String(x.interval_minutes)} disabled={!x.enabled} onChange={(v) => set({ ...x, interval_minutes: Number(v) })} options={[...EVERY, ...(EVERY.some(([m]) => m === x.interval_minutes) ? [] : [[x.interval_minutes, ''] as [number, string]])].map(([m]) => ({ value: String(m), label: every(m) }))} hint={x.enabled ? 'It works in the name of whoever saved it last.' : undefined} /></div>
    {one && <fieldset className="space-y-1.5"><legend className="text-sm font-semibold">Compare with</legend><div className="flex flex-wrap gap-x-5 gap-y-1.5"><Check label="Every people system" checked={!x.connection_ids.length} onChange={(on) => { if (on) set({ ...x, connection_ids: [] }); }} />{peopleConns.map((c) => <Check key={c.id} label={c.name} checked={x.connection_ids.includes(c.id)} onChange={(on) => set({ ...x, connection_ids: on ? [...x.connection_ids, c.id] : x.connection_ids.filter((id) => id !== c.id) })} />)}</div></fieldset>}
    <div className="flex flex-wrap items-center gap-2"><Button small disabled={!dirty} busy={busy === 'save'} onClick={() => void save()}>Save schedule</Button><Button small look="quiet" busy={busy === 'now'} disabled={!peopleConns.length} onClick={() => void compare()}>Compare now</Button>{!peopleConns.length && <span className="text-sm text-soft">Connect a people system first.</span>}</div>
    {found && (found.error ? <Note tone="stop"><strong className="font-semibold">The last run was called off, {when(found.ran_at)}.</strong> {found.error}</Note> : <div className="space-y-2 rounded-xl bg-well p-4 text-sm" role="status">
      <p><strong className="font-semibold">{found.total_changes ? `${n(found.total_changes, 'difference', 'differences')} from your people systems.` : 'The lists match.'}</strong> {found.total_changes > 0 && <Link href="/signatures/people" className="font-semibold text-act underline underline-offset-2">Look and apply</Link>} <span className="text-soft">{when(found.ran_at)}</span></p>
      {found.results.length > 1 || found.results.some((r) => r.error) || found.total_changes > 0 ? <ul className="space-y-1">{found.results.map((r) => <li key={r.connection_id} className="flex flex-wrap justify-between gap-x-4"><span>{r.name}</span><span className={r.error ? 'text-stop' : 'text-soft'}>{r.error ?? said(r.counts)}</span></li>)}</ul> : null}
      {found.looked_at && <p>{found.drift_count ? `${n(found.drift_count, 'person has', 'people have')} changed their signature in Gmail.` : 'Nobody has changed their signature in Gmail.'} <span className="text-soft">Looked {when(found.looked_at)}</span></p>}
      {found.scheduled && auto?.enabled && <p>{auto.started ? 'Sent new signatures to people who were out of date.' : auto.reason === 'Everyone is up to date.' ? 'Everyone already has the current signature.' : `Sent nothing: ${auto.reason ?? 'there was nothing to send.'}`}</p>}
    </div>)}
  </div></Panel>;
}
