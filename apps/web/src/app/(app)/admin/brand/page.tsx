'use client';
import { useState } from 'react'; import type { BrandBook, DarkModePalette } from '@galley/ast'; import { put, useData } from '@/lib/api'; import type { LibraryBrief } from '@/lib/types'; import { same, useLeaveWarning } from '@/lib/unsaved'; import { Button, Check, Field, Loading, Note, Panel, SaveDock, Select, Text, useAction, useToast } from '@/ui/kit'; import { Cell, Rows, csv } from '@/ui/lists'; import { Page } from '@/ui/shell'; import { ImagePicker } from '@/ui/builder/images'; import { Guidelines, applyItems } from './guidelines'; import { BootstrapModal } from './bootstrap';
interface Book { id: string; name: string; version: number; data: BrandBook }
const HEX_RE = /^#[0-9A-Fa-f]{6}$/;
const DARK_FIELDS: [keyof DarkModePalette, string, string][] = [
  ['pageBackground', 'Page background', '#0F172A'],
  ['surface', 'Content surface', '#1E293B'],
  ['text', 'Primary text', '#F8FAFC'],
  ['mutedText', 'Muted text', '#CBD5E1'],
  ['accent', 'Accent / button', '#38BDF8'],
  ['accentText', 'Button text', '#0F172A'],
];
export default function Brand() {
  const { data, error, reload } = useData<Book[]>('/v1/brand-books'), libs = useData<LibraryBrief[]>('/v1/libraries').data, [id, setId] = useState(''), book = data?.find((b) => b.id === id) ?? data?.[0];
  if (!book) return <Page title="Brand Books"><Loading error={error} /></Page>;
  return <div className="touch contents"><Page title="Brand Books" lead="Rules here apply to every edit, whoever or whatever makes it: people, the draft writer, connected assistants and Figma imports." action={data!.length > 1 && <div className="w-64"><Select label="Brand Book" value={book.id} onChange={setId} options={data!.map((b) => ({ value: b.id, label: b.name }))} /></div>}><Editor key={book.id} book={book} used={libs?.filter((l) => l.brand_book_id === book.id).map((l) => l.name) ?? []} onKeep={() => setId(book.id)} onSwitch={async (newId) => { await reload(); setId(newId); }} onSaved={reload} /></Page></div>;
}
function Editor({ book, used, onKeep, onSwitch, onSaved }: { book: Book; used: string[]; onKeep: () => void; onSwitch: (id: string) => Promise<void>; onSaved: () => Promise<unknown> }) {
  const [b, setB] = useState(book.data), [domains, setDomains] = useState(book.data.allowedDomains.join(', ')), [scale, setScale] = useState(book.data.spacing.join(', ')), [widthText, setWidthText] = useState(book.data.emailWidth ? String(book.data.emailWidth) : ''), [darkDraft, setDarkDraft] = useState<Record<keyof DarkModePalette, string>>(() => ({
    pageBackground: book.data.darkMode?.pageBackground ?? '',
    surface: book.data.darkMode?.surface ?? '',
    text: book.data.darkMode?.text ?? '',
    mutedText: book.data.darkMode?.mutedText ?? '',
    accent: book.data.darkMode?.accent ?? '',
    accentText: book.data.darkMode?.accentText ?? '',
  })), [pick, setPick] = useState(false), [pickDarkIdx, setPickDarkIdx] = useState<number | null>(null), [read, setRead] = useState(false), [boot, setBoot] = useState(false), steps = [...new Set(csv(scale).map(Number))].sort((x, y) => x - y), badScale = steps.some((n) => !Number.isInteger(n) || n < 0 || n > 96), { busy, run } = useAction(), toast = useToast(), set = (p: Partial<BrandBook>) => setB((x) => ({ ...x, ...p }));
  const parsedWidth = widthText.trim() === '' ? undefined : Number(widthText.trim());
  const badWidth = parsedWidth !== undefined && (!Number.isInteger(parsedWidth) || parsedWidth < 480 || parsedWidth > 720);
  const darkEntries = Object.entries(darkDraft).filter(([, val]) => val.trim() !== '') as [keyof DarkModePalette, string][];
  const badDark = darkEntries.find(([, val]) => !HEX_RE.test(val.trim()));
  const nextDarkMode = darkEntries.length ? Object.fromEntries(darkEntries.map(([k, val]) => [k, val.trim()])) as DarkModePalette : undefined;
  const next: BrandBook = {
    ...b,
    allowedDomains: csv(domains),
    spacing: steps,
    ...(parsedWidth !== undefined ? { emailWidth: parsedWidth } : {}),
    ...(nextDarkMode ? { darkMode: nextDarkMode } : {}),
  };
  if (parsedWidth === undefined) delete next.emailWidth;
  if (!nextDarkMode) delete next.darkMode;
  const dirty = !same(next, book.data);
  useLeaveWarning(dirty);
  const v = b.voice, voice = (p: Partial<BrandBook['voice']>) => set({ voice: { ...v, ...p } });
  const discard = () => {
    setB(book.data);
    setDomains(book.data.allowedDomains.join(', '));
    setScale(book.data.spacing.join(', '));
    setWidthText(book.data.emailWidth ? String(book.data.emailWidth) : '');
    setDarkDraft({
      pageBackground: book.data.darkMode?.pageBackground ?? '',
      surface: book.data.darkMode?.surface ?? '',
      text: book.data.darkMode?.text ?? '',
      mutedText: book.data.darkMode?.mutedText ?? '',
      accent: book.data.darkMode?.accent ?? '',
      accentText: book.data.darkMode?.accentText ?? '',
    });
  };
  return <div className="space-y-5"><Note>Version {book.version}. Used by {used.join(', ') || 'no library'}. Approved campaigns are checked against the new rules again before they can be released.</Note>
    <section className="flex flex-wrap items-center justify-between gap-4 rounded-[18px] bg-deep px-7 py-6 text-white max-md:px-5"><div className="max-w-xl"><h2 className="title text-2xl">Start from your brand guidelines</h2><p className="mt-1 text-mint">Upload the document you have, or let Galley read your website and past emails. You check every rule before it is saved.</p></div><div className="flex flex-wrap items-center gap-2.5"><Button look="mint" icon="file" onClick={() => setRead(true)}>Read guidelines</Button><Button look="quiet" icon="spark" className="!border !border-mint/40 !text-white hover:!bg-white/10" onClick={() => setBoot(true)}>Use website or emails</Button></div></section>
    <Guidelines open={read} book={{ id: book.id, name: book.name }} dirty={dirty} onClose={() => setRead(false)} onKeep={(items) => { setB((x) => applyItems(x, items)); setRead(false); toast(`${items.length} ${items.length === 1 ? 'rule' : 'rules'} added below. Check them, then save.`, 'go'); }} />
    <BootstrapModal open={boot} onClose={() => setBoot(false)} onCreated={async (newId) => { setBoot(false); await onSwitch(newId); }} />
    <Panel title="Colors"><Rows label="Color" list={b.palette} min={1} blank={{ name: '', hex: '#000000' }} onChange={(palette) => set({ palette })}>{(c, on) => <><span className="size-8 rounded-full border border-edge" style={{ background: c.hex }} /><Cell label="Color name" value={c.name} onChange={(name) => on({ name })} /><Cell label="Hex" className="w-28 font-mono" value={c.hex} onChange={(hex) => on({ hex })} /></>}</Rows></Panel>
    <Panel title="Dark mode & layout"><div className="space-y-5">
      <div className="max-w-xs"><Text label="Email layout width (px)" type="number" min={480} max={720} step={10} placeholder="600" hint="Between 480 and 720 px. Leave empty for the 600 px default." value={widthText} error={badWidth ? 'Enter a whole number from 480 to 720.' : undefined} onChange={(e) => setWidthText(e.target.value)} /></div>
      <div className="space-y-3 border-t border-line pt-4">
        <div><h3 className="font-semibold">Dark-mode colors</h3><p className="text-sm text-soft">Email apps that support dark mode use these, and so do Galley’s dark previews.</p></div>
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_16rem]">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{DARK_FIELDS.map(([k, label, ph]) => {
            const val = darkDraft[k], valid = HEX_RE.test(val.trim());
            return <div key={k} className="space-y-1">
              <label htmlFor={`dm-${k}`} className="text-sm font-semibold">{label}</label>
              <div className="flex items-center gap-2">
                <input type="color" aria-label={`${label} color picker`} value={valid ? val.trim() : ph} onChange={(e) => setDarkDraft((d) => ({ ...d, [k]: e.target.value.toUpperCase() }))} className="size-9 shrink-0 cursor-pointer rounded-ctl border border-edge bg-sheet p-0.5" />
                <input id={`dm-${k}`} value={val} placeholder={ph} aria-invalid={val.trim() !== '' && !valid ? true : undefined} onChange={(e) => setDarkDraft((d) => ({ ...d, [k]: e.target.value }))} className="field font-mono text-sm" />
              </div>
            </div>;
          })}</div>
          <div className="rounded-xl p-4" style={{ background: HEX_RE.test(darkDraft.pageBackground) ? darkDraft.pageBackground : '#0F172A' }}>
            <div className="space-y-2 rounded-lg p-3.5" style={{ background: HEX_RE.test(darkDraft.surface) ? darkDraft.surface : '#1E293B', color: HEX_RE.test(darkDraft.text) ? darkDraft.text : '#F8FAFC' }}>
              <p className="text-xs font-semibold opacity-75">Dark-mode preview</p>
              <p className="font-semibold">{b.name}</p>
              <p className="text-xs" style={{ color: HEX_RE.test(darkDraft.mutedText) ? darkDraft.mutedText : '#CBD5E1' }}>Body copy on a dark background.</p>
              <span className="inline-block rounded px-3 py-1 text-xs font-semibold" style={{ background: HEX_RE.test(darkDraft.accent) ? darkDraft.accent : '#38BDF8', color: HEX_RE.test(darkDraft.accentText) ? darkDraft.accentText : '#0F172A' }}>Call to action</span>
            </div>
          </div>
        </div>
        {badDark && <Note tone="stop" role="alert">Enter a 6-digit hex color (such as #0F172A) or leave a dark-mode color empty.</Note>}
      </div>
    </div></Panel>
    <Panel title="Type and links"><div className="grid gap-4 sm:grid-cols-2"><Text label="Heading fonts" value={b.fonts.heading} onChange={(e) => set({ fonts: { ...b.fonts, heading: e.target.value } })} /><Text label="Body fonts" value={b.fonts.body} onChange={(e) => set({ fonts: { ...b.fonts, body: e.target.value } })} /><div className="sm:col-span-2"><Text label="Domains links may point to" hint="Separate with commas" value={domains} onChange={(e) => setDomains(e.target.value)} /></div></div></Panel>
    <Panel title="Logos and spacing"><div className="space-y-4"><div><h3 className="mb-1 font-semibold">Approved logos</h3><p className="mb-3 text-sm text-soft">Header modules can use only these pictures. Optionally pair each logo with a dark-mode version.</p><div className="space-y-3">{b.logos.map((l, i) => <div key={`${l.src}${i}`} role="group" aria-label={`Logo ${i + 1}`} className="flex flex-wrap items-center gap-3 rounded-xl border border-line p-3"><span className="grid h-14 w-40 place-items-center rounded-ctl bg-desk p-2"><img src={l.src.startsWith('asset:') ? `/api/a/${l.src.slice(6)}` : l.src} alt="" className="max-h-10 max-w-full object-contain" /></span><Cell label="Logo name" value={l.name} onChange={(name) => set({ logos: b.logos.map((x, n) => (n === i ? { ...x, name } : x)) })} /><span className="text-sm text-soft">{l.width} × {l.height}</span><div className="flex flex-wrap items-center gap-2">{l.darkSrc && <span className="grid h-10 w-24 place-items-center rounded-ctl bg-ink p-1.5" title="Dark-mode logo"><img src={l.darkSrc.startsWith('asset:') ? `/api/a/${l.darkSrc.slice(6)}` : l.darkSrc} alt="" className="max-h-7 max-w-full object-contain" /></span>}<Button small look="quiet" icon="moon" onClick={() => setPickDarkIdx(i)}>{l.darkSrc ? 'Change dark logo' : 'Set dark logo'}</Button>{l.darkSrc && <Button small look="quiet" aria-label={`Clear dark logo ${i + 1}`} onClick={() => set({ logos: b.logos.map((x, n) => { if (n !== i) return x; const { darkSrc: _d, ...rest } = x; return rest; }) })}>Clear dark</Button>}</div><Button small look="quiet" aria-label={`Remove logo ${i + 1}`} className="ml-auto" onClick={() => set({ logos: b.logos.filter((_, n) => n !== i) })}>Remove</Button></div>)}</div><div className="mt-2"><Button small onClick={() => setPick(true)}>Add logo</Button></div><ImagePicker open={pick} onClose={() => setPick(false)} onPick={(i) => { set({ logos: [...b.logos, { name: i.name, src: i.src, width: i.width, height: i.height }] }); setPick(false); }} /><ImagePicker open={pickDarkIdx !== null} onClose={() => setPickDarkIdx(null)} onPick={(i) => { if (pickDarkIdx !== null) set({ logos: b.logos.map((x, n) => (n === pickDarkIdx ? { ...x, darkSrc: i.src } : x)) }); setPickDarkIdx(null); }} /></div><Text label="Spacing scale, in pixels" hint="Separate with commas. Modules can use only these amounts of space" value={scale} onChange={(e) => setScale(e.target.value)} aria-invalid={badScale} />{badScale && <Note tone="stop" role="alert">Use whole numbers from 0 to 96.</Note>}</div></Panel>
    <Panel title="Words you never use"><Rows label="Term" list={b.prohibited} blank={{ term: '', reason: '' }} onChange={(prohibited) => set({ prohibited })}>{(p, on) => <><Cell label="Term" value={p.term} onChange={(term) => on({ term })} className="w-40" /><Cell label="Reason" value={p.reason} onChange={(reason) => on({ reason })} className="w-72" /><Cell label="Say instead" value={p.suggestion ?? ''} onChange={(suggestion) => on({ suggestion })} className="w-48" /></>}</Rows></Panel>
    <Panel title="Voice"><div className="space-y-4"><Field label="How the brand sounds" hint="The draft writer follows this">{(a) => <textarea {...a} rows={3} className="field" value={v.description} onChange={(e) => voice({ description: e.target.value })} />}</Field><div className="grid gap-4 sm:grid-cols-2"><Text label="Most exclamation marks per campaign" type="number" min={0} value={v.maxExclamations} onChange={(e) => voice({ maxExclamations: Number(e.target.value) })} /><Text label="Longest sentence, in words" type="number" min={5} value={v.maxSentenceWords} onChange={(e) => voice({ maxSentenceWords: Number(e.target.value) })} /></div><Check label="Flag words in all capitals" checked={v.avoidAllCaps} onChange={(avoidAllCaps) => voice({ avoidAllCaps })} /><h3 className="font-semibold">Preferred wording</h3><Rows label="Preference" list={v.preferred} blank={{ avoid: '', use: '' }} onChange={(preferred) => voice({ preferred })}>{(p, on) => <><Cell label="Avoid" value={p.avoid} onChange={(avoid) => on({ avoid })} /><Cell label="Use" value={p.use} onChange={(use) => on({ use })} /></>}</Rows></div></Panel>
    <Panel title="Disclaimers"><Rows label="Disclaimer" list={b.disclaimers} blank={{ key: '', text: '', required: true }} onChange={(disclaimers) => set({ disclaimers })}>{(d, on) => <><Cell label="Key" value={d.key} onChange={(key) => on({ key })} className="w-32 font-mono" /><textarea aria-label="Disclaimer text" className="field min-w-72 flex-1" rows={3} value={d.text} onChange={(e) => on({ text: e.target.value })} /><Check label="Required" checked={d.required} onChange={(required) => on({ required })} /></>}</Rows></Panel>
    <Panel title="Styles"><p className="mb-3 text-sm text-soft">Color sets a marketer can apply to a section or a whole campaign.</p><Rows label="Style" list={b.variations} blank={{ key: '', name: '', background: '#FFFFFF', text: '#000000', accent: '#000000', accentText: '#FFFFFF' }} onChange={(variations) => set({ variations })}>{(x, on) => <><Cell label="Key" className="w-28 font-mono" value={x.key} onChange={(key) => on({ key })} /><Cell label="Style name" className="w-36" value={x.name} onChange={(name) => on({ name })} />{(['background', 'text', 'accent', 'accentText'] as const).map((k) => <Cell key={k} label={{ background: 'Background', text: 'Text', accent: 'Button', accentText: 'Button text' }[k]} className="w-24 font-mono text-sm" value={x[k]} onChange={(h) => on({ [k]: h })} />)}</>}</Rows></Panel>
    <SaveDock dirty={dirty}><Button disabled={!dirty} onClick={discard}>Discard</Button><Button look="main" disabled={!dirty || badScale || badWidth || !!badDark} busy={!!busy} onClick={() => void run('s', async () => { onKeep(); await put(`/v1/brand-books/${book.id}`, { version: book.version, data: next }); toast('Brand Book saved. The new rules apply now.', 'go'); await onSaved(); })}>Save Brand Book</Button></SaveDock></div>;
}
