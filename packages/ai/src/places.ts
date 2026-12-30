import { elementText, elementsOf, findElement, findModule, mergePatch, type Doc, type Element, type ElementPatch, type ModuleInstance, type RichBlock, type Run } from '@galley/ast';
import type { PolicyContext } from '@galley/governance';
import type { AiOp } from './workspace.js';
import { blocksMd, mdBlocks } from './slots.js';

/** Where a change lands, in terms a screen can point at. */
export interface Target { label: string; moduleId?: number; module?: string; elementId?: number; element?: string; audienceId?: string; audience?: string; setting?: 'title' | 'subject' | 'preheader' }
/** One piece of copy a model may write. `view` is all it sees; the rest stays here. */
export interface Place { ref: string; field: 'content' | 'label' | 'alt' | 'caption' | 'submitLabel' | 'variables' | 'setting' | 'eyebrow' | 'metric' | 'body' | 'playLabel'; view: PlaceView; target: Target; variable?: string; dynamicId?: string; element?: Element }
export interface PlaceView { ref: string; module: string; purpose: string; kind: 'text' | 'heading' | 'button' | 'image_alt' | 'plain' | 'setting'; current: string; url?: string; base?: string; audience?: string; maxChars?: number; minChars?: number }

/** Copy as a person reads it. */
export const plain = (b: RichBlock[]) => b.map((x) => (x.type === 'list' ? x.items.map((i, n) => `${x.ordered ? `${n + 1}.` : '-'} ${i.map((r) => r.text).join('')}`).join('\n') : x.runs.map((r) => r.text).join(''))).join('\n');
const runsOf = (b: RichBlock[]) => b.flatMap((x) => (x.type === 'list' ? x.items.flat() : x.runs));
export const linksIn = (b: RichBlock[]) => runsOf(b).flatMap((r) => (r.link ? [r.link.url] : []));

function elementPlaces(el: Element, m: ModuleInstance, seg?: { id: string; name: string }): Place[] {
  if (el.guardrails.locked || !el.visible) return [];
  const g = el.guardrails, name = el.name ?? el.type, limits = { ...(g.maxChars ? { maxChars: g.maxChars } : {}), ...(g.minChars ? { minChars: g.minChars } : {}) }, at = `${m.id}.${el.id}`, tail = seg ? `@${seg.id}` : '';
  const target: Target = { label: `${m.name} / ${name}${seg ? ` for ${seg.name}` : ''}`, moduleId: m.id, module: m.name, elementId: el.id, element: name, ...(seg ? { audienceId: seg.id, audience: seg.name } : {}) };
  const make = (field: Place['field'], kind: PlaceView['kind'], current: string, x: { part?: string; purpose?: string; variable?: string; url?: string; limits?: object } = {}): Place => {
    const ref = `${at}${x.part ? `#${x.part}` : ''}${tail}`;
    return { ref, field, target, element: el, ...(x.variable ? { variable: x.variable } : {}), ...(seg ? { dynamicId: m.dynamic?.id } : {}), view: { ref, module: m.name, purpose: x.purpose ?? name, kind, current, ...(x.url ? { url: x.url } : {}), ...(seg ? { audience: seg.name } : {}), ...(x.limits ?? limits) } };
  };
  switch (el.type) {
    case 'text': return [make('content', el.content[0]?.type === 'heading' ? 'heading' : 'text', blocksMd(el.content))];
    case 'button': return [make('label', 'button', el.label, { url: el.url })];
    case 'image': return el.decorative ? [] : [make('alt', 'image_alt', el.alt, { limits: { maxChars: Math.min(g.maxChars ?? 250, 250) } })];
    case 'table': return [make('caption', 'plain', el.caption, { part: 'caption', purpose: `${name} caption` })];
    case 'form': return [make('submitLabel', 'button', el.submitLabel, { part: 'submit', purpose: `${name} button` })];
    case 'custom': return el.variables.filter((v) => v.editable && v.type === 'text').map((v) => make('variables', 'plain', v.value, { part: v.key, purpose: v.label, variable: v.key, limits: { ...limits, ...(v.maxChars ? { maxChars: v.maxChars } : {}) } }));
    case 'callout': return [
      ...(el.eyebrow ? [make('eyebrow', 'plain', el.eyebrow, { part: 'eyebrow', purpose: `${name} eyebrow` })] : []),
      make('metric', 'plain', el.metric, { part: 'metric', purpose: `${name} metric` }),
      make('body', 'plain', el.body, { part: 'body', purpose: `${name} body` }),
    ];
    case 'video': return [
      make('alt', 'image_alt', el.alt, { part: 'alt', purpose: `${name} alt`, limits: { maxChars: Math.min(g.maxChars ?? 250, 250) } }),
      ...(el.playLabel ? [make('playLabel', 'button', el.playLabel, { part: 'play', purpose: `${name} play label` })] : []),
    ];
    default: return [];
  }
}
/**
 * Places a model may write. `own` adds audience copy that already differs from the base.
 * `each` lists every place as each of the named audiences sees it, whether or not it differs yet.
 */
export function placesOf(doc: Doc, ctx: PolicyContext, opt: { settings?: boolean; base?: boolean; own?: boolean; each?: string[]; moduleId?: number; elementId?: number } = {}): Place[] {
  const out: Place[] = [];
  if (opt.settings) for (const setting of ['subject', 'preheader', 'title'] as const) {
    const s = ctx.library.settings[setting];
    if (s.enabled && (setting === 'title' || doc.channel === 'email')) out.push({ ref: setting, field: 'setting', target: { label: { subject: 'Subject line', preheader: 'Preheader', title: 'Title' }[setting], setting }, view: { ref: setting, module: 'Settings', purpose: setting, kind: 'setting', current: doc.settings[setting], maxChars: s.maxChars } });
  }
  for (const m of doc.modules) {
    if (opt.moduleId !== undefined && m.id !== opt.moduleId) continue;
    for (const el of elementsOf(m)) {
      if (opt.elementId !== undefined && el.id !== opt.elementId) continue;
      if (opt.base !== false) out.push(...elementPlaces(el, m));
      if (m.dynamic) for (const s of m.dynamic.set.segments) {
        const v = m.dynamic.versions.find((x) => x.segmentId === s.id), over = v?.overrides[el.id];
        if (v?.hidden) continue;
        const list = elementPlaces(over ? mergePatch(el, over) : el, m, s);
        if (opt.each?.includes(s.id)) { const base = elementPlaces(el, m); out.push(...list.map((p, i) => ({ ...p, view: { ...p.view, base: base[i]?.view.current ?? '' } }))); }
        else if (opt.own && over) out.push(...list.filter((p) => over[p.field as keyof ElementPatch] !== undefined));
      }
    }
  }
  return out;
}

/** Turns an answer into a patch, keeping what Markdown can't carry: tracking on links that are still there. */
export function writeOp(p: Place, answer: string): { op: AiOp; before: string; after: string; notes: string[]; links: { before: string[]; after: string[] } } {
  const notes: string[] = [], links = { before: [] as string[], after: [] as string[] };
  let patch: ElementPatch, before = p.view.current, after = answer.trim();
  if (p.field !== 'content') after = after.replace(/\s*\n\s*/g, ' ');
  if (p.field === 'setting') return { op: { op: 'update_settings', [p.target.setting!]: after }, before, after, notes, links };
  const el = p.element!;
  if (p.field === 'content' && el.type === 'text') {
    if (p.view.kind === 'heading' && !/^#{1,3} /.test(after)) after = `${/^#+/.exec(p.view.current)?.[0] ?? '#'} ${after}`;
    const blocks = mdBlocks(after), known = new Map(runsOf(el.content).flatMap((r) => (r.link ? [[r.link.url, r.link] as const] : [])));
    for (const r of runsOf(blocks)) if (r.link && known.has(r.link.url)) r.link = known.get(r.link.url)!;
    const styled = (r: Run) => r.italic || r.underline || r.color;
    if (runsOf(el.content).some(styled)) notes.push('Italic, underlined or colored words in the old copy become plain.');
    links.before = linksIn(el.content); links.after = linksIn(blocks);
    before = plain(el.content); after = plain(blocks); patch = { content: blocks };
  } else patch = p.field === 'variables' ? { variables: { [p.variable!]: after } } : { [p.field]: after };
  return { op: opFor(p, patch), before, after, notes, links };
}
export const opFor = (p: Place, patch: ElementPatch): AiOp => (p.dynamicId ? { op: 'update_segment', dynamicId: p.dynamicId, segment: { segment: p.target.audienceId!, elements: [{ id: p.target.elementId!, patch }] } } : { op: 'update_element', moduleId: p.target.moduleId!, elementId: p.target.elementId!, patch });

/** Everything a reader sees, one entry per element, with the audience when it differs. */
export interface Passage { ref: string; text: string; target: Target }
export function passagesOf(doc: Doc, audiences = true): Passage[] {
  const out: Passage[] = [];
  for (const setting of ['subject', 'preheader', 'title'] as const) if (doc.settings[setting].trim() && (setting === 'title' || doc.channel === 'email')) out.push({ ref: setting, text: doc.settings[setting], target: { label: { subject: 'Subject line', preheader: 'Preheader', title: 'Title' }[setting], setting } });
  for (const m of doc.modules) for (const el of elementsOf(m)) {
    const name = el.name ?? el.type, add = (e: Element, s?: { id: string; name: string }) => { const text = elementText(e); if (e.visible && text.trim()) out.push({ ref: `${m.id}.${el.id}${s ? `@${s.id}` : ''}`, text, target: { label: `${m.name} / ${name}${s ? ` for ${s.name}` : ''}`, moduleId: m.id, module: m.name, elementId: el.id, element: name, ...(s ? { audienceId: s.id, audience: s.name } : {}) } }); };
    add(el);
    if (audiences && m.dynamic) for (const s of m.dynamic.set.segments) { const v = m.dynamic.versions.find((x) => x.segmentId === s.id), over = v?.overrides[el.id]; if (!v?.hidden && over) { const e = mergePatch(el, over); if (elementText(e) !== elementText(el) || e.visible !== el.visible) add(e, s); } }
  }
  return out;
}
export const docText = (doc: Doc, audiences = false) => passagesOf(doc, audiences).map((p) => p.text).join('\n');
/** Every link destination already in the document. */
export const docLinks = (doc: Doc) => new Set([...JSON.stringify(doc).matchAll(/"url":"((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse(`"${m[1]}"`) as string));
export const elementAt = (doc: Doc, moduleId: number, elementId: number) => { const m = findModule(doc, moduleId); return m && findElement(m, elementId); };
