import { moduleForSegment, type BrandBook, type Doc, type Element, type LibraryConfig, type ModuleInstance, type RichBlock, type Run, type Variation } from '@galley/ast';
import type { Companion, Dialect } from './dialects.js';
import { TAG, esc, generic, renderText } from './text.js';
import { trackedUrl } from './tracking.js';

export interface RenderOptions {
  brand: BrandBook;
  library: LibraryConfig;
  /** Turns an asset: reference into a public URL. */
  resolveAsset: (src: string) => string;
  /** Adds data-g-* markers used by the editor and QA. Never present in exported HTML. */
  annotate?: boolean;
  dialect?: Dialect;
}
export const WIDTH = 600;
export interface Ctx extends RenderOptions { doc: Doc; variation?: Variation; bg: string }

/** Alt text never carries platform script; personalization falls back to its default. */
const altText = (s: string) => s.replace(TAG, (_m, n: string, f?: string) => f || n);
const lum = (h: string) => { const n = parseInt(h.slice(1), 16); return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255; };
export const isLight = (h: string) => lum(h) > 0.55;
const TABLE = 'role="presentation" border="0" cellpadding="0" cellspacing="0"';
export const mark = (c: Ctx, attrs: Record<string, string | number | undefined>) => (c.annotate ? Object.entries(attrs).filter(([, v]) => v !== undefined).map(([k, v]) => ` data-g-${k}="${esc(String(v))}"`).join('') : '');
export const textColor = (c: Ctx, own?: string) => c.variation?.text ?? own ?? (isLight(c.bg) ? '#1A1A1A' : '#FFFFFF');
export function href(url: string, c: Ctx, tracking?: Record<string, string>, disabled?: boolean): string {
  return renderText(trackedUrl(url, c.doc.tracking, tracking, c.library.tracking, disabled), c.dialect, true);
}
const system = (url: string) => (url.startsWith('{{system.') ? 1 : undefined);

export function runsHtml(runs: Run[], c: Ctx, color: string): string {
  return runs.map((r) => {
    let s = renderText(r.text, c.dialect).replace(/\n/g, '<br>');
    if (r.bold) s = `<strong>${s}</strong>`;
    if (r.italic) s = `<em>${s}</em>`;
    if (r.underline && !r.link) s = `<span style="text-decoration:underline">${s}</span>`;
    const own = c.variation ? undefined : r.color;
    if (r.link) return `<a href="${href(r.link.url, c, r.link.tracking, r.link.trackingDisabled)}" target="_blank"${mark(c, { system: system(r.link.url), untracked: r.link.trackingDisabled ? 1 : undefined })} style="color:${own ?? color};text-decoration:underline">${s}</a>`;
    return own ? `<span style="color:${own}">${s}</span>` : s;
  }).join('');
}

function blocks(content: RichBlock[], c: Ctx, st: { color?: string; fontSize?: number; align?: string; lineHeight?: number }): string {
  const color = textColor(c, st.color), size = st.fontSize ?? 16, align = st.align ?? 'left', lh = st.lineHeight ?? 1.5, dm = isLight(c.bg) ? ' class="g-tx"' : '';
  const css = (px: number, l: number, font: string, extra = '') => `margin:0;font-family:${esc(font).replace(/&quot;/g, "'")};font-size:${px}px;line-height:${Math.round(px * l)}px;mso-line-height-rule:exactly;color:${color};text-align:${align};${extra}`;
  return content.map((b, i) => {
    const gap = i < content.length - 1 ? 'padding-bottom:12px;' : '';
    if (b.type === 'heading') { const px = st.fontSize ?? { 1: 28, 2: 22, 3: 18 }[b.level]; return `<h${b.level}${dm} style="${css(px, 1.25, c.brand.fonts.heading, `font-weight:bold;${gap}`)}">${runsHtml(b.runs, c, color)}</h${b.level}>`; }
    if (b.type === 'list') { const t = b.ordered ? 'ol' : 'ul'; return `<${t}${dm} style="${css(size, lh, c.brand.fonts.body, `padding:0 0 ${gap ? 12 : 0}px 24px;`)}">${b.items.map((it) => `<li style="margin:0 0 6px 0">${runsHtml(it, c, color)}</li>`).join('')}</${t}>`; }
    return `<p${dm} style="${css(size, lh, c.brand.fonts.body, gap)}">${runsHtml(b.runs, c, color)}</p>`;
  }).join('');
}

/** A button that keeps its shape everywhere: VML roundrect for classic Outlook, a padded link elsewhere. */
function button(el: Extract<Element, { type: 'button' }>, c: Ctx): string {
  const bg = c.variation?.accent ?? el.style.background ?? '#1A1A1A', fg = c.variation?.accentText ?? el.style.color ?? '#FFFFFF';
  const size = el.style.fontSize ?? 16, r = el.style.radius ?? 4, H = size + 28, w = el.style.width ?? Math.min(WIDTH - 80, Math.max(140, Math.round(el.label.length * size * 0.56) + 56));
  const link = href(el.url, c, el.tracking, el.trackingDisabled), label = renderText(el.label, c.dialect), font = `font-family:${c.brand.fonts.body.replace(/"/g, "'")};font-size:${size}px;font-weight:bold`;
  return `<!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${link}" style="height:${H}px;v-text-anchor:middle;width:${w}px;" arcsize="${Math.min(50, Math.round((r / H) * 100))}%" stroke="f" fillcolor="${bg}"><w:anchorlock/><center style="color:${fg};${font}">${label}</center></v:roundrect><![endif]-->`
    + `<!--[if !mso]><!--><a href="${link}" target="_blank"${mark(c, { untracked: el.trackingDisabled ? 1 : undefined })} style="display:inline-block;background-color:${bg};color:${fg};${font};line-height:20px;padding:14px 28px;border-radius:${r}px;text-decoration:none;text-align:center">${label}</a><!--<![endif]-->`;
}

function element(el: Element, m: ModuleInstance, c: Ctx, colWidth: number): string {
  if (!el.visible) return '';
  const cell = (inner: string, align = 'left') => `<tr><td align="${align}"${mark(c, { el: `${m.id}:${el.id}` })} style="padding:0 0 16px 0">${inner}</td></tr>`;
  switch (el.type) {
    case 'text': return cell(blocks(el.content, c, el.style), el.style.align);
    case 'button': return cell(button(el, c), el.style.align ?? 'left');
    case 'image': {
      const w = Math.min(el.width, colWidth), H = Math.round((el.height * w) / el.width);
      const img = `<img src="${esc(c.resolveAsset(el.src))}" alt="${el.decorative ? '' : esc(altText(el.alt))}" width="${w}" height="${H}"${mark(c, { decorative: el.decorative ? 1 : undefined, bytes: el.bytes })} class="g-img" style="display:block;width:100%;max-width:${w}px;height:auto;border:0;${el.style.radius ? `border-radius:${el.style.radius}px;` : ''}">`;
      return cell(el.url ? `<a href="${href(el.url, c, el.tracking, el.trackingDisabled)}" target="_blank" style="text-decoration:none">${img}</a>` : img, el.style.align ?? 'center');
    }
    case 'divider': return cell(`<table ${TABLE} width="100%"><tr><td style="border-top:${el.style.thickness ?? 1}px solid ${el.style.color ?? '#D9DEE5'};font-size:1px;line-height:1px">&nbsp;</td></tr></table>`);
    case 'table': {
      const color = textColor(c, el.style.color), px = el.style.fontSize ?? 14, base = `padding:8px 12px;font-family:${c.brand.fonts.body.replace(/"/g, "'")};font-size:${px}px;line-height:${Math.round(px * 1.4)}px;color:${color};text-align:left;border-bottom:1px solid #D9DEE5`;
      return cell(`<table${mark(c, { table: 'data' })} border="0" cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse"><caption style="${base};border:0;font-weight:bold">${renderText(el.caption, c.dialect)}</caption><tr>${el.headers.map((x) => `<th scope="col" style="${base}">${renderText(x, c.dialect)}</th>`).join('')}</tr>${el.rows.map((r) => `<tr>${r.map((x) => `<td style="${base}">${renderText(x, c.dialect)}</td>`).join('')}</tr>`).join('')}</table>`);
    }
    case 'custom': return cell(customHtml(el, c));
    default: throw new Error(`${el.type} elements work on landing pages only.`);
  }
}
export const customHtml = (el: Extract<Element, { type: 'custom' }>, c: Ctx) =>
  el.html.replace(/\{\{(\w+)\}\}/g, (all, k: string) => { const v = el.variables.find((x) => x.key === k); return v ? (v.type === 'url' ? href(v.value, c) : renderText(v.value, c.dialect)) : all; });

export function moduleContext(m: ModuleInstance, base: Omit<Ctx, 'bg'>): Ctx {
  const variation = m.variation ? base.brand.variations.find((v) => v.key === m.variation) : undefined;
  return { ...base, ...(variation ? { variation } : {}), bg: variation?.background ?? m.style.background ?? '#FFFFFF' };
}

function moduleHtml(m: ModuleInstance, base: Omit<Ctx, 'bg'>): string {
  const c = moduleContext(m, base), px = m.style.paddingX ?? 32, py = m.style.paddingY ?? 24, inner = WIDTH - px * 2;
  const rows = m.rows.map((r) => {
    const n = r.columns.length;
    const cols = r.columns.map((col) => {
      const w = Math.floor((inner * col.width) / 100), body = col.elements.map((e) => element(e, m, c, n > 1 ? w - 16 : w)).join('');
      const table = `<table ${TABLE} width="100%">${body || '<tr><td style="font-size:1px;line-height:1px">&nbsp;</td></tr>'}</table>`;
      return n === 1 ? table : `<!--[if mso]><td valign="top" width="${w}" style="width:${w}px"><![endif]--><div class="g-col" style="display:inline-block;vertical-align:top;width:100%;max-width:${w}px"><table ${TABLE} width="100%"><tr><td style="padding:0 8px">${table}</td></tr></table></div><!--[if mso]></td><![endif]-->`;
    });
    return n === 1 ? cols[0]! : `<!--[if mso]><table ${TABLE} width="${inner}"><tr><![endif]-->${cols.join('')}<!--[if mso]></tr></table><![endif]-->`;
  }).join('');
  return `<table ${TABLE} width="100%"${mark(c, { mod: m.id })}><tr><td align="center" bgcolor="${c.bg}"${isLight(c.bg) ? ' class="g-bg"' : ''} style="background-color:${c.bg};padding:${py}px ${px}px ${Math.max(0, py - 16)}px ${px}px;${m.rows.some((r) => r.columns.length > 1) ? 'font-size:0;text-align:center' : ''}">${rows}</td></tr></table>`;
}

const HEAD_CSS = `body{margin:0;padding:0;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%}table{border-collapse:collapse}img{border:0;line-height:100%;outline:none;text-decoration:none}@media only screen and (max-width:599px){.g-col{display:block!important;max-width:100%!important}.g-img{max-width:100%!important}.g-wrap{width:100%!important}}`;
const DARK_CSS = `@media (prefers-color-scheme:dark){.g-page{background-color:#0B0F14!important}.g-bg{background-color:#161B22!important}.g-tx,.g-tx a,.g-tx span{color:#F0F3F6!important}}`;
const OUTLOOK_DARK = `[data-ogsc] .g-tx,[data-ogsc] .g-tx a{color:#F0F3F6!important}[data-ogsb] .g-bg{background-color:#161B22!important}`;

/** Deterministic: the same document, brand and target always produce the same bytes. */
export function renderEmail(doc: Doc, opt: RenderOptions): { html: string; companions: Companion[] } {
  const base = { ...opt, doc }, companions: Companion[] = [], d = opt.dialect;
  const body = doc.modules.map((m) => {
    if (!m.dynamic) return moduleHtml(m, base);
    if (!d) throw new Error('Resolve a variant before rendering, or choose a target platform.');
    const branches = m.dynamic.set.segments.map((segment) => { const r = moduleForSegment(m, segment.id); return { segment, html: r ? moduleHtml(r, d.inner ? { ...base, dialect: d.inner } : base) : '' }; });
    const out = d.conditional(m.dynamic, branches);
    if (out.companion) companions.push(out.companion);
    return out.html;
  }).join('\n');
  // Only a preview shows a sample person. A page title that leaves Galley greets nobody by name, because it can't be filled in everywhere.
  const title = renderText(d ? generic(doc.settings.title || doc.settings.subject) : doc.settings.title || doc.settings.subject), pre = doc.settings.preheader;
  const html = `<!DOCTYPE html>
<html lang="${esc(doc.lang)}" dir="${/^(ar|he|fa|ur)\b/.test(doc.lang) ? 'rtl' : 'ltr'}" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<meta name="format-detection" content="telephone=no,address=no,email=no,date=no">
<title>${title}</title>
<!--[if mso]><noscript><xml><o:OfficeDocumentSettings><o:AllowPNG/><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript><![endif]-->
<style>${HEAD_CSS}</style>
<style>${DARK_CSS}</style>
<style>${OUTLOOK_DARK}</style>
</head>
<body class="g-page" style="margin:0;padding:0;background-color:#EEF1F4">
${d?.prelude ? d.prelude(doc) : ''}${pre ? `<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:#EEF1F4">${renderText(pre, d)}</div>` : ''}
<div lang="${esc(doc.lang)}">
<table ${TABLE} width="100%" class="g-page" bgcolor="#EEF1F4" style="background-color:#EEF1F4"><tr><td align="center" style="padding:24px 0">
<!--[if mso]><table ${TABLE} width="${WIDTH}" align="center"><tr><td><![endif]-->
<div class="g-wrap" style="max-width:${WIDTH}px;margin:0 auto">
${body}
</div>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
</div>
</body>
</html>
`;
  return { html, companions };
}
