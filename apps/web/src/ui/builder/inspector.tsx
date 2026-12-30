'use client';
import { useEffect, useRef, useState, Fragment, type ReactNode } from 'react';
import type { Element, ElementPatch, ModuleInstance, RichBlock, SocialLink, SocialNetwork } from '@galley/ast';
import { conditionText, forAudience, summary } from '@/lib/doc';
import { Button, Check, Field, LinkButton, Note, Select, Tag, Tip, useConfirm } from '../kit';
import { Icon, type IconName } from '../icons';
import { useSpace } from '../workspace';
import { useWriter } from '../audience-writer';
import { keyOf, patchOps, valueAt, type Place } from './drafts';
import { Line, TableCell, Unsaved, UnsavedIn, useField, useTyped } from './field';
import { ImagePicker } from './images';
import { Here, homeOf } from './refused';
import { Details, LinkFrom, PhotoFrom, WhenPanel, whenText } from '../signatures/panels';
import { RichEditor } from './rich';
import { SectionUpdate } from '../email-v2/module-upgrade';

const has = (a: string[], c?: string) => a.some((x) => x.toLowerCase() === c?.toLowerCase());
const SOCIAL_NETWORKS: { value: SocialNetwork; label: string }[] = [
  { value: 'linkedin', label: 'LinkedIn' },
  { value: 'x', label: 'X / Twitter' },
  { value: 'github', label: 'GitHub' },
  { value: 'youtube', label: 'YouTube' },
  { value: 'instagram', label: 'Instagram' },
  { value: 'facebook', label: 'Facebook' },
  { value: 'website', label: 'Website' },
];
const RADIUS_CHOICES = [0, 4, 8, 12, 16, 24];
const ICON_SIZES = [16, 20, 24, 28, 32, 40];

function Colors({ label, value, allowed, onPick, disabled, refused, children }: { label: string; value?: string; allowed: string[]; onPick: (h: string) => void; disabled?: boolean; /** The last color tried was turned down. */ refused?: boolean; /** The reason, just above the colors that would do. */ children?: ReactNode }) {
  const { lib } = useSpace(), [hex, set] = useState(''), name = (h: string) => lib.brand.palette.find((p) => p.hex.toLowerCase() === h.toLowerCase())?.name ?? h; useEffect(() => set(''), [value]);
  const on = allowed.find((h) => has([h], value)), use = () => onPick(hex.trim());
  return <fieldset disabled={disabled} className="border-t border-line pt-3.5"><legend className="sr-only">{label}</legend><p aria-hidden className="flex items-baseline justify-between text-sm font-semibold">{label}{value && <span className="text-xs font-normal text-soft">{on ? name(on) : value}</span>}</p>{children && <div className="mt-2 empty:hidden">{children}</div>}<div className="mt-2 flex flex-wrap items-start gap-x-1.5 gap-y-2">{allowed.map((h) => { const dot = <button type="button" aria-label={`${label}: ${name(h)}`} aria-pressed={has([h], value)} onClick={() => { set(''); onPick(h); }} className={`size-8 rounded-full border transition-transform duration-150 hover:scale-110 disabled:opacity-50 ${has([h], value) ? 'border-white ring-2 ring-act' : 'border-edge'}`} style={{ background: h }} />; return refused ? <span key={h} className="grid min-w-11 justify-items-center gap-1 text-xs text-ink-2">{dot}<span aria-hidden>{name(h)}</span></span> : <Tip key={h} label={name(h)}>{dot}</Tip>; })}
    <span className={`ml-auto flex gap-1.5 ${refused ? 'basis-full' : ''}`}><input aria-label={`${label}: custom hex`} aria-invalid={refused || undefined} placeholder="#hex" value={hex} onChange={(e) => set(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); use(); } }} className={`field !py-0.5 font-mono text-sm ${refused ? 'min-w-0 flex-1' : '!w-24'}`} /><Button small onClick={use} disabled={!/^#[0-9a-f]{6}$/i.test(hex.trim())}>Use</Button></span></div></fieldset>;
}
function ScalePills({ label, value, scale, min, max, disabled, onSave }: { label: string; value: number; scale: number[]; min: number; max: number; disabled?: boolean; onSave: (n: number) => void }) {
  const [raw, setRaw] = useState(String(value)), typing = useRef(false);
  // A number being typed is not replaced by an older one, and closing the panel saves it.
  useEffect(() => { if (!typing.current) setRaw(String(value)); }, [value]);
  const commit = () => {
    if (!typing.current) return; typing.current = false;
    const n = Math.round(Number(raw));
    if (!raw.trim() || !Number.isFinite(n)) { setRaw(String(value)); return; }
    const clamped = Math.max(min, Math.min(max, n));
    setRaw(String(clamped));
    if (clamped !== value) onSave(clamped);
  };
  const last = useRef(commit); useEffect(() => { last.current = commit; }); useEffect(() => () => last.current(), []);
  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm font-semibold">{label}</span>
        <span className="font-mono text-xs text-soft">{value}px</span>
      </div>
      <div className="flex flex-wrap gap-1">
        {scale.map((n) => (
          <button
            key={n}
            type="button"
            disabled={disabled}
            aria-pressed={value === n}
            onClick={() => onSave(n)}
            className={`min-h-7 rounded-md px-2 font-mono text-xs transition-colors disabled:opacity-50 ${value === n ? 'bg-act-wash font-semibold text-act-dark shadow-[inset_0_0_0_1.5px_var(--color-act)]' : 'bg-well text-ink-2 hover:bg-desk'}`}
          >
            {n}px
          </button>
        ))}
      </div>
      <div className="flex items-center gap-2">
        <label className="flex items-center gap-2 text-xs text-soft">
          <span>Custom ({min}–{max}px)</span>
          <input
            type="number"
            aria-label={`${label}, custom pixels`}
            min={min}
            max={max}
            disabled={disabled}
            value={raw}
            onChange={(e) => { typing.current = true; setRaw(e.target.value); }}
            onBlur={commit}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } }}
            className="field !w-20 !py-1 font-mono text-sm"
          />
        </label>
      </div>
    </div>
  );
}
function rulesText(el: Element): string[] { const g = el.guardrails, counted = el.type === 'text' || el.type === 'button' || el.type === 'form'; return [/* A field with a counter already shows its limit. */ !counted && g.maxChars && `Up to ${g.maxChars} characters`, g.minChars && `At least ${g.minChars} characters`, g.fontSizes?.length && `Sizes ${g.fontSizes.join(', ')}px`, g.requireAlt && 'Alternative text required', g.allowedDomains?.length && `Links to ${g.allowedDomains.join(', ')}`, g.allowLinks === false && 'No links', g.requiredTracking?.length && `Tracking: ${g.requiredTracking.join(', ')}`].filter((x): x is string => !!x); }
export function ElementPanel({ m, base }: { m: ModuleInstance; base: Element }) {
  const { lib, write, drafts, canEdit, audience, email, declined } = useSpace(), at = { moduleId: m.id, elementId: base.id }, here = (k: string) => <Here at={k} sel={at} m={m} el={base} swatches={k.startsWith('style.') && k !== 'style.fontSize'} />, no = (k: string) => declined.some((d) => homeOf(d, at, m, base) === k), [picking, setPicking] = useState(false), v = forAudience(m, base, audience), el = v.el, g = base.guardrails, off = !canEdit || !!g.locked, palette = lib.brand.palette.map((p) => p.hex), segName = m.dynamic?.set.segments.find((s) => s.id === v.segmentId)?.name;
  const f = (...path: (string | number)[]): Place => ({ module: m.id, element: base.id, ...(v.segmentId ? { segment: v.segmentId } : {}), path });
  /** Sets whole values, picked rather than typed. Words still waiting in the same field give way to them. */
  const save = (patch: ElementPatch) => { drafts.drop(...Object.keys(patch).map((k) => keyOf(f(k)))); void write((d) => patchOps(d, f(), patch)); };
  /** Changes a list from what it is when the change is saved, so it never undoes an edit made just before. `gone` is the item it takes out. */
  const list = <T,>(k: 'links' | 'items' | 'rows', change: (now: T[]) => T[], gone?: number) => void write((d) => { const now = valueAt(d, f(k)); return now === undefined ? null : patchOps(d, f(), { [k]: change(now as T[]) }); }).then((ok) => { if (ok && gone !== undefined) drafts.removed(f(k), gone); });
  const style = (s: ElementPatch['style']) => save({ style: s }), rules = rulesText(base), sig = email.channel === 'signature', tracked = lib.config.tracking.enabled && !sig ? lib.config.tracking.params.filter((p) => p.level === 'link') : [];
  const spacingScale = (lib.brand.spacing.length ? lib.brand.spacing : [8, 12, 16, 24, 32, 48, 64]).filter((n) => n >= 4 && n <= 160);
  return <div className="space-y-3.5"><div className="!mt-1 flex flex-wrap items-center justify-between gap-x-3 gap-y-1"><h2 className="flex min-w-0 items-center gap-2 text-lg font-semibold"><Icon n={el.type as IconName} className="text-soft" />{base.name ?? base.type}</h2>{segName && <p className="rounded-lg bg-act-wash px-2 py-0.5 text-xs font-medium text-act-dark">Editing for <strong>{segName}</strong></p>}</div>
    {g.locked && <Note tone="wait">An admin locked this. It is the same everywhere.</Note>}{!g.locked && rules.length > 0 && <ul aria-label="Rules" className="flex flex-wrap gap-1.5">{rules.map((x) => <li key={x} className="rounded-full bg-desk px-2 py-0.5 text-xs text-ink-2">{x}</li>)}</ul>}
    {here('content')}{el.type === 'text' && <Words at={f('content')} el={base} off={off} />}
    {el.type === 'button' && <>{here('label')}<Line at={f('label')} label="Button text" max={g.maxChars} disabled={off} />{here('url')}{sig ? <LinkFrom value={el.url} disabled={off} onSave={(url) => save({ url })}><Line at={f('url')} label="Address" type="url" disabled={off} /></LinkFrom> : <Line at={f('url')} label="Link" type="url" disabled={off} />}</>}
    {el.type === 'image' && <>{sig && <PhotoFrom el={el} disabled={off} save={save} />}{el.src && !el.src.startsWith('{{') && <div className="bg-desk grid place-items-center rounded-xl p-3"><img src={el.src.startsWith('asset:') ? `/api/a/${el.src.slice(6)}` : el.src} alt="" className="max-h-36 max-w-full" /></div>}<Button onClick={() => setPicking(true)} disabled={off}>Replace image</Button><ImagePicker open={picking} onClose={() => setPicking(false)} emailId={email.id} onPick={(i) => { setPicking(false); save({ src: i.src, ...(i.alt ? { alt: i.alt } : {}) }); }} />{here('alt')}
      <Line at={f('alt')} label="Alternative text" long max={250} disabled={off || el.decorative} hint="Describe what the picture shows." />{!g.requireAlt && <Check label="Decorative. Screen readers skip it." checked={!!el.decorative} disabled={off} onChange={(decorative) => save({ decorative })} />}{here('url')}<Line at={f('url')} label="Link (optional)" type="url" disabled={off} /></>}
    {el.type === 'spacer' && <>{here('height')}<ScalePills label="Height" value={el.height} scale={spacingScale} min={4} max={160} disabled={off} onSave={(height) => save({ height })} /></>}
    {el.type === 'social' && <>
      {here('links')}
      <div className="space-y-2.5">
        {el.links.map((lk, i) => (
          <fieldset key={i} className="space-y-2 rounded-xl border border-line p-3">
            <legend className="sr-only">Social link {i + 1}</legend>
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-soft">Link {i + 1}</span>
              <Button small look="quiet" disabled={off || el.links.length <= 1} onClick={() => list<SocialLink>('links', (x) => x.filter((_, n) => n !== i), i)}>Remove</Button>
            </div>
            <Select label="Network" value={lk.network} disabled={off} onChange={(network) => list<SocialLink>('links', (now) => now.map((x, n) => (n === i ? { ...x, network: network as SocialNetwork, label: x.label || SOCIAL_NETWORKS.find((sn) => sn.value === network)?.label } : x)))} options={SOCIAL_NETWORKS} />
            <Line at={f('links', i, 'url')} label="Profile URL" type="url" disabled={off} />
            <Line at={f('links', i, 'label')} label="Accessible label" disabled={off} />
          </fieldset>
        ))}
        <Button small icon="plus" disabled={off || el.links.length >= 10} onClick={() => list<SocialLink>('links', (x) => [...x, { network: 'website', url: lib.brand.allowedDomains[0] ? `https://${lib.brand.allowedDomains[0]}` : 'https://', label: 'Website' }])}>Add social link</Button>
      </div>
      <Select label="Alignment" value={el.style.align ?? 'left'} disabled={off} onChange={(x) => style({ align: x as 'left' | 'center' | 'right' })} options={['left', 'center', 'right'].map((a) => ({ value: a, label: a[0]!.toUpperCase() + a.slice(1) }))} />
      <ScalePills label="Icon size" value={el.style.iconSize ?? 20} scale={ICON_SIZES} min={16} max={40} disabled={off} onSave={(iconSize) => style({ iconSize })} />
      <Colors label="Icon color" value={el.style.color} allowed={g.colors?.length ? g.colors : palette} disabled={off} refused={no('style.color')} onPick={(color) => style({ color })}>{here('style.color')}</Colors>
    </>}
    {el.type === 'callout' && <>
      {here('eyebrow')}<Line at={f('eyebrow')} label="Eyebrow" disabled={off} />
      {here('metric')}<Line at={f('metric')} label="Metric / highlight" disabled={off} />
      {here('body')}<Line at={f('body')} label="Body" long max={g.maxChars} disabled={off} />
      <Colors label="Background" value={el.style.background} allowed={g.backgrounds?.length ? g.backgrounds : palette} disabled={off} refused={no('style.background')} onPick={(background) => style({ background })}>{here('style.background')}</Colors>
      <Colors label="Accent color" value={el.style.accentColor} allowed={g.colors?.length ? g.colors : palette} disabled={off} refused={no('style.accentColor')} onPick={(accentColor) => style({ accentColor })}>{here('style.accentColor')}</Colors>
      <Colors label="Text color" value={el.style.color} allowed={g.colors?.length ? g.colors : palette} disabled={off} refused={no('style.color')} onPick={(color) => style({ color })}>{here('style.color')}</Colors>
      <ScalePills label="Corner radius" value={el.style.radius ?? 8} scale={RADIUS_CHOICES} min={0} max={40} disabled={off} onSave={(radius) => style({ radius })} />
    </>}
    {el.type === 'video' && <>
      {el.thumbnailSrc && !el.thumbnailSrc.startsWith('{{') && <div className="bg-desk grid place-items-center rounded-xl p-3"><img src={el.thumbnailSrc.startsWith('asset:') ? `/api/a/${el.thumbnailSrc.slice(6)}` : el.thumbnailSrc} alt="" className="max-h-36 max-w-full rounded-md" /></div>}
      {here('thumbnailSrc')}
      <Button onClick={() => setPicking(true)} disabled={off}>{el.thumbnailSrc ? 'Replace thumbnail' : 'Choose thumbnail'}</Button>
      <ImagePicker open={picking} onClose={() => setPicking(false)} emailId={email.id} onPick={(i) => { setPicking(false); save({ thumbnailSrc: i.src, width: i.width, height: i.height, ...(!el.alt && i.alt ? { alt: i.alt } : {}) }); }} />
      {here('videoUrl')}<Line at={f('videoUrl')} label="Video URL" type="url" disabled={off} />
      {here('alt')}<Line at={f('alt')} label="Alternative text" long max={250} disabled={off} hint="Describe the video thumbnail for screen readers." />
      {here('playLabel')}<Line at={f('playLabel')} label="Play label" disabled={off} />
      <Colors label="Play button color" value={el.style.buttonColor} allowed={g.colors?.length ? g.colors : palette} disabled={off} refused={no('style.buttonColor')} onPick={(buttonColor) => style({ buttonColor })}>{here('style.buttonColor')}</Colors>
      <Select label="Alignment" value={el.style.align ?? 'center'} disabled={off} onChange={(x) => style({ align: x as 'left' | 'center' | 'right' })} options={['left', 'center', 'right'].map((a) => ({ value: a, label: a[0]!.toUpperCase() + a.slice(1) }))} />
      <ScalePills label="Corner radius" value={el.style.radius ?? 8} scale={RADIUS_CHOICES} min={0} max={40} disabled={off} onSave={(radius) => style({ radius })} />
    </>}
    {(el.type === 'table' || el.type === 'accordion') && <>{here('caption')}{here('headers')}{here('rows')}{here('items')}</>}{el.type === 'table' && <TableEditor el={el} off={off} f={f} rows={(change, gone) => list('rows', change, gone)} />}
    {el.type === 'custom' && el.variables.map((x) => (x.type === 'select' ? <Select key={x.key} label={x.label} value={x.value} disabled={off || !x.editable} onChange={(y) => save({ variables: { [x.key]: y } })} options={(x.options ?? []).map((o) => ({ value: o, label: o }))} /> : <Line key={x.key} at={f('variables', x.key)} label={x.label} max={x.maxChars} long={x.type === 'text'} disabled={off || !x.editable} />))}
    {el.type === 'accordion' && <div className="space-y-3">{el.items.map((_, i) => <fieldset key={i} className="space-y-2 rounded-xl border border-line p-3"><legend className="sr-only">Question {i + 1}</legend><Line at={f('items', i, 'title')} label={`Question ${i + 1}`} disabled={off} /><Line at={f('items', i, 'body')} label="Answer" long disabled={off} /><Button small look="quiet" disabled={off || el.items.length < 2} onClick={() => list('items', (x) => x.filter((__, n) => n !== i), i)}>Remove question</Button></fieldset>)}<Button small icon="plus" disabled={off} onClick={() => list<{ title: string; body: string }>('items', (x) => [...x, { title: 'New question', body: 'Answer' }])}>Add question</Button></div>}
    {el.type === 'carousel' && el.slides.map((_, i) => <fieldset key={i} className="space-y-2 rounded-xl border border-line p-3"><legend className="sr-only">Slide {i + 1}</legend><Line at={f('slides', i, 'alt')} label={`Slide ${i + 1} alternative text`} disabled={off} /><Line at={f('slides', i, 'caption')} label="Caption" disabled={off} /></fieldset>)}
    {el.type === 'form' && <>{here('submitLabel')}<Line at={f('submitLabel')} label="Button text" max={g.maxChars} disabled={off} /><p className="text-sm text-soft">Fields ({el.fields.map((f) => f.label).join(', ')}) are set in the module.</p></>}
    {'style' in el && el.type !== 'image' && el.type !== 'divider' && el.type !== 'social' && el.type !== 'callout' && el.type !== 'video' && <Colors label="Text color" value={'color' in el.style ? el.style.color : undefined} allowed={g.colors?.length ? g.colors : palette} disabled={off} refused={no('style.color')} onPick={(color) => style({ color })}>{here('style.color')}</Colors>}
    {(el.type === 'button' || el.type === 'form') && <Colors label="Fill color" value={el.style.background} allowed={g.backgrounds?.length ? g.backgrounds : palette} disabled={off} refused={no('style.background')} onPick={(background) => style({ background })}>{here('style.background')}</Colors>}{el.type === 'divider' && <Colors label="Line color" value={el.style.color} allowed={g.colors?.length ? g.colors : palette} disabled={off} refused={no('style.color')} onPick={(color) => style({ color })}>{here('style.color')}</Colors>}
    {here('style.fontSize')}{el.type === 'text' && <Select label="Size" value={String(el.style.fontSize ?? '')} disabled={off} onChange={(x) => style({ fontSize: Number(x) })} options={(g.fontSizes?.length ? g.fontSizes : sig ? [12, 13, 14, 16, 18] : [14, 16, 18, 24, 28, 32, 36]).map((n) => ({ value: String(n), label: `${n}px` }))} />}
    {(el.type === 'text' || el.type === 'button' || el.type === 'image') && <Select label="Alignment" value={el.style.align ?? 'left'} disabled={off} onChange={(x) => style({ align: x as 'left' })} options={['left', 'center', 'right'].map((a) => ({ value: a, label: a[0]!.toUpperCase() + a.slice(1) }))} />}
    {(el.type === 'button' || el.type === 'video' || (el.type === 'image' && el.url)) && tracked.map((p) => <Line key={p.key} at={f('tracking', p.key)} label={`Tracking: ${p.key}`} disabled={off} />)}
    {g.hideable && <Check label="Show this" checked={el.visible} disabled={off} onChange={(visible) => save({ visible })} />}</div>;
}
/** The text of a part. It can be typed here or on the page, and both show the same words. */
function Words({ at, el, off }: { at: Place; el: Element; off: boolean }) {
  const { lib, email } = useSpace(), t = useField<RichBlock[]>(at), g = el.guardrails, sig = email.channel === 'signature';
  return <><Unsaved no={t.no} /><Field label="Text">{() => <RichEditor label="Text" value={t.value} invalid={!!t.no?.declined} disabled={off} onDraft={t.type} onChange={t.send} channel={email.channel} allowedDomains={g.allowedDomains?.length ? g.allowedDomains : lib.brand.allowedDomains} prohibited={lib.brand.prohibited} maxChars={g.maxChars} trackingEnabled={lib.config.tracking.enabled && !sig} {...(sig ? { extra: Details } : {})} />}</Field></>;
}
function TableEditor({ el, off, f, rows }: { el: Extract<Element, { type: 'table' }>; off: boolean; f: (...path: (string | number)[]) => Place; rows: (change: (now: string[][]) => string[][], gone?: number) => void }) {
  return <div className="space-y-3"><Line at={f('caption')} label="Caption" disabled={off} /><UnsavedIn at={f('headers')} /><UnsavedIn at={f('rows')} /><div className="overflow-x-auto"><table className="w-full"><thead><tr>{el.headers.map((_, i) => <th key={i}><TableCell at={f('headers', i)} label={`Column ${i + 1} heading`} disabled={off} strong /></th>)}</tr></thead><tbody>{el.rows.map((r, y) => <tr key={y}>{r.map((_, x) => <td key={x}><TableCell at={f('rows', y, x)} label={`Row ${y + 1}, ${el.headers[x]}`} disabled={off} /></td>)}</tr>)}</tbody></table></div><div className="flex gap-2"><Button small disabled={off} onClick={() => rows((x) => [...x, el.headers.map(() => '')])}>Add row</Button><Button small disabled={off || el.rows.length < 2} onClick={() => rows((x) => x.slice(0, -1), el.rows.length - 1)}>Remove last row</Button></div></div>;
}
export function ModulePanel({ m, onElement }: { m: ModuleInstance; onElement: (id: number) => void }) {
  const { lib, write, canEdit, email, audience, setAudience, declined } = useSpace(), writer = useWriter(), confirm = useConfirm(), [setId, setSet] = useState(''), [pickingBg, setPickingBg] = useState(false), def = lib.modules.find((d) => d.key === m.key), update = email.module_updates.find((u) => u.moduleId === m.id), linked = !!email.source_id, variations = lib.brand.variations.filter((v) => def?.variations.includes(v.key)), fixed = m.role !== 'content', sets = lib.segment_sets, chosen = sets.find((s) => s.id === setId) ?? sets[0], seg = m.dynamic && audience.selection[m.dynamic.set.id], version = m.dynamic?.versions.find((x) => x.segmentId === seg);
  const palette = lib.brand.palette.map((p) => p.hex), hasExtraStyle = !!(m.style.backgroundImage || m.style.borderColor || m.style.borderRadius);
  return <div className="space-y-5"><div><h2 className="title text-xl">{m.name}</h2><p className="mt-0.5 text-sm text-soft">{def?.rationale}</p></div>
    {m.when && <p className="flex items-center gap-1.5 text-sm"><Icon n="people" size={14} className="text-act" />{whenText(m.when)}</p>}{fixed && <Note>Every campaign in this library has this section, in this place.</Note>}{update && <Note tone={update.blocking ? 'stop' : 'wait'}><p>{update.message}</p>{update.rule === 'module-outdated' && <div className="mt-2"><SectionUpdate moduleId={m.id} /></div>}</Note>}
    <div><h3 className="mb-1 text-sm font-semibold">Contents</h3><ul className="divide-y divide-line overflow-hidden rounded-xl shadow-[0_0_0_1px_var(--color-line)]">{m.rows.flatMap((r) => r.columns.flatMap((c) => c.elements)).map((e) => { const text = summary(forAudience(m, e, audience).el); return <li key={e.id}><button type="button" className="flex w-full items-center gap-2.5 px-2.5 py-2 text-left hover:bg-act-wash" onClick={() => onElement(e.id)}><Icon n={e.type as IconName} className="text-soft" /><span className="min-w-0 flex-1"><span className="block font-semibold">{e.name ?? e.type}</span>{text && <span className="block truncate text-xs text-soft">{text}</span>}</span>{e.guardrails.locked ? <Tag tone="wait" icon="lock">Locked</Tag> : !e.visible && <Tag>Hidden</Tag>}<Icon n="right" size={13} className="text-edge" /></button></li>; })}</ul></div>
    {(m.backgrounds?.length ?? 0) > 0 && !m.variation && <Colors label="Background" value={m.style.background} allowed={m.backgrounds!} disabled={!canEdit} refused={declined.some((d) => homeOf(d, { moduleId: m.id }, m) === 'style.background')} onPick={(background) => void write([{ op: 'update_module_style', moduleId: m.id, background }])}><Here at="style.background" sel={{ moduleId: m.id }} m={m} swatches /></Colors>}
    {variations.length > 0 && lib.config.variationsMode === 'individual' && <Select label="Style" value={m.variation ?? ''} disabled={!canEdit} onChange={(variation) => void write([{ op: 'apply_variation', variation, moduleId: m.id }])} options={[{ value: '', label: 'Standard' }, ...variations.map((v) => ({ value: v.key, label: v.name }))]} />}
    {email.channel !== 'signature' && (m.backgrounds?.length ?? 0) > 0 && (
      <details open={hasExtraStyle} className="group/ms border-t border-line pt-3">
        <summary className="flex min-h-8 list-none items-center justify-between text-sm font-semibold [&::-webkit-details-marker]:hidden">
          <span>Background image &amp; border</span>
          <Icon n="chevron" size={14} className="text-soft transition-transform duration-150 group-open/ms:rotate-180" />
        </summary>
        <div className="space-y-3.5 pt-3">
          {m.style.backgroundImage && (
            <div className="bg-desk grid place-items-center rounded-xl p-2.5">
              <img src={m.style.backgroundImage.startsWith('asset:') ? `/api/a/${m.style.backgroundImage.slice(6)}` : m.style.backgroundImage} alt="" className="max-h-24 max-w-full rounded-md object-cover" />
            </div>
          )}
          <Here at="style.backgroundImage" sel={{ moduleId: m.id }} m={m} />
          <div className="flex flex-wrap gap-2">
            <Button small disabled={!canEdit} onClick={() => setPickingBg(true)}>{m.style.backgroundImage ? 'Replace background image' : 'Choose background image'}</Button>
            {m.style.backgroundImage && <Button small look="quiet" disabled={!canEdit} onClick={() => void write([{ op: 'update_module_style', moduleId: m.id, backgroundImage: null, backgroundSize: null }])}>Clear</Button>}
          </div>
          <ImagePicker open={pickingBg} onClose={() => setPickingBg(false)} emailId={email.id} onPick={(i) => { setPickingBg(false); void write([{ op: 'update_module_style', moduleId: m.id, backgroundImage: i.src }]); }} />
          {m.style.backgroundImage && (
            <Select label="Background fit" value={m.style.backgroundSize ?? 'cover'} disabled={!canEdit} onChange={(v) => void write([{ op: 'update_module_style', moduleId: m.id, backgroundSize: v as 'cover' | 'contain' }])} options={[{ value: 'cover', label: 'Cover' }, { value: 'contain', label: 'Contain' }]} />
          )}
          <Colors label="Border color" value={m.style.borderColor} allowed={palette} disabled={!canEdit} refused={declined.some((d) => homeOf(d, { moduleId: m.id }, m) === 'style.borderColor')} onPick={(borderColor) => void write([{ op: 'update_module_style', moduleId: m.id, borderColor }])}><Here at="style.borderColor" sel={{ moduleId: m.id }} m={m} swatches /></Colors>
          {m.style.borderColor && <Button small look="quiet" disabled={!canEdit} onClick={() => void write([{ op: 'update_module_style', moduleId: m.id, borderColor: null }])}>Clear border</Button>}
          <ScalePills label="Corner radius" value={m.style.borderRadius ?? 0} scale={RADIUS_CHOICES} min={0} max={40} disabled={!canEdit} onSave={(borderRadius) => void write([{ op: 'update_module_style', moduleId: m.id, borderRadius: borderRadius || null }])} />
        </div>
      </details>
    )}
    {email.channel === 'signature' && <WhenPanel m={m} />}{!fixed && email.channel === 'email' && lib.config.segmentSetsEnabled && <section className="space-y-3 border-t border-line pt-4"><h3 className="font-semibold">Audience versions</h3>{writer && <LinkButton href={`/emails/${email.id}/audiences?write=${m.id}`}>Write a version for each</LinkButton>}
      {m.dynamic ? <><p className="text-sm">Uses <strong>{m.dynamic.set.name}</strong>. Choose an audience, then edit its copy.</p><ul className="space-y-1">{m.dynamic.set.segments.map((s) => { const ver = m.dynamic!.versions.find((x) => x.segmentId === s.id), n = Object.keys(ver?.overrides ?? {}).length; return <li key={s.id}><button type="button" aria-pressed={seg === s.id} onClick={() => { const k = email.variants.find((x) => x.selection[m.dynamic!.set.id] === s.id)?.key; if (k) setAudience(k); }} className={`w-full rounded-xl px-3 py-2 text-left transition-colors duration-150 ${seg === s.id ? 'bg-act-wash shadow-[inset_0_0_0_1.5px_var(--color-act)]' : 'shadow-[inset_0_0_0_1px_var(--color-line)] hover:bg-well'}`}><span className="flex justify-between font-semibold">{s.name}<span className="text-xs font-normal text-soft">{ver?.hidden ? 'Hidden' : n ? `${n} changed` : 'Shared copy'}</span></span><span className="block text-xs text-soft">{conditionText(s.condition)}</span></button></li>; })}</ul>
        {version && <Check label="Hide this section for this audience" checked={version.hidden} disabled={!canEdit} onChange={(hidden) => void write([{ op: 'update_segment', dynamicId: m.dynamic!.id, segment: { segment: seg!, hidden, elements: [] } }])} />}<Button small look="stop" disabled={!canEdit || linked} onClick={async () => { if (await confirm({ title: 'Remove audience versions from this section?', body: 'Copy written for each audience is deleted.', yes: 'Remove them', stop: true })) void write([{ op: 'remove_segment_set', moduleId: m.id }]); }}>Remove audience versions</Button></>
        : sets.length ? <><Select label="Segment Set" value={chosen!.id} onChange={setSet} disabled={!canEdit || linked} hint={chosen!.segments.map((s) => s.name).join(', ')} options={sets.map((s) => ({ value: s.id, label: s.name }))} /><Button disabled={!canEdit || linked} onClick={() => void write([{ op: 'apply_segment_set', moduleId: m.id, segmentSetId: chosen!.id, segments: [] }])}>Apply Segment Set</Button></> : <p className="text-sm text-soft">An admin has not made a Segment Set for this library.</p>}</section>}</div>;
}
export function SettingsPanel() {
  const { doc, lib, write, canEdit } = useSpace(), s = lib.config.settings, t = lib.config.tracking, subject = useTyped({ path: ['settings', 'subject'] }), preheader = useTyped({ path: ['settings', 'preheader'] });
  return <div className="space-y-4"><h2 className="title text-xl">{doc.channel === 'email' ? 'Email' : 'Page'} settings</h2>{doc.channel === 'email' && <div aria-hidden className="rounded-xl bg-desk p-3.5"><p className="mb-1.5 text-xs text-soft">In the inbox</p><p className="truncate text-sm font-bold">{subject || 'No subject line yet'}</p><p className="truncate text-sm text-soft">{preheader || 'No preheader yet'}</p></div>}{(['title', 'subject', 'preheader'] as const).filter((k) => s[k].enabled && (doc.channel === 'email' || k === 'title')).map((k) => <Fragment key={k}><Here at={k} sel={null} /><Line at={{ path: ['settings', k] }} label={{ title: 'Title', subject: 'Subject line', preheader: 'Preheader' }[k]} max={s[k].maxChars} disabled={!canEdit} /></Fragment>)}
    {lib.config.variationsMode === 'all' && lib.brand.variations.length > 0 && <Select label="Style" value={doc.variation ?? ''} disabled={!canEdit} onChange={(variation) => void write([{ op: 'apply_variation', variation }])} options={[{ value: '', label: 'Standard' }, ...lib.brand.variations.map((v) => ({ value: v.key, label: v.name }))]} />}
    {t.enabled && <fieldset className="space-y-3 border-t border-line pt-4"><legend className="sr-only">Tracking</legend><h3 className="font-semibold">Tracking</h3>{t.params.filter((p) => p.level === 'campaign').map((p) => (p.allowed ? <Select key={p.key} label={p.key} value={doc.tracking[p.key] ?? ''} disabled={!canEdit} onChange={(v) => void write([{ op: 'set_tracking', values: { [p.key]: v } }])} options={[...(doc.tracking[p.key] ? [] : [{ value: '', label: 'Choose' }]), ...p.allowed.map((v) => ({ value: v, label: v }))]} /> : <Line key={p.key} at={{ path: ['tracking', p.key] }} label={p.key} disabled={!canEdit} hint={p.required ? 'Required on every link' : undefined} />))}</fieldset>}{doc.channel === 'email' && lib.config.segmentSetsEnabled && lib.segment_sets.length > 0 && <WholeEmail />}</div>;
}

/** Applies one Segment Set to every section that has no audience versions yet, so copy already written is never replaced. */
function WholeEmail() {
  const { doc, lib, email, write, canEdit } = useSpace(), content = doc.modules.filter((m) => m.role === 'content'), used = content.find((m) => m.dynamic)?.dynamic?.set.id, [id, setId] = useState(''), sets = lib.segment_sets, chosen = sets.find((s) => s.id === (id || used)) ?? sets[0]!, left = content.filter((m) => !m.dynamic), off = !canEdit || !!email.source_id;
  return <section className="space-y-3 border-t border-line pt-4"><h3 className="font-semibold">Audiences for the whole email</h3>{left.length ? <><Select label="Segment Set" value={chosen.id} onChange={setId} disabled={off} hint={chosen.segments.map((s) => s.name).join(', ')} options={sets.map((s) => ({ value: s.id, label: s.name }))} /><Button disabled={off} onClick={() => void write(left.map((m) => ({ op: 'apply_segment_set', moduleId: m.id, segmentSetId: chosen.id, segments: [] })))}>Apply to all sections</Button><p className="text-sm text-soft">Sections that already have audience versions keep them.</p></> : <p className="text-sm">Every section has audience versions.</p>}</section>;
}
