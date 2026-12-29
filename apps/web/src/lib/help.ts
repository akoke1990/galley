import { readFileSync } from 'node:fs'; import { join } from 'node:path';
import { Marked, type Tokens } from 'marked';
/** Help is the guide in docs/guide, so the app and the repository can never say different things. */
const DIR = join(process.cwd(), '../../docs/guide'), REPO = 'https://github.com/akoke1990/galley/blob/main/';
export const GROUPS: { title: string; slugs: string[] }[] = [
  { title: 'Start', slugs: ['getting-started'] },
  { title: 'Make campaigns', slugs: ['build-a-campaign', 'ask-galley', 'audiences-and-translations', 'checks-and-release'] },
  { title: 'Approve', slugs: ['review'] },
  { title: 'Signatures', slugs: ['signatures', 'my-signature'] },
  { title: 'Run Galley', slugs: ['brand-rules', 'admin'] },
  { title: 'Look something up', slugs: ['fix-a-problem', 'glossary'] },
];
export const SLUGS = GROUPS.flatMap((g) => g.slugs);
export interface Entry { slug: string; page: string; id: string; heading: string; text: string }
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const plain = (s: string) => s.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^\s*(-|\d+\.) /gm, '').replace(/\*\*|`/g, '').replace(/[#|>]|-{3,}/g, ' ').replace(/\s+/g, ' ').trim();
/** The same anchors GitHub makes, so one link works in both places. */
export const anchor = (s: string) => plain(s).toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s/g, '-');
/** Links between guide pages stay in Help. Anything else in the repository opens there. */
export function target(href: string) {
  if (/^(https?:|mailto:|#)/.test(href)) return href;
  const [file = '', hash] = href.split('#'), tail = hash ? `#${hash}` : '';
  if (!file.includes('/')) return `/help${file === 'README.md' ? '' : `/${file.replace(/\.md$/, '')}`}${tail}`;
  return new URL(file, `${REPO}docs/guide/`).href + tail;
}
const read = (slug: string) => readFileSync(join(DIR, `${slug === '' ? 'README' : slug}.md`), 'utf8');
const titleOf = (md: string) => /^# (.+)$/m.exec(md)![1]!;
export function load(slug: string) {
  const md = read(slug), body = md.replace(/^# .+\n+/, ''), lead = plain(body.split(/\n\n/)[0]!), m = new Marked();
  m.use({ renderer: {
    heading(t: Tokens.Heading) { return `<h${t.depth} id="${anchor(t.text)}">${this.parser.parseInline(t.tokens)}</h${t.depth}>`; },
    link(t: Tokens.Link) { const to = target(t.href), out = /^https?:/.test(to); return `<a href="${esc(to)}"${out ? ' target="_blank" rel="noopener"' : ''}>${this.parser.parseInline(t.tokens)}${out ? '<span class="sr-only"> (opens in a new tab)</span>' : ''}</a>`; },
    image(t: Tokens.Image) { return `<img src="${esc(t.href.replace(/^.*\/public\//, '/'))}" alt="${esc(t.text)}" loading="lazy">`; },
    table(t: Tokens.Table) { const row = (c: Tokens.TableCell[], tag: string) => `<tr>${c.map((x) => `<${tag}${tag === 'th' ? ' scope="col"' : ''}>${this.parser.parseInline(x.tokens)}</${tag}>`).join('')}</tr>`; return `<div class="wide" tabindex="0" role="region" aria-label="${esc(t.header.map((h) => plain(h.text)).filter(Boolean).join(', '))}"><table><thead>${row(t.header, 'th')}</thead><tbody>${t.rows.map((r) => row(r, 'td')).join('')}</tbody></table></div>`; },
  } });
  const heads = [...body.matchAll(/^## (.+)$/gm)].map((x) => ({ id: anchor(x[1]!), text: plain(x[1]!) }));
  return { title: titleOf(md), lead, heads, html: m.parse(body.slice(body.indexOf('\n\n') + 2), { async: false }) };
}
export const nav = () => GROUPS.map((g) => ({ title: g.title, pages: g.slugs.map((slug) => { const { title, lead } = load(slug); return { slug, title, lead }; }) }));
/** Every section as plain words, for the search box. */
export const index = (): Entry[] => SLUGS.flatMap((slug) => { const md = read(slug), page = titleOf(md); return md.split(/^(?=#{1,3} )/m).filter((s) => s.trim()).map((s) => { const [h = '', ...rest] = s.split('\n'), heading = plain(h); return { slug, page, id: /^# /.test(h) ? '' : anchor(h.replace(/^#+ /, '')), heading, text: plain(rest.join('\n')) }; }); });
