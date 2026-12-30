import { afterAll, beforeAll, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { t } from '../src/db/index.js';
import { isPublicIp } from '@galley/connectors';
import { world, type Call, type World } from './helpers.js';
let w: World, admin: Call, marketer: Call, retail: Call, reviewer: Call, legal: Call;
beforeAll(async () => { w = await world({ campaigns: true }); [admin, marketer, retail, reviewer, legal] = await Promise.all(['admin', 'marketer', 'retail', 'reviewer', 'legal'].map(w.as)) as [Call, Call, Call, Call, Call]; }, 60_000);
afterAll(() => w?.close());

it('changing one library rule leaves the others alone', async () => {
  const id = w.seeded.libraries.retail_banking, before = (await admin('GET', `/v1/libraries/${id}`)).body.data.config;
  const r = await admin('PATCH', `/v1/libraries/${id}/config`, { tags: ['product'] });
  expect(r.status).toBe(200);
  expect(r.body.data).toEqual({ ...before, tags: ['product'] });
  expect(before.qa).toEqual({ 'image-weight': 'block' });
});
it('a Brand Book change after approval blocks release until a new review', async () => {
  const id = w.seeded.emails.workshop, conn = w.seeded.connections.sfmc;
  expect((await marketer('POST', `/v1/emails/${id}/preflight`, { connection_id: conn })).status).toBe(200);
  const book = (await admin('GET', '/v1/brand-books')).body.data.find((b: { name: string }) => b.name.includes('Wealth'));
  await admin('PUT', `/v1/brand-books/${book.id}`, { version: book.version, data: { ...book.data, fonts: { ...book.data.fonts, body: 'Verdana, sans-serif' } } });
  const r = await marketer('POST', `/v1/emails/${id}/deploy`, { connection_id: conn });
  expect([r.status, r.body.error.code]).toEqual([409, 'RELEASE_BLOCKED']);
  expect(r.body.error.message).toContain('changed how this email renders');
  // The way out has to work: the same content, sent for signatures again.
  const mail = (await marketer('GET', `/v1/emails/${id}`)).body.data;
  expect((await marketer('POST', `/v1/emails/${id}/review`, { save_version: mail.save_version })).body.data.status).toBe('open');
  expect((await marketer('GET', `/v1/emails/${id}`)).body.data.status).toBe('in_review');
});
it('a dropped database connection fails only what was using it, and never stops the server', async () => {
  // The way a database restart looks from here: every connection goes at once, idle or halfway through a change.
  const cut = () => w.pool.query('select count(pg_terminate_backend(pid)) from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()');
  const name = async () => (await w.d.db.select({ name: t.tenants.name }).from(t.tenants).where(eq(t.tenants.id, w.seeded.tenantId)))[0]!.name, before = await name();
  const halfway = w.d.db.transaction(async (tx) => { await tx.update(t.tenants).set({ name: 'Half a change' }).where(eq(t.tenants.id, w.seeded.tenantId)); await cut(); await new Promise((r) => setTimeout(r, 50)); await tx.select().from(t.tenants).limit(1); });
  await expect(halfway).rejects.toThrow();
  await Promise.all([1, 2, 3].map(() => w.pool.query('select pg_sleep(0.02)'))); await cut(); await new Promise((r) => setTimeout(r, 50));
  expect(await name()).toBe(before);
  expect((await admin('GET', '/v1/libraries')).status).toBe(200);
});
it('exporting an unknown audience is an error, not the default audience', async () => {
  const id = w.seeded.emails.deposit;
  expect((await retail('GET', `/v1/emails/${id}/export?format=html&variant=nope`)).status).toBe(404);
  expect((await retail('GET', `/v1/emails/${id}/export?format=html`)).status).toBe(200);
});
it('an exported file keeps its tags and never holds a sample name', async () => {
  const r = await retail('GET', `/v1/emails/${w.seeded.emails.deposit}/export?format=html`), html = r.raw.toString();
  expect(html).toContain('{{'); expect(html).not.toMatch(/Jordan|preview\.galley\.invalid|data-g-/);
});
it('connections can only point at public hosts or the exact sandbox', async () => {
  const add = (base_url: string, extra = {}) => admin('POST', '/v1/connections', { provider: 'braze', name: 'x', base_url, credentials: { apiKey: 'k' }, ...extra });
  const port = new URL(w.sandbox).port;
  for (const u of [`http://127.0.0.1:${port}@evil.example/braze`, 'http://127.0.0.1:5432', 'https://10.0.0.5', 'https://169.254.169.254/latest', 'http://example.com', 'https://[::1]/']) expect([u, (await add(u)).status]).toEqual([u, 422]);
  expect((await add(`${w.sandbox}/braze`, { auth_url: 'http://192.168.1.1/token' })).status).toBe(422);
  const ok = await add(`${w.sandbox}/braze`); expect([ok.status, ok.body.data.sandbox]).toEqual([201, true]);
  expect(['8.8.8.8', '2606:4700::1111'].every(isPublicIp)).toBe(true);
  expect(['127.0.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1', '100.64.0.1', '172.20.0.1'].some(isPublicIp)).toBe(false);
});
it('app schemes may register, script schemes may not', async () => {
  const reg = (u: string) => w.anon('POST', '/oauth/register', { client_name: 'Editor', redirect_uris: [u] });
  for (const u of ['cursor://anysphere.cursor-mcp/oauth/callback', 'http://localhost:3000/cb', 'https://claude.ai/cb']) expect([u, (await reg(u)).status]).toEqual([u, 201]);
  for (const u of ['javascript:alert(1)', 'data:text/html,x', 'http://evil.example/cb', 'file:///etc/passwd']) expect([u, (await reg(u)).status]).toEqual([u, 400]);
});
it('a bad file does not use up an upload link', async () => {
  const id = w.seeded.emails.review, s = await marketer('POST', '/v1/images/sessions', { email_id: id, labels: ['Hero'] }), path = new URL(s.body.data.url).pathname;
  const send = (data: Buffer) => { const b = 'xx'; return w.anon('POST', path, Buffer.concat([Buffer.from(`--${b}\r\ncontent-disposition: form-data; name="file0"; filename="a.png"\r\ncontent-type: image/png\r\n\r\n`), data, Buffer.from(`\r\n--${b}--\r\n`)]), { 'content-type': `multipart/form-data; boundary=${b}` }); };
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  expect((await send(Buffer.from('not an image'))).status).toBe(422);
  expect((await send(png)).status).toBe(200);
  expect((await send(png)).status).toBe(422);
  expect((await marketer('GET', `/v1/images/sessions/${s.body.data.id}`)).body.data).toMatchObject({ done: true, images: [{ width: 1, height: 1 }] });
});
it('Segment Sets that would make too many versions are refused', async () => {
  const seg = await admin('POST', '/v1/segments', { name: 'Seg', condition: { match: 'all', predicates: [{ attribute: 'a', op: 'eq', value: 'x' }] } });
  const sets = await Promise.all([1, 2].map((n) => admin('POST', '/v1/segment-sets', { name: `Big ${n}`, segment_ids: Array(9).fill(seg.body.data.id) })));
  void reviewer; void legal;
  const id = w.seeded.emails.welcome, apply = (m: number, i: number) => retail('PATCH', `/v1/emails/${id}/content`, { ops: [{ op: 'apply_segment_set', moduleId: m, segmentSetId: sets[i]!.body.data.id }] });
  const a = await apply(2, 0), b = await apply(3, 1);
  expect([a.status, b.status]).toEqual([200, 422]);
  expect((await retail('GET', `/v1/emails/${id}`)).status).toBe(200);
});
it('setup that stopped partway is reported, not treated as done', async () => {
  const { seed } = await import('../src/db/seed.js');
  expect(await seed(w.d)).toBeNull();
  await w.d.db.update(t.tenants).set({ setupDoneAt: null }).where(eq(t.tenants.slug, 'acme'));
  await expect(seed(w.d)).rejects.toThrow('stopped partway');
  await w.d.db.execute(sql`update tenants set setup_done_at = now()`);
});
