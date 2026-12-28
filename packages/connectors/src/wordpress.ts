import type { WebPage } from '@galley/compiler';
import { Client, type Res } from './http.js';
import type { CmsConnector, ConnectionConfig } from './types.js';

const code = (c: string) => `&#${c.charCodeAt(0)};`, CODES = /(<!--[\s\S]*?-->|<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>|<[^>]*>)/i;
/**
 * When WordPress shows a page it "improves" plain text: it curls quotes, turns -- and ... into other characters, makes faces from :) and
 * runs anything in [square brackets] as a shortcode. Approved copy must stay as approved, so those characters are written as codes.
 */
export const steady = (html: string) => html.split(CODES).map((part, i) => i % 2 ? (/^<(!--|style|script)/i.test(part) ? part : part.replace(/[[\]]/g, code))
  : part.replace(/[[\]'"`]/g, code).replace(/\.(?=\.)|(?<=\.)\./g, code).replace(/-(?=-)|(?<=-)-|(?<=\s)-(?=\s)/g, code).replace(/(?<=\d)x(?=\d)/g, code).replace(/\((?=tm\))/gi, code).replace(/(?<=^|\s)[:;=8](?=[^\s\w])/g, code).replace(/(?<=[^\s\w&#;])[:](?=\s|$)/g, code).replace(/(?<=Word)p(?=ress)/g, code)).join('');
const block = (p: WebPage) => `<!-- wp:html -->\n${steady(p.html)}\n<!-- /wp:html -->`;
const lines = (s: unknown) => String(s ?? '').replace(/\r\n?/g, '\n').trim();
const decode = (s: string) => s.replace(/&#(\d+);/g, (_m, n: string) => String.fromCodePoint(Number(n))).replace(/&#x([\da-f]+);/gi, (_m, n: string) => String.fromCodePoint(parseInt(n, 16))).replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, '\u00a0').replace(/&amp;/g, '&');
/** The words a visitor reads, without tags or spacing. */
const wording = (html: string) => decode(html.split(CODES).map((x, i) => (i % 2 ? ' ' : x)).join('')).replace(/\s+/g, ' ').trim();
const count = (html: string, tag: string) => html.match(new RegExp(`<${tag}[\\s>]`, 'gi'))?.length ?? 0;

/** Saves a page as a draft over the REST API with an application password. It never publishes, and never touches a page visitors can see. */
export function wordpress(cfg: ConnectionConfig): CmsConnector {
  const k = cfg.credentials, auth = { Authorization: `Basic ${Buffer.from(`${k.username ?? ''}:${k.applicationPassword ?? ''}`).toString('base64')}` };
  // `rest_route` works whatever link style the site uses, unlike /wp-json.
  const call = async (c: Client, method: string, route: string, json?: unknown, also: number[] = [], query: Record<string, string> = {}): Promise<Res> => {
    const r = await c.request({ method, url: c.base(`/?${new URLSearchParams({ rest_route: `/wp/v2${route}`, context: 'edit', ...query })}`), headers: auth, ...(json ? { json } : {}) });
    c.log[c.log.length - 1] = { method, path: `/wp/v2${route}`, status: r.status };
    if ((r.status >= 200 && r.status < 300 && r.json && typeof r.json === 'object') || also.includes(r.status)) return r;
    if (r.status === 401) throw c.error(401, r.json?.code, 'WordPress sign-in failed. Check the user name and application password, and that the site does not block application passwords.');
    if (r.status === 400 && r.json?.data?.params?.template) throw c.error(400, r.json.code, 'WordPress does not have the page template set for this connection.');
    throw c.error(r.status, r.json?.code, r.json?.message ? `WordPress: ${String(r.json.message).replace(/<[^>]*>/g, '')}` : `This address did not answer like a WordPress site (HTTP ${r.status}).`);
  };
  const hosts = (h: string) => [...new Set([...h.matchAll(/<img[^>]+src="(https?:\/\/[^/"]+)/gi)].map((m) => m[1]!))];
  const about = (p: WebPage) => ['Your theme adds its own header, title and footer around the page.', ...(hosts(p.html).length ? [`Its pictures load from ${hosts(p.html).join(' and ')}, so visitors must be able to reach that address.`] : []), ...(p.description ? [`WordPress has no field for a page description. Add this in your search plugin: “${p.description}”`] : [])];
  /** Without this right, WordPress takes styles, scripts and forms out of what it saves, and leaves their code on the page as text. */
  const allowed = async (c: Client) => {
    const can = (await call(c, 'GET', '/users/me')).json.capabilities ?? {};
    if (!can.edit_pages) throw c.error(403, 'NO_PAGES', `The WordPress user “${k.username}” may not edit pages. Use an Editor or Administrator.`);
    // The role alone does not settle it: DISALLOW_UNFILTERED_HTML and multisite networks take the right away later. WordPress shows the real answer on any page it returns.
    const [any] = (await call(c, 'GET', '/pages', undefined, [], { per_page: '1', status: 'any' })).json as { _links?: Record<string, unknown> }[];
    if (!can.unfiltered_html || (any?._links && !Object.keys(any._links).some((l) => l.endsWith('action-unfiltered-html')))) throw c.error(403, 'NO_HTML', `WordPress removes styles and forms from pages saved by “${k.username}”, so the page would not look as approved. Use a user with the unfiltered_html right: an Editor or Administrator, or on a multisite network a network administrator. If this user already is one, the site may set DISALLOW_UNFILTERED_HTML.`);
  };
  return {
    provider: 'wordpress',
    async preflight(p) { await allowed(new Client(cfg)); return { missing: [], notes: about(p) }; },
    async deploy({ page: p, externalId }) {
      const c = new Client(cfg), notes: string[] = [], body = block(p), json = { title: p.title, content: body, ...(cfg.settings.template ? { template: String(cfg.settings.template) } : {}) };
      await allowed(c);
      let into = externalId && /^\d+$/.test(externalId) ? externalId : undefined;
      if (into) {
        const now = await call(c, 'GET', `/pages/${into}`, undefined, [404]), s = now.json?.status as string | undefined;
        if (now.status === 404 || s === 'trash') into = undefined;
        else if (s !== 'draft' && s !== 'pending' && s !== 'auto-draft') { notes.push(`Page ${into} is ${s === 'future' ? 'scheduled' : s === 'private' ? 'private' : 'live'} in WordPress, so Galley left it alone and made a new draft. Copy it over when you are ready.`); into = undefined; }
      }
      // An update leaves the status out: naming it could take down a page someone publishes in this moment.
      const saved = (await call(c, 'POST', into ? `/pages/${into}` : '/pages', into ? json : { ...json, status: 'draft' })).json, id = String(saved.id);
      const stop = (vendor: string, m: string) => { const e = c.error(0, vendor, m); e.externalId = id; return e; };
      if (lines(saved.content?.raw) !== lines(body)) {
        const kept = String(saved.content?.raw ?? ''), lost = ['style', 'script', 'form', 'input', 'select', 'button', 'details', 'section', 'img'].filter((x) => count(kept, x) < count(body, x));
        throw stop('MARKUP_CHANGED', `WordPress did not keep the page as approved${lost.length ? `. It removed: ${lost.join(', ')}` : ''}. Draft ${id} is there but must not be published. A security plugin or the user’s rights may be the reason.`);
      }
      if (into && saved.status !== 'draft' && saved.status !== 'pending') notes.push(`Page ${id} was published in WordPress while Galley was updating it.`);
      const shown = String(saved.content?.rendered ?? '');
      if (!wording(shown).includes(wording(p.html)) || count(shown, 'style') < 1) notes.push('Something in WordPress changes how the page shows, such as a plugin or theme. Compare the preview with the approved page before publishing.');
      return { externalId: id, status: into ? 'updated' : 'created', url: c.base(`/wp-admin/post.php?post=${id}&action=edit`), notes: [...notes, ...about(p)], requests: c.log };
    },
    async read(id) { const r = (await call(new Client(cfg), 'GET', `/pages/${encodeURIComponent(id)}`)).json; return { name: r.title?.raw ?? '', html: r.content?.raw ?? '', status: r.status }; },
  };
}
