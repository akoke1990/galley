import { afterAll, beforeAll, expect, it } from 'vitest';
import { world, type Call, type World } from './helpers.js';
let w: World, admin: Call, brand: Call, marketer: Call, lib: string;
beforeAll(async () => { w = await world({ campaigns: true }); [admin, brand, marketer] = await Promise.all(['admin', 'brand', 'marketer'].map(w.as)) as [Call, Call, Call]; lib = w.seeded.libraries.wealth_management!; }, 60_000);
afterAll(() => w?.close());

it('only a super admin manages people, and the last one cannot be removed', async () => {
  expect((await brand('GET', '/v1/users')).status).toBe(403);
  const made = await admin('POST', '/v1/users', { name: 'New Person', email: 'New@acme.example', role: 'marketer', library_ids: [lib], password: 'a-long-first-password' });
  expect([made.status, made.body.data.email, made.body.data.passwordHash]).toEqual([201, 'new@acme.example', undefined]);
  expect((await admin('POST', '/v1/users', { name: 'Again', email: 'new@acme.example', role: 'viewer', password: 'a-long-first-password' })).status).toBe(422);
  const me = (await admin('GET', '/v1/me')).body.data.id;
  expect((await admin('PATCH', `/v1/users/${me}`, { role: 'viewer' })).body.error.message).toBe('Keep at least one active super admin who can sign in with a password.');
});
it('removing access ends a session that is already open', async () => {
  const viewer = await w.as('viewer'), id = (await viewer('GET', '/v1/me')).body.data.id; expect((await viewer('GET', '/v1/emails')).status).toBe(200);
  expect((await admin('PATCH', `/v1/users/${id}`, { disabled: true })).status).toBe(200); expect((await viewer('GET', '/v1/emails')).status).toBe(401);
});
it('a copied library changes on its own', async () => {
  const made = await brand('POST', '/v1/libraries', { name: 'Wealth Canada', key: 'wealth_canada', region: 'Canada', copy_from: lib }), id = made.body.data.id; expect(made.status).toBe(201);
  const a = (await brand('GET', `/v1/libraries/${lib}`)).body.data, b = (await brand('GET', `/v1/libraries/${id}`)).body.data;
  expect(b.modules.map((m: { key: string }) => m.key)).toEqual(a.modules.map((m: { key: string }) => m.key)); expect(b.brand_book_id).not.toBe(a.brand_book_id);
  await brand('PUT', `/v1/brand-books/${b.brand_book_id}`, { version: 1, data: { ...b.brand, prohibited: [] } });
  expect((await brand('GET', `/v1/libraries/${lib}`)).body.data.brand.prohibited.length).toBeGreaterThan(0);
});
it('files only the current version’s PDF for outside review', async () => {
  const id = w.seeded.emails.year_end ?? Object.values(w.seeded.emails)[0], conn = w.seeded.connections.veeva, url = `/v1/emails/${id}/external-review`;
  expect((await marketer('GET', url)).body.data === null || (await marketer('GET', url)).status === 200).toBe(true);
  const doc = (await marketer('GET', `/v1/emails/${id}`)).body.data; const first = doc.doc.settings.title;
  await marketer('PATCH', `/v1/emails/${id}/content`, { save_version: doc.save_version, ops: [{ op: 'update_settings', title: `${first} 2` }] });
  expect((await marketer('POST', url, { connection_id: conn })).body.error.code).toBe('INVALID_STATE');
  const r = (await marketer('POST', '/v1/renders', { email_id: id, kind: 'pdf' })).body.data.id; for (let i = 0; i < 200 && !['done', 'failed'].includes((await marketer('GET', `/v1/renders/${r}`)).body.data.status); i++) await new Promise((k) => setTimeout(k, 100));
  expect((await marketer('POST', url, { connection_id: conn })).status).toBe(200); const s = (await marketer('GET', url)).body.data; expect(s).toMatchObject({ current: true }); expect(s.external_id).toBeTruthy();
  expect((await marketer('POST', url, { connection_id: w.seeded.connections.sfmc })).status).toBe(422);
}, 40_000);
it('a connection can be limited to one library, by an admin only', async () => {
  const id = w.seeded.connections.sfmc; expect((await brand('PATCH', `/v1/connections/${id}`, { name: 'x' })).status).toBe(403);
  expect((await admin('PATCH', `/v1/connections/${id}`, { library_ids: [lib] })).body.data.library_ids).toEqual([lib]);
});
it('a Figma import is held to the same rules and points back at the plugin’s own layers', async () => {
  const el = (await marketer('GET', `/v1/libraries/${lib}`)).body.data.modules.find((m: { key: string }) => m.key === 'hero_image').rows[0].columns[0].elements, btn = el.find((e: { type: string }) => e.type === 'button').id, head = el.find((e: { name: string }) => e.name === 'Headline').id;
  const modules = [{ key: 'hero_image', version: 1, order: 7, elements: [{ id: btn, patch: { style: { background: '#FF00FF' } } }, { id: head, patch: { content: [{ type: 'heading', level: 1, runs: [{ text: 'From a design file' }] }] } }] }];
  const v = (await marketer('POST', '/v1/figma/validate', { libraryId: lib, modules })).body.data; expect(v.declined.map((d: { path: string }) => d.path)).toEqual([expect.stringMatching(new RegExp(`^modules\\.7\\.elements\\.${btn}`))]);
  const d = await marketer('POST', '/v1/figma/drafts', { libraryId: lib, name: 'From Figma', modules }); expect(d.status).toBe(201); expect(d.body.data.declined).toHaveLength(1);
  const doc = JSON.stringify((await marketer('GET', `/v1/emails/${d.body.data.email.id}`)).body.data.doc); expect(doc).toContain('From a design file'); expect(doc).not.toContain('FF00FF');
});
it('rate limits follow the person, not the address they share', async () => {
  const a = await marketer('GET', '/v1/me'), b = await brand('GET', '/v1/me'), left = (h: Record<string, unknown>) => Number(h['ratelimit-remaining'] ?? /r=(\d+)/.exec(String(h.ratelimit))?.[1]);
  const again = await marketer('GET', '/v1/me'); expect(left(again.headers)).toBe(left(a.headers) - 1); expect(left(b.headers)).not.toBe(left(a.headers) - 1);
});
it('a new draft from an older template starts on the newest module version, with its lock', async () => {
  const src = (await brand('GET', '/v1/modules')).body.data.find((m: { key: string }) => m.key === 'cta_band').published, def = structuredClone(src); def.rows[0].columns[0].elements[0].guardrails.locked = true;
  expect((await brand('POST', '/v1/modules', def)).status).toBe(200); expect((await brand('POST', '/v1/modules/cta_band/publish', { update_policy: 'mandatory' })).status).toBe(200);
  const r = await marketer('POST', '/v1/emails', { name: 'From old template', template_id: w.seeded.templates['Client invitation'] }), band = r.body.data.email.doc.modules.find((m: { key: string }) => m.key === 'cta_band');
  expect(band.version).toBe(src.version + 1); const x = await marketer('PATCH', `/v1/emails/${r.body.data.email.id}/content`, { save_version: 1, ops: [{ op: 'update_element', moduleId: band.id, elementId: 1, patch: { content: [{ type: 'heading', level: 2, runs: [{ text: 'Mine' }] }] } }] });
  expect([x.status, x.body.error.code]).toEqual([403, 'LOCKED_CONTENT']);
});
it('made-up credentials share one rate limit', async () => {
  const left = (h: Record<string, unknown>) => Number(h['ratelimit-remaining'] ?? /r=(\d+)/.exec(String(h.ratelimit))?.[1]), hit = async (h: Record<string, string>) => left((await w.anon('GET', '/health', undefined, h)).headers);
  const n = [await hit({ cookie: 'galley_session=forged-one' }), await hit({ cookie: 'galley_session=forged-two' }), await hit({ authorization: 'Bearer forged-three' }), await hit({})]; expect(n).toEqual([n[0], n[0]! - 1, n[0]! - 2, n[0]! - 3]);
});
it('the spacing scale and approved logos bind every module that uses the Brand Book', async () => {
  const mods = (await brand('GET', '/v1/modules')).body.data as { key: string; published: any }[], letter = structuredClone(mods.find((m) => m.key === 'letter')!.published), header = structuredClone(mods.find((m) => m.key === 'header_simple')!.published);
  const off = await brand('POST', '/v1/modules', { ...letter, style: { ...letter.style, paddingY: 27 } }); expect([off.status, off.body.error.code, off.body.error.details.rule]).toEqual([403, 'GUARDRAIL_VIOLATION', 'spacing']);
  expect((await brand('POST', '/v1/modules', { ...letter, style: { ...letter.style, paddingY: 48 } })).status).toBe(200);
  // A module no library uses yet is checked when it is added to one.
  const fresh = { ...letter, key: 'brand_new', name: 'Brand new', style: { ...letter.style, paddingY: 27 } }; expect((await brand('POST', '/v1/modules', fresh)).status).toBe(200); expect((await brand('POST', '/v1/modules/brand_new/publish', { update_policy: 'optional', library_ids: [lib] })).body.error.details.rule).toBe('spacing');
  header.rows[0].columns[0].elements[0].src = 'https://www.acme.example/other.png'; expect((await brand('POST', '/v1/modules', header)).body.error.details.rule).toBe('logo');
});
it('pictures come in from a connected library, and only a brand admin approves them', async () => {
  const id = w.seeded.connections.aem, url = `/v1/connections/${id}/assets`; expect((await marketer('GET', `${url}?path=acme`)).body.data.folders.map((f: { name: string }) => f.name)).toEqual(['branches', 'seasons']);
  const path = 'acme/seasons/winter-hills.png'; expect((await marketer('POST', `${url}/import`, { path, approve: true })).status).toBe(403);
  const r = await brand('POST', `${url}/import`, { path, approve: true }); expect([r.status, r.body.data.alt, r.body.data.width, r.body.data.approved]).toEqual([201, 'Winter hills', 600, true]);
  expect((await (await w.as('legal'))('GET', url)).status).toBe(403);
});
it('disconnecting erases the credentials and keeps the history', async () => {
  const id = w.seeded.connections.braze!, retail = await w.as('retail'), mail = w.seeded.emails; expect((await brand('DELETE', `/v1/connections/${id}`)).status).toBe(403); expect((await admin('DELETE', `/v1/connections/${id}`)).status).toBe(200);
  const [row] = (await w.pool.query('select credentials, disconnected_at from connections where id = $1', [id])).rows; expect(row.credentials).toBe(''); expect(row.disconnected_at).not.toBeNull();
  expect((await admin('GET', '/v1/connections')).body.data.some((c: { id: string }) => c.id === id)).toBe(false); expect((await admin('DELETE', `/v1/connections/${id}`)).status).toBe(404);
  const past = (await Promise.all(Object.values(mail).map((e) => admin('GET', `/v1/emails/${e}/deployments`)))).flatMap((r) => r.body.data), mine = past.find((x: { connectionId: string }) => x.connectionId === id); expect(mine.connection).toBe('Braze sandbox');
  expect((await retail('POST', `/v1/emails/${mine.emailId}/preflight`, { connection_id: id })).status).toBe(404); expect((await admin('GET', '/v1/audit?limit=5')).body.data[0].action).toBe('connection.removed');
});
it('one Segment Set across a whole email makes three versions, not a product', async () => {
  const made = (await marketer('POST', '/v1/emails', { name: 'Whole email', template_id: w.seeded.templates['Client invitation'] })).body.data.email, set = (await marketer('GET', `/v1/segment-sets?library_id=${lib}`)).body.data[0], content = made.doc.modules.filter((m: { role: string }) => m.role === 'content');
  const r = await marketer('PATCH', `/v1/emails/${made.id}/content`, { save_version: made.save_version, ops: content.map((m: { id: string }) => ({ op: 'apply_segment_set', moduleId: m.id, segmentSetId: set.id, segments: [] })) });
  expect(r.status).toBe(200); expect(content.length).toBeGreaterThan(2); expect((await marketer('GET', `/v1/emails/${made.id}`)).body.data.variants).toHaveLength(set.segments.length);
});
it('while single sign-on is required, the last super admin with a password stays', async () => {
  const me = (await admin('GET', '/v1/me')).body.data, q = (x: string, v: unknown[] = []) => w.pool.query(x, v);
  await q("insert into users (tenant_id, email, name, role) values ($1, 'second@acme.example', 'Second Admin', 'super_admin')", [me.tenant.id]);
  await q('update sso_configs set required = true where tenant_id = $1', [me.tenant.id]); expect((await admin('PATCH', `/v1/users/${me.id}`, { role: 'viewer' })).status).toBe(422);
  await q('update sso_configs set required = false where tenant_id = $1', [me.tenant.id]); expect((await admin('PATCH', `/v1/users/${me.id}`, { role: 'viewer' })).status).toBe(200);
});
