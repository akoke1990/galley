import { PERSON_PHOTO, PERSON_TAG, PERSON_URL, elementsOf, isBannerPart, isLegalPart, isPersonField, showsFor, type Doc, type Element, type EventBadge, type ModuleInstance, type PersonField, type RichBlock, type Run, type SignaturePerson } from '@galley/ast';
import { SOCIAL_LABELS, isLight, mark, moduleContext, type Ctx, type RenderOptions } from './email.js';
import { renderQrSvg, type QrSvgOptions } from './qr.js';
import { TAG, esc, fontList, srcUrl } from './text.js';

export { renderQrSvg, type QrSvgOptions };

/**
 * A signature is a fragment pasted into someone else's email, so it can bring no style sheet, no head and no conditional
 * comments: Gmail and Outlook remove or rewrite all three. Everything is a table with inline styles, and the same facts are
 * repeated as plain attributes (width, bgcolor, align) for clients that drop styles.
 */

// ---------- One person's details ----------
/** Links people supply themselves. Anything that is not a plain https address counts as not given. */
export function safeLink(raw: string | undefined): string {
  try {
    const u = new URL((raw ?? '').trim());
    return u.protocol === 'https:' && !u.username && !u.password && !u.port && /^(?=.{4,253}$)(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]+$/.test(u.hostname) && u.toString().length <= 500 ? u.toString() : '';
  } catch { return ''; }
}
/** "+1 (617) 555-0142 ext 12" becomes "+16175550142", because phones cannot dial the rest. */
export const dialable = (s: string) => { const t = s.replace(/\s*(?:ext\.?|x|#)\s*\d+\s*$/i, ''), d = t.replace(/\D/g, ''); return d.length >= 3 ? `${/^\s*\+/.test(t) ? '+' : ''}${d}` : ''; };
/** One line, no control or direction-changing characters, sensible length. */
export const tidy = (s: string, max = 200) => s.replace(/[\p{Cc}\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const URL_FIELDS = new Set<PersonField>(['booking', 'linkedin', 'website', 'twitter', 'github']);
const fact = (p: SignaturePerson, k: string): string => (!isPersonField(k) ? '' : URL_FIELDS.has(k) ? safeLink(p[k]) : k === 'photo' ? photo(p.photo ?? '') : tidy(p[k] ?? ''));
/** A stored picture, or the sample face. Never an address someone typed. */
const photo = (s: string) => (s === FACE || /^asset:[\w-]+$|^https:\/\//.test(s) ? s : '');

/** A link as this person gets it, or '' when a detail it needs is missing. */
function linkFor(url: string, p: SignaturePerson): string {
  const whole = PERSON_URL.exec(url);
  if (whole) return fact(p, whole[1]!);
  let gone = false;
  const tel = /^tel:/i.test(url), out = url.replace(PERSON_TAG, (_m, k: string) => { const v = tel ? dialable(fact(p, k)) : encodeURIComponent(fact(p, k)); if (!v) gone = true; return v; });
  return gone ? '' : out.replace(/^(mailto:[^?]*)%40/i, '$1@');
}

/** Things that stand between two details, or a detail in brackets. They leave together with the detail they belong to. */
const JOIN = /\s*\([^()]*\)|\s*[|·•,;]\s*|\s+[–—-]\s+/g;
/**
 * Fills one line. A detail that is missing takes its label and separator with it, and a line whose every detail is missing
 * disappears (null). Values are never read again for tags, so a job title of "{{person.phone}}" stays exactly that text.
 */
export function fillLine(runs: Run[], p: SignaturePerson): Run[] | null {
  const text = runs.map((r) => r.text).join(''), owner = runs.flatMap((r, i) => Array.from({ length: r.text.length }, () => i));
  const tags = [...text.matchAll(TAG)].map((m) => { const person = m[1]!.startsWith('person.'); return { at: m.index, end: m.index + m[0].length, person, value: person ? fact(p, m[1]!.slice(7)) : m[2] ?? '' }; });
  const linked = runs.map((r) => ({ need: !!r.link && /\{\{\s*person\./.test(r.link.url), url: r.link ? linkFor(r.link.url, p) : '' }));
  // Tags may hold a bar or a bracket of their own, so they are hidden before the line is split.
  const masked = text.replace(TAG, (m) => '\0'.repeat(m.length)), cuts: { from: number; body: number }[] = [{ from: 0, body: 0 }];
  for (const m of masked.matchAll(JOIN)) { const bracket = m[0].trimStart().startsWith('('); if (bracket && !m[0].includes('\0')) continue; cuts.push({ from: m.index, body: bracket ? m.index : m.index + m[0].length }); if (bracket && m.index + m[0].length < text.length) cuts.push({ from: m.index + m[0].length, body: m.index + m[0].length }); }
  const parts = cuts.map((c, i) => {
    const to = cuts[i + 1]?.from ?? text.length, mine = tags.filter((t) => t.person && t.at >= c.from && t.at < to), links = [...new Set(owner.slice(c.body, to))].filter((i) => linked[i]!.need).map((i) => linked[i]!.url);
    const values = [...mine.map((t) => t.value), ...links];
    return { ...c, to, has: values.length > 0, empty: values.some((v) => !v) };
  });
  if (parts.some((x) => x.has) && parts.every((x) => !x.has || x.empty)) return null;
  const out: Run[] = [];
  let first = true;
  for (const part of parts) {
    if (part.empty) continue;
    for (let i = first ? part.body : part.from; i < part.to;) {
      const r = owner[i]!, tag = tags.find((t) => t.at === i), piece = tag ? tag.value : text[i]!, last = out.at(-1);
      if (last && (last as { of?: number }).of === r) last.text += piece;
      else { const src = runs[r]!, url = src.link ? linked[r]!.url : ''; out.push({ ...src, text: piece, ...(url ? { link: { url } } : {}), of: r } as Run); }
      i = tag ? tag.end : i + 1;
    }
    if (part.to > part.body) first = false;
  }
  return out.map(({ of: _of, ...r }: Run & { of?: number }) => (r.link && !r.link.url ? (({ link: _l, ...x }) => x)(r) : r));
}

// ---------- Drawing ----------
const T = 'role="presentation" border="0" cellpadding="0" cellspacing="0"';
const font = (c: Ctx) => fontList(c.brand.fonts.body);
type Line = { html: string; text: string };

function runs(list: Run[], c: Ctx, color: string): string {
  return list.map((r) => {
    let s = esc(r.text);
    if (r.underline && !r.link) s = `<u>${s}</u>`;
    if (r.italic) s = `<em>${s}</em>`;
    if (r.bold) s = `<strong>${s}</strong>`;
    const own = c.variation ? color : r.color ?? color;
    if (r.link) return `<a href="${esc(r.link.url)}" target="_blank" style="color:${own};text-decoration:${r.underline ? 'underline' : 'none'}">${s}</a>`;
    return own === color ? s : `<span style="color:${own}">${s}</span>`;
  }).join('');
}
const plain = (list: Run[]) => { const text = list.map((r) => r.text).join('').trim(); return [text, ...list.filter((r) => r.link && !/^(tel|mailto):/i.test(r.link.url) && !text.includes(r.link.url)).map((r) => r.link!.url)].join(' '); };

function textLines(blocks: RichBlock[], el: Extract<Element, { type: 'text' }>, c: Ctx, p: SignaturePerson): Line[] {
  const color = c.variation?.text ?? el.style.color ?? (isLight(c.bg) ? '#1A1A1A' : '#FFFFFF'), base = el.style.fontSize ?? 13, lh = el.style.lineHeight ?? 1.45;
  return blocks.flatMap((b): Line[] => {
    // A signature sits below someone's own writing, so its name line is bold text rather than a heading in their message.
    const px = b.type === 'heading' && !el.style.fontSize ? { 1: 20, 2: 18, 3: 16 }[b.level] : base, css = `font-family:${esc(font(c)).replace(/&quot;/g, "'")};font-size:${px}px;line-height:${Math.round(px * lh)}px;color:${color}`;
    if (b.type === 'list') {
      const items = b.items.flatMap((i) => { const r = fillLine(i, p); return r ? [r] : []; }), tag = b.ordered ? 'ol' : 'ul';
      return items.length ? [{ html: `<${tag} style="margin:0;padding:0 0 0 18px;${css}">${items.map((i) => `<li style="margin:0">${runs(i, c, color)}</li>`).join('')}</${tag}>`, text: items.map((i, n) => `${b.ordered ? `${n + 1}.` : '-'} ${plain(i)}`).join('\n') }] : [];
    }
    const r = fillLine(b.runs, p);
    if (!r || !r.some((x) => x.text.trim())) return [];
    return [{ html: `<div style="margin:0;${css}${b.type === 'heading' ? ';font-weight:bold' : ''}">${runs(r, c, color)}</div>`, text: plain(r) }];
  });
}

/** One table row per line. A row that has nothing to say is never written, so it leaves no gap. */
function elementRows(el: Element, m: ModuleInstance, c: Ctx, p: SignaturePerson, last: boolean): Line[] {
  if (!el.visible) return [];
  const align = 'style' in el && 'align' in el.style ? el.style.align ?? 'left' : 'left', row = (inner: string, gap = last ? 0 : 8) => `<tr><td align="${align}" valign="top"${mark(c, { el: `${m.id}:${el.id}` })} style="padding:0 0 ${gap}px 0;text-align:${align}">${inner}</td></tr>`;
  switch (el.type) {
    case 'text': { const l = textLines(el.content, el, c, p); return l.length ? [{ html: row(l.map((x) => x.html).join('')), text: l.map((x) => x.text).join('\n') }] : []; }
    case 'image': {
      const url = el.url ? linkFor(el.url, p) : '', src = el.src === PERSON_PHOTO ? fact(p, 'photo') : el.src;
      if (!src || (el.url && !url)) return [];
      const alt = el.decorative ? '' : fillLine([{ text: el.alt }], p)?.map((r) => r.text).join('') ?? '';
      const img = `<img src="${srcUrl(c.resolveAsset(src))}" alt="${esc(alt)}" width="${el.width}" height="${el.height}" border="0"${mark(c, { decorative: el.decorative ? 1 : undefined, bytes: el.bytes })} style="display:block;width:${el.width}px;height:${el.height}px;border:0${el.style.radius ? `;border-radius:${el.style.radius}px` : ''}">`;
      return [{ html: row(url ? `<a href="${esc(url)}" target="_blank" style="text-decoration:none">${img}</a>` : img), text: url ? `${alt}: ${url}` : '' }];
    }
    case 'button': {
      const url = linkFor(el.url, p), label = fillLine([{ text: el.label }], p)?.map((r) => r.text).join('');
      if (!url || !label) return [];
      const bg = c.variation?.accent ?? el.style.background ?? '#1A1A1A', fg = c.variation?.accentText ?? el.style.color ?? '#FFFFFF', px = el.style.fontSize ?? 13, r = el.style.radius ?? 4;
      return [{ html: row(`<table ${T}><tr><td align="center" bgcolor="${bg}" style="background-color:${bg};border-radius:${r}px;padding:8px 16px"><a href="${esc(url)}" target="_blank" style="font-family:${font(c)};font-size:${px}px;line-height:${Math.round(px * 1.4)}px;font-weight:bold;color:${fg};text-decoration:none">${esc(label)}</a></td></tr></table>`), text: `${label}: ${url}` }];
    }
    case 'divider': { const h = el.style.thickness ?? 1, color = el.style.color ?? '#D9DEE5'; return [{ html: row(`<table ${T} width="100%"><tr><td height="${h}" bgcolor="${color}" style="height:${h}px;background-color:${color};font-size:1px;line-height:1px">&nbsp;</td></tr></table>`), text: '' }]; }
    case 'spacer':
      return [{ html: `<tr><td height="${el.height}"${mark(c, { el: `${m.id}:${el.id}` })} style="height:${el.height}px;font-size:1px;line-height:1px;padding:0">&nbsp;</td></tr>`, text: '' }];
    case 'social': {
      const color = c.variation?.accent ?? el.style.color ?? (isLight(c.bg) ? '#1A1A1A' : '#FFFFFF');
      const size = el.style.iconSize ?? 20;
      const px = Math.max(11, Math.min(15, Math.round(size * 0.58)));
      const padV = Math.max(3, Math.round((size - px) / 2));
      const padH = Math.max(8, Math.round(size * 0.45));
      const r = Math.round(size / 2);
      const kept = el.links.flatMap((l) => {
        const url = linkFor(l.url, p);
        if (!url) return [];
        const rawLabel = l.label?.trim() || SOCIAL_LABELS[l.network];
        const filled = fillLine([{ text: rawLabel }], p)?.map((x) => x.text).join('').trim() || SOCIAL_LABELS[l.network];
        return [{ url, label: filled }];
      });
      if (!kept.length) return [];
      const cells = kept.map((k, i) => {
        const pr = i < kept.length - 1 ? 6 : 0;
        return `<td style="padding:0 ${pr}px 0 0"><table ${T}><tr><td align="center" style="border:1px solid ${color};border-radius:${r}px;padding:${padV}px ${padH}px"><a href="${esc(k.url)}" target="_blank" style="font-family:${font(c)};font-size:${px}px;line-height:${px + 4}px;font-weight:bold;color:${color};text-decoration:none">${esc(k.label)}</a></td></tr></table></td>`;
      }).join('');
      return [{ html: row(`<table ${T}><tr>${cells}</tr></table>`), text: kept.map((k) => `${k.label}: ${k.url}`).join(' | ') }];
    }
    default: throw new Error(`${el.type} elements do not work in signatures.`);
  }
}

function moduleParts(m: ModuleInstance, base: Omit<Ctx, 'bg'>, p: SignaturePerson): Line | null {
  const c = moduleContext(m, base), py = m.style.paddingY ?? 0, px = m.style.paddingX ?? 0, painted = !!(c.variation || (m.style.background && m.style.background.toUpperCase() !== '#FFFFFF'));
  const rows = m.rows.flatMap((r): Line[] => {
    // A divider alone in its column stands upright between its neighbors.
    const upright = (els: Element[]) => els.length === 1 && els[0]!.type === 'divider';
    const cols = r.columns.map((col) => ({ col, bar: r.columns.length > 1 && upright(col.elements), lines: col.elements.flatMap((e, i) => elementRows(e, m, c, p, i === col.elements.length - 1)) })).filter((x) => x.lines.length);
    const said = (x: (typeof cols)[number]) => !x.bar;
    // Without a neighbor on both sides an upright divider separates nothing.
    const kept = cols.filter((x, i) => said(x) || (cols.slice(0, i).some(said) && cols.slice(i + 1).some(said)));
    if (!kept.some(said)) return [];
    const cell = (x: (typeof cols)[number], i: number) => {
      const gap = i < kept.length - 1 ? 16 : 0, d = x.col.elements[0]!;
      if (x.bar && d.type === 'divider') { const w = d.style.thickness ?? 1, color = d.style.color ?? '#D9DEE5'; return `<td width="${w}" bgcolor="${color}"${mark(c, { el: `${m.id}:${d.id}` })} style="width:${w}px;background-color:${color};font-size:1px;line-height:1px">&nbsp;</td><td width="16" style="width:16px;font-size:1px;line-height:1px">&nbsp;</td>`; }
      return `<td valign="top" style="vertical-align:top;padding:0 ${gap}px 0 0"><table ${T}>${x.lines.map((l) => l.html).join('')}</table></td>`;
    };
    const inner = kept.length === 1 ? `<tr><td style="padding:0"><table ${T}>${kept[0]!.lines.map((l) => l.html).join('')}</table></td></tr>` : `<tr><td style="padding:0"><table ${T}><tr>${kept.map(cell).join('')}</tr></table></td></tr>`;
    return [{ html: inner, text: kept.flatMap((x) => x.lines.map((l) => l.text)).filter(Boolean).join('\n') }];
  });
  if (!rows.length) return null;
  const paint = painted ? { attr: ` bgcolor="${c.bg}"`, css: `background-color:${c.bg};` } : { attr: '', css: '' };
  const borderCss = m.style.borderColor ? `border:1px solid ${m.style.borderColor};` : '';
  const radiusCss = m.style.borderRadius ? `border-radius:${m.style.borderRadius}px;` : '';
  return { html: `<tr><td${paint.attr}${mark(c, { mod: m.id })} style="${paint.css}${borderCss}${radiusCss}padding:${py}px ${px}px"><table ${T}>${rows.map((r) => r.html).join('')}</table></td></tr>`, text: rows.map((r) => r.text).filter(Boolean).join('\n') };
}

const relLum = (hex: string): number => {
  const ch = [0, 2, 4].map((i) => {
    const v = parseInt(hex.slice(1 + i, 3 + i), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
};
const contrastRatio = (a: string, b: string): number => {
  const l1 = relLum(a), l2 = relLum(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
};

/** Returns the matching approved event badge for a person on an inclusive ISO day, or null. */
export function activeEventBadge(doc: Doc, person: SignaturePerson, day: string): EventBadge | null {
  const key = person.eventBadge?.trim();
  if (!key) return null;
  const badge = doc.signatureMeta?.eventBadges?.find((b) => b.key === key);
  if (!badge) return null;
  if ((badge.from && day < badge.from) || (badge.to && day > badge.to)) return null;
  return badge;
}

function renderEventBadgeLine(badge: EventBadge, opt: Omit<RenderOptions, 'dialect'>, beforeDisclaimer: boolean): Line | null {
  const text = tidy(badge.text, 180);
  if (!text) return null;
  const url = safeLink(badge.url);
  const bodyFont = fontList(opt.brand.fonts.body);
  const primary = opt.brand.palette.find((c) => contrastRatio(c.hex, '#F4F6F9') >= 4.5)?.hex ?? '#0F172A';
  const variationAccent = opt.brand.variations.find((v) => v.accent.toUpperCase() !== '#FFFFFF')?.accent;
  const bg = opt.brand.palette.find((c) => {
    const u = c.hex.toUpperCase();
    return u !== '#FFFFFF' && u !== variationAccent?.toUpperCase() && relLum(c.hex) >= 0.75 && contrastRatio(primary, c.hex) >= 4.5;
  })?.hex ?? '#F4F6F9';
  const accent = (variationAccent && variationAccent.toUpperCase() !== bg.toUpperCase() ? variationAccent : undefined)
    ?? opt.brand.palette.find((c) => {
      const u = c.hex.toUpperCase();
      return u !== '#FFFFFF' && u !== primary.toUpperCase() && u !== bg.toUpperCase();
    })?.hex
    ?? primary;
  const inner = url
    ? `<a href="${esc(url)}" target="_blank" style="font-family:${bodyFont};font-size:12px;line-height:17px;font-weight:bold;color:${primary};text-decoration:none">${esc(text)}</a>`
    : `<span style="font-weight:bold;color:${primary}">${esc(text)}</span>`;
  const pad = beforeDisclaimer ? '8px 0 8px 0' : '8px 0 0 0';
  const html = `<tr><td style="padding:${pad}"><table ${T}><tr><td bgcolor="${bg}" style="background-color:${bg};border-top:1px solid #D9DEE5;border-right:1px solid #D9DEE5;border-bottom:1px solid #D9DEE5;border-left:3px solid ${accent};border-radius:4px;padding:6px 12px;font-family:${bodyFont};font-size:12px;line-height:17px;color:${primary}">${inner}</td></tr></table></td></tr>`;
  return { html, text: url ? `${text}: ${url}` : text };
}

export interface Signature { html: string; text: string }
/** The same design, person and day always give the same bytes. */
export function renderSignature(doc: Doc, person: SignaturePerson, day: string, opt: Omit<RenderOptions, 'dialect'>): Signature {
  const entries = doc.modules.filter((m) => showsFor(m, doc, person, day)).flatMap((m) => {
    const line = moduleParts(m, { ...opt, doc }, person);
    return line ? [{ mod: m, line }] : [];
  });
  const parts: Line[] = entries.map((e) => e.line);
  const badge = activeEventBadge(doc, person, day);
  if (badge) {
    const discIdx = entries.findIndex((e) => isLegalPart(e.mod));
    const badgeLine = renderEventBadgeLine(badge, opt, discIdx >= 0);
    if (badgeLine) {
      if (discIdx >= 0) parts.splice(discIdx, 0, badgeLine);
      else parts.push(badgeLine);
    }
  }
  return { html: parts.length ? `<table ${T}>${parts.map((x) => x.html).join('')}</table>` : '', text: parts.map((x) => x.text).filter(Boolean).join('\n\n') };
}

// ---------- What one message gets ----------
export interface BannerOverride { imageUrl: string; targetUrl: string; alt: string; width: number; height: number }
export interface SignatureContextOptions extends Omit<RenderOptions, 'dialect'> {
  /** 'compact' is for replies and forwards. */
  mode?: 'full' | 'compact';
  /** Everyone the message goes to works here. */
  internal?: boolean;
  bannerOverride?: BannerOverride;
}
/** Widest a banner is drawn. Taller ones shrink with it, so nothing is stretched. */
const BANNER_WIDTH = 480;
/** Stands in for a running banner where the design is approved. The banner itself is approved separately. */
export const SAMPLE_BANNER: BannerOverride = { imageUrl: `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 90"><rect width="480" height="90" fill="#E7ECF2"/><rect x="24" y="30" width="190" height="12" rx="6" fill="#A9B4C2"/><rect x="24" y="52" width="120" height="8" rx="4" fill="#C3CCD7"/><rect x="368" y="29" width="88" height="32" rx="16" fill="#A9B4C2"/></svg>')}`, targetUrl: 'https://example.com/', alt: 'The banner that is running', width: 480, height: 90 };

/**
 * The parts one message carries. Replies use their own layout only when the design has one: nothing, and least of all
 * legal text, is left out because a message happens to be a reply.
 */
export function partsFor(doc: Doc, o: { reply?: boolean; internal?: boolean } = {}): ModuleInstance[] {
  const layout = doc.signatureMeta?.compactModules, rules = doc.signatureMeta?.internalRules, parts = !o.reply || !layout?.length ? doc.modules : doc.signatureMeta?.replyLegal ? [...layout, ...doc.modules.filter((m) => isLegalPart(m))] : layout;
  return o.internal && rules ? parts.filter((m) => !(rules.hideBanners && isBannerPart(m, doc)) && !(rules.hideDisclaimers && isLegalPart(m))) : parts;
}
/** A banner takes the place of the one part the design names for it, never of legal text or a locked part. Otherwise it goes above the legal text. */
function withBanner(modules: ModuleInstance[], doc: Doc, b: BannerOverride): ModuleInstance[] {
  const src = b.imageUrl.trim(), url = safeLink(b.targetUrl);
  if (!url || !(b.imageUrl === SAMPLE_BANNER.imageUrl || /^(?:https:\/\/|asset:)/i.test(src))) return modules;
  const key = doc.signatureMeta?.bannerCampaignKey, width = Math.min(BANNER_WIDTH, b.width), rows: ModuleInstance['rows'] = [{ columns: [{ width: 100, elements: [{ id: 1, type: 'image', name: 'Campaign banner', visible: true, guardrails: {}, src, alt: tidy(b.alt, 200), url, width, height: Math.max(1, Math.round((b.height * width) / b.width)), style: { align: 'left', radius: 4 } }] }] }];
  const at = modules.findIndex((m) => m.key === key && !isLegalPart(m) && !elementsOf(m).every((e) => e.guardrails.locked));
  // The campaign has dates of its own, so those of the part it replaces no longer matter.
  if (at >= 0) return modules.map((m, i) => { if (i !== at) return m; const { when: _w, ...rest } = m; return { ...rest, rows }; });
  const legal = modules.findIndex(isLegalPart), added: ModuleInstance = { id: Math.max(0, ...modules.map((m) => m.id)) + 1, key: 'sig_dynamic_banner', version: 1, name: 'Campaign banner', role: 'content', style: { paddingY: 8, paddingX: 0 }, rows };
  return legal < 0 ? [...modules, added] : [...modules.slice(0, legal), added, ...modules.slice(legal)];
}
/** The signature for one message: new or a reply, going outside or staying inside, with or without a running banner. */
export function renderSignatureForContext(doc: Doc, person: SignaturePerson, day: string, { mode = 'full', internal = false, bannerOverride, ...opt }: SignatureContextOptions): Signature {
  const reply = mode === 'compact', quiet = internal && !!doc.signatureMeta?.internalRules?.hideBanners, { eventBadge: _e, ...plain } = person;
  const parts = partsFor(doc, { reply, internal }), modules = bannerOverride && !quiet && !reply ? withBanner(parts, doc, bannerOverride) : parts;
  return renderSignature({ ...doc, modules }, quiet || (reply && doc.signatureMeta?.compactModules?.length) ? plain : person, day, opt);
}

// ---------- vCard 3.0 (RFC 2426 / RFC 6350) ----------
const vcardEsc = (s: string) => tidy(s, 400).replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/;/g, '\\;').replace(/,/g, '\\,');

/** Produces an RFC 6350 / vCard 3.0 (.vcf) contact card with properly escaped fields. */
export function renderVcard(person: SignaturePerson & { company?: string; address?: string }): string {
  const fn = tidy(person.name ?? '', 200);
  const parts = fn ? fn.split(/\s+/) : [];
  const last = parts.length > 1 ? parts.at(-1)! : '';
  const first = parts.length > 1 ? parts.slice(0, -1).join(' ') : (parts[0] ?? '');

  const lines: string[] = ['BEGIN:VCARD', 'VERSION:3.0'];
  lines.push(`FN:${vcardEsc(fn)}`);
  lines.push(`N:${vcardEsc(last)};${vcardEsc(first)};;;`);

  const company = tidy(person.company ?? '', 200);
  const dept = tidy(person.department ?? '', 200);
  if (company || dept) {
    lines.push(`ORG:${company && dept ? `${vcardEsc(company)};${vcardEsc(dept)}` : vcardEsc(company || dept)}`);
  }

  const title = tidy(person.title ?? '', 200);
  if (title) lines.push(`TITLE:${vcardEsc(title)}`);

  const email = tidy(person.email ?? '', 200);
  if (email) lines.push(`EMAIL;TYPE=INTERNET,WORK:${vcardEsc(email)}`);

  const phone = tidy(person.phone ?? '', 60);
  if (phone) lines.push(`TEL;TYPE=WORK,VOICE:${vcardEsc(phone)}`);

  const mobile = tidy(person.mobile ?? '', 60);
  if (mobile) lines.push(`TEL;TYPE=CELL:${vcardEsc(mobile)}`);

  const address = tidy(person.address ?? '', 300);
  if (address) lines.push(`ADR;TYPE=WORK:;;${vcardEsc(address)};;;;`);

  const urls = [safeLink(person.website), safeLink(person.booking), safeLink(person.linkedin)].filter(Boolean);
  for (const url of new Set(urls)) lines.push(`URL:${url}`);

  const notes: string[] = [];
  const creds = tidy(person.credentials ?? '', 120);
  const license = tidy(person.license ?? '', 120);
  const pronouns = tidy(person.pronouns ?? '', 60);
  if (creds) notes.push(`Credentials: ${creds}`);
  if (license) notes.push(`License: ${license}`);
  if (pronouns) notes.push(`Pronouns: ${pronouns}`);
  if (notes.length) lines.push(`NOTE:${vcardEsc(notes.join(' | '))}`);

  lines.push('END:VCARD', '');
  return lines.join('\r\n');
}

// ---------- Versions to check and approve ----------
/** Drawn only in previews. A real signature without a photo has no picture at all. */
const FACE = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="#D5DCE4"/><circle cx="48" cy="38" r="17" fill="#8794A3"/><path d="M14 96c2-24 16-34 34-34s32 10 34 34z" fill="#8794A3"/></svg>')}`;
export const SAMPLE_PERSON: Required<Record<PersonField, string>> = {
  name: 'Morgan Adeyemi-Castellanos',
  pronouns: 'they/them',
  title: 'Senior Relationship Manager',
  department: 'Commercial Banking',
  email: 'morgan.adeyemi@example.com',
  phone: '+1 617 555 0142',
  mobile: '+1 617 555 0178',
  office: 'Boston',
  address: '100 Harbor Street, Boston, MA 02110',
  booking: 'https://example.com/book/morgan',
  linkedin: 'https://www.linkedin.com/in/example',
  photo: FACE,
  credentials: 'CFA, CFP',
  license: 'NMLS #1842901',
  calendarLabel: 'Schedule a call',
  website: 'https://example.com',
  twitter: 'https://x.com/example',
  github: 'https://github.com/example',
};
const BARE: SignaturePerson = { name: SAMPLE_PERSON.name, email: SAMPLE_PERSON.email };

export interface SignatureSample { key: string; label: string; rules: string[]; person: SignaturePerson; doc: Doc; /** Drawn where a running banner would go. */ banner?: BannerOverride; /** Shows parts that are not in the design itself, so nothing in it can be picked and edited. */ viewOnly?: boolean }
/**
 * Every version an approver has to see: all details, almost none, one per region's legal text, and one for each way a
 * message can differ, such as a reply. Dates are left out on purpose. If the result depended on today, an approval would
 * lapse on the morning a banner starts.
 */
export function signatureSamples(doc: Doc): SignatureSample[] {
  const undated = doc.modules.map((m) => { if (!m.when) return m; const { from: _f, to: _t, ...when } = m.when; return { ...m, when }; }), all = { ...doc, modules: undated };
  const dated = doc.modules.filter((m) => m.when?.from || m.when?.to), days = (m: ModuleInstance) => [m.when?.from && `from ${m.when.from}`, m.when?.to && `until ${m.when.to}`].filter(Boolean).join(' ');
  const view = (key: string, label: string, person: SignaturePerson, rules: string[], plainDoc = false): SignatureSample => { const d = plainDoc ? { ...all, modules: undated.filter((m) => !dated.some((x) => x.id === m.id)) } : all; return { key, label, person, rules, doc: { ...doc, modules: d.modules.filter((m) => showsFor(m, d, person, '')) } }; };
  const regions = [...new Map(doc.modules.flatMap((m) => (m.when?.countries?.length ? [[m.when.countries.join('+'), m.when.countries] as const] : []))).values()];
  const eventBadges = doc.signatureMeta?.eventBadges ?? [];
  const undatedBadges = eventBadges.map(({ from: _f, to: _t, ...b }) => b);
  const badgeDays = (b: EventBadge) => [b.from && `from ${b.from}`, b.to && `until ${b.to}`].filter(Boolean).join(' ');
  const seenBadgeKeys = new Set<string>();
  const badgeSamples: SignatureSample[] = eventBadges.flatMap((b) => {
    if (seenBadgeKeys.has(b.key)) return [];
    seenBadgeKeys.add(b.key);
    const schedule = badgeDays(b);
    const person: SignaturePerson = { ...SAMPLE_PERSON, eventBadge: b.key };
    return [{
      key: `badge-${b.key}`,
      label: `Event badge: ${b.label}`,
      person,
      rules: [schedule ? `Event badge "${b.label}": shown ${schedule}` : `Event badge "${b.label}"`],
      doc: {
        ...doc,
        modules: all.modules.filter((m) => showsFor(m, all, person, '')),
        signatureMeta: { ...doc.signatureMeta, eventBadges: undatedBadges },
      },
    }];
  });
  return [
    view('full', 'Every detail', { ...SAMPLE_PERSON }, dated.map((m) => `${m.name}: shown ${days(m)}`)),
    view('bare', 'Only a name and address', BARE, dated.length ? ['Outside the dates of the banner'] : [], true),
    ...regions.map((cs) => view(`country-${cs.join('-')}`, `Office in ${cs.join(', ')}`, { ...SAMPLE_PERSON, country: cs[0]! }, [`Office country is ${cs.join(' or ')}`])),
    ...badgeSamples,
    ...messageSamples(doc),
  ];
}
/** Only what this design really changes, so designs that treat every message alike keep the approvals they have. */
function messageSamples(doc: Doc): SignatureSample[] {
  const meta = doc.signatureMeta, rules = meta?.internalRules, inside = rules?.internalDomains?.length ? `Everyone it goes to is at ${rules.internalDomains.join(' or ')}` : 'Everyone it goes to works here';
  const undated = (m: ModuleInstance): ModuleInstance => { if (!m.when) return m; const { from: _f, to: _t, ...when } = m.when; return { ...m, when }; };
  const draw = (key: string, label: string, rules: string[], modules: ModuleInstance[], person: SignaturePerson = { ...SAMPLE_PERSON }): SignatureSample => { const d = { ...doc, modules: modules.map(undated) }; return { key, label, rules, person, doc: { ...d, modules: d.modules.filter((m) => showsFor(m, d, person, '')) } }; };
  const out: SignatureSample[] = [], reply = meta?.compactModules?.length ? partsFor(doc, { reply: true }) : null, when = 'Replies and forwards in Outlook. Gmail adds its signature to new messages only';
  if (reply) {
    out.push(draw('reply', 'Reply or forward', [when], reply), draw('reply-bare', 'Reply, only a name and address', [when], reply, BARE));
    for (const cs of new Map(reply.flatMap((m) => (m.when?.countries?.length ? [[m.when.countries.join('+'), m.when.countries] as const] : []))).values()) out.push(draw(`reply-country-${cs.join('-')}`, `Reply, office in ${cs.join(', ')}`, [`Office country is ${cs.join(' or ')}`], reply, { ...SAMPLE_PERSON, country: cs[0]! }));
  }
  const within = partsFor(doc, { internal: true }); if (within.length !== doc.modules.length) out.push(draw('inside', 'Inside the company', [inside], within));
  if (reply) { const short = partsFor(doc, { reply: true, internal: true }); if (short.length !== reply.length) out.push(draw('reply-inside', 'Reply inside the company', [inside], short)); }
  for (const x of out) if (x.key.startsWith('reply')) x.viewOnly = true;
  if (meta?.bannerCampaignKey) out.push({ ...draw('banner', 'With a banner running', ['The banner shown is a stand-in. Each one is approved on its own'], doc.modules), banner: SAMPLE_BANNER, viewOnly: true });
  return out;
}
/** The fragment on a bare page, for previews, captures and checks. What people paste is the fragment alone. */
export const signaturePage = (doc: Doc, s: Signature) => `<!DOCTYPE html>\n<html lang="${esc(doc.lang)}" dir="${/^(ar|he|fa|ur)\b/.test(doc.lang) ? 'rtl' : 'ltr'}">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width,initial-scale=1">\n<title>${esc(doc.settings.title || 'Email signature')}</title>\n</head>\n<body style="margin:0;padding:24px;background-color:#FFFFFF">\n${s.html}\n</body>\n</html>\n`;
/** The part of a preview page that would really be used. */
export const signatureBody = (page: string) => /<body[^>]*>\n([\s\S]*?)\n<\/body>/.exec(page)?.[1] ?? page;
