'use client';
import { useEffect, useState } from 'react';
import type { EventBadge, ModuleInstance, Run } from '@galley/ast';
import { isBannerPart, isLegalPart } from '@galley/ast/person';
import { useData } from '@/lib/api';
import type { Flip, SignaturePreviewMode } from '@/lib/signers';
import { Button, Check, Note, Select, Tag, Text, useToast } from '../kit';
import { useSpace, type EditOp } from '../workspace';
import type { Banner } from './banners';

type Meta = Omit<Extract<EditOp, { op: 'set_signature_meta' }>, 'op'>;
const DOMAIN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

interface Short { credentials: boolean; phone: boolean; booking: boolean }
const line = (...runs: Run[]) => [{ type: 'paragraph' as const, runs }];
/** Name and job title, then how to reach them. Details someone does not have leave no gap. */
const shortReply = (ink: string, x: Short): ModuleInstance => ({
  id: 1, key: 'sig_reply', version: 1, name: 'Short reply', role: 'content', style: {},
  rows: [{ columns: [{ width: 100, elements: [
    { id: 1, type: 'text', name: 'Who', visible: true, guardrails: {}, style: { color: ink, fontSize: 13, lineHeight: 1.4 }, content: line({ text: '{{person.name}}', bold: true }, ...(x.credentials ? [{ text: ', {{person.credentials}}' }] : []), { text: '  |  {{person.title}}' }) },
    { id: 2, type: 'text', name: 'Contact', visible: true, guardrails: {}, style: { color: ink, fontSize: 12, lineHeight: 1.4 }, content: line(...(x.phone ? [{ text: '{{person.phone}}', link: { url: 'tel:{{person.phone}}' } }, { text: '  |  ' }] : []), { text: '{{person.email}}', link: { url: 'mailto:{{person.email}}' } }, ...(x.booking ? [{ text: '  |  ' }, { text: 'Book a time', link: { url: '{{person.booking}}' } }] : [])) },
  ] }] }],
});
/** What a layout says, to tell whether these switches made it or someone designed it. */
const words = (list: ModuleInstance[]) => list.flatMap((m) => m.rows.flatMap((r) => r.columns.flatMap((c) => c.elements.map((e) => (e.type === 'text' ? e.content.map((b) => (b.type === 'list' ? '' : b.runs.map((x) => x.text).join(''))).join('/') : e.type))))).join('/');

/** How this signature differs in replies, to colleagues and while a banner runs. Every choice is saved as it is made, and approvers see each version. */
export function Versions({ flip }: { flip: Flip }) {
  const { doc, lib, write, canEdit } = useSpace(), meta = doc.signatureMeta, set = (x: Meta) => write([{ op: 'set_signature_meta', ...x }]), ink = lib.brand.palette[0]!.hex;
  const short = meta?.compactModules?.length ? meta.compactModules : null, said = short ? words(short) : '', has: Short = { credentials: said.includes('person.credentials'), phone: said.includes('person.phone'), booking: said.includes('Book a time') }, own = !!short && said !== words([shortReply(ink, has)]);
  const legal = doc.modules.filter(isLegalPart), any = !!short || !!meta?.internalRules || !!meta?.bannerCampaignKey || !!meta?.eventBadges?.length;
  const See = ({ mode, children }: { mode: SignaturePreviewMode; children: string }) => <Button small look="quiet" aria-pressed={flip.mode === mode} onClick={() => flip.setMode(flip.mode === mode ? 'full' : mode)}>{flip.mode === mode ? 'Back to the full one' : children}</Button>;
  return <details className="group/meta border-t border-line pt-3"><summary className="-mx-2 flex min-h-9 list-none items-center justify-between gap-2 rounded-lg px-2 text-sm font-semibold hover:bg-well [&::-webkit-details-marker]:hidden"><span>Replies, colleagues and banners</span>{any && <Tag tone="go">In use</Tag>}</summary>
    <div className="space-y-5 pt-3">
      <p className="text-xs text-soft">Replies and mail to colleagues can differ in Outlook. Gmail adds the full signature to new messages only.</p>
      <section className="space-y-2.5"><Select label="Replies and forwards" value={short ? 'short' : 'whole'} disabled={!canEdit} onChange={(v) => void set(v === 'short' ? { compactModules: [shortReply(ink, { credentials: false, phone: true, booking: false })], replyLegal: legal.length > 0 } : { compactModules: null, replyLegal: null })} options={[{ value: 'whole', label: 'The whole signature' }, { value: 'short', label: 'A short one' }]} />
        {short && <>
          {own ? <Note>This reply has a layout of its own. {canEdit && <button type="button" className="font-semibold underline" onClick={() => void set({ compactModules: [shortReply(ink, has)] })}>Use the simple one instead</button>}</Note> : ([['credentials', 'Credentials'], ['phone', 'Phone number'], ['booking', 'Booking link']] as const).map(([k, label]) => <Check key={k} label={label} checked={has[k]} disabled={!canEdit} onChange={(on) => void set({ compactModules: [shortReply(ink, { ...has, [k]: on })] })} />)}
          {legal.length > 0 && <Check label="Legal text" checked={!!meta?.replyLegal} disabled={!canEdit} onChange={(on) => void set({ replyLegal: on })} />}
          {legal.length > 0 && !meta?.replyLegal && !short.some(isLegalPart) && <Note tone="wait">Replies will not carry your legal text. Whoever approves this is told.</Note>}
          <See mode="reply">See a reply</See></>}</section>
      <Inside key={(meta?.internalRules?.internalDomains ?? []).join()} set={set} see={<See mode="inside">See it</See>} />
      <BannerChoice set={set} />
      <Badges key={JSON.stringify(meta?.eventBadges ?? [])} saved={meta?.eventBadges ?? []} set={set} />
    </div></details>;
}

/** Leaving something out for colleagues needs to know who they are, so the domains come first. */
function Inside({ set, see }: { set: (x: Meta) => Promise<boolean>; see: React.ReactNode }) {
  const { doc, canEdit } = useSpace(), rules = doc.signatureMeta?.internalRules, saved = rules?.internalDomains ?? [], [typed, type] = useState(saved.join(', ')), names = [...new Set(typed.split(/[\s,;]+/).map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean))], wrong = names.find((d) => !DOMAIN.test(d));
  const keep = () => { if (wrong || names.join() === saved.join()) return; void set({ internalRules: names.length ? { ...rules, internalDomains: names } : null }); };
  const leave = (k: 'hideBanners' | 'hideDisclaimers', on: boolean) => void set({ internalRules: { ...rules, internalDomains: saved, [k]: on } });
  return <section className="space-y-2.5 border-t border-line pt-4"><h3 className="text-sm font-semibold">Mail to colleagues only</h3>
    <Text label="Your company’s domains" placeholder="acme.example" value={typed} disabled={!canEdit} error={wrong ? `“${wrong}” is not a domain.` : undefined} hint={saved.length ? 'Counts only when every recipient has an address at one of these.' : 'Name them to leave something out for colleagues.'} onChange={(e) => type(e.target.value)} onBlur={keep} onKeyDown={(e) => { if (e.key === 'Enter') keep(); }} />
    {saved.length > 0 && <><Check label="Leave out banners" checked={!!rules?.hideBanners} disabled={!canEdit} onChange={(on) => leave('hideBanners', on)} /><Check label="Leave out legal text" checked={!!rules?.hideDisclaimers} disabled={!canEdit} onChange={(on) => leave('hideDisclaimers', on)} />{(rules?.hideBanners || rules?.hideDisclaimers) && see}</>}</section>;
}

/** Whether approved banners may appear in this design, and where. */
function BannerChoice({ set }: { set: (x: Meta) => Promise<boolean> }) {
  const { doc, lib, canEdit } = useSpace(), at = doc.signatureMeta?.bannerCampaignKey ?? '', all = useData<Banner[]>('/v1/signatures/banners').data, mine = (all ?? []).filter((b) => b.library?.id === lib.id && b.status !== 'archived'), parts = [...new Map(doc.modules.filter((m) => isBannerPart(m, { signatureMeta: undefined })).map((m) => [m.key, m.name]))];
  const options = [{ value: '', label: 'Never' }, { value: 'any', label: 'Above the legal text' }, ...parts.map(([key, name]) => ({ value: key, label: `In place of “${name}”` })), ...mine.map((b) => ({ value: b.id, label: `Only “${b.name}”` }))];
  if (all && !options.some((o) => o.value === at)) options.push({ value: at, label: doc.modules.some((m) => m.key === at) ? `In place of “${doc.modules.find((m) => m.key === at)!.name}”` : 'Only a banner that is gone' });
  return <section className="space-y-2 border-t border-line pt-4"><Select label="Show running banners" value={at} disabled={!canEdit || !all} onChange={(v) => void set({ bannerCampaignKey: v || null })} options={options} hint="Outlook only. Each banner is approved on its own, under Banners." /></section>;
}

interface Row extends EventBadge { id: string }
/** Short lines people can switch on for themselves, such as a conference they will be at. */
function Badges({ saved, set }: { saved: EventBadge[]; set: (x: Meta) => Promise<boolean> }) {
  const { canEdit, saving } = useSpace(), toast = useToast(), [rows, setRows] = useState<Row[]>(() => saved.map((b) => ({ ...b, id: b.key }))), [tried, setTried] = useState(false), change = (id: string, x: Partial<Row>) => setRows((all) => all.map((r) => (r.id === id ? { ...r, ...x } : r)));
  useEffect(() => { if (!rows.length) setTried(false); }, [rows.length]);
  const wrong = (r: Row) => ({ label: tried && !r.label.trim() ? 'Give it a name.' : undefined, text: tried && !r.text.trim() ? 'Say what it should read.' : undefined, url: r.url && !/^https:\/\/[^\s/]+\.[^\s/]+/.test(r.url) ? 'Use a full https:// address.' : undefined, to: r.from && r.to && r.to < r.from ? 'This is before the first day.' : undefined });
  // People choose a badge by its key, so a saved one keeps its key and a new one gets a key nothing else has.
  const keyed = (): EventBadge[] => { const used = new Set(rows.filter((r) => r.key).map((r) => r.key)); return rows.map(({ id: _id, key, label, text, url, from, to }) => { let k = key; if (!k) { const base = label.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 34) || 'badge'; k = base.length < 2 ? `${base}-1` : base; for (let n = 2; used.has(k); n++) k = `${base}-${n}`; used.add(k); } return { key: k, label: label.trim(), text: text.trim(), ...(url?.trim() ? { url: url.trim() } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}) }; }); };
  const dirty = JSON.stringify(rows.map(({ id: _id, ...b }) => b)) !== JSON.stringify(saved), save = async () => { setTried(true); if (rows.some((r) => !r.label.trim() || !r.text.trim() || Object.values(wrong(r)).some(Boolean))) return; if (await set({ eventBadges: rows.length ? keyed() : null })) toast('Badges saved.', 'go'); };
  return <section className="space-y-3 border-t border-line pt-4"><div><h3 className="text-sm font-semibold">Badges people can add</h3><p className="mt-0.5 text-xs text-soft">Short lines they switch on themselves, such as a conference they will be at.</p></div>
    {rows.map((r, i) => { const w = wrong(r), name = r.label.trim() || `Badge ${i + 1}`; return <fieldset key={r.id} className="space-y-2.5 rounded-xl bg-well p-3"><legend className="sr-only">{name}</legend>
      <Text label="Name" value={r.label} maxLength={80} disabled={!canEdit} error={w.label} hint="Only people here see this." onChange={(e) => change(r.id, { label: e.target.value })} /><Text label="Text" placeholder="Meet me at the Spring Forum in Boston" value={r.text} maxLength={180} disabled={!canEdit} error={w.text} onChange={(e) => change(r.id, { text: e.target.value })} /><Text label="Link, if any" type="url" placeholder="https://" value={r.url ?? ''} maxLength={500} disabled={!canEdit} error={w.url} onChange={(e) => change(r.id, { url: e.target.value })} />
      <Text label="First day, if any" type="date" value={r.from ?? ''} disabled={!canEdit} onChange={(e) => change(r.id, { from: e.target.value })} /><Text label="Last day, if any" type="date" value={r.to ?? ''} min={r.from} disabled={!canEdit} error={w.to} onChange={(e) => change(r.id, { to: e.target.value })} />
      {canEdit && <Button small look="quiet" aria-label={`Remove ${name}`} onClick={() => setRows(rows.filter((x) => x.id !== r.id))}>Remove</Button>}</fieldset>; })}
    {canEdit && <div className="flex flex-wrap gap-2"><Button small icon="plus" disabled={rows.length >= 20} onClick={() => { setTried(false); setRows([...rows, { id: `new-${Date.now()}`, key: '', label: '', text: '' }]); }}>Add a badge</Button>{dirty && <Button small busy={saving} onClick={() => void save()}>Save badges</Button>}</div>}</section>;
}
