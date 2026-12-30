import { PLATFORM_CODE, elementsOf, elementText, moduleForSegment, type BrandBook, type Doc, type Element, type LibraryConfig, type ModuleInstance, type RichBlock, type Run, type SocialNetwork, type Variation } from '@galley/ast';
import { CompileError, type Companion, type Dialect } from './dialects.js';
import { TAG, defusePlain, esc, fontList as cssFont, generic, pictureUrl, renderText, srcUrl } from './text.js';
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
export const emailWidth = (brand: BrandBook): number => brand.emailWidth ?? WIDTH;
export interface Ctx extends RenderOptions { doc: Doc; variation?: Variation; bg: string }

export const SOCIAL_LABELS: Record<SocialNetwork, string> = {
  linkedin: 'LinkedIn',
  x: 'X',
  github: 'GitHub',
  youtube: 'YouTube',
  instagram: 'Instagram',
  facebook: 'Facebook',
  website: 'Website',
};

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
  const css = (px: number, l: number, font: string, extra = '') => `margin:0;font-family:${cssFont(font)};font-size:${px}px;line-height:${Math.round(px * l)}px;mso-line-height-rule:exactly;color:${color};text-align:${align};${extra}`;
  return content.map((b, i) => {
    const gap = i < content.length - 1 ? 'padding-bottom:12px;' : '';
    if (b.type === 'heading') { const px = st.fontSize ?? { 1: 28, 2: 22, 3: 18 }[b.level]; return `<h${b.level}${dm} style="${css(px, 1.25, c.brand.fonts.heading, `font-weight:bold;${gap}`)}">${runsHtml(b.runs, c, color)}</h${b.level}>`; }
    if (b.type === 'list') { const t = b.ordered ? 'ol' : 'ul'; return `<${t}${dm} style="${css(size, lh, c.brand.fonts.body, `padding:0 0 ${gap ? 12 : 0}px 24px;`)}">${b.items.map((it) => `<li style="margin:0 0 6px 0">${runsHtml(it, c, color)}</li>`).join('')}</${t}>`; }
    return `<p${dm} style="${css(size, lh, c.brand.fonts.body, gap)}">${runsHtml(b.runs, c, color)}</p>`;
  }).join('');
}

/** A button that keeps its shape everywhere: VML roundrect for classic Outlook, a padded link elsewhere. */
function button(el: Extract<Element, { type: 'button' }>, c: Ctx): string {
  const totalW = emailWidth(c.brand);
  const bg = c.variation?.accent ?? el.style.background ?? '#1A1A1A', fg = c.variation?.accentText ?? el.style.color ?? '#FFFFFF';
  const size = el.style.fontSize ?? 16, r = el.style.radius ?? 4, H = size + 28, w = el.style.width ?? Math.min(totalW - 80, Math.max(140, Math.round(el.label.length * size * 0.56) + 56));
  const link = href(el.url, c, el.tracking, el.trackingDisabled), label = renderText(el.label, c.dialect), font = `font-family:${cssFont(c.brand.fonts.body)};font-size:${size}px;font-weight:bold`;
  return `<!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${link}" style="height:${H}px;v-text-anchor:middle;width:${w}px;" arcsize="${Math.min(50, Math.round((r / H) * 100))}%" stroke="f" fillcolor="${bg}"><w:anchorlock/><center style="color:${fg};${font}">${label}</center></v:roundrect><![endif]-->`
    + `<!--[if !mso]><!--><a href="${link}" target="_blank" class="g-btn"${mark(c, { untracked: el.trackingDisabled ? 1 : undefined })} style="display:inline-block;background-color:${bg};color:${fg};${font};line-height:20px;padding:14px 28px;border-radius:${r}px;text-decoration:none;text-align:center">${label}</a><!--<![endif]-->`;
}

function findDarkLogo(src: string, c: Ctx): string | undefined {
  const resolved = c.resolveAsset(src);
  const hit = c.brand.logos.find((l) => l.darkSrc && (l.src === src || c.resolveAsset(l.src) === resolved));
  return hit?.darkSrc ? c.resolveAsset(hit.darkSrc) : undefined;
}

function social(el: Extract<Element, { type: 'social' }>, c: Ctx): string {
  const align = el.style.align ?? 'left';
  const color = c.variation?.accent ?? el.style.color ?? (isLight(c.bg) ? '#1A1A1A' : '#FFFFFF');
  const size = el.style.iconSize ?? 24;
  const fontSize = Math.max(11, Math.min(16, Math.round(size * 0.54)));
  const padV = Math.max(4, Math.round((size - fontSize) / 2));
  const padH = Math.max(10, Math.round(size * 0.5));
  const radius = Math.round(size / 2);
  const font = cssFont(c.brand.fonts.body);
  const dm = isLight(c.bg) ? ' class="g-tx"' : '';
  const cells = el.links.map((l, i) => {
    const pad = el.links.length === 1 ? '0' : i === 0 ? '0 4px 0 0' : i === el.links.length - 1 ? '0 0 0 4px' : '0 4px';
    const label = renderText(l.label?.trim() || SOCIAL_LABELS[l.network], c.dialect);
    return `<td style="padding:${pad}"><table ${TABLE}><tr><td align="center" style="border:1px solid ${color};border-radius:${radius}px;padding:${padV}px ${padH}px"><a href="${href(l.url, c, l.tracking, l.trackingDisabled)}" target="_blank"${mark(c, { untracked: l.trackingDisabled ? 1 : undefined })}${dm} style="font-family:${font};font-size:${fontSize}px;line-height:${size}px;font-weight:bold;color:${color};text-decoration:none;display:inline-block">${label}</a></td></tr></table></td>`;
  }).join('');
  return `<table ${TABLE} align="${align}"><tr>${cells}</tr></table>`;
}

function callout(el: Extract<Element, { type: 'callout' }>, c: Ctx): string {
  const cardBg = c.variation?.background ?? el.style.background ?? (isLight(c.bg) ? '#F4F6F9' : '#1B2838');
  const lightCard = isLight(cardBg);
  const accent = c.variation?.accent ?? el.style.accentColor ?? '#1D4ED8';
  const fg = c.variation?.text ?? el.style.color ?? (lightCard ? '#1A1A1A' : '#FFFFFF');
  const radius = el.style.radius ?? 8;
  const align = el.style.align ?? 'left';
  const bodySize = el.style.fontSize ?? 15;
  const lh = el.style.lineHeight ?? 1.45;
  const metricSize = Math.max(24, Math.round(bodySize * 2));
  const border = lightCard ? '#D9DEE5' : '#334155';
  const bodyFont = cssFont(c.brand.fonts.body);
  const headingFont = cssFont(c.brand.fonts.heading);
  const cardCls = lightCard ? ' class="g-callout"' : '';
  const txCls = lightCard ? ' class="g-tx g-callout-tx"' : '';
  const mutedCls = lightCard ? ' class="g-tx g-muted"' : '';
  const eyebrow = el.eyebrow ? `<div${mutedCls} style="margin:0 0 6px 0;font-family:${bodyFont};font-size:12px;line-height:16px;mso-line-height-rule:exactly;font-weight:bold;letter-spacing:0.06em;text-transform:uppercase;color:${fg}">${renderText(el.eyebrow, c.dialect)}</div>` : '';
  const metric = `<div${txCls} style="margin:0 0 8px 0;font-family:${headingFont};font-size:${metricSize}px;line-height:${Math.round(metricSize * 1.15)}px;mso-line-height-rule:exactly;font-weight:bold;color:${fg}">${renderText(el.metric, c.dialect)}</div>`;
  const body = `<div${txCls} style="margin:0;font-family:${bodyFont};font-size:${bodySize}px;line-height:${Math.round(bodySize * lh)}px;mso-line-height-rule:exactly;color:${fg}">${renderText(el.body, c.dialect)}</div>`;
  return `<table ${TABLE} width="100%"${cardCls} bgcolor="${cardBg}" style="border-collapse:separate;background-color:${cardBg};border-radius:${radius}px"><tr><td align="${align}" bgcolor="${cardBg}"${cardCls} style="background-color:${cardBg};border-top:1px solid ${border};border-right:1px solid ${border};border-bottom:1px solid ${border};border-left:4px solid ${accent};border-radius:${radius}px;padding:18px 20px;text-align:${align}">${eyebrow}${metric}${body}</td></tr></table>`;
}

function video(el: Extract<Element, { type: 'video' }>, c: Ctx, colWidth: number): string {
  const w = Math.min(el.width, colWidth), H = Math.round((el.height * w) / el.width);
  const align = el.style.align ?? 'center';
  const radius = el.style.radius ?? 0;
  const btnBg = c.variation?.accent ?? el.style.buttonColor ?? '#1A1A1A';
  const btnFg = c.variation?.accentText ?? (isLight(btnBg) ? '#1A1A1A' : '#FFFFFF');
  const link = href(el.videoUrl, c, el.tracking, el.trackingDisabled);
  const label = renderText(el.playLabel?.trim() || 'Watch video', c.dialect);
  const untracked = mark(c, { untracked: el.trackingDisabled ? 1 : undefined });
  const img = `<img src="${srcUrl(c.resolveAsset(el.thumbnailSrc))}" alt="${esc(altText(el.alt))}" width="${w}" height="${H}" class="g-img" style="display:block;width:100%;max-width:${w}px;height:auto;border:0;${radius ? `border-radius:${radius}px ${radius}px 0 0;` : ''}">`;
  const bodyFont = cssFont(c.brand.fonts.body);
  return `<table ${TABLE} width="${w}" align="${align}" style="width:100%;max-width:${w}px"><tr><td align="center" style="padding:0"><a href="${link}" target="_blank"${untracked} style="display:block;text-decoration:none">${img}</a></td></tr><tr><td align="center" bgcolor="${btnBg}" style="background-color:${btnBg};padding:10px 16px;${radius ? `border-radius:0 0 ${radius}px ${radius}px;` : ''}"><a href="${link}" target="_blank"${untracked} style="font-family:${bodyFont};font-size:14px;line-height:20px;font-weight:bold;color:${btnFg};text-decoration:none;display:inline-block">▶ ${label}</a></td></tr></table>`;
}

function element(el: Element, m: ModuleInstance, c: Ctx, colWidth: number): string {
  if (!el.visible) return '';
  const cell = (inner: string, align = 'left') => `<tr><td align="${align}"${mark(c, { el: `${m.id}:${el.id}` })} style="padding:0 0 16px 0">${inner}</td></tr>`;
  switch (el.type) {
    case 'text': return cell(blocks(el.content, c, el.style), el.style.align);
    case 'button': return cell(button(el, c), el.style.align ?? 'left');
    case 'image': {
      const w = Math.min(el.width, colWidth), H = Math.round((el.height * w) / el.width);
      const darkSrc = findDarkLogo(el.src, c);
      const alt = el.decorative ? '' : esc(altText(el.alt));
      const attrs = mark(c, { decorative: el.decorative ? 1 : undefined, bytes: el.bytes });
      const rad = el.style.radius ? `border-radius:${el.style.radius}px;` : '';
      const lightCls = darkSrc ? 'g-img g-logo-light' : 'g-img';
      const lightImg = `<img src="${srcUrl(c.resolveAsset(el.src))}" alt="${alt}" width="${w}" height="${H}"${attrs} class="${lightCls}" style="display:block;width:100%;max-width:${w}px;height:auto;border:0;${rad}">`;
      const darkImg = darkSrc
        ? `<!--[if !mso]><!--><img src="${srcUrl(darkSrc)}" alt="${alt}" width="${w}" height="${H}"${attrs} class="g-img g-logo-dark" style="display:none;max-height:0;overflow:hidden;mso-hide:all;width:100%;max-width:${w}px;height:auto;border:0;${rad}"><!--<![endif]-->`
        : '';
      const imgs = `${lightImg}${darkImg}`;
      return cell(el.url ? `<a href="${href(el.url, c, el.tracking, el.trackingDisabled)}" target="_blank"${mark(c, { untracked: el.trackingDisabled ? 1 : undefined })} style="text-decoration:none">${imgs}</a>` : imgs, el.style.align ?? 'center');
    }
    case 'divider': return cell(`<table ${TABLE} width="100%"><tr><td style="border-top:${el.style.thickness ?? 1}px solid ${el.style.color ?? '#D9DEE5'};font-size:1px;line-height:1px">&nbsp;</td></tr></table>`);
    case 'spacer': return `<tr><td${mark(c, { el: `${m.id}:${el.id}` })} style="padding:0"><table ${TABLE} width="100%"><tr><td height="${el.height}" style="height:${el.height}px;font-size:1px;line-height:1px">&nbsp;</td></tr></table></td></tr>`;
    case 'social': return cell(social(el, c), el.style.align ?? 'left');
    case 'callout': return cell(callout(el, c), el.style.align ?? 'left');
    case 'video': return cell(video(el, c, colWidth), el.style.align ?? 'center');
    case 'table': {
      const color = textColor(c, el.style.color), px = el.style.fontSize ?? 14, dm = isLight(c.bg) ? ' class="g-tx"' : '', base = `padding:8px 12px;font-family:${cssFont(c.brand.fonts.body)};font-size:${px}px;line-height:${Math.round(px * 1.4)}px;color:${color};text-align:left;border-bottom:1px solid #D9DEE5`;
      return cell(`<table${mark(c, { table: 'data' })} border="0" cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse"><caption${dm} style="${base};border:0;font-weight:bold">${renderText(el.caption, c.dialect)}</caption><tr>${el.headers.map((x) => `<th scope="col"${dm} style="${base}">${renderText(x, c.dialect)}</th>`).join('')}</tr>${el.rows.map((r) => `<tr>${r.map((x) => `<td${dm} style="${base}">${renderText(x, c.dialect)}</td>`).join('')}</tr>`).join('')}</table>`);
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
  const totalW = emailWidth(base.brand);
  const c = moduleContext(m, base), px = m.style.paddingX ?? 32, py = m.style.paddingY ?? 24, inner = totalW - px * 2;
  const rows = m.rows.map((r) => {
    const n = r.columns.length;
    const cols = r.columns.map((col) => {
      const w = Math.floor((inner * col.width) / 100), body = col.elements.map((e) => element(e, m, c, n > 1 ? w - 16 : w)).join('');
      const table = `<table ${TABLE} width="100%">${body || '<tr><td style="font-size:1px;line-height:1px">&nbsp;</td></tr>'}</table>`;
      return n === 1 ? table : `<!--[if mso]><td valign="top" width="${w}" style="width:${w}px"><![endif]--><div class="g-col" style="display:inline-block;vertical-align:top;width:100%;max-width:${w}px"><table ${TABLE} width="100%"><tr><td style="padding:0 8px">${table}</td></tr></table></div><!--[if mso]></td><![endif]-->`;
    });
    return n === 1 ? cols[0]! : `<!--[if mso]><table ${TABLE} width="${inner}"><tr><![endif]-->${cols.join('')}<!--[if mso]></tr></table><![endif]-->`;
  }).join('');

  const multiCol = m.rows.some((r) => r.columns.length > 1) ? 'font-size:0;text-align:center' : '';
  const borderCss = m.style.borderColor ? `border:1px solid ${m.style.borderColor};` : '';
  const radiusCss = m.style.borderRadius ? `border-radius:${m.style.borderRadius}px;` : '';
  const tableStyle = m.style.borderColor || m.style.borderRadius ? ` style="border-collapse:separate;${radiusCss}${m.style.borderRadius ? 'overflow:hidden;' : ''}"` : '';
  const padCss = `padding:${py}px ${px}px ${Math.max(0, py - 16)}px ${px}px;`;

  if (m.style.backgroundImage) {
    const bg = pictureUrl(base.resolveAsset(m.style.backgroundImage));
    const bgSize = m.style.backgroundSize ?? 'cover';
    return `<table ${TABLE} width="100%"${tableStyle}${mark(c, { mod: m.id })}><tr><td align="center" bgcolor="${c.bg}" background="${bg}"${isLight(c.bg) ? ' class="g-bg"' : ''} style="background-color:${c.bg};background-image:url(${bg});background-size:${bgSize};background-position:center;background-repeat:no-repeat;${borderCss}${radiusCss}padding:0">`
      + `<!--[if gte mso 9]><v:rect xmlns:v="urn:schemas-microsoft-com:vml" fill="true" stroke="false" style="width:${totalW}px;"><v:fill type="frame" src="${bg}" color="${c.bg}" /><v:textbox style="mso-fit-shape-to-text:true" inset="0,0,0,0"><![endif]-->`
      + `<table ${TABLE} width="100%"><tr><td align="center" style="${padCss}${multiCol}">${rows}</td></tr></table>`
      + `<!--[if gte mso 9]></v:textbox></v:rect><![endif]-->`
      + `</td></tr></table>`;
  }
  return `<table ${TABLE} width="100%"${tableStyle}${mark(c, { mod: m.id })}><tr><td align="center" bgcolor="${c.bg}"${isLight(c.bg) ? ' class="g-bg"' : ''} style="background-color:${c.bg};${borderCss}${radiusCss}${padCss}${multiCol}">${rows}</td></tr></table>`;
}

function headCss(brand: BrandBook): string {
  const w = emailWidth(brand);
  return `body{margin:0;padding:0;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%}table{border-collapse:collapse}img{border:0;line-height:100%;outline:none;text-decoration:none}@media only screen and (max-width:${w - 1}px){.g-col{display:block!important;max-width:100%!important}.g-img{max-width:100%!important}.g-wrap{width:100%!important}}`;
}

function darkCss(brand: BrandBook): string {
  const dm = brand.darkMode;
  const pageBg = dm?.pageBackground ?? '#0B0F14';
  const surface = dm?.surface ?? '#161B22';
  const tx = dm?.text ?? '#F0F3F6';
  const muted = dm?.mutedText;
  const accent = dm?.accent;
  const accentText = dm?.accentText;
  const parts = [
    `.g-page{background-color:${pageBg}!important}`,
    `.g-bg{background-color:${surface}!important}`,
    `.g-tx,.g-tx a,.g-tx span{color:${tx}!important}`,
    `.g-callout{background-color:${surface}!important;border-color:#30363D!important}`,
    `.g-callout-tx{color:${tx}!important}`,
    ...(muted ? [`.g-muted{color:${muted}!important}`] : []),
    ...(accent || accentText ? [`.g-btn{${accent ? `background-color:${accent}!important;` : ''}${accentText ? `color:${accentText}!important;` : ''}}`] : []),
    `.g-logo-light{display:none!important;max-height:0!important;overflow:hidden!important}`,
    `.g-logo-dark{display:block!important;max-height:none!important;overflow:visible!important}`,
  ];
  return `@media (prefers-color-scheme:dark){${parts.join('')}}`;
}

function outlookDarkCss(brand: BrandBook): string {
  const dm = brand.darkMode;
  const pageBg = dm?.pageBackground ?? '#0B0F14';
  const surface = dm?.surface ?? '#161B22';
  const tx = dm?.text ?? '#F0F3F6';
  const muted = dm?.mutedText;
  const accent = dm?.accent;
  const accentText = dm?.accentText;
  const parts = [
    `[data-ogsc] .g-tx,[data-ogsc] .g-tx a{color:${tx}!important}`,
    `[data-ogsb] .g-bg{background-color:${surface}!important}`,
    `[data-ogsb] .g-page{background-color:${pageBg}!important}`,
    `[data-ogsb] .g-callout{background-color:${surface}!important}`,
    `[data-ogsc] .g-callout-tx{color:${tx}!important}`,
    ...(muted ? [`[data-ogsc] .g-muted{color:${muted}!important}`] : []),
    ...(accent ? [`[data-ogsb] .g-btn{background-color:${accent}!important}`] : []),
    ...(accentText ? [`[data-ogsc] .g-btn{color:${accentText}!important}`] : []),
    `[data-ogsc] .g-logo-light,[data-ogsb] .g-logo-light{display:none!important;max-height:0!important;overflow:hidden!important}`,
    `[data-ogsc] .g-logo-dark,[data-ogsb] .g-logo-dark{display:block!important;max-height:none!important;overflow:visible!important}`,
  ];
  return parts.join('');
}

function gmailAnnotationScript(doc: Doc, opt: RenderOptions): string {
  const ann = doc.settings.gmailAnnotation;
  if (!ann) return '';
  const dealBadge = ann.dealBadge?.trim();
  const promoCode = ann.promoCode?.trim();
  const expiresAt = ann.expiresAt?.trim();
  const logoUrl = ann.logoUrl?.trim();
  if (!dealBadge && !promoCode && !expiresAt && !logoUrl) return '';
  const items: Record<string, string>[] = [];
  const org: Record<string, string> = { '@context': 'http://schema.org/', '@type': 'Organization', name: opt.brand.name };
  if (logoUrl) org.logo = opt.resolveAsset(logoUrl);
  items.push(org);
  if (dealBadge || promoCode || expiresAt) {
    const offer: Record<string, string> = { '@context': 'http://schema.org/', '@type': 'DiscountOffer' };
    if (dealBadge) offer.description = dealBadge;
    if (promoCode) offer.discountCode = promoCode;
    if (expiresAt) offer.availabilityEnds = expiresAt;
    items.push(offer);
  }
  // Neither the page nor the platform that sends it may read a value as code.
  const safeJson = JSON.stringify(items).replace(/</g, '\\u003c').replace(PLATFORM_CODE, (c) => `\\u00${c.charCodeAt(0).toString(16)}`);
  return `<script type="application/ld+json">${safeJson}</script>\n`;
}

/** Deterministic: the same document, brand and target always produce the same bytes. */
export function renderEmail(doc: Doc, opt: RenderOptions): { html: string; companions: Companion[] } {
  const base = { ...opt, doc }, companions: Companion[] = [], d = opt.dialect, w = emailWidth(opt.brand);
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
  const annotation = gmailAnnotationScript(doc, opt);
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
${annotation}<style>${headCss(opt.brand)}</style>
<style>${darkCss(opt.brand)}</style>
<style>${outlookDarkCss(opt.brand)}</style>
</head>
<body class="g-page" style="margin:0;padding:0;background-color:#EEF1F4">
${d?.prelude ? d.prelude(doc) : ''}${pre ? `<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:#EEF1F4">${renderText(pre, d)}</div>` : ''}
<div lang="${esc(doc.lang)}">
<table ${TABLE} width="100%" class="g-page" bgcolor="#EEF1F4" style="background-color:#EEF1F4"><tr><td align="center" style="padding:24px 0">
<!--[if mso]><table ${TABLE} width="${w}" align="center"><tr><td><![endif]-->
<div class="g-wrap" style="max-width:${w}px;margin:0 auto">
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

// ---------- Plain-text email compiler ----------
/**
 * One text part goes to everyone, so each tag becomes its fallback. Links such as unsubscribe are written in the
 * platform's own way, and one the platform doesn't have is left out.
 */
function resolvePlainTags(s: string, d?: Pick<Dialect, 'system'>): string {
  let out = '', at = 0;
  for (const m of s.matchAll(TAG)) {
    const name = m[1]!;
    out += defusePlain(s.slice(at, m.index)); at = m.index + m[0].length;
    if (!name.startsWith('system.')) out += defusePlain(m[2] ?? '');
    else try { out += d?.system(name.slice(7) as 'unsubscribe' | 'view_in_browser') ?? ''; } catch (e) { if (!(e instanceof CompileError)) throw e; }
  }
  return out + defusePlain(s.slice(at));
}

function wrapText(text: string, width = 76, contIndent = ''): string {
  return text.split('\n').map((rawLine) => {
    const trimmed = rawLine.trim();
    if (!trimmed) return '';
    const words = trimmed.split(/\s+/);
    const lines: string[] = [];
    let current = '';
    for (const word of words) {
      if (!current) current = word;
      else if (current.length + 1 + word.length <= width) current += ` ${word}`;
      else { lines.push(current); current = contIndent + word; }
    }
    if (current) lines.push(current);
    return lines.join('\n');
  }).join('\n');
}

export type PlainTextOptions = Pick<RenderOptions, 'library'> & Partial<Omit<RenderOptions, 'library' | 'dialect'>> & { /** Writes the platform's own links. Without it they are left out, as in a preview. */ dialect?: Pick<Dialect, 'system'> };

/** Deterministic plain-text rendering of an email document. Respects plainTextOverride when set. */
export function renderEmailText(doc: Doc, opt: PlainTextOptions): string {
  const d = opt.dialect;
  const plain = (s: string) => resolvePlainTags(s, d);
  if (doc.settings.plainTextOverride?.trim()) return plain(doc.settings.plainTextOverride.trim());
  const url = (u: string, t?: Record<string, string>, off?: boolean) => plain(trackedUrl(u, doc.tracking, t, opt.library.tracking, off));

  const formatRuns = (runs: Run[]) => {
    const copy = plain(runs.map((r) => r.text).join('')).trim();
    const links = runs
      .filter((r) => r.link && (!r.link.url.startsWith('{{system.') || !!d))
      .map((r) => {
        const dest = url(r.link!.url, r.link!.tracking, r.link!.trackingDisabled);
        const label = plain(r.text).trim();
        return dest ? `${label || dest}: ${dest}` : '';
      })
      .filter(Boolean);
    return { copy, links };
  };

  const formatElement = (el: Element): string => {
    if (!el.visible) return '';
    switch (el.type) {
      case 'spacer': return '';
      case 'divider': return '---';
      case 'text': {
        const out: string[] = [];
        const links: string[] = [];
        for (const b of el.content) {
          if (b.type === 'list') {
            const lines = b.items.map((it, idx) => {
              const f = formatRuns(it);
              links.push(...f.links);
              const prefix = b.ordered ? `${idx + 1}. ` : '- ';
              return f.copy ? wrapText(`${prefix}${f.copy}`, 76, ' '.repeat(prefix.length)) : '';
            }).filter(Boolean);
            if (lines.length) out.push(lines.join('\n'));
          } else {
            const f = formatRuns(b.runs);
            links.push(...f.links);
            if (f.copy) out.push(wrapText(f.copy, 76));
          }
        }
        if (links.length) out.push(links.join('\n'));
        return out.join('\n\n');
      }
      case 'button': {
        const label = plain(el.label).trim();
        const dest = url(el.url, el.tracking, el.trackingDisabled);
        return dest ? `${label}: ${dest}` : label;
      }
      case 'image': {
        if (el.decorative) return '';
        const alt = plain(el.alt).trim();
        const dest = el.url ? url(el.url, el.tracking, el.trackingDisabled) : '';
        if (alt && dest) return `[${alt}]: ${dest}`;
        if (alt) return `[${alt}]`;
        return dest;
      }
      case 'callout': {
        const lines: string[] = [];
        const eyebrow = el.eyebrow ? plain(el.eyebrow).trim() : '';
        const metric = plain(el.metric).trim();
        const body = plain(el.body).trim();
        if (eyebrow) lines.push(eyebrow);
        if (metric) lines.push(metric);
        if (body) lines.push(wrapText(body, 76));
        return lines.join('\n');
      }
      case 'video': {
        const label = plain(el.playLabel?.trim() || 'Watch video').trim();
        const dest = url(el.videoUrl, el.tracking, el.trackingDisabled);
        return dest ? `${label}: ${dest}` : label;
      }
      case 'social':
        return el.links.map((l) => {
          const label = plain(l.label?.trim() || SOCIAL_LABELS[l.network]).trim();
          const dest = url(l.url, l.tracking, l.trackingDisabled);
          return dest ? `${label}: ${dest}` : label;
        }).filter(Boolean).join('\n');
      case 'table': {
        const lines: string[] = [];
        const caption = plain(el.caption).trim();
        if (caption) lines.push(caption);
        if (el.headers.length) lines.push(el.headers.map((h) => plain(h).trim()).join(' | '));
        for (const r of el.rows) lines.push(r.map((x) => plain(x).trim()).join(' | '));
        return lines.join('\n');
      }
      case 'custom': {
        const text = el.variables.filter((v) => v.type === 'text').map((v) => plain(v.value).trim()).filter(Boolean).join('\n');
        return text ? wrapText(text, 76) : '';
      }
      default:
        return wrapText(plain(elementText(el)).trim(), 76);
    }
  };

  const modules = doc.modules.flatMap((m) => {
    const resolved = m.dynamic ? moduleForSegment(m, m.dynamic.set.segments.at(-1)!.id) : m;
    if (!resolved) return [];
    const block = elementsOf(resolved).map(formatElement).filter(Boolean).join('\n\n');
    return block ? [block] : [];
  });
  return modules.join('\n\n---\n\n').replace(/\n\n---\n\n---\n\n/g, '\n\n---\n\n');
}
