import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { ConnectorError, cmsConnector, type ConnectionConfig } from '@galley/connectors';
import type { WebPage } from '@galley/compiler';
import { encrypt } from '../src/crypto.js';
import { t } from '../src/db/index.js';
import { world, type World } from './helpers.js';

/**
 * Runs against a real WordPress on this computer. docs/CONNECTIONS.md says how to start one.
 * WP_LIVE_URL is its address and WP_LIVE_USERS is "admin=…,editor=…,author=…,limited=…" with application passwords.
 */
const url = process.env.WP_LIVE_URL ?? '', users = Object.fromEntries((process.env.WP_LIVE_USERS ?? '').split(',').map((x) => x.split('=') as [string, string]));
const cfg = (user: string, settings = {}): ConnectionConfig => ({ provider: 'wordpress', baseUrl: url, credentials: { username: user, applicationPassword: users[user] ?? 'none' }, settings });
const raw = async (user: string, method: string, route: string, body?: object) => (await fetch(`${url}/?${new URLSearchParams({ rest_route: `/wp/v2${route}`, context: 'edit', ...(method === 'DELETE' ? { force: 'true' } : {}) })}`, { method, headers: { authorization: `Basic ${Buffer.from(`${user}:${users[user]}`).toString('base64')}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })).json() as Promise<any>;
const COPY = `It's "50% off" -- really... (tm) 9x9 - yes :) ;) 8) [gallery] [caption]x[/caption] Wordpress \`\`quoted'' & <b> 'single' :-| https://www.acme.example/a_b?x=1&y=2 5'6" \\n \\\\ $1`;
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const page = (copy = COPY): WebPage => ({ title: 'Terms & "plans"', description: 'Compare them.', lang: 'en-US', html: `<div class="galley-page" lang="en-US">\n<style>.galley-page h1{color:#0b5637}@media(max-width:719px){.galley-page .row{grid-template-columns:1fr!important}}</style>\n<section style="background-color:#FFFFFF"><div class="in"><div class="row" style="display:grid;grid-template-columns:minmax(0,1fr)"><h1>${esc(copy)}</h1><details><summary>Who?</summary><p>All.</p></details><form method="post" action="https://www.acme.example/lead"><label for="e">Email</label><input type="email" id="e" name="email" required><select name="s"><option>One</option></select><button type="submit">Send</button></form></div></div></section>\n<script>document.querySelectorAll('.carousel').forEach(function(c){c.scrollBy({left:1})})</script>\n</div>` });
const fails = async (p: Promise<unknown>) => { try { await p; } catch (e) { expect(e).toBeInstanceOf(ConnectorError); return e as ConnectorError; } throw new Error('expected a failure'); };

/** Set WP_LIVE_LOCKED=1 when the site has DISALLOW_UNFILTERED_HTML. Then only this part runs. */
const locked = !!process.env.WP_LIVE_LOCKED;
it.skipIf(!url || !locked)('a site that takes the right from everyone is refused before saving, though the role still claims it', async () => {
  expect((await raw('admin', 'GET', '/users/me')).capabilities.unfiltered_html).toBe(true); const count = async () => (await raw('admin', 'GET', '/pages')).length, before = await count();
  for (const u of ['admin', 'editor']) { expect(await fails(cmsConnector(cfg(u)).preflight(page()))).toMatchObject({ vendorCode: 'NO_HTML' }); expect(await fails(cmsConnector(cfg(u)).deploy({ name: 'x', page: page() }))).toMatchObject({ vendorCode: 'NO_HTML' }); } expect(await count()).toBe(before);
  // With no page to look at, the check after saving is what catches it.
  for (;;) { const all = await (await fetch(`${url}/?rest_route=/wp/v2/pages&context=edit&status=any,trash&per_page=100`, { headers: { authorization: `Basic ${Buffer.from(`admin:${users.admin}`).toString('base64')}` } })).json() as { id: number }[]; if (!all.length) break; for (const p of all) await raw('admin', 'DELETE', `/pages/${p.id}`); }
  expect(await fails(cmsConnector(cfg('admin')).deploy({ name: 'x', page: page() }))).toMatchObject({ vendorCode: 'MARKUP_CHANGED', externalId: expect.stringMatching(/^\d+$/), message: expect.stringMatching(/removed: style, script, form/) });
});
describe.skipIf(!url || locked)('a real WordPress', () => {
  it.each(['admin', 'editor'])('%s: keeps the page exactly, and shows the words exactly', async (user) => {
    const c = cmsConnector(cfg(user)), r = await c.deploy({ name: 'x', page: page() }); expect(r.status).toBe('created'); expect(r.notes!.join(' ')).not.toMatch(/changes how the page shows/);
    const got = await raw(user, 'GET', `/pages/${r.externalId}`); expect(got.status).toBe('draft'); expect(got.title.raw).toBe('Terms & "plans"'); expect(got.content.rendered).toContain('<style>.galley-page h1'); expect(got.content.rendered).not.toMatch(/&#8217;|&#8220;|&#8211;|&#8230;|wp-smiley|class="gallery/);
    const again = await c.deploy({ name: 'x', page: page('Second'), externalId: r.externalId }); expect(again).toMatchObject({ externalId: r.externalId, status: 'updated' }); expect((await c.read(r.externalId)).html).toContain('Second'); expect((await raw(user, 'GET', `/pages/${r.externalId}`)).status).toBe('draft');
  });
  it('plain copy would have been changed without the codes', async () => { const p = await raw('admin', 'POST', '/pages', { status: 'draft', content: `<!-- wp:html -->\n<p>It's "x" -- a... [gallery] :)</p>\n<!-- /wp:html -->` }); expect(p.content.rendered).toMatch(/&#8217;/); expect(p.content.rendered).toMatch(/&#8230;/); });
  it('a user without unfiltered_html would break the page, and is refused before anything is saved', async () => {
    const p = await raw('limited', 'POST', '/pages', { status: 'draft', content: `<!-- wp:html -->\n${page().html}\n<!-- /wp:html -->` }); expect(p.content.raw).not.toMatch(/<style|<script|<form|<input/); expect(p.content.raw).toContain('.galley-page h1{color'); // the code is left as text
    const before = (await raw('admin', 'GET', '/pages')).length; expect(await fails(cmsConnector(cfg('limited')).preflight(page()))).toMatchObject({ vendorCode: 'NO_HTML' }); expect(await fails(cmsConnector(cfg('limited')).deploy({ name: 'x', page: page() }))).toMatchObject({ vendorCode: 'NO_HTML' }); expect((await raw('admin', 'GET', '/pages')).length).toBe(before);
    expect(await fails(cmsConnector(cfg('author')).preflight(page()))).toMatchObject({ vendorCode: 'NO_PAGES' }); expect((await fails(cmsConnector({ ...cfg('admin'), credentials: { username: 'admin', applicationPassword: 'wrong wrong' } }).preflight(page()))).message).toMatch(/sign-in failed/);
  });
  it('never changes a page visitors can see, and starts again when a draft was deleted', async () => {
    const c = cmsConnector(cfg('editor')), a = await c.deploy({ name: 'x', page: page('First') });
    for (const status of ['publish', 'private']) { await raw('editor', 'POST', `/pages/${a.externalId}`, { status }); const b = await c.deploy({ name: 'x', page: page('Later'), externalId: a.externalId }); expect(b.status).toBe('created'); expect(b.externalId).not.toBe(a.externalId); expect(b.notes![0]).toMatch(/left it alone/); const live = await raw('editor', 'GET', `/pages/${a.externalId}`); expect(live.status).toBe(status); expect(live.content.raw).toContain('First'); }
    await raw('editor', 'DELETE', `/pages/${a.externalId}`); expect((await c.deploy({ name: 'x', page: page('Again'), externalId: a.externalId })).status).toBe('created');
  });
  it('says so when the page template does not exist', async () => { expect((await fails(cmsConnector(cfg('editor', { template: 'nope' })).deploy({ name: 'x', page: page() }))).message).toMatch(/page template/); });

  describe('from Galley', () => {
    let w: World; beforeAll(async () => { w = await world({ campaigns: true }); }, 60_000); afterAll(() => w?.close());
    it('sends an approved landing page through the usual release path, and nothing before approval', async () => {
      const m = await w.as('marketer'), id = (await m('GET', '/v1/emails?page_size=50')).body.data.find((e: { channel: string }) => e.channel === 'landing_page').id as string;
      // Galley refuses a local address when an admin adds one, so the row is written directly.
      const { tenantId } = w.seeded, [conn] = await w.d.db.insert(t.connections).values({ tenantId, provider: 'wordpress', name: 'Local site', baseUrl: url, credentials: encrypt(JSON.stringify(cfg('editor').credentials), w.d.env.SECRET_KEY), settings: {}, sandbox: false, libraryIds: [] }).returning();
      expect((await m('POST', `/v1/emails/${id}/deploy`, { connection_id: conn!.id })).body.error.code).toBe('RELEASE_BLOCKED');
      const now = (await m('GET', `/v1/emails/${id}`)).body.data; expect((await m('POST', `/v1/emails/${id}/review`, { save_version: now.save_version })).status).toBe(200);
      for (const r of ['lead', 'reviewer', 'legal']) await (await w.as(r))('POST', `/v1/emails/${id}/review/decision`, { decision: 'approved', content_hash: now.content_hash });
      const r = await m('POST', `/v1/emails/${id}/deploy`, { connection_id: conn!.id }); expect(r.status, JSON.stringify(r.body)).toBe(200); expect(r.body.data.contentHash).toBe(now.content_hash); expect(r.body.data.detail.notes.join(' ')).not.toMatch(/changes how/);
      const got = await raw('editor', 'GET', `/pages/${r.body.data.externalId}`); expect(got.status).toBe('draft'); expect(got.content.raw).not.toMatch(/Jordan|preview\.galley/); expect((await w.d.db.select().from(t.deployments).where(eq(t.deployments.connectionId, conn!.id))).map((d) => d.status)).toEqual(['done']);
    });
  });
});
