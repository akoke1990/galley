'use client';
import { useState } from 'react'; import { api, patch, post, put, useData } from '@/lib/api'; import type { Connection, LibraryBrief } from '@/lib/types'; import { Button, Check, Field, Loading, Modal, Note, Panel, Select, Tag, Text, useAction, useConfirm, useToast } from '@/ui/kit'; import { LibraryChecks } from '@/ui/lists'; import { Page } from '@/ui/shell'; import { ConnRow, ToolServers } from './servers'; import { NotificationChannels } from './notifications';
interface F { name: string; label: string; required?: boolean; secret?: boolean; long?: boolean; toggle?: boolean; hint?: string; options?: { value: string; label: string }[] } interface Provider { id: string; label: string; kind: Connection['kind']; needsAuthUrl: boolean; addresses?: { value: string; label: string }[]; credentials: F[]; settings: F[] } interface Llm { id: string; label: string; needsKey: boolean; needsUrl: boolean; defaultModel: string } interface Current { provider: string; label: string; model: string; base_url: string | null; has_key: boolean }
interface VerifyOut { state: 'ok' | 'failed' | 'not_checked'; latencyMs: number; detail: string; account?: string }
interface ProviderGuide {
  category: string;
  description: string;
  namePlaceholder?: string;
  basePlaceholder?: string;
  baseHint?: string;
  placeholders?: Record<string, string>;
}
const KIND: Record<Connection['kind'], string> = {
  email: 'Email platform',
  test_send: 'Test email relay',
  work: 'Briefs',
  review: 'Outside review',
  assets: 'Picture library',
  people: 'HR system',
  mailbox: 'Mailbox signatures',
  cms: 'Website',
  chat: 'Notifications',
  render: 'Render testing',
};
const PROVIDER_GUIDE: Partial<Record<string, ProviderGuide>> = {
  workday: {
    category: 'HR system',
    description: 'Reads who works here, with their title, department, office and work phone, for signatures. It changes nothing in Workday.',
    namePlaceholder: 'Workday HR',
    basePlaceholder: 'https://wd2-impl-services1.workday.com',
    baseHint: 'The address of your Workday REST API.',
    placeholders: {
      accessToken: 'A token that can only read workers',
      tenant: 'acme_prod',
    },
  },
  rippling: {
    category: 'HR system',
    description: 'Reads who works here, with their title, department, office and work phone, for signatures. It changes nothing in Rippling. Rippling now documents a newer address, so check with them that this one still works.',
    namePlaceholder: 'Rippling HR',
    placeholders: {
      apiToken: 'A token that can only read employees',
    },
  },
  okta: {
    category: 'Directory',
    description: 'Reads who works here, with their title, department, office and work phone, and who was switched off. It changes nothing in Okta.',
    namePlaceholder: 'Okta Directory',
    basePlaceholder: 'https://acme.okta.com',
    baseHint: 'Your company’s Okta address.',
    placeholders: {
      apiToken: 'An API token from a read-only admin',
    },
  },
  postmark: {
    category: 'Email platform',
    description: 'Saves approved emails as templates in Postmark, and can send test emails to colleagues from Checks. Galley never sends a campaign.',
    namePlaceholder: 'Postmark',
    placeholders: {
      serverToken: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx',
      from: 'Acme <news@acme.example>',
      replyTo: 'replies@acme.example',
      messageStream: 'outbound',
    },
  },
};
const categoryOf = (provider: string, kind: Connection['kind']) => PROVIDER_GUIDE[provider]?.category ?? KIND[kind] ?? kind;
/** Addresses that are the same for every customer. */
const START: Record<string, Record<string, string>> = {
  gmail: { base: 'https://gmail.googleapis.com', auth: 'https://oauth2.googleapis.com' },
  googledirectory: { base: 'https://admin.googleapis.com', auth: 'https://oauth2.googleapis.com' },
  entra: { base: 'https://graph.microsoft.com', auth: 'https://login.microsoftonline.com' },
  slack: { base: 'https://slack.com' },
  rippling: { base: 'https://api.rippling.com' },
  postmark: { base: 'https://api.postmarkapp.com' },
};
const scopeLabel = (c: Connection, libs: LibraryBrief[]) => c.library_ids.map((i) => libs.find((l) => l.id === i)?.name).filter(Boolean).join(', ') || (c.kind === 'people' || c.kind === 'mailbox' ? 'Employee signatures' : c.kind === 'chat' ? 'Workspace notifications' : c.kind === 'render' ? 'Render lab' : 'All libraries');
const Checked = ({ r, ok }: { r: VerifyOut; ok: string }) => <Note tone={r.state === 'ok' ? 'go' : r.state === 'failed' ? 'stop' : 'plain'} role="status"><p className="font-semibold">{r.state === 'ok' ? ok : r.state === 'failed' ? 'Verification failed' : 'Not checked'}{r.state !== 'not_checked' && <span className="font-mono text-xs font-normal opacity-80"> ({r.latencyMs} ms)</span>}</p><p className="text-sm">{r.detail}{r.account ? ` · ${r.account}` : ''}</p></Note>;
export default function Settings() {
  const p = useData<{ connections: Provider[]; llm: Llm[] }>('/v1/providers'), llm = useData<Current>('/v1/settings/llm'), conns = useData<Connection[]>('/v1/connections'), libs = useData<LibraryBrief[]>('/v1/libraries').data ?? [], [add, setAdd] = useState(false), [edit, setEdit] = useState<Connection | null>(null), [connVerify, setConnVerify] = useState<VerifyOut | null>(null), { busy, run } = useAction(), confirm = useConfirm();
  if (!p.data || !llm.data || !conns.data) return <Page title="Connections"><Loading error={p.error ?? llm.error ?? conns.error} /></Page>;
  // Tool servers have their own list below.
  const platforms = conns.data.filter((c) => c.provider !== 'mcp');
  const chatConns = platforms.filter((c) => c.provider === 'slack' || c.provider === 'teams');
  const openEdit = (c: Connection) => { setConnVerify(null); setEdit(c); };
  const editGuide = edit ? PROVIDER_GUIDE[edit.provider] : undefined;
  return <Page title="Connections" action={<Button look="main" onClick={() => setAdd(true)}>Connect a platform</Button>}><Panel title="Connected platforms" flush>{platforms.length ? <ul className="divide-y divide-line">{platforms.map((c) => <ConnRow key={c.id} name={c.name} sandbox={c.sandbox} what={categoryOf(c.provider, c.kind)} where={scopeLabel(c, libs)}><Button small aria-label={`Edit ${c.name}`} onClick={() => openEdit(c)}>Edit</Button></ConnRow>)}</ul> : <p className="px-5 pt-1 pb-5 text-soft">Nothing is connected yet.</p>}</Panel>
    <NotificationChannels chatConns={chatConns} />
    <ToolServers libs={libs} />
    <Model key={`${llm.data.provider}${llm.data.model}`} now={llm.data} list={p.data.llm} reload={llm.reload} />
    <Modal open={add} onClose={() => setAdd(false)} title="Connect a platform"><NewConnection list={p.data.connections} libs={libs} onDone={async () => { setAdd(false); await conns.reload(); }} /></Modal>
    <Modal open={!!edit} onClose={() => { setEdit(null); setConnVerify(null); }} title={edit?.name ?? ''}>{edit && <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run('e', async () => { await patch(`/v1/connections/${edit.id}`, { name: edit.name, library_ids: edit.library_ids }); setEdit(null); setConnVerify(null); await conns.reload(); }); }}>{editGuide && <Note><div className="space-y-1"><Tag>{editGuide.category}</Tag><p className="text-xs text-ink-2">{editGuide.description}</p></div></Note>}<Text label="Name" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} required />{edit.kind !== 'people' && edit.kind !== 'mailbox' && edit.kind !== 'chat' && <LibraryChecks libs={libs} value={edit.library_ids} onChange={(library_ids) => setEdit({ ...edit, library_ids })} />}<div className="flex flex-wrap gap-2"><Button type="submit" look="main" busy={busy === 'e'}>Save</Button><Button busy={busy === 'verify'} onClick={() => void run('verify', async () => { setConnVerify(await post<VerifyOut>(`/v1/connections/${edit.id}/verify`)); })}>Verify</Button></div>{connVerify && <Checked r={connVerify} ok="Connection verified" />}<div className="border-t border-line pt-4"><p className="mb-2 text-sm text-soft">Disconnecting erases its credentials. Past deployments stay in the history.</p><Button look="stop" busy={busy === 'x'} onClick={async () => { if (await confirm({ title: `Disconnect ${edit.name}?`, body: 'You will need its credentials to connect it again.', yes: 'Disconnect it', stop: true })) void run('x', async () => { await api('DELETE', `/v1/connections/${edit.id}`); setEdit(null); setConnVerify(null); await conns.reload(); }); }}>Disconnect</Button></div></form>}</Modal></Page>;
}
function Model({ now, list, reload }: { now: Current; list: Llm[]; reload: () => Promise<unknown> }) {
  const [id, setId] = useState(now.provider), [model, setModel] = useState(now.model), [url, setUrl] = useState(now.base_url ?? ''), [key, setKey] = useState(''), [ver, setVer] = useState<VerifyOut | null>(null), { busy, run } = useAction(), toast = useToast(), p = list.find((x) => x.id === id)!, saved = now.has_key && now.provider === id;
  const verify = () => run('v', async () => {
    const res = await post<VerifyOut>('/v1/settings/llm/verify', {
      provider: id,
      ...(model ? { model } : {}),
      ...(p.needsUrl && url ? { base_url: url } : {}),
      ...(key ? { api_key: key } : {}),
    });
    setVer(res);
  });
  return <Panel title="Draft writer"><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run('s', async () => { await put('/v1/settings/llm', { provider: id, model, ...(p.needsUrl ? { base_url: url } : {}), ...(key ? { api_key: key } : {}) }); setKey(''); setVer(null); toast('Draft writer saved.', 'go'); await reload(); }); }}><p className="text-sm text-soft">Use your own account with a model provider. Its data retention follows your contract with them. Whatever it writes goes through the same brand rules as a person’s edits.</p><div className="grid gap-4 sm:grid-cols-2"><Select label="Provider" value={id} onChange={(v) => { setId(v); setModel(list.find((x) => x.id === v)!.defaultModel); setVer(null); }} options={list.map((x) => ({ value: x.id, label: x.label }))} />{id !== 'mock' && <Text label="Model" value={model} onChange={(e) => { setModel(e.target.value); setVer(null); }} required className="font-mono" />}{p.needsUrl && <Text label="Endpoint address" type="url" value={url} onChange={(e) => { setUrl(e.target.value); setVer(null); }} required />}{id !== 'mock' && <Text label={p.needsKey ? 'API key' : 'API key (if needed)'} type="password" autoComplete="off" value={key} onChange={(e) => { setKey(e.target.value); setVer(null); }} hint={saved ? 'A key is saved. Leave empty to keep it.' : 'Stored encrypted and never shown again.'} required={p.needsKey && !saved} />}</div>{id === 'mock' && <Note>A stand-in that needs no account. It fills in copy from your brief by rule, so use it to try the workflow, not for real copy.</Note>}<div className="flex flex-wrap gap-2"><Button type="submit" busy={busy === 's'}>Save</Button>{id !== 'mock' && <Button busy={busy === 'v'} onClick={() => void verify()}>Verify</Button>}<Button busy={busy === 't'} onClick={() => void run('t', async () => { const r = await post<{ ok: boolean; message: string }>('/v1/settings/llm/test'); toast(r.message, r.ok ? 'go' : 'stop'); })}>Test saved writer</Button></div>{ver && <Checked r={ver} ok="Provider verified" />}</form></Panel>;
}
function NewConnection({ list, libs, onDone }: { list: Provider[]; libs: LibraryBrief[]; onDone: () => Promise<void> }) {
  const [id, setId] = useState(list[0]!.id), p = list.find((x) => x.id === id)!, [v, setV] = useState<Record<string, string>>({}), [ids, setIds] = useState<string[]>([]), { busy, run } = useAction(), on = (k: string) => ({ value: v[k] ?? '', onChange: (e: { target: { value: string } }) => setV((x) => ({ ...x, [k]: e.target.value })) }), take = (fs: F[], pre: string) => Object.fromEntries(fs.flatMap((f) => (v[pre + f.name] ? [[f.name, f.toggle ? true : v[pre + f.name]!]] : []))), whole = p.kind === 'people' || p.kind === 'mailbox' || p.kind === 'chat';
  const guide = PROVIDER_GUIDE[id];
  const input = (f: F, pre: string) => { const k = pre + f.name, label = pre === 's.' && !f.required ? `${f.label} (optional)` : f.label, placeholder = guide?.placeholders?.[f.name]; return f.options ? <Select key={f.name} label={label} hint={f.hint} value={v[k] ?? f.options[0]!.value} onChange={(x) => setV((o) => ({ ...o, [k]: x }))} options={f.options} /> : f.toggle ? <div key={f.name} className="space-y-1"><Check label={f.label} checked={!!v[k]} onChange={(x) => setV((o) => ({ ...o, [k]: x ? '1' : '' }))} />{f.hint && <p className="pl-6 text-xs text-soft">{f.hint}</p>}</div> : f.long ? <Field key={f.name} label={label} hint={f.hint ?? 'Paste the whole file. It is stored encrypted and never shown again.'}>{(a) => <textarea {...a} rows={5} className="field font-mono text-xs" autoComplete="off" spellCheck={false} required={f.required} placeholder={placeholder} {...on(k)} />}</Field> : <Text key={f.name} label={label} hint={f.hint} placeholder={placeholder} type={f.secret ? 'password' : 'text'} autoComplete="off" required={f.required} {...on(k)} />; };
  const baseLabel = p.kind === 'cms' ? 'Site address' : p.kind === 'chat' ? 'Webhook or API address' : p.kind === 'test_send' ? 'Relay API address' : 'API address';
  const baseHint = guide?.baseHint ?? (p.kind === 'cms' ? 'The address of its front page' : p.id === 'slack' ? 'Use https://slack.com with a bot token, or paste a webhook address. Anyone who has a webhook address can post with it, so it is stored encrypted and never shown again.' : p.id === 'teams' ? 'Paste the webhook address Teams gave you. Anyone who has it can post with it, so it is stored encrypted and never shown again.' : undefined);
  return <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run('c', async () => { await post('/v1/connections', { provider: id, name: v.name, base_url: v.base ?? p.addresses?.[0]?.value, ...(p.needsAuthUrl ? { auth_url: v.auth } : {}), credentials: take(p.credentials, 'c.'), settings: take(p.settings, 's.'), library_ids: ids }); await onDone(); }); }}><Select label="Platform" value={id} onChange={(x) => { setId(x); setV({ ...START[x] }); }} options={list.map((x) => ({ value: x.id, label: `${x.label} (${categoryOf(x.id, x.kind)})` }))} />{guide && <Note><div className="space-y-1"><div className="flex flex-wrap items-center gap-2"><strong className="font-semibold text-ink">{p.label}</strong><Tag>{guide.category}</Tag></div><p className="text-xs text-ink-2">{guide.description}</p></div></Note>}<Text label="Name" hint="What marketers will see" placeholder={guide?.namePlaceholder} required {...on('name')} />{p.addresses ? <Select label="Region" value={v.base ?? p.addresses[0]!.value} onChange={(x) => setV({ ...v, base: x })} options={p.addresses} hint={v.base ?? p.addresses[0]!.value} /> : <Text label={baseLabel} hint={baseHint} placeholder={guide?.basePlaceholder} type="url" required {...on('base')} />}{p.needsAuthUrl && <Text label="Sign-in address" type="url" required {...on('auth')} />}{p.credentials.map((f) => input(f, 'c.'))}{p.settings.map((f) => input(f, 's.'))}{whole ? <p className="text-sm text-soft">{p.kind === 'chat' ? 'Used for workspace notifications across all libraries.' : 'Used for employee signatures across the whole company.'}</p> : <LibraryChecks libs={libs} value={ids} onChange={setIds} />}<Button type="submit" look="main" busy={!!busy}>Connect</Button></form>;
}
