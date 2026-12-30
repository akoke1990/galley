import type { Doc, Element, ModuleInstance, RichBlock } from '@galley/ast';
import { SOCIAL_LABELS, customHtml, href, isLight, mark, moduleContext, runsHtml, textColor, type Ctx, type RenderOptions } from './email.js';
import { CompileError, type Dialect } from './dialects.js';
import { TAG, esc, fontList, generic, pictureUrl, renderText, srcUrl } from './text.js';

function rich(content: RichBlock[], c: Ctx, color: string): string {
  return content.map((b) => (b.type === 'list' ? `<${b.ordered ? 'ol' : 'ul'}>${b.items.map((i) => `<li>${runsHtml(i, c, color)}</li>`).join('')}</${b.ordered ? 'ol' : 'ul'}>` : b.type === 'heading' ? `<h${b.level} style="color:${color}">${runsHtml(b.runs, c, color)}</h${b.level}>` : `<p>${runsHtml(b.runs, c, color)}</p>`)).join('');
}
function element(el: Element, m: ModuleInstance, c: Ctx): string {
  if (!el.visible) return '';
  const at = mark(c, { el: `${m.id}:${el.id}` }), color = textColor(c, 'style' in el && 'color' in el.style ? el.style.color : undefined), key = `m${m.id}e${el.id}`;
  const st = 'style' in el && 'fontSize' in el.style && el.style.fontSize ? `font-size:${el.style.fontSize}px;` : '';
  switch (el.type) {
    case 'text': return `<div${at} class="text" style="color:${color};text-align:${el.style.align ?? 'left'}">${rich(el.content, c, color)}</div>`;
    case 'button': return `<p${at} style="text-align:${el.style.align ?? 'left'}"><a class="btn" href="${href(el.url, c, el.tracking, el.trackingDisabled)}"${mark(c, { untracked: el.trackingDisabled ? 1 : undefined })} style="background-color:${c.variation?.accent ?? el.style.background ?? '#1A1A1A'};color:${c.variation?.accentText ?? el.style.color ?? '#FFFFFF'};border-radius:${el.style.radius ?? 4}px;${st}">${renderText(el.label, c.dialect)}</a></p>`;
    case 'image': { const img = `<img src="${srcUrl(c.resolveAsset(el.src))}" alt="${el.decorative ? '' : esc(el.alt)}" width="${el.width}" height="${el.height}" loading="lazy"${mark(c, { decorative: el.decorative ? 1 : undefined, bytes: el.bytes })}>`; return `<div${at}>${el.url ? `<a href="${href(el.url, c, el.tracking, el.trackingDisabled)}"${mark(c, { untracked: el.trackingDisabled ? 1 : undefined })}>${img}</a>` : img}</div>`; }
    case 'divider': return `<hr${at} style="border:0;border-top:${el.style.thickness ?? 1}px solid ${el.style.color ?? '#D9DEE5'}">`;
    case 'spacer': return `<div${at} class="spacer" aria-hidden="true" style="height:${el.height}px"></div>`;
    case 'social': {
      const justify = el.style.align === 'center' ? 'center' : el.style.align === 'right' ? 'flex-end' : 'flex-start';
      const linkColor = c.variation?.accent ?? el.style.color ?? color;
      const size = el.style.iconSize ?? 24;
      const fontSize = Math.max(12, Math.min(18, Math.round(size * 0.56)));
      return `<nav${at} class="social" aria-label="${esc(el.name ?? 'Social links')}" style="justify-content:${justify}">${el.links.map((l) => `<a class="social-link" href="${href(l.url, c, l.tracking, l.trackingDisabled)}" target="_blank" rel="noopener noreferrer"${mark(c, { untracked: l.trackingDisabled ? 1 : undefined })} style="color:${linkColor};border-color:${linkColor};font-size:${fontSize}px">${renderText(l.label?.trim() || SOCIAL_LABELS[l.network], c.dialect)}</a>`).join('')}</nav>`;
    }
    case 'callout': {
      const cardBg = c.variation?.background ?? el.style.background ?? (isLight(c.bg) ? '#F4F6F9' : '#1B2838');
      const accent = c.variation?.accent ?? el.style.accentColor ?? '#1D4ED8';
      const fg = c.variation?.text ?? el.style.color ?? (isLight(cardBg) ? '#1A1A1A' : '#FFFFFF');
      const radius = el.style.radius ?? 8;
      const align = el.style.align ?? 'left';
      return `<aside${at} class="callout" style="background-color:${cardBg};color:${fg};border-left:4px solid ${accent};border-radius:${radius}px;text-align:${align}">${el.eyebrow ? `<p class="callout-eyebrow">${renderText(el.eyebrow, c.dialect)}</p>` : ''}<p class="callout-metric">${renderText(el.metric, c.dialect)}</p><p class="callout-body"${st ? ` style="${st}"` : ''}>${renderText(el.body, c.dialect)}</p></aside>`;
    }
    case 'video': {
      const align = el.style.align ?? 'center';
      const radius = el.style.radius ?? 8;
      const btnBg = c.variation?.accent ?? el.style.buttonColor ?? '#1A1A1A';
      const btnFg = c.variation?.accentText ?? (isLight(btnBg) ? '#1A1A1A' : '#FFFFFF');
      const link = href(el.videoUrl, c, el.tracking, el.trackingDisabled);
      return `<figure${at} class="video" style="text-align:${align}"><a class="video-link" href="${link}" target="_blank" rel="noopener noreferrer"${mark(c, { untracked: el.trackingDisabled ? 1 : undefined })} style="border-radius:${radius}px"><img src="${srcUrl(c.resolveAsset(el.thumbnailSrc))}" alt="${esc(el.alt)}" width="${el.width}" height="${el.height}" loading="lazy"><span class="video-play" style="background-color:${btnBg};color:${btnFg}">▶ ${renderText(el.playLabel?.trim() || 'Watch video', c.dialect)}</span></a></figure>`;
    }
    case 'table': return `<div class="scroll"${at}><table${mark(c, { table: 'data' })} style="color:${color}"><caption>${esc(el.caption)}</caption><thead><tr>${el.headers.map((x) => `<th scope="col">${esc(x)}</th>`).join('')}</tr></thead><tbody>${el.rows.map((r) => `<tr>${r.map((x) => `<td>${esc(x)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
    case 'custom': return `<div${at}>${customHtml(el, c)}</div>`;
    case 'accordion': return `<div${at} class="accordion" style="color:${color}">${el.items.map((i) => `<details><summary>${esc(i.title)}</summary><p>${esc(i.body)}</p></details>`).join('')}</div>`;
    case 'carousel': return `<section${at} class="carousel" aria-roledescription="carousel" aria-label="${esc(el.name ?? 'Gallery')}" style="color:${color}"><div class="track" tabindex="0">${el.slides.map((s, i) => `<figure role="group" aria-roledescription="slide" aria-label="${i + 1} of ${el.slides.length}"><img src="${srcUrl(c.resolveAsset(s.src))}" alt="${esc(s.alt)}" width="800" height="450" loading="lazy">${s.caption ? `<figcaption>${esc(s.caption)}</figcaption>` : ''}</figure>`).join('')}</div><div class="nav"><button type="button" data-dir="-1">Previous slide</button><button type="button" data-dir="1">Next slide</button></div></section>`;
    case 'form': return `<form${at} method="post" action="${esc(el.action)}" style="color:${color}">${el.fields.map((f) => {
      const id = `${key}-${f.name}`, req = f.required ? ' required' : '', lab = `<label for="${esc(id)}">${esc(f.label)}${f.required ? ' (required)' : ''}</label>`;
      if (f.type === 'checkbox') return `<div class="check"><input type="checkbox" id="${esc(id)}" name="${esc(f.name)}"${req}>${lab}</div>`;
      if (f.type === 'select') return `<div>${lab}<select id="${esc(id)}" name="${esc(f.name)}"${req}><option value="">Choose one</option>${(f.options ?? []).map((o) => `<option>${esc(o)}</option>`).join('')}</select></div>`;
      return `<div>${lab}<input type="${f.type}" id="${esc(id)}" name="${esc(f.name)}"${f.type === 'email' ? ' autocomplete="email"' : ''}${req}></div>`;
    }).join('')}${el.consent ? `<p class="consent">${esc(el.consent)}</p>` : ''}<button type="submit" style="background-color:${el.style.background ?? '#1A1A1A'};color:#FFFFFF">${esc(el.submitLabel)}</button></form>`;
  }
}
const CSS = (o: RenderOptions) => `*{box-sizing:border-box}body{margin:0;font:17px/1.6 ${fontList(o.brand.fonts.body)};background:#fff;color:#1a1a1a}h1,h2,h3{font-family:${fontList(o.brand.fonts.heading)};line-height:1.2;margin:0 0 .5em;text-wrap:balance}h1{font-size:clamp(2rem,5vw,3.25rem)}h2{font-size:clamp(1.5rem,3.5vw,2.1rem)}p,ul,ol{margin:0 0 1em}img{max-width:100%;height:auto;display:block}.in{max-width:1080px;margin:0 auto;padding:56px 24px}.row{display:grid;gap:32px;align-items:center}.btn,form button{display:inline-block;padding:14px 26px;font:inherit;font-weight:700;text-decoration:none;border:0;border-radius:4px;cursor:pointer}.spacer{width:100%}.social{display:flex;flex-wrap:wrap;gap:10px;margin:0 0 1em}.social-link{display:inline-block;padding:6px 14px;border:1px solid currentColor;border-radius:999px;font-weight:700;text-decoration:none}.callout{padding:20px 24px;margin:0 0 1em}.callout-eyebrow{font-size:12px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;margin:0 0 6px}.callout-metric{font-family:${fontList(o.brand.fonts.heading)};font-size:clamp(1.75rem,3vw,2.4rem);font-weight:700;line-height:1.15;margin:0 0 8px}.callout-body{margin:0}.video{margin:0 0 1em}.video-link{display:inline-block;overflow:hidden;text-decoration:none;max-width:100%}.video-play{display:block;padding:12px 18px;font-weight:700;text-align:center}a:focus-visible,button:focus-visible,summary:focus-visible,input:focus-visible,select:focus-visible,.track:focus-visible{outline:3px solid #2F6FEB;outline-offset:2px}details{border-bottom:1px solid #d9dee5;padding:14px 0}summary{font-weight:700;cursor:pointer}details p{margin:.75em 0 0}.track{display:flex;gap:16px;overflow-x:auto;scroll-snap-type:x mandatory}.track figure{flex:0 0 min(100%,640px);margin:0;scroll-snap-align:start}figcaption{padding-top:8px}.nav{display:flex;gap:8px;margin-top:12px}.nav button{font:inherit;padding:8px 14px;border:1px solid currentColor;background:none;color:inherit;border-radius:4px}form{display:grid;gap:16px;max-width:460px}label{font-weight:600}input:not([type=checkbox]),select{width:100%;padding:12px;font:inherit;color:#1a1a1a;background:#fff;border:1px solid #6b7683;border-radius:4px}.check{display:flex;gap:10px;align-items:center}.consent{font-size:14px;margin:0}.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%}caption{text-align:left;font-weight:700;padding-bottom:8px}th,td{text-align:left;padding:10px;border-bottom:1px solid #d9dee5}@media(max-width:719px){.row{grid-template-columns:minmax(0,1fr)!important}}@media(prefers-reduced-motion:no-preference){.track{scroll-behavior:smooth}}`;
const JS = `document.querySelectorAll('.carousel').forEach(function(c){var t=c.querySelector('.track');c.querySelectorAll('[data-dir]').forEach(function(b){b.addEventListener('click',function(){t.scrollBy({left:Number(b.dataset.dir)*t.clientWidth})})})})`;

/** The page's parts, for a whole document or for a page that lives inside someone else's site. */
function parts(doc: Doc, opt: RenderOptions) {
  const base = { ...opt, doc };
  const section = (m: ModuleInstance) => {
    const c = moduleContext(m, base), tag = m.role === 'header' ? 'header' : m.role === 'footer' ? 'footer' : 'section';
    const bgImg = m.style.backgroundImage ? `background-image:url(${pictureUrl(opt.resolveAsset(m.style.backgroundImage))});background-size:${m.style.backgroundSize ?? 'cover'};background-position:center;` : '';
    const border = m.style.borderColor ? `border:1px solid ${m.style.borderColor};` : '';
    const radius = m.style.borderRadius ? `border-radius:${m.style.borderRadius}px;` : '';
    return `<${tag}${mark(c, { mod: m.id })} style="background-color:${c.bg};${bgImg}${border}${radius}color:${textColor(c)}"><div class="in">${m.rows.map((r) => `<div class="row" style="grid-template-columns:${r.columns.map((x) => `minmax(0,${x.width}fr)`).join(' ')}">${r.columns.map((x) => `<div>${x.elements.map((e) => element(e, m, c)).join('')}</div>`).join('')}</div>`).join('')}</div></${tag}>`;
  };
  const by = (role: ModuleInstance['role']) => doc.modules.filter((m) => m.role === role).map(section).join('\n');
  return { header: by('header'), content: by('content'), footer: by('footer'), js: doc.modules.some((m) => m.rows.some((r) => r.columns.some((c) => c.elements.some((e) => e.type === 'carousel')))) };
}
/** Semantic, responsive page from the same modules and rules as email. */
export function renderLanding(doc: Doc, opt: RenderOptions): { html: string } {
  const { header, content, footer, js } = parts(doc, opt);
  return { html: `<!DOCTYPE html>
<html lang="${esc(doc.lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(generic(doc.settings.title || doc.settings.subject))}</title>
${doc.settings.preheader ? `<meta name="description" content="${esc(generic(doc.settings.preheader))}">\n` : ''}<style>${CSS(opt)}</style>
</head>
<body>
${header}
<main>
${content}
</main>
${footer}
${js ? `<script>${JS}</script>\n` : ''}</body>
</html>
` };
}

const WRAP = 'galley-page';
/** Limits a rule to the page's own wrapper, so it cannot restyle the site around it. Only ever given the constant above. */
const scoped = (css: string) => css.replace(/([^{}]+)\{([^{}]*)\}/g, (_m, sel: string, body: string) => `${sel.split(',').map((x) => (x.trim() === 'body' ? `.${WRAP}` : x.trim() === '*' ? `.${WRAP},.${WRAP} *` : `.${WRAP} ${x.trim()}`)).join(',')}{${body}}`);
/** For a website: everyone sees the same page, so details about a person become their fallback. */
export const WEB: Dialect = {
  id: 'web', tag: (_n, fallback) => esc(fallback),
  system: () => { throw new CompileError('This page has an email link, such as unsubscribe or view in browser. Remove it before publishing to a website.'); },
  conditional: () => { throw new CompileError('This page has audience versions. A website shows everyone the same page.'); },
};
export interface WebPage { title: string; description: string; lang: string; html: string }
/** A page as a piece of HTML to place inside a site's own page: its styles are scoped, and it leaves <main> to the site. */
export function compilePage(doc: Doc, opt: Omit<RenderOptions, 'dialect'>): WebPage {
  if (doc.channel !== 'landing_page') throw new CompileError('Only landing pages can go to a website.');
  if (doc.modules.some((m) => m.dynamic)) WEB.conditional(undefined as never, []);
  const { header, content, footer, js } = parts(doc, { ...opt, annotate: false, dialect: WEB }), plain = (s: string) => s.replace(TAG, (_m, _n, f?: string) => f ?? '');
  return { title: plain(doc.settings.title || doc.settings.subject), description: plain(doc.settings.preheader), lang: doc.lang, html: `<div class="${WRAP}" lang="${esc(doc.lang)}">\n<style>${scoped(CSS(opt))}</style>\n${[header, content, footer].filter(Boolean).join('\n')}\n${js ? `<script>${JS}</script>\n` : ''}</div>` };
}
