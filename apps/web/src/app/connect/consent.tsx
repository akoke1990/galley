'use client';
import { useState, type ReactNode } from 'react'; import { get, post, useData } from '@/lib/api'; import type { Me } from '@/lib/types'; import { Mark } from '@/ui/icons'; import { Button, Loading, Note, Text } from '@/ui/kit';
const SCOPE: Record<string, string> = { 'libraries:read': 'See libraries, templates and modules', 'emails:read': 'Read emails and run checks', 'emails:write': 'Create and edit drafts', 'images:write': 'Upload images', 'dam:read': 'Browse the image gallery', 'dynamic-content:read': 'See Segment Sets', 'dynamic-content:write': 'Write copy for audience segments', 'renders:write': 'Run render tests' };
const Sheet = ({ children }: { children: ReactNode }) => <main className="grid min-h-screen place-items-center p-8 max-sm:p-4"><div className="w-full max-w-md"><p className="mb-6 flex items-center gap-2.5 font-title text-xl font-medium"><Mark />Galley</p><div className="sheet space-y-5 p-8 max-sm:p-5">{children}</div></div></main>;
function Ask({ client, scopes, where, onAnswer }: { client: string; scopes: string[]; where?: string; onAnswer: (ok: boolean) => void }) {
  const me = useData<Me>('/v1/me').data;
  return <><h1>Connect {client}?</h1><p>It will act as you{me ? ` (${me.name}, ${me.tenant.name})` : ''} and can:</p><ul className="list-disc space-y-1 pl-5">{scopes.map((s) => <li key={s}>{SCOPE[s] ?? s}</li>)}</ul><Note>It can never request review, approve, deploy or send. {where && <>You will return to <strong>{where}</strong>.</>} The name above was chosen by the app itself, so continue only if you started this.</Note><div className="flex gap-2"><Button look="main" onClick={() => onAnswer(true)}>Connect</Button><Button onClick={() => onAnswer(false)}>Cancel</Button></div></>;
}
export function Consent({ query }: { query: Record<string, string> }) {
  const { data, error } = useData<{ client: string; scopes: string[]; redirectHost: string }>(`/oauth/authorize/details?${new URLSearchParams(query)}`), [fail, setFail] = useState('');
  return <Sheet>{data ? <Ask client={data.client} scopes={data.scopes} where={data.redirectHost} onAnswer={async (approve) => { try { location.assign((await post<{ redirect: string }>('/oauth/authorize', { ...query, approve })).redirect); } catch (e) { setFail((e as Error).message); } }} /> : <Loading error={error} />}{fail && <Note tone="stop" role="alert">{fail}</Note>}</Sheet>;
}
export function Device({ initial }: { initial: string }) {
  const [code, setCode] = useState(initial), [found, setFound] = useState<{ client: string; scopes: string[] }>(), [error, setError] = useState(''), [done, setDone] = useState<boolean>();
  if (done !== undefined) return <Sheet><h1>{done ? 'Connected' : 'Not connected'}</h1><p>You can close this page{done ? ' and return to the app' : ''}.</p></Sheet>;
  if (found) return <Sheet><Ask {...found} onAnswer={async (approve) => { try { await post(`/oauth/device/${encodeURIComponent(code)}`, { approve }); setDone(approve); } catch (e) { setError((e as Error).message); setFound(undefined); } }} /></Sheet>;
  return <Sheet><h1>Connect a device</h1><form className="space-y-4" onSubmit={async (e) => { e.preventDefault(); setError(''); try { setFound(await get(`/oauth/device/${encodeURIComponent(code.trim())}`)); } catch (x) { setError((x as Error).message); } }}><Text label="Code shown on your device" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="BCDF-GHJK" required className="font-mono" autoFocus error={error || undefined} /><Button type="submit" look="main">Continue</Button></form></Sheet>;
}
