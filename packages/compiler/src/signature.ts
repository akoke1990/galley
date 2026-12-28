import { PERSON_PHOTO, PERSON_TAG, PERSON_URL, isPersonField, showsFor, type Doc, type Element, type ModuleInstance, type PersonField, type RichBlock, type Run, type SignaturePerson } from '@galley/ast';
import { isLight, mark, moduleContext, type Ctx, type RenderOptions } from './email.js';
import { TAG, esc } from './text.js';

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
const fact = (p: SignaturePerson, k: string): string => (!isPersonField(k) ? '' : k === 'booking' || k === 'linkedin' ? safeLink(p[k]) : k === 'photo' ? photo(p.photo ?? '') : tidy(p[k] ?? ''));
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
const font = (c: Ctx) => c.brand.fonts.body.replace(/"/g, "'");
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
      const img = `<img src="${esc(c.resolveAsset(src))}" alt="${esc(alt)}" width="${el.width}" height="${el.height}" border="0"${mark(c, { decorative: el.decorative ? 1 : undefined, bytes: el.bytes })} style="display:block;width:${el.width}px;height:${el.height}px;border:0${el.style.radius ? `;border-radius:${el.style.radius}px` : ''}">`;
      return [{ html: row(url ? `<a href="${esc(url)}" target="_blank" style="text-decoration:none">${img}</a>` : img), text: url ? `${alt}: ${url}` : '' }];
    }
    case 'button': {
      const url = linkFor(el.url, p), label = fillLine([{ text: el.label }], p)?.map((r) => r.text).join('');
      if (!url || !label) return [];
      const bg = c.variation?.accent ?? el.style.background ?? '#1A1A1A', fg = c.variation?.accentText ?? el.style.color ?? '#FFFFFF', px = el.style.fontSize ?? 13, r = el.style.radius ?? 4;
      return [{ html: row(`<table ${T}><tr><td align="center" bgcolor="${bg}" style="background-color:${bg};border-radius:${r}px;padding:8px 16px"><a href="${esc(url)}" target="_blank" style="font-family:${font(c)};font-size:${px}px;line-height:${Math.round(px * 1.4)}px;font-weight:bold;color:${fg};text-decoration:none">${esc(label)}</a></td></tr></table>`), text: `${label}: ${url}` }];
    }
    case 'divider': { const h = el.style.thickness ?? 1, color = el.style.color ?? '#D9DEE5'; return [{ html: row(`<table ${T} width="100%"><tr><td height="${h}" bgcolor="${color}" style="height:${h}px;background-color:${color};font-size:1px;line-height:1px">&nbsp;</td></tr></table>`), text: '' }]; }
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
  return { html: `<tr><td${paint.attr}${mark(c, { mod: m.id })} style="${paint.css}padding:${py}px ${px}px"><table ${T}>${rows.map((r) => r.html).join('')}</table></td></tr>`, text: rows.map((r) => r.text).filter(Boolean).join('\n') };
}

export interface Signature { html: string; text: string }
/** The same design, person and day always give the same bytes. */
export function renderSignature(doc: Doc, person: SignaturePerson, day: string, opt: Omit<RenderOptions, 'dialect'>): Signature {
  const parts = doc.modules.filter((m) => showsFor(m, doc, person, day)).flatMap((m) => { const x = moduleParts(m, { ...opt, doc }, person); return x ? [x] : []; });
  return { html: parts.length ? `<table ${T}>${parts.map((x) => x.html).join('')}</table>` : '', text: parts.map((x) => x.text).filter(Boolean).join('\n\n') };
}

// ---------- Versions to check and approve ----------
/** Drawn only in previews. A real signature without a photo has no picture at all. */
const FACE = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="#D5DCE4"/><circle cx="48" cy="38" r="17" fill="#8794A3"/><path d="M14 96c2-24 16-34 34-34s32 10 34 34z" fill="#8794A3"/></svg>')}`;
export const SAMPLE_PERSON: Required<Record<PersonField, string>> = { name: 'Morgan Adeyemi-Castellanos', pronouns: 'they/them', title: 'Senior Relationship Manager', department: 'Commercial Banking', email: 'morgan.adeyemi@example.com', phone: '+1 617 555 0142', mobile: '+1 617 555 0178', office: 'Boston', address: '100 Harbor Street, Boston, MA 02110', booking: 'https://example.com/book/morgan', linkedin: 'https://www.linkedin.com/in/example', photo: FACE };
const BARE: SignaturePerson = { name: SAMPLE_PERSON.name, email: SAMPLE_PERSON.email };

export interface SignatureSample { key: string; label: string; rules: string[]; person: SignaturePerson; doc: Doc }
/**
 * Every version an approver has to see: all details, almost none, and one per region's legal text. Dates are left out on
 * purpose. If the result depended on today, an approval would lapse on the morning a banner starts.
 */
export function signatureSamples(doc: Doc): SignatureSample[] {
  const undated = doc.modules.map((m) => { if (!m.when) return m; const { from: _f, to: _t, ...when } = m.when; return { ...m, when }; }), all = { ...doc, modules: undated };
  const dated = doc.modules.filter((m) => m.when?.from || m.when?.to), days = (m: ModuleInstance) => [m.when?.from && `from ${m.when.from}`, m.when?.to && `until ${m.when.to}`].filter(Boolean).join(' ');
  const view = (key: string, label: string, person: SignaturePerson, rules: string[], plainDoc = false): SignatureSample => { const d = plainDoc ? { ...all, modules: undated.filter((m) => !dated.some((x) => x.id === m.id)) } : all; return { key, label, person, rules, doc: { ...doc, modules: d.modules.filter((m) => showsFor(m, d, person, '')) } }; };
  const regions = [...new Map(doc.modules.flatMap((m) => (m.when?.countries?.length ? [[m.when.countries.join('+'), m.when.countries] as const] : []))).values()];
  return [
    view('full', 'Every detail', { ...SAMPLE_PERSON }, dated.map((m) => `${m.name}: shown ${days(m)}`)),
    view('bare', 'Only a name and address', BARE, dated.length ? ['Outside the dates of the banner'] : [], true),
    ...regions.map((cs) => view(`country-${cs.join('-')}`, `Office in ${cs.join(', ')}`, { ...SAMPLE_PERSON, country: cs[0]! }, [`Office country is ${cs.join(' or ')}`])),
  ];
}
/** The fragment on a bare page, for previews, captures and checks. What people paste is the fragment alone. */
export const signaturePage = (doc: Doc, s: Signature) => `<!DOCTYPE html>\n<html lang="${esc(doc.lang)}" dir="${/^(ar|he|fa|ur)\b/.test(doc.lang) ? 'rtl' : 'ltr'}">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width,initial-scale=1">\n<title>${esc(doc.settings.title || 'Email signature')}</title>\n</head>\n<body style="margin:0;padding:24px;background-color:#FFFFFF">\n${s.html}\n</body>\n</html>\n`;
/** The part of a preview page that would really be used. */
export const signatureBody = (page: string) => /<body[^>]*>\n([\s\S]*?)\n<\/body>/.exec(page)?.[1] ?? page;
