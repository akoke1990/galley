import { ModuleDef, elementsOf, type Element, type ModuleStyle, type RichBlock, type Run, type SocialLink, type SocialNetwork } from '@galley/ast';
import { CompileError } from './dialects.js';
import { readMarkup, type ElNode, type Node } from './markup.js';

export interface ImportHtmlModuleInput {
  html: string;
  key: string;
  name: string;
  category?: string;
  role?: 'header' | 'content' | 'footer';
  channels?: ('email' | 'landing_page' | 'signature')[];
}

export interface ImportHtmlModuleResult {
  def: ModuleDef;
  /** What was left out or changed, in plain words. */
  warnings: string[];
}
type Note = (what: string) => void;

const NAMED_COLORS: Record<string, string> = {
  white: '#FFFFFF', black: '#000000', red: '#FF0000', green: '#008000', blue: '#0000FF',
  navy: '#000080', gray: '#808080', grey: '#808080', silver: '#C0C0C0', yellow: '#FFFF00', orange: '#FFA500',
};

// ---------- Style & value helpers ----------
function parseStyle(raw: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw) return out;
  for (const part of raw.split(';')) {
    const idx = part.indexOf(':');
    if (idx <= 0) continue;
    out[part.slice(0, idx).trim().toLowerCase()] = part.slice(idx + 1).trim();
  }
  return out;
}

function toHex(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const s = raw.trim().replace(/!important$/i, '').trim().toLowerCase();
  const h6 = /^#([0-9a-f]{6})$/.exec(s);
  if (h6) return `#${h6[1]!.toUpperCase()}`;
  const h3 = /^#([0-9a-f]{3})$/.exec(s);
  if (h3) return `#${[...h3[1]!].map((c) => c + c).join('').toUpperCase()}`;
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(s);
  if (rgb) {
    const hex = [rgb[1], rgb[2], rgb[3]].map((n) => Math.max(0, Math.min(255, Number(n))).toString(16).padStart(2, '0')).join('');
    return `#${hex.toUpperCase()}`;
  }
  return NAMED_COLORS[s];
}

const parsePx = (raw: string | undefined): number | undefined => {
  if (!raw) return undefined;
  const m = /(\d+(?:\.\d+)?)\s*(?:px)?/i.exec(raw.trim());
  return m ? Math.round(Number(m[1])) : undefined;
};
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
const parseAlign = (raw: string | undefined): 'left' | 'center' | 'right' | undefined => {
  const v = raw?.trim().toLowerCase();
  return v === 'left' || v === 'center' || v === 'right' ? v : undefined;
};
const collapseWs = (s: string) => s.replace(/\s+/g, ' ').trim();

function nodeText(n: Node): string {
  if (n.kind === 'text') return n.text;
  if (n.tag === 'br') return '\n';
  return n.children.map(nodeText).join('');
}
/** The text of a node that becomes part of the module. */
function take(n: Node): string {
  const mark = (x: Node) => { if (x.kind === 'text') x.used = true; else x.children.forEach(mark); };
  mark(n);
  return collapseWs(nodeText(n));
}

function parsePadding(raw: string | undefined): { y?: number; x?: number } {
  if (!raw) return {};
  const vals = raw.trim().split(/\s+/).map((p) => parsePx(p)).filter((v): v is number => v !== undefined);
  if (vals.length === 1) return { y: clamp(vals[0]!, 0, 96), x: clamp(vals[0]!, 0, 96) };
  if (vals.length === 2) return { y: clamp(vals[0]!, 0, 96), x: clamp(vals[1]!, 0, 96) };
  if (vals.length >= 3) return { y: clamp(vals[0]!, 0, 96), x: clamp(vals[1]!, 0, 96) };
  return {};
}

function detectSocialNetwork(url: string, label: string, nameHint?: string): SocialNetwork | undefined {
  const hint = (nameHint ?? '').toLowerCase();
  if (hint.includes('linkedin')) return 'linkedin';
  if (hint === 'x' || hint.includes('twitter')) return 'x';
  if (hint.includes('github')) return 'github';
  if (hint.includes('youtube')) return 'youtube';
  if (hint.includes('instagram')) return 'instagram';
  if (hint.includes('facebook')) return 'facebook';
  if (hint.includes('web')) return 'website';
  const target = `${url} ${label}`.toLowerCase();
  if (/linkedin\.com|\blinkedin\b/.test(target)) return 'linkedin';
  if (/twitter\.com|x\.com|\btwitter\b/.test(target)) return 'x';
  if (/github\.com|\bgithub\b/.test(target)) return 'github';
  if (/youtube\.com|youtu\.be|\byoutube\b/.test(target)) return 'youtube';
  if (/instagram\.com|\binstagram\b/.test(target)) return 'instagram';
  if (/facebook\.com|fb\.com|\bfacebook\b/.test(target)) return 'facebook';
  return undefined;
}

// ---------- Rich text extraction ----------
interface RunMarks { bold?: boolean; italic?: boolean; underline?: boolean; color?: string; link?: string }

function collectRuns(nodes: Node[], marks: RunMarks = {}): Run[] {
  const out: Run[] = [];
  const pushText = (raw: string, m: RunMarks) => {
    if (!raw) return;
    const run: Run = {
      text: raw,
      ...(m.bold ? { bold: true } : {}),
      ...(m.italic ? { italic: true } : {}),
      ...(m.underline ? { underline: true } : {}),
      ...(m.color ? { color: m.color } : {}),
      ...(m.link ? { link: { url: m.link } } : {}),
    };
    const prev = out.at(-1);
    if (prev && prev.bold === run.bold && prev.italic === run.italic && prev.underline === run.underline && prev.color === run.color && prev.link?.url === run.link?.url) {
      prev.text += run.text;
    } else {
      out.push(run);
    }
  };

  for (const n of nodes) {
    if (n.kind === 'text') {
      n.used = true;
      const normalized = n.text.replace(/\s+/g, ' ');
      if (normalized) pushText(normalized, marks);
      continue;
    }
    if (n.tag === 'br') { pushText('\n', marks); continue; }
    const st = parseStyle(n.attrs.style);
    const next: RunMarks = { ...marks };
    if (n.tag === 'strong' || n.tag === 'b' || st['font-weight'] === 'bold' || Number(st['font-weight']) >= 600) next.bold = true;
    if (n.tag === 'em' || n.tag === 'i' || st['font-style'] === 'italic') next.italic = true;
    if (n.tag === 'u' || st['text-decoration']?.includes('underline')) next.underline = true;
    const c = toHex(st.color ?? n.attrs.color);
    if (c) next.color = c;
    if (n.tag === 'a' && n.attrs.href) { n.used = true; next.link = n.attrs.href; }
    for (const r of collectRuns(n.children, next)) out.push(r);
  }
  return trimRuns(out);
}

function trimRuns(runs: Run[]): Run[] {
  const copy = runs.map((r) => ({ ...r }));
  while (copy.length && !copy[0]!.text.trim()) copy.shift();
  while (copy.length && !copy.at(-1)!.text.trim()) copy.pop();
  if (copy.length) {
    copy[0]!.text = copy[0]!.text.trimStart();
    copy.at(-1)!.text = copy.at(-1)!.text.trimEnd();
  }
  return copy.filter((r) => r.text.length > 0);
}

function extractRichBlocks(nodes: Node[]): RichBlock[] {
  const blocks: RichBlock[] = [];
  let inlineBuf: Node[] = [];
  const flushInline = () => {
    if (!inlineBuf.length) return;
    const runs = collectRuns(inlineBuf);
    inlineBuf = [];
    if (runs.length) blocks.push({ type: 'paragraph', runs });
  };

  for (const n of nodes) {
    if (n.kind === 'text') { inlineBuf.push(n); continue; }
    if (/^h[1-6]$/.test(n.tag)) {
      flushInline();
      const level = Math.min(3, Number(n.tag[1])) as 1 | 2 | 3;
      const runs = collectRuns(n.children);
      if (runs.length) blocks.push({ type: 'heading', level, runs });
    } else if (n.tag === 'p' || n.tag === 'div') {
      flushInline();
      const nested = extractRichBlocks(n.children);
      blocks.push(...nested);
    } else if (n.tag === 'ul' || n.tag === 'ol') {
      flushInline();
      const items = n.children
        .filter((c): c is ElNode => c.kind === 'element' && c.tag === 'li')
        .map((li) => collectRuns(li.children))
        .filter((r) => r.length > 0);
      if (items.length) blocks.push({ type: 'list', ordered: n.tag === 'ol', items });
    } else {
      inlineBuf.push(n);
    }
  }
  flushInline();
  return blocks;
}

const findAll = (root: ElNode, pred: (n: ElNode) => boolean): ElNode[] => {
  const out: ElNode[] = [];
  const walk = (n: ElNode) => {
    if (pred(n)) out.push(n);
    for (const c of n.children) if (c.kind === 'element') walk(c);
  };
  walk(root);
  return out;
};

const findFirst = (root: ElNode, tag: string): ElNode | undefined => findAll(root, (n) => n.tag === tag)[0];

// ---------- Element builders with sensible default guardrails ----------
function makeTextEl(id: number, content: RichBlock[], style: { color?: string; fontSize?: number; align?: 'left' | 'center' | 'right'; lineHeight?: number }, name?: string): Element {
  const charLen = content.reduce((sum, b) => sum + (b.type === 'list' ? b.items.flat() : b.runs).reduce((s, r) => s + r.text.length, 0), 0);
  return {
    id,
    type: 'text',
    ...(name ? { name } : {}),
    visible: true,
    content,
    style,
    guardrails: { maxChars: Math.max(200, Math.ceil(charLen * 1.5)) },
  };
}

function makeButtonEl(id: number, label: string, url: string, style: { background?: string; color?: string; fontSize?: number; radius?: number; align?: 'left' | 'center' | 'right' }): Element {
  return {
    id,
    type: 'button',
    name: 'Button',
    visible: true,
    label,
    url,
    style,
    guardrails: { maxChars: Math.max(48, label.length + 12) },
  };
}

function makeImageEl(id: number, src: string, alt: string, width: number, height: number, extra: { url?: string; align?: 'left' | 'center' | 'right'; radius?: number }): Element {
  return {
    id,
    type: 'image',
    name: 'Image',
    visible: true,
    src,
    alt,
    width: clamp(width, 1, 4000),
    height: clamp(height, 1, 4000),
    ...(extra.url ? { url: extra.url } : {}),
    style: { ...(extra.align ? { align: extra.align } : {}), ...(extra.radius !== undefined ? { radius: clamp(extra.radius, 0, 40) } : {}) },
    guardrails: { requireAlt: true, hideable: true },
  };
}

/** Where a button goes. One without a link gets a stand-in, which release checks refuse until someone replaces it. */
function linkOf(n: ElNode, note: Note): string {
  const url = n.attrs.href?.trim();
  n.used = true;
  if (!url) note('A button has no link. It points to https://example.com until you change it.');
  return url || 'https://example.com';
}

/** Tags with content of their own that a module has no part for. */
const UNSUPPORTED = new Set(['iframe', 'video', 'audio', 'object', 'embed', 'svg', 'canvas', 'form', 'input', 'select', 'textarea']);
/** Names what the markup held and the module does not, so nothing goes missing quietly. */
function noteLeftOut(root: ElNode, note: Note): void {
  const lost: Record<'text' | 'picture' | 'link' | 'background picture', string[]> = { text: [], picture: [], link: [], 'background picture': [] };
  const walk = (n: Node): void => {
    if (n.kind === 'text') { const text = collapseWs(n.text); if (text && !n.used) lost.text.push(text); return; }
    if (n.tag === 'head' || n.tag === 'mj-head') return;
    if (UNSUPPORTED.has(n.tag)) note(`Left out <${n.tag}>. Modules don’t support it.`);
    if ((n.tag === 'img' || n.tag === 'mj-image') && n.attrs.src?.trim() && !n.used) lost.picture.push(n.attrs.src.trim());
    if (n.attrs.href?.trim() && !n.used) lost.link.push(n.attrs.href.trim());
    if (!n.tag.startsWith('mj-')) { const bg = n.attrs.background?.trim() || /url\(([^)]*)\)/i.exec(parseStyle(n.attrs.style)['background-image'] ?? parseStyle(n.attrs.style).background ?? '')?.[1]; if (bg) lost['background picture'].push(bg); }
    n.children.forEach(walk);
  };
  walk(root);
  for (const [what, all] of Object.entries(lost)) {
    for (const x of all.slice(0, 10)) note(`Left out this ${what}: ${x.length > 100 ? `${x.slice(0, 100)}…` : x}`);
    if (all.length > 10) note(`Left out ${all.length - 10} more: ${what}.`);
  }
}

// ---------- MJML importer ----------
function importMjml(root: ElNode, note: Note): { style: ModuleStyle; rows: { columns: { width: number; elements: Element[] }[] }[] } {
  const sections = findAll(root, (n) => n.tag === 'mj-section');
  const modStyle: ModuleStyle = {};
  let nextId = 1;

  const convertMjEl = (node: ElNode): Element | null => {
    switch (node.tag) {
      case 'mj-text': {
        const blocks = extractRichBlocks(node.children);
        if (!blocks.length) return null;
        const color = toHex(node.attrs.color);
        const fontSize = parsePx(node.attrs['font-size']);
        const align = parseAlign(node.attrs.align);
        const rawLh = node.attrs['line-height'];
        const lhNum = rawLh ? (/px$/i.test(rawLh) && fontSize ? Number((parsePx(rawLh)! / fontSize).toFixed(2)) : Number.parseFloat(rawLh)) : undefined;
        const lineHeight = lhNum && Number.isFinite(lhNum) && lhNum >= 1 && lhNum <= 3 ? lhNum : undefined;
        return makeTextEl(nextId++, blocks, {
          ...(color ? { color } : {}),
          ...(fontSize ? { fontSize: clamp(fontSize, 8, 96) } : {}),
          ...(align ? { align } : {}),
          ...(lineHeight ? { lineHeight } : {}),
        }, blocks[0]?.type === 'heading' ? 'Heading' : 'Body');
      }
      case 'mj-button': {
        const label = take(node) || 'Learn more', url = linkOf(node, note);
        const background = toHex(node.attrs['background-color']);
        const color = toHex(node.attrs.color);
        const fontSize = parsePx(node.attrs['font-size']);
        const radius = parsePx(node.attrs['border-radius']);
        const align = parseAlign(node.attrs.align);
        return makeButtonEl(nextId++, label, url, {
          ...(background ? { background } : {}),
          ...(color ? { color } : {}),
          ...(fontSize ? { fontSize: clamp(fontSize, 8, 96) } : {}),
          ...(radius !== undefined ? { radius: clamp(radius, 0, 40) } : {}),
          ...(align ? { align } : {}),
        });
      }
      case 'mj-image': {
        const src = node.attrs.src?.trim();
        if (!src) { note('Left out an <mj-image> with no src.'); return null; }
        const alt = node.attrs.alt ?? '';
        node.used = true;
        if (!alt.trim()) note('A picture has no alt text.');
        const width = parsePx(node.attrs.width) ?? 600;
        const height = parsePx(node.attrs.height) ?? Math.round(width * 0.5);
        const align = parseAlign(node.attrs.align);
        const radius = parsePx(node.attrs['border-radius']);
        return makeImageEl(nextId++, src, alt, width, height, {
          ...(node.attrs.href?.trim() ? { url: node.attrs.href.trim() } : {}),
          ...(align ? { align } : {}),
          ...(radius !== undefined ? { radius } : {}),
        });
      }
      case 'mj-divider': {
        const color = toHex(node.attrs['border-color']);
        const thickness = parsePx(node.attrs['border-width']);
        return {
          id: nextId++,
          type: 'divider',
          name: 'Divider',
          visible: true,
          style: { ...(color ? { color } : {}), ...(thickness ? { thickness: clamp(thickness, 1, 12) } : {}) },
          guardrails: {},
        };
      }
      case 'mj-spacer': {
        const height = clamp(parsePx(node.attrs.height) ?? 24, 4, 160);
        return { id: nextId++, type: 'spacer', name: 'Spacer', visible: true, height, guardrails: {} };
      }
      case 'mj-social': {
        const links: SocialLink[] = [];
        for (const ch of node.children) {
          if (ch.kind !== 'element' || ch.tag !== 'mj-social-element') continue;
          const url = ch.attrs.href?.trim();
          if (!url) continue;
          if (links.length === 10) break;
          const label = take(ch);
          const network = detectSocialNetwork(url, label, ch.attrs.name) ?? 'website';
          ch.used = true;
          links.push({ network, url, ...(label ? { label } : {}) });
        }
        if (!links.length) { note('Left out an <mj-social> with no links.'); return null; }
        const align = parseAlign(node.attrs.align);
        const color = toHex(node.attrs.color);
        const iconSize = parsePx(node.attrs['icon-size']);
        return {
          id: nextId++,
          type: 'social',
          name: 'Social links',
          visible: true,
          links,
          style: {
            ...(align ? { align } : {}),
            ...(color ? { color } : {}),
            ...(iconSize ? { iconSize: clamp(iconSize, 16, 40) } : {}),
          },
          guardrails: {},
        };
      }
      default:
        if (node.tag.startsWith('mj-')) note(`Left out <${node.tag}>. Modules don’t support it.`);
        return null;
    }
  };

  const sectionList = sections.length
    ? sections
    : [{ kind: 'element' as const, tag: 'mj-section', attrs: {}, children: findAll(root, (n) => n.tag === 'mj-column').length ? findAll(root, (n) => n.tag === 'mj-column') : [{ kind: 'element' as const, tag: 'mj-column', attrs: {}, children: root.children }] }];

  // Apply first section's container style to ModuleStyle
  const firstSec = sectionList[0]!;
  const secBg = toHex(firstSec.attrs['background-color']);
  if (secBg) modStyle.background = secBg;
  if (firstSec.attrs['background-url']) modStyle.backgroundImage = firstSec.attrs['background-url'];
  if (sectionList.slice(1).some((x) => x.attrs['background-url'] || x.attrs['background-color'])) note('A module has one background, so only the first section’s was kept.');
  if (firstSec.attrs['background-size'] === 'cover' || firstSec.attrs['background-size'] === 'contain') modStyle.backgroundSize = firstSec.attrs['background-size'];
  const pad = parsePadding(firstSec.attrs.padding);
  if (pad.y !== undefined) modStyle.paddingY = pad.y;
  if (pad.x !== undefined) modStyle.paddingX = pad.x;

  const rows: { columns: { width: number; elements: Element[] }[] }[] = [];
  for (const sec of sectionList) {
    const colNodes = sec.children.filter((c): c is ElNode => c.kind === 'element' && c.tag === 'mj-column');
    const colsRaw = colNodes.length ? colNodes : [{ kind: 'element' as const, tag: 'mj-column', attrs: {}, children: sec.children }];
    if (colsRaw.length > 4) note(`A row holds up to 4 columns, so ${colsRaw.length - 4} of ${colsRaw.length} were left out.`);
    const capped = colsRaw.slice(0, 4);
    const defaultW = Math.floor(100 / capped.length);
    const columns = capped.map((col) => {
      const rawW = col.attrs.width?.trim();
      let width = defaultW;
      if (rawW?.endsWith('%')) width = clamp(Math.round(Number.parseFloat(rawW)), 5, 100);
      else if (rawW?.endsWith('px')) width = clamp(Math.round((parsePx(rawW)! / 600) * 100), 5, 100);
      const elements = col.children
        .filter((c): c is ElNode => c.kind === 'element')
        .map(convertMjEl)
        .filter((e): e is Element => e !== null);
      return { width, elements };
    });
    if (columns.some((c) => c.elements.length > 0)) rows.push({ columns });
  }

  return { style: modStyle, rows };
}

// ---------- Raw HTML importer ----------
function isButtonAnchor(a: ElNode, parentTd?: ElNode): { background?: string; color?: string; fontSize?: number; radius?: number; align?: 'left' | 'center' | 'right' } | null {
  const st = parseStyle(a.attrs.style);
  const tdSt = parentTd ? parseStyle(parentTd.attrs.style) : {};
  const bg = toHex(st['background-color'] ?? st.background) ?? (parentTd ? toHex(tdSt['background-color'] ?? parentTd.attrs.bgcolor) : undefined);
  const hasPadding = Boolean(st.padding || st['padding-left'] || st['padding-top'] || tdSt.padding);
  const hasRadius = Boolean(st['border-radius'] || tdSt['border-radius']);
  const isBtnClass = /\b(?:btn|button|cta)\b/i.test(a.attrs.class ?? '');
  if (!bg && !isBtnClass) return null;
  if (!bg && !(hasPadding || hasRadius)) return null;
  // Don't treat a full-width module background td as a button if it has other siblings or very long text
  const label = collapseWs(nodeText(a));
  if (!label || label.length > 64) return null;
  const color = toHex(st.color);
  const fontSize = parsePx(st['font-size']);
  const radius = parsePx(st['border-radius'] ?? tdSt['border-radius']);
  const align = parseAlign(st['text-align'] ?? tdSt['text-align'] ?? parentTd?.attrs.align);
  return {
    ...(bg ? { background: bg } : {}),
    ...(color ? { color } : {}),
    ...(fontSize ? { fontSize: clamp(fontSize, 8, 96) } : {}),
    ...(radius !== undefined ? { radius: clamp(radius, 0, 40) } : {}),
    ...(align ? { align } : {}),
  };
}

function tryExtractSocialRow(node: ElNode, nextId: () => number): Element | null {
  const anchors = findAll(node, (n) => n.tag === 'a' && Boolean(n.attrs.href));
  if (anchors.length < 2) return null;
  // Make sure the container doesn't hold substantial prose beyond link labels
  const totalText = collapseWs(nodeText(node));
  const linkText = collapseWs(anchors.map((a) => nodeText(a)).join(' '));
  if (totalText.length > linkText.length + anchors.length * 4) return null;

  const nets = anchors.map((a) => detectSocialNetwork(a.attrs.href!.trim(), collapseWs(nodeText(a)))), matchedSocial = nets.filter(Boolean).length;
  if (matchedSocial < 1 || matchedSocial < Math.ceil(anchors.length / 2)) return null;
  const links = anchors.slice(0, 10).map((a, i): SocialLink => { const label = take(a); a.used = true; return { network: nets[i] ?? 'website', url: a.attrs.href!.trim(), ...(label ? { label } : {}) }; });
  const st = parseStyle(node.attrs.style);
  const firstSt = parseStyle(anchors[0]!.attrs.style);
  const align = parseAlign(st['text-align'] ?? node.attrs.align);
  const color = toHex(firstSt.color ?? st.color);
  return {
    id: nextId(),
    type: 'social',
    name: 'Social links',
    visible: true,
    links,
    style: { ...(align ? { align } : {}), ...(color ? { color } : {}) },
    guardrails: {},
  };
}

function importRawHtml(root: ElNode, note: Note): { style: ModuleStyle; rows: { columns: { width: number; elements: Element[] }[] }[] } {
  const body = findFirst(root, 'body') ?? root;
  const modStyle: ModuleStyle = {};
  let idSeq = 1;
  const nextId = () => idSeq++;

  // Infer outer container background/padding from outermost wrapper element if available
  const firstEl = body.children.find((c): c is ElNode => c.kind === 'element');
  if (firstEl) {
    const st = parseStyle(firstEl.attrs.style);
    const bg = toHex(st['background-color'] ?? firstEl.attrs.bgcolor);
    if (bg) modStyle.background = bg;
    const pad = parsePadding(st.padding);
    if (pad.y !== undefined) modStyle.paddingY = pad.y;
    if (pad.x !== undefined) modStyle.paddingX = pad.x;
    const borderC = toHex(st['border-color']);
    if (borderC) modStyle.borderColor = borderC;
    const rad = parsePx(st['border-radius']);
    if (rad !== undefined) modStyle.borderRadius = clamp(rad, 0, 40);
  }

  const extractElements = (nodes: Node[], parentTd?: ElNode): Element[] => {
    const out: Element[] = [];
    for (const n of nodes) {
      if (n.kind === 'text') {
        const t = take(n);
        if (t) out.push(makeTextEl(nextId(), [{ type: 'paragraph', runs: [{ text: t }] }], {}));
        continue;
      }
      const st = parseStyle(n.attrs.style);
      // Divider
      if (n.tag === 'hr') {
        const color = toHex(st['border-top-color'] ?? st['border-color'] ?? st['border-top']?.match(/#[0-9a-f]{3,6}\b/i)?.[0]);
        const thickness = parsePx(st['border-top-width'] ?? st['border-top']);
        out.push({ id: nextId(), type: 'divider', name: 'Divider', visible: true, style: { ...(color ? { color } : {}), ...(thickness ? { thickness: clamp(thickness, 1, 12) } : {}) }, guardrails: {} });
        continue;
      }
      // Headings, paragraphs, lists
      if (/^h[1-6]$/.test(n.tag)) {
        const runs = collectRuns(n.children);
        if (runs.length) {
          const level = Math.min(3, Number(n.tag[1])) as 1 | 2 | 3;
          const color = toHex(st.color);
          const fontSize = parsePx(st['font-size']);
          const align = parseAlign(st['text-align'] ?? n.attrs.align);
          out.push(makeTextEl(nextId(), [{ type: 'heading', level, runs }], {
            ...(color ? { color } : {}),
            ...(fontSize ? { fontSize: clamp(fontSize, 8, 96) } : {}),
            ...(align ? { align } : {}),
          }, 'Heading'));
        }
        continue;
      }
      if (n.tag === 'p') {
        // A paragraph containing only a button link or image should emit that element directly
        const meaningful = n.children.filter((c) => c.kind === 'element' || collapseWs(c.text).length > 0);
        if (meaningful.length === 1 && meaningful[0]!.kind === 'element' && meaningful[0]!.tag === 'a') {
          const btn = isButtonAnchor(meaningful[0]!, parentTd);
          if (btn) {
            const a = meaningful[0]!;
            const align = btn.align ?? parseAlign(st['text-align']);
            out.push(makeButtonEl(nextId(), take(a), linkOf(a, note), { ...btn, ...(align ? { align } : {}) }));
            continue;
          }
        }
        const runs = collectRuns(n.children);
        if (runs.length) {
          const color = toHex(st.color);
          const fontSize = parsePx(st['font-size']);
          const align = parseAlign(st['text-align'] ?? n.attrs.align);
          out.push(makeTextEl(nextId(), [{ type: 'paragraph', runs }], {
            ...(color ? { color } : {}),
            ...(fontSize ? { fontSize: clamp(fontSize, 8, 96) } : {}),
            ...(align ? { align } : {}),
          }, 'Paragraph'));
        }
        continue;
      }
      if (n.tag === 'ul' || n.tag === 'ol') {
        const items = n.children
          .filter((c): c is ElNode => c.kind === 'element' && c.tag === 'li')
          .map((li) => collectRuns(li.children))
          .filter((r) => r.length > 0);
        if (items.length) {
          const color = toHex(st.color);
          const fontSize = parsePx(st['font-size']);
          out.push(makeTextEl(nextId(), [{ type: 'list', ordered: n.tag === 'ol', items }], {
            ...(color ? { color } : {}),
            ...(fontSize ? { fontSize: clamp(fontSize, 8, 96) } : {}),
          }, 'List'));
        }
        continue;
      }
      // Direct image
      if (n.tag === 'img') {
        const src = n.attrs.src?.trim();
        if (!src) { note('Left out an <img> with no src.'); continue; }
        const alt = n.attrs.alt ?? '';
        n.used = true;
        if (!alt.trim()) note('A picture has no alt text.');
        const width = parsePx(n.attrs.width ?? st.width) ?? 600;
        const height = parsePx(n.attrs.height ?? st.height) ?? Math.round(width * 0.5);
        const radius = parsePx(st['border-radius']);
        const align = parseAlign(parentTd?.attrs.align);
        out.push(makeImageEl(nextId(), src, alt, width, height, { ...(align ? { align } : {}), ...(radius !== undefined ? { radius } : {}) }));
        continue;
      }
      // Anchor: could be linked image, CTA button, or inline text link
      if (n.tag === 'a') {
        const imgs = n.children.filter((c): c is ElNode => c.kind === 'element' && c.tag === 'img');
        if (imgs.length === 1 && !collapseWs(nodeText(n))) {
          const img = imgs[0]!;
          const src = img.attrs.src?.trim();
          if (src) {
            const imgSt = parseStyle(img.attrs.style);
            const alt = img.attrs.alt ?? '';
            img.used = n.used = true;
            if (!alt.trim()) note('A picture has no alt text.');
            const width = parsePx(img.attrs.width ?? imgSt.width) ?? 600;
            const height = parsePx(img.attrs.height ?? imgSt.height) ?? Math.round(width * 0.5);
            const radius = parsePx(imgSt['border-radius']);
            out.push(makeImageEl(nextId(), src, alt, width, height, { ...(n.attrs.href?.trim() ? { url: n.attrs.href.trim() } : {}), ...(radius !== undefined ? { radius } : {}) }));
          }
          continue;
        }
        const btn = isButtonAnchor(n, parentTd);
        if (btn) {
          out.push(makeButtonEl(nextId(), take(n), linkOf(n, note), btn));
          continue;
        }
        const runs = collectRuns([n]);
        if (runs.length) out.push(makeTextEl(nextId(), [{ type: 'paragraph', runs }], {}));
        continue;
      }
      if (n.tag === 'button') {
        const label = take(n) || 'Submit';
        const bg = toHex(st['background-color'] ?? st.background);
        const color = toHex(st.color);
        const radius = parsePx(st['border-radius']);
        out.push(makeButtonEl(nextId(), label, linkOf(n, note), { ...(bg ? { background: bg } : {}), ...(color ? { color } : {}), ...(radius !== undefined ? { radius: clamp(radius, 0, 40) } : {}) }));
        continue;
      }
      // Social container (<nav>, <div>, <table>)
      if (n.tag === 'nav' || n.tag === 'div' || n.tag === 'table') {
        const socialEl = tryExtractSocialRow(n, nextId);
        if (socialEl) { out.push(socialEl); continue; }
      }
      // Table cell: detect divider td, spacer td, or button td
      if (n.tag === 'td' || n.tag === 'th') {
        const text = collapseWs(nodeText(n));
        const hasChildEls = n.children.some((c) => c.kind === 'element' && c.tag !== 'br');
        if (!text && !hasChildEls) {
          if (st['border-top']) {
            const color = toHex(st['border-top'].match(/#[0-9a-f]{3,6}\b/i)?.[0] ?? st['border-top-color']);
            const thickness = parsePx(st['border-top']);
            out.push({ id: nextId(), type: 'divider', name: 'Divider', visible: true, style: { ...(color ? { color } : {}), ...(thickness ? { thickness: clamp(thickness, 1, 12) } : {}) }, guardrails: {} });
            continue;
          }
          const h = parsePx(n.attrs.height ?? st.height);
          if (h && h >= 4) {
            out.push({ id: nextId(), type: 'spacer', name: 'Spacer', visible: true, height: clamp(h, 4, 160), guardrails: {} });
            continue;
          }
          continue;
        }
        // Check if this td wraps a single <a> button (classic Outlook button table pattern)
        const elChildren = n.children.filter((c) => c.kind === 'element' || collapseWs(c.text).length > 0);
        if (elChildren.length === 1 && elChildren[0]!.kind === 'element' && elChildren[0]!.tag === 'a') {
          const btn = isButtonAnchor(elChildren[0]!, n);
          if (btn) {
            const a = elChildren[0]!;
            out.push(makeButtonEl(nextId(), take(a), linkOf(a, note), btn));
            continue;
          }
        }
        out.push(...extractElements(n.children, n));
        continue;
      }
      // Generic container (table, tbody, thead, tr, div, section, header, footer, main, article, span)
      if (n.tag === 'span') {
        const runs = collectRuns([n]);
        if (runs.length) out.push(makeTextEl(nextId(), [{ type: 'paragraph', runs }], {}));
        continue;
      }
      out.push(...extractElements(n.children, parentTd));
    }
    return out;
  };

  // Detect a multi-column layout row (a <tr> with 2–4 direct content <td> children, excluding social rows)
  const findMultiColTr = (node: ElNode): ElNode | undefined => {
    if (node.tag === 'tr') {
      const tds = node.children.filter((c): c is ElNode => c.kind === 'element' && c.tag === 'td');
      if (tds.length >= 2 && tds.length <= 4) {
        const nonEmpty = tds.filter((td) => collapseWs(nodeText(td)).length > 0 || findAll(td, (x) => x.tag === 'img' || x.tag === 'a').length > 0);
        if (nonEmpty.length >= 2 && !tryExtractSocialRow(node, () => 0)) return node;
      }
    }
    for (const c of node.children) {
      if (c.kind === 'element') {
        const hit = findMultiColTr(c);
        if (hit) return hit;
      }
    }
    return undefined;
  };

  const rows: { columns: { width: number; elements: Element[] }[] }[] = [];
  const multiTr = findMultiColTr(body);
  if (multiTr) {
    // Walk sibling rows in the same table section if present so stacked rows + multi-col rows are all preserved
    const parentOfTr = findAll(body, (n) => n.children.includes(multiTr))[0];
    const siblingTrs = parentOfTr ? parentOfTr.children.filter((c): c is ElNode => c.kind === 'element' && c.tag === 'tr') : [multiTr];
    for (const tr of siblingTrs) {
      const tds = tr.children.filter((c): c is ElNode => c.kind === 'element' && c.tag === 'td');
      if (tds.length >= 2 && tds.length <= 4 && !tryExtractSocialRow(tr, () => 0)) {
        const defaultW = Math.floor(100 / tds.length);
        const cols = tds.map((td) => {
          const rawW = td.attrs.width?.trim() ?? parseStyle(td.attrs.style).width;
          let width = defaultW;
          if (rawW?.endsWith('%')) width = clamp(Math.round(Number.parseFloat(rawW)), 5, 100);
          else if (rawW) {
            const px = parsePx(rawW);
            if (px) width = clamp(Math.round((px / 600) * 100), 5, 100);
          }
          return { width, elements: extractElements(td.children, td) };
        }).filter((c) => c.elements.length > 0);
        if (cols.length) rows.push({ columns: cols });
      } else {
        const els = extractElements(tr.children);
        if (els.length) rows.push({ columns: [{ width: 100, elements: els }] });
      }
    }
  } else {
    const elements = extractElements(body.children);
    if (elements.length) rows.push({ columns: [{ width: 100, elements }] });
  }

  return { style: modStyle, rows };
}

/**
 * Parses raw HTML or MJML into a Zod-verified Galley ModuleDef with auto-detected editable elements
 * and sensible default guardrails. Deterministic and zero external dependencies.
 */
export function importHtmlModule(input: ImportHtmlModuleInput): ImportHtmlModuleResult {
  const seen = new Map<string, number>(), note: Note = (what) => void seen.set(what, (seen.get(what) ?? 0) + 1);
  const rawKey = input.key.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
  const key = rawKey || 'imported_module';
  if (key !== input.key) note(`The module key "${input.key}" became "${key}".`);

  const root = readMarkup(input.html, note);
  const isMjml = /<mj-(?:ml|body|section|column|text|button|image|divider|spacer|social)\b|<mjml\b/i.test(input.html);
  const parsed = isMjml ? importMjml(root, note) : importRawHtml(root, note);
  noteLeftOut(root, note);

  if (!parsed.rows.length) {
    note('Nothing here could be imported, so the module holds a placeholder.');
    parsed.rows.push({
      columns: [{
        width: 100,
        elements: [makeTextEl(1, [{ type: 'paragraph', runs: [{ text: 'Imported content' }] }], {})],
      }],
    });
  }

  const made = ModuleDef.safeParse({
    key,
    name: input.name.trim() || 'Imported Module',
    category: input.category?.trim() || 'imported',
    rationale: `Imported ${isMjml ? 'MJML' : 'HTML'} module: ${input.name.trim() || key}`,
    role: input.role ?? 'content',
    channels: input.channels?.length ? input.channels : ['email'],
    version: 1,
    updatePolicy: 'optional',
    style: parsed.style,
    variations: [],
    rows: parsed.rows,
  });
  if (!made.success) throw new CompileError(`This HTML could not become a module: ${made.error.issues[0]?.message ?? 'a part is not valid'}.`);

  return { def: made.data, warnings: [...seen].map(([what, times]) => (times > 1 ? `${what} (${times} times)` : what)) };
}

/** Numbers a definition's elements from `after` up, so none takes the number of an element that emails already hold. */
export function renumber(def: ModuleDef, after: number): ModuleDef {
  return { ...def, rows: def.rows.map((r) => ({ columns: r.columns.map((c) => ({ ...c, elements: c.elements.map((e) => ({ ...e, id: e.id + after })) })) })) };
}
/** The highest element number a definition uses. */
export const lastElementId = (def: Pick<ModuleDef, 'rows'>): number => Math.max(0, ...elementsOf(def).map((e) => e.id));
