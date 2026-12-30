import type { Element, ElementPatch, ModuleDef, RichBlock, Run, SocialNetwork } from '@galley/ast';
import type { FigmaModuleExport, Notice, PendingImage, Reading } from './types.js';

/**
 * Pure translation between Galley modules and Figma layers. Nothing here calls the Figma API.
 * Each element's original and a reading taken right after insertion are stored on its layer, so a push
 * compares like with like and an untouched layer never produces a change.
 */

export interface TextSegment { characters: string; fills?: unknown; fontName?: unknown; fontSize?: unknown; textDecoration?: unknown; hyperlink?: unknown; listOptions?: unknown }
/** The part of Figma's node interface this file reads. */
export interface NodeLike {
  readonly id: string;
  name: string;
  readonly type: string;
  visible: boolean;
  readonly width: number;
  readonly height: number;
  readonly children?: readonly NodeLike[];
  readonly layoutMode?: unknown;
  readonly fills?: unknown;
  readonly cornerRadius?: unknown;
  readonly characters?: string;
  readonly textAlignHorizontal?: unknown;
  readonly primaryAxisAlignItems?: unknown;
  getPluginData(key: string): string;
  getStyledTextSegments?(fields: ('fills' | 'fontName' | 'fontSize' | 'textDecoration' | 'hyperlink' | 'listOptions')[]): TextSegment[];
}

// ---------- Plan: module -> layers ----------
type Data = Record<string, string>;
export interface PlanRun { text: string; bold?: boolean; italic?: boolean; underline?: boolean; color: string; url?: string }
export type Align = 'left' | 'center' | 'right';
export type PlanNode =
  | { k: 'frame'; name: string; data: Data; dir: 'V' | 'H'; width?: number; height?: number; hug?: boolean; fill?: string; radius?: number; pad?: [number, number, number, number]; gap?: number; align?: Align; locked?: boolean; hidden?: boolean; children: PlanNode[] }
  | { k: 'text'; name: string; data: Data; runs: PlanRun[]; size: number; lineHeight: number; font: 'heading' | 'body'; align: Align; list?: 'ORDERED' | 'UNORDERED'; hug?: boolean }
  | { k: 'image'; name: string; data: Data; src: string; w: number; h: number; radius: number }
  | { k: 'rect'; name: string; data: Data; w?: number; h: number; fill: string; stretchV?: boolean };

export const EMAIL_WIDTH = 600;
const LINE = '\u2028';
const SOCIAL_LABELS: Record<SocialNetwork, string> = {
  linkedin: 'LinkedIn', x: 'X', github: 'GitHub', youtube: 'YouTube',
  instagram: 'Instagram', facebook: 'Facebook', website: 'Website',
};
export const isLight = (hex: string) => { const n = parseInt(hex.slice(1), 16); return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255 > 0.55; };
/** Links the email platform fills in at send time. Figma can't edit these safely. */
export const isScripted = (url: string) => /\{\{|\{%|%%|\$\{|~~|<%/.test(url);
const plainUrl = (url: string | undefined) => (url && !isScripted(url) && /^(https?:|mailto:|tel:)/i.test(url) ? url : undefined);
const HEADING_SIZE = { 1: 28, 2: 22, 3: 18 } as const;
const role = (r: string): Data => ({ role: r });

const planRuns = (runs: Run[], color: string): PlanRun[] => runs.map((r) => {
  const url = plainUrl(r.link?.url);
  return { text: r.text.replace(/\n/g, LINE), color: r.color ?? color, ...(r.bold ? { bold: true } : {}), ...(r.italic ? { italic: true } : {}), ...(r.underline || r.link ? { underline: true } : {}), ...(url ? { url } : {}) };
});
const label = (text: string, r: string, color: string, o: { size?: number; bold?: boolean; align?: Align; hug?: boolean; url?: string; name?: string } = {}): PlanNode => ({
  k: 'text', name: o.name ?? r, data: role(r), size: o.size ?? 14, lineHeight: 1.4, font: 'body', align: o.align ?? 'left', ...(o.hug ? { hug: true } : {}),
  runs: [{ text: text.replace(/\n/g, LINE), color, ...(o.bold ? { bold: true } : {}), ...(o.url ? { url: o.url } : {}) }],
});
const buttonFrame = (r: string, text: string, bg: string, fg: string, radius: number, size: number, url?: string): PlanNode => ({
  k: 'frame', name: 'Button', data: role(r), dir: 'H', hug: true, fill: bg, radius, pad: [14, 28, 14, 28], children: [label(text, 'label', fg, { size, bold: true, hug: true, align: 'center', name: 'Label', ...(url ? { url } : {}) })],
});

function planParts(el: Element, bg: string, width: number): PlanNode[] {
  const auto = isLight(bg) ? '#1A1A1A' : '#FFFFFF';
  const color = 'style' in el && 'color' in el.style && el.style.color ? el.style.color : auto;
  switch (el.type) {
    case 'text': return el.content.map((b, i): PlanNode => {
      const base = { k: 'text' as const, data: { role: 'block', index: String(i) }, align: el.style.align ?? 'left', lineHeight: el.style.lineHeight ?? 1.5 };
      if (b.type === 'heading') return { ...base, name: `Heading ${b.level}`, runs: planRuns(b.runs, color), size: el.style.fontSize ?? HEADING_SIZE[b.level], lineHeight: 1.25, font: 'heading' };
      if (b.type === 'list') return { ...base, name: 'List', runs: b.items.flatMap((it, n) => [...(n ? [{ text: '\n', color }] : []), ...planRuns(it, color)]), size: el.style.fontSize ?? 16, font: 'body', list: b.ordered ? 'ORDERED' : 'UNORDERED' };
      return { ...base, name: 'Paragraph', runs: planRuns(b.runs, color), size: el.style.fontSize ?? 16, font: 'body' };
    });
    case 'button': return [buttonFrame('button', el.label, el.style.background ?? '#1A1A1A', el.style.color ?? '#FFFFFF', el.style.radius ?? 4, el.style.fontSize ?? 16, plainUrl(el.url))];
    case 'image': { const w = Math.min(el.width, width); return [{ k: 'image', name: el.alt || 'Image', data: { ...role('image'), alt: el.alt }, src: el.src, w, h: Math.max(1, Math.round((el.height * w) / el.width)), radius: el.style.radius ?? 0 }]; }
    case 'divider': return [{ k: 'rect', name: 'Divider', data: role('divider'), h: el.style.thickness ?? 1, fill: el.style.color ?? '#D9DEE5' }];
    case 'spacer': return [{ k: 'frame', name: 'Spacer', data: role('spacer'), dir: 'V', height: el.height, children: [] }];
    case 'social': {
      const iconSize = el.style.iconSize ?? 24, fontSize = Math.max(11, Math.min(16, Math.round(iconSize * 0.54)));
      return [{
        k: 'frame', name: 'Social links', data: role('social'), dir: 'H', hug: true, gap: 8,
        children: el.links.map((l, i): PlanNode => {
          const url = plainUrl(l.url), textVal = l.label?.trim() || SOCIAL_LABELS[l.network];
          return {
            k: 'text', name: SOCIAL_LABELS[l.network], data: { role: `social.${i}`, network: l.network },
            size: fontSize, lineHeight: 1.4, font: 'body', align: 'center', hug: true,
            runs: [{ text: textVal.replace(/\n/g, LINE), color, bold: true, ...(url ? { url } : {}) }],
          };
        }),
      }];
    }
    case 'callout': {
      const cardBg = el.style.background ?? (isLight(bg) ? '#F4F6F9' : '#1B2838');
      const fg = el.style.color ?? (isLight(cardBg) ? '#1A1A1A' : '#FFFFFF');
      const accent = el.style.accentColor ?? '#1D4ED8';
      const bodySize = el.style.fontSize ?? 15, lh = el.style.lineHeight ?? 1.45, metricSize = Math.max(24, Math.round(bodySize * 2));
      const align = el.style.align ?? 'left';
      const copy: PlanNode[] = [
        ...(el.eyebrow !== undefined ? [{ k: 'text' as const, name: 'Eyebrow', data: role('eyebrow'), size: 12, lineHeight: 1.33, font: 'body' as const, align, runs: [{ text: el.eyebrow.replace(/\n/g, LINE), color: fg, bold: true }] }] : []),
        { k: 'text', name: 'Metric', data: role('metric'), size: metricSize, lineHeight: 1.15, font: 'heading', align, runs: [{ text: el.metric.replace(/\n/g, LINE), color: fg, bold: true }] },
        { k: 'text', name: 'Body', data: role('body'), size: bodySize, lineHeight: lh, font: 'body', align, runs: [{ text: el.body.replace(/\n/g, LINE), color: fg }] },
      ];
      return [{
        k: 'frame', name: 'Callout', data: role('callout'), dir: 'H', fill: cardBg, radius: el.style.radius ?? 8, pad: [18, 20, 18, 16], gap: 16,
        children: [
          { k: 'rect', name: 'Accent bar', data: role('accent'), w: 4, h: 64, fill: accent, stretchV: true },
          { k: 'frame', name: 'Content', data: role('group'), dir: 'V', gap: 6, align, children: copy },
        ],
      }];
    }
    case 'video': {
      const w = Math.min(el.width, width), h = Math.max(1, Math.round((el.height * w) / el.width));
      const btnBg = el.style.buttonColor ?? '#1A1A1A', btnFg = isLight(btnBg) ? '#1A1A1A' : '#FFFFFF';
      const playText = el.playLabel?.trim() || 'Watch video', url = plainUrl(el.videoUrl);
      return [{
        k: 'frame', name: 'Video', data: role('video'), dir: 'V', width: w, gap: 0, align: 'center',
        children: [
          { k: 'image', name: el.alt || 'Video thumbnail', data: { ...role('image'), alt: el.alt }, src: el.thumbnailSrc, w, h, radius: el.style.radius ?? 0 },
          { k: 'frame', name: 'Play button', data: role('play'), dir: 'H', fill: btnBg, pad: [10, 16, 10, 16], align: 'center', children: [label(playText, 'playLabel', btnFg, { size: 14, bold: true, hug: true, align: 'center', name: 'Play label', ...(url ? { url } : {}) })] },
        ],
      }];
    }
    case 'table': {
      const row = (cells: string[], r: string, bold: boolean): PlanNode => ({ k: 'frame', name: bold ? 'Header row' : 'Row', data: role('group'), dir: 'H', gap: 12, pad: [6, 0, 6, 0], children: cells.map((c, i) => label(c, `${r}.${i}`, color, { bold, size: el.style.fontSize ?? 14 })) });
      return [label(el.caption, 'caption', color, { bold: true }), row(el.headers, 'header', true), ...el.rows.map((r, i) => row(r, `row.${i}`, false))];
    }
    case 'custom': return [label(`${el.name ?? 'Custom block'}: only the values below can be edited here.`, 'note', auto, { size: 12, name: 'Note' }), ...el.variables.map((v) => label(v.value, v.editable && v.type === 'text' ? `var.${v.key}` : 'note', auto, { name: v.label }))];
    case 'accordion': return el.items.flatMap((x, i) => [label(x.title, `item.${i}.title`, color, { bold: true }), label(x.body, `item.${i}.body`, color)]);
    case 'carousel': return el.slides.flatMap((x, i) => [label(x.alt, 'note', color, { size: 12, name: `Slide ${i + 1} description` }), label(x.caption ?? '', `slide.${i}`, color, { name: `Slide ${i + 1} caption` })]);
    case 'form': return [...el.fields.map((x) => label(`${x.label}${x.required ? ' (required)' : ''}`, 'note', color)), buttonFrame('submit', el.submitLabel, el.style.background ?? '#1A1A1A', '#FFFFFF', 4, 16)];
  }
}
export function planElement(el: Element, bg: string, width: number): PlanNode {
  const align = 'style' in el && 'align' in el.style ? el.style.align : undefined;
  return {
    k: 'frame', name: `${el.guardrails.locked ? 'Locked: ' : ''}${el.name ?? el.type}`, dir: 'V', gap: el.type === 'text' ? 12 : 4, pad: [0, 0, el.type === 'spacer' ? 0 : 16, 0], align: align ?? (el.type === 'image' || el.type === 'video' ? 'center' : 'left'),
    data: { galley: 'element', id: String(el.id), el: JSON.stringify(el), bg, width: String(width) },
    ...(el.guardrails.locked ? { locked: true } : {}), ...(el.visible ? {} : { hidden: true }), children: planParts(el, bg, width),
  };
}
export function planModule(def: ModuleDef, libraryId: string): Extract<PlanNode, { k: 'frame' }> {
  const bg = def.style.background ?? '#FFFFFF', px = def.style.paddingX ?? 32, py = def.style.paddingY ?? 24, inner = EMAIL_WIDTH - px * 2;
  const elements = def.rows.flatMap((r) => r.columns.flatMap((c) => c.elements)).map((e) => ({ id: e.id, name: e.name ?? e.type, hideable: Boolean(e.guardrails.hideable), hidden: !e.visible }));
  return {
    k: 'frame', name: def.name, dir: 'V', width: EMAIL_WIDTH, fill: bg, pad: [py, px, Math.max(0, py - 16), px], gap: 0,
    data: { galley: 'module', key: def.key, version: String(def.version), library: libraryId, bg, elements: JSON.stringify(elements) },
    children: def.rows.map((r) => {
      const n = r.columns.length, gap = n > 1 ? 16 : 0, usable = inner - gap * (n - 1);
      return { k: 'frame', name: 'Row', data: { galley: 'layout' }, dir: 'H', gap, children: r.columns.map((c): PlanNode => { const w = Math.floor((usable * c.width) / 100); return { k: 'frame', name: 'Column', data: { galley: 'layout' }, dir: 'V', width: w, gap: 0, children: c.elements.map((e) => planElement(e, bg, w)) }; }) };
    }),
  };
}

// ---------- Read: layers -> facts ----------
interface Facts {
  visible: boolean; align?: Align; blocks?: { index: number; content: RichBlock[]; size?: number }[];
  color?: string; background?: string; accentColor?: string; size?: number; radius?: number; url?: string; image?: string; w?: number; h?: number; alt?: string;
  fields?: Record<string, string>; social?: { index: number; label: string; url?: string }[];
}
const obj = (v: unknown): Record<string, unknown> | undefined => (typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : undefined);
export function solidHex(fills: unknown): string | undefined {
  if (!Array.isArray(fills)) return undefined;
  const f = [...fills].reverse().map(obj).find((x) => x && x.visible !== false), c = f?.type === 'SOLID' ? obj(f.color) : undefined;
  return c ? `#${(['r', 'g', 'b'] as const).map((k) => Math.round(Number(c[k]) * 255).toString(16).padStart(2, '0')).join('').toUpperCase()}` : undefined;
}
export function imageHash(fills: unknown): string | undefined {
  if (!Array.isArray(fills)) return undefined;
  const h = fills.map(obj).find((x) => x?.type === 'IMAGE' && x.visible !== false)?.imageHash;
  return typeof h === 'string' ? h : undefined;
}
const aligned = (v: unknown): Align | undefined => (v === 'LEFT' ? 'left' : v === 'CENTER' ? 'center' : v === 'RIGHT' ? 'right' : undefined);
const FIELDS = ['fills', 'fontName', 'fontSize', 'textDecoration', 'hyperlink', 'listOptions'] as const;
const segments = (n: NodeLike): TextSegment[] => n.getStyledTextSegments?.([...FIELDS]) ?? [];
const text = (n: NodeLike) => (n.characters ?? '').replace(/\u2028/g, '\n');
const urlOf = (s: TextSegment) => { const h = obj(s.hyperlink); return h?.type === 'URL' && typeof h.value === 'string' ? h.value : undefined; };
const size1 = (n: NodeLike) => { const s = new Set(segments(n).map((x) => x.fontSize)); const [v] = s; return s.size === 1 && typeof v === 'number' ? Math.round(v) : undefined; };

function readBlocks(n: NodeLike, base: string, kind: RichBlock | undefined): RichBlock[] {
  const heading = kind?.type === 'heading' ? kind.level : undefined;
  const lines: { runs: Run[]; list?: 'ORDERED' | 'UNORDERED' }[] = [{ runs: [] }];
  for (const s of segments(n)) {
    const style = String(obj(s.fontName)?.style ?? ''), url = urlOf(s), color = solidHex(s.fills), list = obj(s.listOptions)?.type;
    const fmt: Omit<Run, 'text'> = {
      ...(!heading && /bold|black|heavy/i.test(style) ? { bold: true } : {}), ...(/italic|oblique/i.test(style) ? { italic: true } : {}),
      ...(!url && s.textDecoration === 'UNDERLINE' ? { underline: true } : {}), ...(color && color !== base.toUpperCase() ? { color } : {}), ...(url ? { link: { url } } : {}),
    };
    s.characters.split('\n').forEach((part, i) => {
      if (i) lines.push({ runs: [] });
      const line = lines[lines.length - 1]!;
      if (list === 'ORDERED' || list === 'UNORDERED') line.list = list;
      if (!part) return;
      const t = part.replace(/\u2028/g, '\n'), prev = line.runs[line.runs.length - 1];
      if (prev && JSON.stringify({ ...prev, text: '' }) === JSON.stringify({ text: '', ...fmt })) prev.text += t;
      else line.runs.push({ text: t, ...fmt });
    });
  }
  const out: RichBlock[] = [];
  for (const l of lines) {
    if (!l.runs.some((r) => r.text.trim())) continue;
    const last = out[out.length - 1];
    if (l.list) { const ordered = l.list === 'ORDERED'; if (last?.type === 'list' && last.ordered === ordered) last.items.push(l.runs); else out.push({ type: 'list', ordered, items: [l.runs] }); }
    else out.push(heading ? { type: 'heading', level: heading, runs: l.runs } : { type: 'paragraph', runs: l.runs });
  }
  return out;
}
const baseColor = (el: Element, bg: string) => ('style' in el && 'color' in el.style && el.style.color ? el.style.color : isLight(bg) ? '#1A1A1A' : '#FFFFFF');
/** Layers carrying a role, looking through grouping frames but not into layers Galley didn't create. */
function parts(n: NodeLike): NodeLike[] { return (n.children ?? []).flatMap((c) => { const r = c.getPluginData('role'); return r === 'group' ? parts(c) : r ? [c] : []; }); }
/** Finds a descendant with the given role inside Galley-owned layers. */
function findRole(n: NodeLike, target: string): NodeLike | undefined {
  for (const c of n.children ?? []) {
    const r = c.getPluginData('role');
    if (r === target) return c;
    if (r) { const hit = findRole(c, target); if (hit) return hit; }
  }
  return undefined;
}

export function readElement(n: NodeLike, el: Element): Facts {
  const all = parts(n), by = (r: string) => all.find((x) => x.getPluginData('role') === r), f: Facts = { visible: n.visible }, bg = n.getPluginData('bg') || '#FFFFFF';
  const btn = (r: string) => { const b = by(r), l = b?.children?.find((c) => c.getPluginData('role') === 'label'); return { b, l }; };
  switch (el.type) {
    case 'text': {
      const nodes = all.filter((x) => x.getPluginData('role') === 'block'), base = baseColor(el, bg);
      f.blocks = nodes.map((x) => { const index = Number(x.getPluginData('index')), s = size1(x); return { index, content: readBlocks(x, base, el.content[index]), ...(s ? { size: s } : {}) }; });
      const a = new Set(nodes.map((x) => aligned(x.textAlignHorizontal))), [v] = a;
      if (a.size === 1 && v) f.align = v;
      break;
    }
    case 'button': {
      const { b, l } = btn('button'), segs = l ? segments(l) : [], url = segs.map(urlOf).find(Boolean), color = solidHex(segs[0]?.fills), bgc = b && solidHex(b.fills), s = l && size1(l);
      if (l) f.fields = { label: text(l) };
      if (url) f.url = url; if (color) f.color = color; if (bgc) f.background = bgc; if (s) f.size = s;
      if (typeof b?.cornerRadius === 'number') f.radius = Math.round(b.cornerRadius);
      break;
    }
    case 'image': { const i = by('image'); if (i) { const h = imageHash(i.fills); if (h) f.image = h; f.w = Math.round(i.width); f.h = Math.round(i.height); f.alt = i.getPluginData('alt'); if (typeof i.cornerRadius === 'number') f.radius = Math.round(i.cornerRadius); } break; }
    case 'divider': { const d = by('divider'), c = d && solidHex(d.fills); if (d) { if (c) f.color = c; f.h = Math.round(d.height); } break; }
    case 'spacer': { const sp = by('spacer'); if (sp) f.h = Math.round(sp.height); break; }
    case 'social': {
      const row = by('social'), items = (row?.children ?? []).filter((c) => c.getPluginData('role').startsWith('social.'));
      f.social = items.map((x) => {
        const index = Number(x.getPluginData('role').slice(7)), segs = segments(x), url = segs.map(urlOf).find(Boolean);
        return { index, label: text(x), ...(url ? { url } : {}) };
      });
      const colors = new Set(items.map((x) => solidHex(segments(x)[0]?.fills)).filter((c): c is string => Boolean(c)));
      if (colors.size === 1) f.color = [...colors][0];
      break;
    }
    case 'callout': {
      const card = by('callout');
      if (card) {
        const bgc = solidHex(card.fills); if (bgc) f.background = bgc;
        if (typeof card.cornerRadius === 'number') f.radius = Math.round(card.cornerRadius);
        const inner = parts(card), get = (r: string) => inner.find((x) => x.getPluginData('role') === r);
        const acc = get('accent'), accHex = acc && solidHex(acc.fills); if (accHex) f.accentColor = accHex;
        const ey = get('eyebrow'), me = get('metric'), bo = get('body'), tx = [ey, me, bo].filter((x): x is NodeLike => Boolean(x));
        f.fields = { ...(ey ? { eyebrow: text(ey) } : {}), ...(me ? { metric: text(me) } : {}), ...(bo ? { body: text(bo) } : {}) };
        const colors = new Set(tx.map((x) => solidHex(segments(x)[0]?.fills)).filter((c): c is string => Boolean(c)));
        if (colors.size === 1) f.color = [...colors][0];
        const s = bo && size1(bo); if (s) f.size = s;
        const a = new Set(tx.map((x) => aligned(x.textAlignHorizontal))), [v] = a;
        if (a.size === 1 && v) f.align = v;
      }
      break;
    }
    case 'video': {
      const box = by('video'), inner = box ? parts(box) : all;
      const img = inner.find((x) => x.getPluginData('role') === 'image'), play = inner.find((x) => x.getPluginData('role') === 'play');
      const lbl = play?.children?.find((c) => c.getPluginData('role') === 'playLabel');
      if (img) {
        const h = imageHash(img.fills); if (h) f.image = h;
        f.w = Math.round(img.width); f.h = Math.round(img.height); f.alt = img.getPluginData('alt');
        if (typeof img.cornerRadius === 'number') f.radius = Math.round(img.cornerRadius);
      }
      const segs = lbl ? segments(lbl) : [], url = segs.map(urlOf).find(Boolean), bgc = play && solidHex(play.fills);
      if (lbl) f.fields = { playLabel: text(lbl) };
      if (url) f.url = url;
      if (bgc) f.background = bgc;
      break;
    }
    case 'form': { const { l } = btn('submit'); if (l) f.fields = { submit: text(l) }; break; }
    default: f.fields = Object.fromEntries(all.filter((x) => x.getPluginData('role') !== 'note').map((x) => [x.getPluginData('role'), text(x)]));
  }
  return f;
}

// ---------- Diff: facts -> patch ----------
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const allRuns = (blocks: RichBlock[]) => blocks.flatMap((b) => (b.type === 'list' ? b.items.flat() : b.runs));
/** The one color every run carries, if they all carry the same override. */
const uniform = (f: Facts) => { const c = new Set((f.blocks ?? []).flatMap((b) => allRuns(b.content)).map((r) => r.color)), [v] = c; return c.size === 1 ? v : undefined; };
const mapRuns = (b: RichBlock, fn: (r: Run) => Run): RichBlock => (b.type === 'list' ? { ...b, items: b.items.map((i) => i.map(fn)) } : { ...b, runs: b.runs.map(fn) });

export function diffElement(el: Element, before: Facts, now: Facts, note: (message: string) => void): { patch: ElementPatch; image: boolean } {
  const patch: ElementPatch = {}, style: NonNullable<ElementPatch['style']> = {};
  let image = false;
  if (now.visible !== before.visible) patch.visible = now.visible;
  if (now.align && now.align !== before.align) style.align = now.align;
  const field = (k: string) => (now.fields?.[k] !== undefined && now.fields[k] !== before.fields?.[k] ? now.fields[k] : undefined);
  switch (el.type) {
    case 'text': {
      const lift = uniform(now), recolor = lift && lift !== uniform(before) ? lift : undefined;
      if (recolor) style.color = recolor;
      const strip = (b: RichBlock[]) => (recolor ? b.map((x) => mapRuns(x, ({ color: _c, ...r }) => r)) : b);
      const old = before.blocks ?? [], cur = now.blocks ?? [], links = allRuns(el.content).filter((r) => r.link);
      const same = (b: (typeof cur)[number]) => { const o = old.find((x) => x.index === b.index); return Boolean(o) && eq(strip(o!.content), strip(b.content)); };
      if (cur.length !== old.length || cur.some((b, i) => b.index !== old[i]!.index || !same(b))) {
        patch.content = cur.flatMap((b) => (same(b) && el.content[b.index] ? strip([el.content[b.index]!]) : strip(b.content).map((x) => mapRuns(x, (r) => {
          // Figma can't hold tracking, so put it back on links that kept their address.
          const was = r.link && links.find((l) => l.link!.url === r.link!.url);
          return was ? { ...r, link: was.link! } : r;
        }))));
        const lost = links.filter((l) => isScripted(l.link!.url) && !allRuns(patch.content!).some((r) => r.link?.url === l.link!.url));
        if (lost.length) {
          for (const l of lost) patch.content = patch.content.map((b) => mapRuns(b, (r) => (!r.link && r.text === l.text ? { ...r, underline: undefined, link: l.link! } : r)));
          const gone = lost.filter((l) => !allRuns(patch.content!).some((r) => r.link?.url === l.link!.url));
          if (gone.length) note(`${gone.map((l) => `"${l.text}"`).join(', ')} used a link your email platform fills in. The text changed, so check that link in Galley.`);
        }
      }
      const sizes = new Set(cur.map((b) => b.size)), [s] = sizes;
      if (cur.some((b) => b.size !== old.find((o) => o.index === b.index)?.size)) { if (sizes.size === 1 && s) style.fontSize = s; else note('This text mixes font sizes. Use one size for the whole text; the size change was left out.'); }
      break;
    }
    case 'button': {
      const l = field('label'); if (l !== undefined) patch.label = l;
      if (now.url !== before.url) { if (isScripted(el.url)) note('This button uses a link your email platform fills in, so its link can only be changed in Galley.'); else if (now.url) patch.url = now.url; else note('The button link was removed in Figma. The original link was kept.'); }
      if (now.color && now.color !== before.color) style.color = now.color;
      if (now.background && now.background !== before.background) style.background = now.background;
      if (!now.background && before.background) note('Buttons need a solid color. The original color was kept.');
      if (now.size && now.size !== before.size) style.fontSize = now.size;
      if (now.radius !== undefined && now.radius !== before.radius) style.radius = now.radius;
      break;
    }
    case 'image':
      if (now.image && now.image !== before.image) { image = true; patch.width = now.w!; patch.height = now.h!; if (now.alt === before.alt) note('The picture changed but its alternative text did not. Select the image and update the description.'); }
      else if (!now.image && before.image) note('The picture was removed. The original image was kept.');
      else if (now.w && now.h && (Math.abs(now.w - before.w!) > 1 || Math.abs(now.h - before.h!) > 1)) { patch.width = now.w; patch.height = now.h; }
      if (now.alt !== undefined && now.alt !== before.alt) patch.alt = now.alt;
      if (now.radius !== undefined && now.radius !== before.radius) style.radius = now.radius;
      break;
    case 'divider':
      if (now.color && now.color !== before.color) style.color = now.color;
      if (now.h && now.h !== before.h) style.thickness = now.h;
      break;
    case 'spacer':
      if (now.h !== undefined && now.h !== before.h) patch.height = Math.max(1, now.h);
      break;
    case 'social': {
      const old = before.social ?? [], cur = now.social ?? [];
      if (!cur.length && old.length) { note('At least one social link is required. The original links were kept.'); }
      else if (!eq(cur, old)) {
        const next = cur.flatMap((item) => {
          const src = el.links[item.index], prev = old.find((o) => o.index === item.index);
          if (!src) return [];
          const out = { ...src };
          if (prev && item.label !== prev.label) out.label = item.label;
          if (prev && item.url !== prev.url) {
            if (isScripted(src.url)) note(`${SOCIAL_LABELS[src.network]} uses a link your email platform fills in, so its link can only be changed in Galley.`);
            else if (item.url) out.url = item.url;
            else note(`The ${SOCIAL_LABELS[src.network]} link was removed in Figma. The original link was kept.`);
          }
          return [out];
        });
        if (next.length && !eq(next, el.links)) patch.links = next;
      }
      if (now.color && now.color !== before.color) style.color = now.color;
      break;
    }
    case 'callout': {
      const ey = field('eyebrow'); if (ey !== undefined) patch.eyebrow = ey;
      const me = field('metric'); if (me !== undefined) patch.metric = me;
      const bo = field('body'); if (bo !== undefined) patch.body = bo;
      if (now.color && now.color !== before.color) style.color = now.color;
      if (now.background && now.background !== before.background) style.background = now.background;
      if (!now.background && before.background) note('Callout cards need a solid background color. The original background was kept.');
      if (now.accentColor && now.accentColor !== before.accentColor) style.accentColor = now.accentColor;
      if (now.size && now.size !== before.size) style.fontSize = now.size;
      if (now.radius !== undefined && now.radius !== before.radius) style.radius = now.radius;
      break;
    }
    case 'video': {
      if (now.image && now.image !== before.image) { image = true; patch.width = now.w!; patch.height = now.h!; if (now.alt === before.alt) note('The thumbnail changed but its alternative text did not. Select the image and update the description.'); }
      else if (!now.image && before.image) note('The thumbnail was removed. The original thumbnail was kept.');
      else if (now.w && now.h && (Math.abs(now.w - before.w!) > 1 || Math.abs(now.h - before.h!) > 1)) { patch.width = now.w; patch.height = now.h; }
      if (now.alt !== undefined && now.alt !== before.alt) patch.alt = now.alt;
      const pl = field('playLabel'); if (pl !== undefined) patch.playLabel = pl;
      if (now.url !== before.url) { if (isScripted(el.videoUrl)) note('This video uses a link your email platform fills in, so its link can only be changed in Galley.'); else if (now.url) patch.videoUrl = now.url; else note('The video link was removed in Figma. The original link was kept.'); }
      if (now.background && now.background !== before.background) style.buttonColor = now.background;
      if (!now.background && before.background) note('Video play bars need a solid color. The original color was kept.');
      if (now.radius !== undefined && now.radius !== before.radius) style.radius = now.radius;
      break;
    }
    case 'table': {
      const c = field('caption'); if (c !== undefined) patch.caption = c;
      if (el.headers.some((_, i) => field(`header.${i}`) !== undefined)) patch.headers = el.headers.map((x, i) => now.fields?.[`header.${i}`] ?? x);
      if (el.rows.some((r, y) => r.some((_, x) => field(`row.${y}.${x}`) !== undefined))) patch.rows = el.rows.map((r, y) => r.map((v, x) => now.fields?.[`row.${y}.${x}`] ?? v));
      break;
    }
    case 'custom': { const v = Object.fromEntries(el.variables.flatMap((x) => { const t = field(`var.${x.key}`); return t === undefined ? [] : [[x.key, t]]; })); if (Object.keys(v).length) patch.variables = v; break; }
    case 'accordion': if (el.items.some((_, i) => field(`item.${i}.title`) !== undefined || field(`item.${i}.body`) !== undefined)) patch.items = el.items.map((x, i) => ({ title: now.fields?.[`item.${i}.title`] ?? x.title, body: now.fields?.[`item.${i}.body`] ?? x.body })); break;
    case 'carousel': if (el.slides.some((_, i) => field(`slide.${i}`) !== undefined)) patch.slides = el.slides.map((x, i) => ({ ...x, caption: now.fields?.[`slide.${i}`] ?? x.caption ?? '' })); break;
    case 'form': { const s = field('submit'); if (s !== undefined) patch.submitLabel = s; break; }
  }
  if (Object.keys(style).length) patch.style = style;
  return { patch, image };
}

// ---------- Whole-tree read ----------
const parse = <T>(s: string): T | undefined => { try { return s ? (JSON.parse(s) as T) : undefined; } catch { return undefined; } };
export interface TreeReading extends Reading { /** Locked layers someone changed. They are put back, never exported. */ tampered: string[] }

export function readModules(modules: readonly NodeLike[]): TreeReading {
  const out: TreeReading = { modules: [], notices: [], images: [], nodes: {}, libraryId: modules[0]?.getPluginData('library') ?? '', tampered: [] };
  const say = (level: Notice['level'], message: string, node: string) => out.notices.push({ level, message, node });
  modules.forEach((m, order) => {
    const result: FigmaModuleExport = { key: m.getPluginData('key'), version: Number(m.getPluginData('version')), elements: [], order }, seen = new Set<number>();
    out.nodes[String(order)] = m.id;
    if (solidHex(m.fills) !== m.getPluginData('bg').toUpperCase()) say('info', `The background of ${m.name} changed. Set module backgrounds in Galley; this change was left out.`, m.id);
    const element = (n: NodeLike) => {
      const el = parse<Element>(n.getPluginData('el')), before = parse<Facts>(n.getPluginData('snap'));
      if (!el || !before) return say('blocked', `${n.name} lost its Galley data. Insert ${m.name} again.`, n.id);
      if (seen.has(el.id)) return say('info', `${n.name} is a copy of another element. Copies are dropped on export.`, n.id);
      seen.add(el.id); out.nodes[`${order}:${el.id}`] = n.id;
      for (const x of strangers(n)) say('info', `"${x.name}" was added in Figma and is not part of the module. It will be dropped on export.`, x.id);
      if (n.visible && !eq(el, null) && (('url' in el && el.url && isScripted(el.url)) || (el.type === 'video' && isScripted(el.videoUrl)))) say('info', `${n.name} has a non-standard link that your email platform fills in. Edit it in Galley.`, n.id);
      if (n.visible && !el.guardrails.locked && ((el.type === 'text' && allRuns(el.content).some((r) => r.link && isScripted(r.link.url))) || (el.type === 'social' && el.links.some((l) => isScripted(l.url))))) say('info', `${n.name} contains a non-standard link that your email platform fills in. Edit it in Galley.`, n.id);
      const now = readElement(n, el);
      if (el.guardrails.locked) {
        if (!eq(now, before)) { out.tampered.push(n.id); say('blocked', `${n.name.replace(/^Locked: /, '')} is locked. Your change was not exported and the original was restored.`, n.id); }
        return;
      }
      const d = diffElement(el, before, now, (msg) => say('info', `${n.name}: ${msg}`, n.id));
      if (d.image) { const pic = findRole(n, 'image')!; out.images.push({ order, elementId: el.id, node: pic.id, name: n.name, ...(el.type === 'video' ? { field: 'thumbnailSrc' as const } : {}) }); }
      if (Object.keys(d.patch).length || d.image) result.elements.push({ id: el.id, patch: d.patch });
    };
    const walk = (n: NodeLike) => (n.children ?? []).forEach((c) => {
      const kind = c.getPluginData('galley');
      if (kind === 'element') element(c); else if (kind === 'layout') walk(c);
      else say('info', `"${c.name}" was added in Figma and is not part of the module. It will be dropped on export.`, c.id);
    });
    walk(m);
    for (const e of parse<{ id: number; name: string; hideable: boolean; hidden: boolean }[]>(m.getPluginData('elements')) ?? []) {
      if (seen.has(e.id) || e.hidden) continue;
      if (e.hideable) { result.elements.push({ id: e.id, patch: { visible: false } }); say('info', `${e.name} was deleted from ${m.name}. It will be hidden in the draft.`, m.id); }
      else say('info', `${e.name} was deleted from ${m.name}, but it must stay. The draft keeps the original.`, m.id);
    }
    out.modules.push(result);
  });
  return out;
}
function strangers(n: NodeLike): NodeLike[] { return (n.children ?? []).flatMap((c) => (c.getPluginData('role') ? (c.type === 'TEXT' ? [] : strangers(c)) : [c])); }

// ---------- New module from an auto-layout component ----------
const auto = (n: NodeLike) => n.layoutMode === 'HORIZONTAL' || n.layoutMode === 'VERTICAL';
const isButton = (n: NodeLike) => Boolean(solidHex(n.fills)) && auto(n) && n.children?.length === 1 && n.children[0]!.type === 'TEXT' && n.height <= 80;
export function componentToModule(root: NodeLike): { module: ModuleDef; notices: Notice[]; images: PendingImage[] } | { error: string } {
  if (!['COMPONENT', 'INSTANCE'].includes(root.type)) return { error: 'Select one component or instance.' };
  if (!auto(root)) return { error: 'The component needs horizontal or vertical auto layout.' };
  const notices: Notice[] = [], images: PendingImage[] = [], bg = solidHex(root.fills) ?? '#FFFFFF';
  let id = 0;
  const convert = (n: NodeLike): Element[] => {
    if (!n.visible) return [];
    const base = { id: ++id, name: n.name, visible: true, guardrails: {} };
    if (n.type === 'TEXT') {
      const color = solidHex(segments(n)[0]?.fills) ?? '#1A1A1A', s = size1(n) ?? 16, align = aligned(n.textAlignHorizontal);
      const content = readBlocks(n, color, s >= 20 ? { type: 'heading', level: s >= 28 ? 1 : 2, runs: [] } : undefined);
      if (!content.length) return [];
      return [{ ...base, type: 'text', content, style: { color, fontSize: s, ...(align ? { align } : {}) } }];
    }
    if (isButton(n)) {
      const t = n.children![0]!, segs = segments(t), url = segs.map(urlOf).find(Boolean);
      if (!url) notices.push({ level: 'blocked', message: `"${text(t)}" has no link. Add one to the button text in Figma, then try again.`, node: n.id });
      return [{ ...base, type: 'button', label: text(t), url: url ?? '', style: { background: solidHex(n.fills)!, color: solidHex(segs[0]?.fills) ?? '#FFFFFF', fontSize: size1(t) ?? 16, ...(typeof n.cornerRadius === 'number' ? { radius: Math.min(40, Math.round(n.cornerRadius)) } : {}) } }];
    }
    if (imageHash(n.fills)) { images.push({ order: 0, elementId: base.id, node: n.id, name: n.name }); return [{ ...base, type: 'image', src: '', alt: n.name, width: Math.round(n.width), height: Math.round(n.height), style: {} }]; }
    if ((n.type === 'LINE' || n.type === 'RECTANGLE') && n.height <= 12) return [{ ...base, type: 'divider', style: { color: solidHex(n.fills) ?? '#D9DEE5', thickness: Math.max(1, Math.round(n.height)) } }];
    if (n.type === 'FRAME' && !n.children?.length && !solidHex(n.fills) && !imageHash(n.fills) && Math.round(n.height) >= 4 && Math.round(n.height) <= 160) return [{ ...base, type: 'spacer', height: Math.round(n.height) }];
    if (n.children?.length) return n.children.flatMap(convert);
    notices.push({ level: 'info', message: `"${n.name}" (${n.type.toLowerCase()}) has no match in Galley and was left out.`, node: n.id });
    return [];
  };
  type Row = ModuleDef['rows'][number];
  const columns = (n: NodeLike): Row[] => {
    const kids = (n.children ?? []).filter((c) => c.visible);
    if (kids.length > 4) { notices.push({ level: 'info', message: `"${n.name}" has ${kids.length} columns. Galley allows four, so they were stacked.`, node: n.id }); return kids.flatMap(single); }
    const total = kids.reduce((s, c) => s + c.width, 0) || 1;
    const cols = kids.map((c) => ({ width: Math.max(5, Math.round((c.width / total) * 100)), elements: convert(c) })).filter((c) => c.elements.length);
    return cols.length ? [{ columns: cols }] : [];
  };
  const single = (n: NodeLike): Row[] => { const elements = convert(n); return elements.length ? [{ columns: [{ width: 100, elements }] }] : []; };
  const rows = root.layoutMode === 'HORIZONTAL' ? columns(root) : (root.children ?? []).flatMap((c) => (c.layoutMode === 'HORIZONTAL' && !isButton(c) ? columns(c) : single(c)));
  if (!rows.length) return { error: 'Galley found no text, buttons, images or dividers in this component.' };
  const key = root.name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'figma_module';
  return { notices, images, module: { key, name: root.name, category: 'figma', rationale: 'Created from a Figma component. Describe what it is for before publishing.', role: 'content', channels: ['email'], version: 1, updatePolicy: 'optional', style: { background: bg }, variations: [], rows } };
}
