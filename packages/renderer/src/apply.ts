import * as cheerio from 'cheerio';
import type { Element } from 'domhandler';
import * as csstree from 'css-tree';
import { darken } from './color.js';
import { getProfile, type ClientProfile, type Family } from './profiles.js';

export interface Removed { feature: string; count: number }
type Count = (feature: string, n?: number) => void;
/** Where a declaration sits, because classic Outlook and Yahoo treat the same property differently per element. */
interface Where { tag: string | null; vml?: boolean }
type Verdict = 'keep' | 'drop' | { property?: string; value?: string };

const list = (s: string) => new Set(s.trim().split(/\s+/));
const FLEXGRID = 'align-items align-content align-self justify-content justify-items justify-self gap row-gap column-gap flex flex-direction flex-wrap flex-flow flex-grow flex-shrink flex-basis order grid grid-template grid-template-columns grid-template-rows grid-template-areas grid-area grid-column grid-row grid-gap';
const MOTION = 'transform transform-origin transition transition-property transition-duration transition-timing-function transition-delay';
const ANIM = 'animation animation-name animation-duration animation-delay animation-iteration-count animation-timing-function animation-fill-mode';
const GMAIL_DROP = list(`${FLEXGRID} ${MOTION} ${ANIM} position top right bottom left z-index box-shadow color-scheme list-style-image background-attachment`);
const OUTLOOK_DROP = list(`${FLEXGRID} ${MOTION} ${ANIM} position top right bottom left z-index box-shadow text-shadow box-sizing background-image background-size background-position background-repeat border-radius border-top-left-radius border-top-right-radius border-bottom-left-radius border-bottom-right-radius float opacity min-width min-height max-height overflow overflow-x overflow-y object-fit object-position`);
const OUTLOOK_WEB_DROP = list(`${MOTION} ${ANIM} text-shadow`);
const YAHOO_DROP = list(`${MOTION} ${ANIM} box-shadow box-sizing flex-direction flex-wrap align-items justify-content gap row-gap column-gap object-fit`);
const MODERN = /\b(?:oklch|oklab|lch|lab|color-mix|color)\(|\brgba?\([^,)]*\s[^,)]*\)/i, MATH = /\b(?:calc|min|max|clamp)\(/i, GRADIENT = /gradient\(/i, VAR = /\bvar\(/i;
const negative = (p: string, v: string) => (p.startsWith('margin') || p === 'text-indent') && /(?:^|\s)-\d/.test(v);
const DISPLAY_FLEX = /\b(?:flex|grid)\b/;

function judge(family: Family, p: string, v: string, at: Where): Verdict {
  if (p.startsWith('mso-')) return family === 'outlook-classic' ? 'keep' : 'drop';
  if (p.startsWith('--') && family !== 'apple-mail') return 'drop';
  switch (family) {
    case 'gmail': case 'gmail-imap':
      if (GMAIL_DROP.has(p) || negative(p, v) || VAR.test(v) || /conic-gradient\(|light-dark\(/i.test(v)) return 'drop';
      if (p === 'display' && DISPLAY_FLEX.test(v)) return 'drop';
      if (p === 'white-space' && v === 'pre') return { value: 'pre-wrap' };
      if (/url\(\s*["']?data:/i.test(v)) return { value: v.replace(/url\([^)]*\)/gi, "url('')") };
      return 'keep';
    case 'outlook-classic': {
      if (at.vml) return 'keep';
      const t = at.tag, box = t === 'td' || t === 'th';
      if (OUTLOOK_DROP.has(p) || negative(p, v) || VAR.test(v) || MATH.test(v) || /\d(?:rem|vw|vh)\b/.test(v) || /rgba\(/i.test(v)) return 'drop';
      if (p.startsWith('padding') && t && !box) return 'drop';
      if (p === 'width' && t && /^(body|span|div|p|img)$/.test(t)) return 'drop';
      if (p === 'height' && t && /^(body|span|div|p)$/.test(t)) return 'drop';
      if (p === 'max-width' && t !== 'table') return 'drop';
      if (p.startsWith('margin') && /\bauto\b/.test(v)) return 'drop';
      if (p === 'display' && (v !== 'none' || t === 'img')) return 'drop';
      if (p === 'background' && /url\(|gradient\(/i.test(v)) { const c = /#[0-9a-f]{3,6}\b|rgb\([^)]*\)/i.exec(v)?.[0]; return c ? { property: 'background-color', value: c } : 'drop'; }
      return 'keep';
    }
    case 'outlook-web':
      if (OUTLOOK_WEB_DROP.has(p) || negative(p, v) || GRADIENT.test(v) || MATH.test(v) || VAR.test(v) || MODERN.test(v)) return 'drop';
      return p === 'position' && v !== 'sticky' ? 'drop' : 'keep';
    case 'yahoo':
      if (YAHOO_DROP.has(p) || GRADIENT.test(v) || MATH.test(v) || VAR.test(v) || /\drem\b/.test(v)) return 'drop';
      if (p === 'position' && v !== 'relative') return 'drop';
      return p === 'height' && at.tag !== 'img' ? { property: 'min-height' } : 'keep';
    case 'apple-mail': return p === 'position' && /fixed|sticky/.test(v) ? 'drop' : 'keep';
  }
}

function filterDeclarations(block: csstree.Block | csstree.DeclarationList, family: Family, at: Where, count: Count): void {
  block.children.forEach((node, item, children) => {
    if (node.type !== 'Declaration') return;
    const p = node.property.toLowerCase(), v = csstree.generate(node.value), r = judge(family, p, v, at);
    if (r === 'keep') return;
    if (r === 'drop') { if (!p.startsWith('mso-')) count(`css: ${p}`); children.remove(item); return; }
    count(`css: ${p} rewritten`);
    if (r.property) node.property = r.property;
    if (r.value) node.value = { type: 'Raw', value: r.value };
  });
}

/** Whether a selector survives. Classic Outlook applies only simple type, class and id selectors. */
function selectorOk(family: Family, sel: string): boolean {
  if (family === 'apple-mail') return !/:(?:visited|target)\b/.test(sel);
  const pseudo = /::?[a-z-]+/i.test(sel), attrs = sel.match(/\[[^\]]*\]/g) ?? [];
  if (family === 'gmail') return !sel.replace(/:hover/g, '').match(/::?[a-z-]+/i) && attrs.every((a) => a.startsWith('[class~='));
  if (family === 'outlook-classic') return !pseudo && !attrs.length && !/[>+~*]/.test(sel) && !/\.[\w-]+\.[\w-]+/.test(sel);
  if (family === 'outlook-web') return !/::|:nth-|:not\(|:has\(/.test(sel) && !/\.[\w-]+\.[\w-]+/.test(sel) && (!sel.includes(':hover') || /^[a-z][a-z0-9]*:hover$/i.test(sel));
  return !/::?(?:before|after|not|nth-)/.test(sel) && attrs.every((a) => /^\[[\w-]+=[^\]]+\]$/.test(a));
}
function mediaOk(family: Family, q: string): boolean {
  if (family === 'apple-mail') return true;
  if (family === 'outlook-classic') return false;
  if (family === 'gmail') return !/\bnot\b|prefers-|\b(?:print|speech|tv)\b/i.test(q);
  if (family === 'yahoo') return !/prefers-|orientation|hover|pointer|print/i.test(q) && [...q.matchAll(/\(([\w-]+)/g)].every((m) => /^(?:min|max)-(?:device-)?(?:width|height)$/.test(m[1]!));
  return !/prefers-/i.test(q);
}
const GMAIL_FATAL = /:is\(|:where\(|:not\([^)]*,|\((?:width|height)\s*[<>]|\d\s*[<>]=?\s*(?:width|height)/i;
const GMAIL_STYLE_LIMIT = 16_384;

function filterSheet(css: string, family: Family, count: Count): string {
  let broken = false;
  const ast = csstree.parse(css, { onParseError: () => { broken = true; }, parseValue: true, parseCustomProperty: false }) as csstree.StyleSheet;
  if (family === 'gmail') {
    const why = broken ? 'syntax error' : GMAIL_FATAL.test(css) ? 'unsupported selector or range query' : MODERN.test(css) ? 'modern color syntax' : '';
    if (why) { count(`style block dropped: ${why}`); return ''; }
  }
  const AT: Partial<Record<Family, RegExp>> = { gmail: /^(?:font-face|import|keyframes|supports|layer|container)$/, 'outlook-classic': /./, 'outlook-web': /^(?:font-face|import|keyframes|supports)$/, yahoo: /^(?:font-face|import)$/ };
  const walk = (children: csstree.List<csstree.CssNode>, depth: number): void => children.forEach((n, item, all) => {
    if (n.type === 'Atrule') {
      const q = n.prelude ? csstree.generate(n.prelude) : '';
      if (n.name === 'media' ? !mediaOk(family, q) || (family === 'outlook-web' && depth > 0) : AT[family]?.test(n.name)) { count(n.name === 'media' ? `@media ${q}` : `@${n.name}`); all.remove(item); return; }
      if (n.block && n.name === 'media') walk(n.block.children, depth + 1);
    } else if (n.type === 'Rule') {
      if (n.prelude.type === 'SelectorList') {
        n.prelude.children.forEach((s, si, sl) => { const text = csstree.generate(s); if (!selectorOk(family, text)) { count(`selector: ${text}`); sl.remove(si); } });
        if (n.prelude.children.isEmpty) { all.remove(item); return; }
      }
      filterDeclarations(n.block, family, { tag: null }, count);
      if (n.block.children.isEmpty) all.remove(item);
    }
  });
  walk(ast.children, 0);
  return csstree.generate(ast);
}

/** Conditional comments: classic Outlook sees mso blocks and skips !mso blocks. Everyone else does the reverse. */
function conditionals(html: string, outlook: boolean): string {
  const revealed = /<!--\[if !mso\]><!-->([\s\S]*?)<!--<!\[endif\]-->/g, hidden = /<!--\[if ([^\]]*)\]>([\s\S]*?)<!\[endif\]-->/g;
  if (!outlook) return html.replace(revealed, '$1').replace(hidden, '');
  return html.replace(revealed, '').replace(hidden, (_m, cond: string, body: string) => (/\bmso\b/.test(cond) && !cond.includes('!mso') ? body : ''))
    .replace(/<noscript><xml>[\s\S]*?<\/xml><\/noscript>|<xml>[\s\S]*?<\/xml>/g, '');
}
const attr = (s: string, k: string) => new RegExp(`\\s${k}="([^"]*)"`, 'i').exec(s)?.[1];
/** Chromium can't draw VML, so rounded rectangles and background rects become HTML tables with the same size and fill. */
function vml(html: string, count: Count): string {
  return html
    .replace(/<v:roundrect\b([^>]*)>([\s\S]*?)<\/v:roundrect>/gi, (_m, a: string, inner: string) => {
      count('VML drawn as HTML');
      const st = attr(a, 'style') ?? '', H = Number(/height:\s*([\d.]+)px/.exec(st)?.[1] ?? 44), W = Number(/width:\s*([\d.]+)px/.exec(st)?.[1] ?? 200);
      const r = Math.round((Number.parseFloat(attr(a, 'arcsize') ?? '0') / 100) * Math.min(H, W)), fill = attr(a, 'fillcolor') ?? '#ffffff', c = /<center\b([^>]*)>([\s\S]*?)<\/center>/i.exec(inner);
      return `<table data-vml="1" role="presentation" border="0" cellpadding="0" cellspacing="0" style="border-collapse:separate"><tr><td data-vml="1" align="center" valign="middle" width="${W}" height="${H}" bgcolor="${fill}" style="width:${W}px;height:${H}px;background-color:${fill};border-radius:${r}px"><a data-vml="1" href="${attr(a, 'href') ?? ''}" style="${attr(c?.[1] ?? '', 'style') ?? ''};text-decoration:none">${c?.[2] ?? inner}</a></td></tr></table>`;
    })
    .replace(/<v:rect\b([^>]*)>\s*<v:fill\b([^>]*)\/?>\s*<v:textbox\b[^>]*>([\s\S]*?)<\/v:textbox>\s*<\/v:rect>/gi, (_m, ra: string, fa: string, inner: string) => {
      count('VML background drawn as HTML');
      const st = attr(ra, 'style') ?? '', W = Number(/width:\s*([\d.]+)px/.exec(st)?.[1] ?? 600);
      const src = attr(fa, 'src') ?? '', color = attr(fa, 'color') ?? '#ffffff';
      const safeSrc = src.replace(/['()\\]/g, (ch) => encodeURIComponent(ch));
      const bgCss = safeSrc ? `background-image:url(${safeSrc});background-size:cover;background-position:center;background-repeat:no-repeat;` : '';
      return `<table data-vml="1" role="presentation" border="0" cellpadding="0" cellspacing="0" width="${W}" style="width:${W}px;background-color:${color};${bgCss}"><tr><td data-vml="1" bgcolor="${color}" style="background-color:${color};${bgCss}">${inner}</td></tr></table>`;
    })
    .replace(/<\/?[vow]:[^>]*>/gi, '');
}

function recolor($: cheerio.CheerioAPI, mode: 'full' | 'partial'): void {
  const role = (p: string) => (p === 'color' ? 'text' : p === 'background-color' || p === 'background' ? 'background' : p.startsWith('border') ? 'background' : null);
  $('[style]').each((_, el) => {
    el.attribs.style = el.attribs.style!.replace(/(^|;)\s*(color|background-color|background|border[\w-]*)\s*:\s*([^;]+)/gi, (_all, pre: string, p: string, v: string) => `${pre}${p}:${v.replace(/#[0-9a-f]{3,6}\b|rgb\([^)]*\)|\b(?:white|black)\b/gi, (c) => darken(c, role(p.toLowerCase())!, mode) ?? c)}`);
  });
  $('[bgcolor]').each((_, el) => { el.attribs.bgcolor = darken(el.attribs.bgcolor!, 'background', mode) ?? el.attribs.bgcolor!; });
  // Colors the email never set still flip with the client's own page.
  const body = $('body'), st = body.attr('style') ?? '';
  body.attr('style', `${/background/i.test(st) ? '' : 'background-color:#171717;'}${/(?:^|;)\s*color/i.test(st) ? '' : 'color:#f2f2f2;'}${st}`);
}

/** Pure: the HTML as the named client would treat it, plus everything that was taken away. */
export function applyProfile(html: string, profileId: string): { html: string; removed: Removed[] } {
  const p: ClientProfile = getProfile(profileId), f = p.family, tally = new Map<string, number>();
  const count: Count = (k, n = 1) => { tally.set(k, (tally.get(k) ?? 0) + n); };
  let src = conditionals(html, f === 'outlook-classic');
  if (f === 'outlook-classic') src = vml(src, count);
  const $ = cheerio.load(src);
  const drop = (sel: string, label: string) => { const n = $(sel); if (n.length) { count(label, n.length); n.remove(); } };
  drop('script', 'script');
  if (f !== 'apple-mail') drop('link', 'link');

  let used = 0, over = false;
  $('style').each((_, n) => {
    const css = $(n).text();
    if (f === 'gmail-imap') { count('style block dropped: inline styles only'); $(n).remove(); return; }
    if (f === 'gmail') {
      if ($(n).closest('body').length) { count('style block dropped: inside body'); $(n).remove(); return; }
      used += css.length;
      if (over || used > GMAIL_STYLE_LIMIT) { over = true; count('style block dropped: over 16,384 characters'); $(n).remove(); return; }
    }
    const out = filterSheet(css, f, count);
    if (out) $(n).text(out); else $(n).remove();
  });
  $('[style]').each((_, n: Element) => {
    const raw = n.attribs.style!;
    if ((f === 'gmail' || f === 'gmail-imap') && MODERN.test(raw)) { count('style attribute dropped: modern color syntax'); $(n).removeAttr('style'); return; }
    const ast = csstree.parse(raw, { context: 'declarationList', onParseError: () => undefined }) as csstree.DeclarationList;
    filterDeclarations(ast, f, { tag: n.name, vml: n.attribs['data-vml'] === '1' }, count);
    const out = csstree.generate(ast);
    if (out) n.attribs.style = out; else $(n).removeAttr('style');
  });
  if (f === 'outlook-classic') $('img').each((_, n) => { if (!n.attribs.width) return; n.attribs.style = `${n.attribs.style ? `${n.attribs.style};` : ''}width:${Number(n.attribs.width)}px`; });

  const scheme = $('meta[name="color-scheme"]').attr('content') ?? '', ownDark = /prefers-color-scheme\s*:\s*dark/.test($('style').text());
  if (f === 'outlook-web' && p.theme === 'dark') $('body').attr('data-ogsc', '').attr('data-ogsb', '');
  if (p.dark === 'full' || p.dark === 'partial') { if (!(f === 'gmail' && /light only|only light/.test(scheme))) recolor($, p.dark); }
  else if (p.dark === 'author' && /dark/.test(scheme) && !ownDark) recolor($, 'partial');
  // Only Apple Mail acts on these. Leaving them in would let Chromium darken the canvas for other clients.
  if (p.dark !== 'author') $('meta[name="color-scheme"],meta[name="supported-color-schemes"]').remove();
  $('[data-vml]').removeAttr('data-vml');
  return { html: $.html(), removed: [...tally].map(([feature, n]) => ({ feature, count: n })).sort((a, b) => b.count - a.count || a.feature.localeCompare(b.feature)) };
}
