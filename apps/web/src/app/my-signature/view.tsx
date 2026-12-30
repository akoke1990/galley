'use client';
import { useEffect, useState } from 'react'; import { PERSON_FIELDS, type PersonField } from '@galley/ast/person';
import { api, patch, post } from '@/lib/api'; import { labels } from '@/lib/signers'; import { Button, FilePick, Loading, Note, Segmented, Tag, ToastHost, useAction, useToast } from '@/ui/kit'; import { Drawn, page } from '@/ui/signatures/drawn'; import { copySignature, downloadSignature } from '@/ui/signatures/copy'; import { PhotoCropModal } from '@/ui/signatures/photo-crop';
interface AvailableBadge { key: string; label: string; text: string; url?: string; from?: string; to?: string }
interface Mine { company: string; name: string; email: string; facts: Partial<Record<PersonField, string>>; may_edit: PersonField[]; corrected: string[]; photo_url: string | null; expires_at: string | null; event_badge: string | null; available_badges?: AvailableBadge[]; signature: { html: string; text: string; missing: PersonField[] } | null }
const HINT: Partial<Record<PersonField, string>> = {
  pronouns: 'Only you can add these. Leave it empty to leave them out.',
  booking: 'A full address, starting with https://',
  linkedin: 'A full address, starting with https://',
  website: 'A full address, starting with https://',
  twitter: 'Your X / Twitter profile address, starting with https://',
  github: 'Your GitHub profile address, starting with https://',
  credentials: 'Designations shown after your name, e.g. CFA, CFP',
  license: 'Registration or license number, e.g. NMLS #1842901',
  calendarLabel: 'Text shown on your booking link or button, e.g. Schedule a call',
};
const URL_FIELDS = new Set<PersonField>(['booking', 'linkedin', 'website', 'twitter', 'github']);
const TEL_FIELDS = new Set<PersonField>(['phone', 'mobile']);
const badgeWindow = (b: AvailableBadge) => (b.from && b.to ? `${b.from} to ${b.to}` : b.from ? `From ${b.from}` : b.to ? `Until ${b.to}` : null);
const STEPS = {
  gmail: {
    heading: 'Gmail',
    items: [
      'Open Gmail and choose the gear at the top right, then See all settings.',
      'Under Signature, choose Create new, or pick the one you use now.',
      'Click in the box, select what is there and paste.',
      'Choose it under Signature defaults, then Save changes at the bottom.',
    ],
  },
  outlook: {
    heading: 'Outlook',
    items: [
      'Open Outlook settings, then Account, then Signatures.',
      'Choose Add signature, or pick the one you use now.',
      'Click in the box and paste. If asked, keep the source formatting.',
      'Choose it for new messages and replies, then Save.',
    ],
  },
  apple_mail: {
    heading: 'Apple Mail (Mac)',
    items: [
      'Open Mail, then choose Mail > Settings (or Preferences) > Signatures.',
      'Select your work email account on the left and click + to create a signature.',
      'Uncheck “Always match my default message font” so colors and type sizes stay intact.',
      'Click inside the preview box, paste your copied signature, and close Settings to save.',
    ],
  },
  ios_mail: {
    heading: 'iOS Mail (iPhone/iPad)',
    items: [
      'Tap Copy signature above on your iPhone or iPad.',
      'Open Settings > Apps > Mail > Signature, then select Per Account and choose your work account.',
      'Tap and hold inside the signature box, select all, and tap Paste.',
      'If iOS strips spacing, shake your device (or swipe left with three fingers) and tap Undo Change Attributes to restore the formatting.',
    ],
  },
} as const;
/** One person's own page. The key is after the # in the address, which browsers never send, so it is posted instead. */
export function Mine() { return <ToastHost><Body /></ToastHost>; }
function Body() {
  const [token, setToken] = useState<string>(), [me, setMe] = useState<Mine>(), [error, setError] = useState<string>(), [edits, setEdits] = useState<Partial<Record<PersonField, string>>>({}), [app, setApp] = useState<keyof typeof STEPS>('gmail'), [copied, setCopied] = useState(false), [qrUrl, setQrUrl] = useState<string | null>(null), [cropFile, setCropFile] = useState<File | null>(null), { busy, run } = useAction(), toast = useToast();
  useEffect(() => { const open = () => { const t = decodeURIComponent(location.hash.slice(1)); setMe(undefined); setError(undefined); setToken(t); setQrUrl(null); setCropFile(null); if (t.length < 20) { setError('This address is not complete. Open the link you were sent again.'); return; } void post<Mine>('/v1/my-signature', { token: t }).then(setMe, (e: Error) => setError(e.message)); }; open(); addEventListener('hashchange', open); return () => removeEventListener('hashchange', open); }, []);
  useEffect(() => () => { if (qrUrl) URL.revokeObjectURL(qrUrl); }, [qrUrl]);
  if (!me) return <main className="mx-auto max-w-2xl p-10 max-md:p-5">{error ? <div className="space-y-4 pt-10"><h1>This link does not open</h1><Note tone="stop" role="alert">{error}</Note></div> : <Loading what="Opening your signature" />}</main>;
  const fields = me.may_edit.filter((f) => f !== 'photo'), photo = me.may_edit.includes('photo'), badges = me.available_badges ?? [], dirty = Object.entries(edits).some(([k, v]) => v !== (me.facts[k as PersonField] ?? '')), took = (m: Mine) => { setMe(m); setEdits({}); setCopied(false); setQrUrl(null); };
  const save = () => run('save', async () => { took(await patch<Mine>('/v1/my-signature', { token, edits: Object.fromEntries(Object.entries(edits).filter(([k, v]) => v !== (me.facts[k as PersonField] ?? ''))) })); toast('Saved. Copy your signature again to use it.', 'go'); });
  const undo = (f: PersonField) => run('save', async () => { took(await patch<Mine>('/v1/my-signature', { token, edits: { [f]: null } })); });
  const pickBadge = (key: string | null) => run('badge', async () => { const updated = await patch<Mine>('/v1/my-signature', { token, event_badge: key }); setMe(updated); setCopied(false); toast(key ? 'Event badge updated. Copy your signature again to use it.' : 'Event badge turned off.', 'go'); });
  const uploadPhoto = (f: File) => run('photo', async () => { const b = new FormData(); b.append('token', token!); b.append('file', f); took(await api<Mine>('POST', '/v1/my-signature/photo', b)); toast('Photo updated.', 'go'); return true; });
  const downloadVcard = () => run('vcard', async () => {
    const r = await fetch('/api/v1/my-signature/vcard', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) });
    if (!r.ok) throw new Error('Could not build your vCard.');
    const blob = await r.blob(), a = document.createElement('a'), url = URL.createObjectURL(blob);
    const slug = (me.name || me.email).replace(/[^\w.-]+/g, '-').toLowerCase() || 'contact';
    a.href = url; a.download = `${slug}.vcf`; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  });
  const toggleQr = () => {
    if (qrUrl) { setQrUrl(null); return; }
    void run('qr', async () => {
      const r = await fetch('/api/v1/my-signature/qr', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, size: 180 }) });
      if (!r.ok) throw new Error('Could not create your contact QR code.');
      const svg = await r.text();
      setQrUrl(URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' })));
    });
  };
  return <main className="mx-auto max-w-3xl space-y-8 px-6 py-12 max-md:px-4 max-md:py-8"><header><p className="mb-1.5 text-soft">{me.company}</p><h1>{me.name ? `${me.name.split(' ')[0]}, here is your email signature` : 'Your email signature'}</h1></header>
    {me.signature ? <section aria-label="Your signature" className="sheet overflow-hidden"><Drawn html={page(me.signature.html)} title="Your signature" /><div className="flex flex-wrap items-center gap-2.5 border-t border-line bg-well px-6 py-4 max-sm:px-4"><Button look="main" icon={copied ? 'check' : 'copy'} disabled={dirty} onClick={() => void run('copy', async () => { await copySignature(me.signature!); setCopied(true); toast('Copied. Now paste it into your mail settings.', 'go'); })}>{copied ? 'Copied' : 'Copy signature'}</Button><Button onClick={() => downloadSignature(me.signature!, me.name)}>Download HTML</Button><Button look="quiet" icon="file" busy={busy === 'vcard'} onClick={() => void downloadVcard()}>Download vCard (.vcf)</Button><Button look="quiet" icon="qr" busy={busy === 'qr'} onClick={toggleQr}>{qrUrl ? 'Hide contact QR' : 'Show contact QR'}</Button>{dirty && <span className="text-sm text-wait">Save your changes first.</span>}</div>
      {qrUrl && <div className="flex flex-wrap items-center gap-4 border-t border-line bg-sheet px-6 py-4 max-sm:px-4"><img src={qrUrl} alt={`Contact QR code for ${me.name || me.email}`} width={144} height={144} className="rounded-xl border border-line bg-white p-2" /><div className="min-w-0 flex-1 space-y-1.5"><p className="font-semibold">Your contact QR code</p><p className="text-sm text-soft">Anyone can scan this with a phone camera to save your work details.</p><a href={qrUrl} download={`${(me.name || 'contact').replace(/[^\w.-]+/g, '-').toLowerCase()}-qr.svg`} className="inline-block text-sm font-semibold text-act underline underline-offset-4">Download QR (SVG)</a></div></div>}</section> : <Note tone="wait">Your company has not released a signature for you yet. Your details can already be checked below.</Note>}
    {me.signature && me.signature.missing.length > 0 && <Note>Left out because nobody has filled them in: {labels(me.signature.missing)}.</Note>}
    {badges.length > 0 && <section aria-labelledby="event-badge-heading" className="sheet space-y-4 p-6 max-sm:p-4"><div><h2 id="event-badge-heading" className="title text-xl">Optional event badge</h2><p className="mt-1 text-sm text-soft">Choose one approved temporary badge to include in your signature, or keep it off.</p></div>
      <fieldset disabled={busy === 'badge'} className="space-y-2.5"><legend className="sr-only">Optional event badge</legend>
        <label className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3.5 transition-colors has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-act ${!me.event_badge ? 'border-act bg-act-wash/70 shadow-[inset_0_0_0_1px_var(--color-act)]' : 'border-line bg-sheet hover:bg-well'}`}>
          <input type="radio" name="event-badge" value="" checked={!me.event_badge} onChange={() => void pickBadge(null)} className="mt-1 size-4 shrink-0 accent-act" />
          <span className="min-w-0 flex-1"><span className="block font-semibold text-ink">None</span><span className="block text-sm text-ink-2">Show only your standard company signature.</span></span>
        </label>
        {badges.map((b) => {
          const on = me.event_badge === b.key, range = badgeWindow(b);
          return <label key={b.key} className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3.5 transition-colors has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-act ${on ? 'border-act bg-act-wash/70 shadow-[inset_0_0_0_1px_var(--color-act)]' : 'border-line bg-sheet hover:bg-well'}`}>
            <input type="radio" name="event-badge" value={b.key} checked={on} onChange={() => void pickBadge(b.key)} className="mt-1 size-4 shrink-0 accent-act" />
            <span className="min-w-0 flex-1 space-y-1">
              <span className="flex flex-wrap items-center gap-2"><span className="font-semibold text-ink break-words">{b.label}</span>{range && <Tag tone="plain">{range}</Tag>}</span>
              <span className="block text-sm text-ink-2 break-words">{b.text}</span>
            </span>
          </label>;
        })}
      </fieldset></section>}
    {(fields.length > 0 || photo) && <form className="sheet space-y-5 p-6 max-sm:p-4" onSubmit={(e) => { e.preventDefault(); void save(); }}><div><h2 className="title text-xl">Is everything right?</h2><p className="mt-1 text-sm text-soft">You can change these yourself. For anything else, ask your HR team.</p></div>
      {photo && <div className="flex flex-wrap items-center gap-4">{me.photo_url ? <img src={me.photo_url} alt="You" className="size-20 rounded-full object-cover" /> : <span aria-hidden className="grid size-20 place-items-center rounded-full bg-desk text-xs text-soft">No photo</span>}<span className="flex flex-wrap gap-1"><FilePick label="Photo" text={me.photo_url ? 'Change photo' : 'Add a photo'} accept="image/png,image/jpeg,image/webp" busy={busy === 'photo'} onPick={(f) => { if (f) setCropFile(f); }} />{me.photo_url && <Button look="quiet" onClick={() => void run('photo', async () => took(await api<Mine>('DELETE', '/v1/my-signature/photo', { token })))}>Remove</Button>}</span></div>}
      <div className="grid gap-4 sm:grid-cols-2">{fields.map((f) => <div key={f} className="space-y-1.5"><div className="flex items-baseline justify-between gap-2"><label htmlFor={f} className="text-sm font-semibold">{PERSON_FIELDS[f]}</label>{me.corrected.includes(f) && <button type="button" className="-my-1 min-h-8 px-1 text-sm text-act underline" onClick={() => void undo(f)}>Undo my change</button>}</div><input id={f} className="field" type={URL_FIELDS.has(f) ? 'url' : TEL_FIELDS.has(f) ? 'tel' : f === 'email' ? 'email' : 'text'} value={edits[f] ?? me.facts[f] ?? ''} aria-describedby={HINT[f] ? `${f}-h` : undefined} onChange={(e) => setEdits({ ...edits, [f]: e.target.value })} />{HINT[f] && <p id={`${f}-h`} className="text-xs text-soft">{HINT[f]}</p>}</div>)}</div>{fields.length > 0 && <Button type="submit" look={dirty ? 'main' : 'plain'} disabled={!dirty} busy={busy === 'save'}>Save changes</Button>}</form>}
    {me.signature && <section className="space-y-4"><div className="flex flex-wrap items-center justify-between gap-3"><h2 className="title text-xl">Put it in your mail</h2><div className="max-w-full overflow-x-auto"><Segmented label="Mail program" value={app} onChange={setApp} options={[{ value: 'gmail', label: 'Gmail' }, { value: 'outlook', label: 'Outlook' }, { value: 'apple_mail', label: 'Apple Mail' }, { value: 'ios_mail', label: 'iOS Mail' }]} /></div></div><p className="text-sm font-semibold text-soft">{STEPS[app].heading}</p><ol className="space-y-3">{STEPS[app].items.map((s, i) => <li key={s} className="flex gap-3"><span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-full bg-act-wash text-sm font-bold text-act-dark">{i + 1}</span><span className="pt-0.5">{s}</span></li>)}</ol><p className="text-sm text-soft">Menu names can differ a little between versions. If your company sets signatures for you, you do not have to do this. <a href="/help/my-signature" target="_blank" rel="noopener" className="font-medium text-act-dark underline underline-offset-4">More help<span className="sr-only"> (opens in a new tab)</span></a></p></section>}
    <footer className="border-t border-line pt-5 text-sm text-soft">This page is only for {me.email}. Do not pass the link on.{me.expires_at && ` It works until ${new Intl.DateTimeFormat('en-US', { dateStyle: 'long' }).format(new Date(me.expires_at))}.`}</footer>
    <PhotoCropModal file={cropFile} busy={busy === 'photo'} onClose={() => setCropFile(null)} onConfirm={async (cropped) => { const ok = await uploadPhoto(cropped); if (ok) setCropFile(null); }} /></main>;
}
