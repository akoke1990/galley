import { afterAll, beforeAll, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { COOKIE } from '../src/auth.js';
import { hashToken, newToken } from '../src/crypto.js';
import { t } from '../src/db/index.js';
import { world, type Call, type World } from './helpers.js';
let w: World, admin: Call, scim: Call, token: string, retailLib: string, wealthLib: string;
const USER = 'urn:ietf:params:scim:schemas:core:2.0:User', ENT = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User', PATCH = 'urn:ietf:params:scim:api:messages:2.0:PatchOp', TYPE = { 'content-type': 'application/scim+json' };
beforeAll(async () => {
  w = await world(); admin = await w.as('admin'); retailLib = w.seeded.libraries.retail_banking!; wealthLib = w.seeded.libraries.wealth_management!;
  token = (await admin('POST', '/v1/settings/scim/tokens', { name: 'Entra' })).body.data.token; const call = w.token(token); scim = (m, u, b, h = {}) => call(m, `/scim/v2${u}`, b, { ...(b === undefined ? {} : TYPE), ...h });
  await admin('PATCH', '/v1/settings/sso', { group_map: [{ group: 'grp-legal', role: 'legal_reviewer' }, { group: 'Retail', role: 'marketer', library_ids: [retailLib] }, { group: 'Builders', role: 'marketer' }], default_role: 'viewer', default_library_ids: [wealthLib] });
}, 60_000);
afterAll(() => w?.close());
const entra = (n: string, x: object = {}) => ({ schemas: [USER, ENT], externalId: `ext-${n}`, userName: `${n}@acme.example`, active: true, emails: [{ primary: true, type: 'work', value: `${n}@acme.example` }], meta: { resourceType: 'User' }, name: { formatted: `${n} Person`, familyName: 'Person', givenName: n }, roles: [], ...x });
const make = async (n: string, x: object = {}) => { const r = await scim('POST', '/Users', entra(n, x)); expect(r.status).toBe(201); return r.body.id as string; };
const patch = (path: string, ...Operations: object[]) => scim('PATCH', path, { schemas: [PATCH], Operations });
const row = async (id: string) => (await w.d.db.select().from(t.users).where(eq(t.users.id, id)))[0]!;
const access = async (id: string) => { const u = await row(id); return [u.role, u.libraryIds]; };
const find = (path: string, filter: string, more = '') => scim('GET', `${path}?filter=${encodeURIComponent(filter)}${more}`);
/** A session and assistant tokens for someone, as if they had signed in. */
const signedIn = async (userId: string) => {
  const ses = newToken('ses'), access = newToken('gat'), refresh = newToken('grt'), expiresAt = new Date(Date.now() + 3600_000), client = (await w.anon('POST', '/oauth/register', { client_name: 'Assistant', redirect_uris: ['http://localhost/cb'] })).body.client_id;
  await w.d.db.insert(t.sessions).values({ tokenHash: hashToken(ses), userId, expiresAt }); await w.d.db.insert(t.oauthTokens).values([{ tokenHash: hashToken(access), kind: 'access', familyId: 'f' + userId, clientId: client, userId, scopes: ['emails:read'], expiresAt }, { tokenHash: hashToken(refresh), kind: 'refresh', familyId: 'f' + userId, clientId: client, userId, scopes: ['emails:read'], expiresAt }]);
  return { web: (u: string) => w.anon('GET', u, undefined, { cookie: `${COOKIE}=${ses}` }), agent: w.token(access), renew: () => w.anon('POST', '/oauth/token', { grant_type: 'refresh_token', client_id: client, refresh_token: refresh }), cookie: `${COOKIE}=${ses}`, access };
};

it('answers in SCIM’s own format', async () => {
  const made = await scim('POST', '/Users', entra('ada')), u = made.body;
  expect(made.status).toBe(201); expect(made.headers['content-type']).toMatch(/^application\/scim\+json/); expect(made.headers.location).toBe(`${w.d.env.API_URL}/scim/v2/Users/${u.id}`);
  expect(u).toMatchObject({ schemas: [USER], externalId: 'ext-ada', userName: 'ada@acme.example', active: true, displayName: 'ada Person', name: { givenName: 'ada', familyName: 'Person', formatted: 'ada Person' }, emails: [{ value: 'ada@acme.example', type: 'work', primary: true }], groups: [], meta: { resourceType: 'User', location: made.headers.location } });
  expect((await scim('GET', `/Users/${u.id}`)).body).toEqual(u);
  const dup = await scim('POST', '/Users', entra('ada')); expect([dup.status, dup.body]).toEqual([409, { schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], status: '409', scimType: 'uniqueness', detail: 'That userName is already in use.' }]);
  expect((await scim('POST', '/Users', entra('ada2', { emails: [{ value: 'ADA@acme.example' }] }))).body.scimType).toBe('uniqueness');
  const none = await scim('GET', '/Users/nope'); expect([none.status, none.body.status, none.headers['content-type']]).toEqual([404, '404', expect.stringMatching(/^application\/scim\+json/)]); expect((await scim('GET', '/Nothing')).body.schemas).toEqual(['urn:ietf:params:scim:api:messages:2.0:Error']);
  for (const [b, type] of [[{ userName: 'no-address' }, 'invalidValue'], [{}, 'invalidValue'], [{ userName: 'x@acme.example', active: 'maybe' }, 'invalidValue']] as const) { const r = await scim('POST', '/Users', b); expect([r.status, r.body.scimType]).toEqual([400, type]); }
  const broken = await w.token(token)('POST', '/scim/v2/Users', Buffer.from('{oops'), TYPE); expect([broken.status, broken.body.scimType]).toEqual([400, 'invalidSyntax']);
  for (const p of ['ServiceProviderConfig', 'ResourceTypes', 'Schemas', `Schemas/${USER}`, 'ResourceTypes/Group']) expect([p, (await scim('GET', `/${p}`)).status]).toEqual([p, 200]);
  expect((await scim('GET', '/ServiceProviderConfig')).body).toMatchObject({ patch: { supported: true }, bulk: { supported: false }, etag: { supported: false } });
});
it('finds people the way Entra and Okta look for them', async () => {
  const id = await make('grace'), one = async (f: string) => (await find('/Users', f)).body;
  for (const f of ['userName eq "GRACE@acme.example"', 'externalId eq "ext-grace"', 'displayName eq "grace person"', 'emails[type eq "work"].value eq "grace@acme.example"', `id eq "${id}"`, 'userName Eq "grace@acme.example" and externalId eq "ext-grace"', `${USER}:userName eq "grace@acme.example"`]) expect([f, (await one(f)).Resources.map((u: any) => u.id)]).toEqual([f, [id]]);
  expect(await one('userName eq "8a1c-not-there"')).toEqual({ schemas: ['urn:ietf:params:scim:api:messages:2.0:ListResponse'], totalResults: 0, startIndex: 1, itemsPerPage: 0, Resources: [] });
  expect((await one('externalId eq "EXT-GRACE"')).totalResults).toBe(0);
  for (const f of ['userName co "a"', 'userName', 'password eq "x"', 'userName eq "a" or userName eq "b"', `userName eq "x' or 1=1 --`]) { const r = await find('/Users', f); expect([f, r.status, r.body.scimType]).toEqual([f, 400, 'invalidFilter']); }
  // People added by hand are found too, so the directory takes them on instead of failing on a duplicate.
  const hand = await one('userName eq "brand@acme.example"'); expect(hand.Resources[0].id).toBe(w.seeded.actors.brand!.userId);
});
it('pages through everyone once, in a steady order', async () => {
  for (let i = 0; i < 7; i++) await make(`page${i}`);
  const all = (await scim('GET', '/Users?count=200')).body, seen: string[] = []; expect(all.totalResults).toBe(all.Resources.length);
  for (let at = 1; at <= all.totalResults; at += 4) { const p = (await scim('GET', `/Users?startIndex=${at}&count=4`)).body; expect([p.startIndex, p.totalResults, p.itemsPerPage]).toEqual([at, all.totalResults, p.Resources.length]); seen.push(...p.Resources.map((u: any) => u.id)); }
  expect(seen).toEqual(all.Resources.map((u: any) => u.id)); expect(new Set(seen).size).toBe(seen.length);
  expect((await scim('GET', '/Users?count=0')).body).toMatchObject({ totalResults: all.totalResults, itemsPerPage: 0, Resources: [] }); expect((await scim('GET', '/Users?startIndex=0&count=1')).body.startIndex).toBe(1); expect((await scim('GET', '/Users?startIndex=9999')).body.Resources).toEqual([]);
  expect((await scim('GET', '/Users?count=x')).status).toBe(400); expect(Object.keys((await scim('GET', '/Users?count=1&attributes=userName')).body.Resources[0]).sort()).toEqual(['id', 'schemas', 'userName']);
});
it('accepts Entra’s changes to a person', async () => {
  const id = await make('linus');
  const r = await patch(`/Users/${id}`, { op: 'Replace', path: 'displayName', value: 'Linus L' }, { op: 'Replace', path: 'emails[type eq "work"].value', value: 'linus.l@acme.example' }, { op: 'Add', path: 'name.givenName', value: [{ $ref: null, value: 'Linus' }] }, { op: 'Replace', path: 'externalId', value: 'new-ext' }, { op: 'Replace', path: `${ENT}:employeeNumber`, value: '7' }, { op: 'Add', path: 'title', value: 'Ignored' });
  expect([r.status, r.body.displayName, r.body.emails[0].value, r.body.name.givenName, r.body.externalId, r.body.userName]).toEqual([200, 'Linus L', 'linus.l@acme.example', 'Linus', 'new-ext', 'linus@acme.example']);
  await patch(`/Users/${id}`, { op: 'Replace', path: 'externalId', value: 'newer' }); expect((await admin('GET', `/v1/audit?target_id=${id}`)).body.data[0]).toMatchObject({ actorName: 'Directory sync', data: { from: { externalId: 'new-ext' }, to: { externalId: 'newer' } } }); await patch(`/Users/${id}`, { op: 'Replace', path: 'externalId', value: 'new-ext' });
  const flagged = await patch(`/Users/${id}`, { op: 'replace', value: { displayName: 'Bjfe', 'name.familyName': 'Unua', [`${ENT}:employeeNumber`]: 'A' } }); expect([flagged.body.displayName, flagged.body.name.familyName]).toEqual(['Bjfe', 'Unua']);
  for (const value of ['False', false, [{ $ref: null, value: 'False' }]]) { expect((await patch(`/Users/${id}`, { op: 'Replace', path: 'active', value })).body.active).toBe(false); expect((await find('/Users', 'externalId eq "new-ext"')).body.Resources[0].active).toBe(false); expect((await patch(`/Users/${id}`, { op: 'Replace', path: 'active', value: 'True' })).body.active).toBe(true); }
  // One bad step, and none of it is applied.
  const half = await patch(`/Users/${id}`, { op: 'Replace', path: 'displayName', value: 'Half' }, { op: 'Replace', path: 'active', value: 'perhaps' }); expect([half.status, (await row(id)).name]).toEqual([400, 'Bjfe']);
  for (const [o, type] of [[{ op: 'move', path: 'x' }, 'invalidSyntax'], [{ op: 'remove' }, 'noTarget'], [{ op: 'remove', path: 'userName' }, 'mutability'], [{ op: 'replace', path: 'emails[', value: 'x' }, 'invalidPath']] as const) { const x = await patch(`/Users/${id}`, o); expect([o, x.status, x.body.scimType]).toEqual([o, 400, type]); }
  expect((await patch(`/Users/${id}`, { op: 'Replace', path: 'userName', value: 'ada@acme.example' })).status).toBe(409);
});
it('accepts Okta’s changes to a person, and forgets the password it sends', async () => {
  const okta = { schemas: [USER], userName: 'okta@acme.example', name: { givenName: 'Okta', familyName: 'Person' }, emails: [{ primary: true, value: 'okta@acme.example', type: 'work' }], displayName: 'Okta Person', locale: 'en-US', externalId: '00ujl29u0le5T6Aj10h7', groups: [], password: '1mz050nq-long-enough', active: true };
  const made = await scim('POST', '/Users', okta); expect([made.status, made.body.password]).toEqual([201, undefined]); const id = made.body.id;
  expect((await w.anon('POST', '/v1/auth/login', { email: 'okta@acme.example', password: okta.password })).status).toBe(401); expect((await row(id)).passwordHash).toBeNull();
  expect((await scim('PUT', `/Users/${id}`, { ...okta, id, name: { givenName: 'Okta', familyName: 'Renamed' }, displayName: 'Okta Renamed' })).body).toMatchObject({ id, displayName: 'Okta Renamed', name: { familyName: 'Renamed' } });
  expect((await patch(`/Users/${id}`, { op: 'replace', value: { active: false } })).body.active).toBe(false); expect((await patch(`/Users/${id}`, { op: 'replace', value: { active: true } })).body.active).toBe(true);
  const g = (await scim('POST', '/Groups', { schemas: ['urn:ietf:params:scim:schemas:core:2.0:Group'], displayName: 'Okta group', members: [] })).body; expect((await patch(`/Groups/${g.id}`, { op: 'replace', value: { id: g.id, displayName: 'Okta group 2' } })).status).toBe(204);
  await patch(`/Groups/${g.id}`, { op: 'add', path: 'members', value: [{ value: id, display: 'okta@acme.example' }] }); expect((await scim('GET', `/Groups/${g.id}`)).body).toMatchObject({ displayName: 'Okta group 2', members: [{ value: id }] });
  expect(JSON.stringify((await admin('GET', '/v1/audit?limit=500')).body)).not.toContain(okta.password);
});
it('groups set the role and libraries, first match first', async () => {
  const id = await make('margaret'); expect(await access(id)).toEqual(['viewer', [wealthLib]]);
  // Entra makes the group empty, then adds people. Its external ID is the object ID, which a rule may name instead.
  const retail = (await scim('POST', '/Groups', { schemas: ['urn:ietf:params:scim:schemas:core:2.0:Group', 'http://schemas.microsoft.com/2006/11/ResourceManagement/ADSCIM/2.0/Group'], externalId: 'grp-retail', displayName: 'Retail', meta: { resourceType: 'Group' } })).body, legal = (await scim('POST', '/Groups', { externalId: 'grp-legal', displayName: 'Legal and compliance' })).body;
  expect((await patch(`/Groups/${retail.id}`, { op: 'Add', path: 'members', value: [{ $ref: null, value: id }] })).status).toBe(204); expect(await access(id)).toEqual(['marketer', [retailLib]]);
  await patch(`/Groups/${legal.id}`, { op: 'Add', path: 'members', value: [{ value: id }] }); expect(await access(id)).toEqual(['legal_reviewer', []]);
  expect((await scim('GET', `/Users/${id}`)).body.groups.map((g: any) => g.display)).toEqual(['Legal and compliance', 'Retail']);
  // Each way of removing someone.
  await patch(`/Groups/${legal.id}`, { op: 'Remove', path: 'members', value: [{ $ref: null, value: id }] }); expect(await access(id)).toEqual(['marketer', [retailLib]]);
  await patch(`/Groups/${retail.id}`, { op: 'remove', path: `members[value eq "${id}"]` }); expect(await access(id)).toEqual(['viewer', [wealthLib]]);
  await patch(`/Groups/${retail.id}`, { op: 'replace', path: 'members', value: [{ value: id }] }); expect((await access(id))[0]).toBe('marketer'); await patch(`/Groups/${retail.id}`, { op: 'remove', path: 'members' }); expect((await access(id))[0]).toBe('viewer');
  await scim('PUT', `/Groups/${retail.id}`, { displayName: 'Retail', members: [{ value: id }] }); expect((await access(id))[0]).toBe('marketer');
  // A new name no longer matches the rule, and a change to the map applies at once.
  await patch(`/Groups/${retail.id}`, { op: 'Replace', path: 'displayName', value: 'Shops' }); expect((await access(id))[0]).toBe('viewer');
  const map = (await admin('GET', '/v1/settings/sso')).body.data.group_map; await admin('PATCH', '/v1/settings/sso', { group_map: [{ group: 'Shops', role: 'brand_reviewer' }, ...map] }); expect((await access(id))[0]).toBe('brand_reviewer'); await admin('PATCH', '/v1/settings/sso', { group_map: map });
  await patch(`/Groups/${retail.id}`, { op: 'Replace', path: 'displayName', value: 'Retail' }); expect((await access(id))[0]).toBe('marketer'); expect((await admin('GET', '/v1/settings/scim/groups')).body.data.find((g: any) => g.name === 'Retail')).toMatchObject({ external_id: 'grp-retail', members: 1 });
  expect((await scim('DELETE', `/Groups/${retail.id}`)).status).toBe(204); expect((await access(id))[0]).toBe('viewer'); expect((await scim('GET', `/Groups/${retail.id}`)).status).toBe(404);
  const seen = (await admin('GET', `/v1/audit?target_id=${id}`)).body.data; expect(seen[0]).toMatchObject({ actorName: 'Directory sync', via: 'service: SCIM token "Entra"', action: 'user.updated', data: { from: { role: 'marketer' }, to: { role: 'viewer' } } });
});
it('groups are found by name, without their members, and refuse people who do not exist', async () => {
  const id = await make('radia'), g = (await scim('POST', '/Groups', { displayName: 'Net', members: [{ value: id }] })).body; expect(g.members).toHaveLength(1);
  const r = await find('/Groups', 'displayName eq "net"', '&excludedAttributes=members'); expect([r.body.totalResults, r.body.Resources[0].id, r.body.Resources[0].members]).toEqual([1, g.id, undefined]); expect((await scim('GET', `/Groups/${g.id}?excludedAttributes=members`)).body.members).toBeUndefined();
  expect((await find('/Groups', `id eq "${g.id}" and members eq "${id}"`)).body.totalResults).toBe(1); expect((await scim('POST', '/Groups', { displayName: 'NET' })).status).toBe(409);
  const [o] = await w.d.db.insert(t.tenants).values({ name: 'Other', slug: 'other' }).returning(), [x] = await w.d.db.insert(t.users).values({ tenantId: o!.id, email: 'x@other.example', name: 'X', role: 'viewer' }).returning();
  for (const value of ['nope', x!.id, g.id]) expect((await patch(`/Groups/${g.id}`, { op: 'add', path: 'members', value: [{ value }] })).status).toBe(400);
  expect((await scim('GET', `/Users/${x!.id}`)).status).toBe(404); expect((await patch(`/Users/${x!.id}`, { op: 'replace', path: 'active', value: false })).status).toBe(404); expect((await scim('DELETE', `/Users/${x!.id}`)).status).toBe(404); expect((await find('/Users', 'userName eq "x@other.example"')).body.totalResults).toBe(0);
  const taken = await scim('POST', '/Users', entra('x', { userName: 'x@other.example', emails: [] })); expect([taken.status, taken.body.detail]).toEqual([409, 'That email address is already in use.']);
});
it('switching someone off ends their session and assistant tokens at once, for good', async () => {
  const id = await make('barbara'), s = await signedIn(id); expect([(await s.web('/v1/me')).status, (await s.agent('GET', '/v1/emails')).status]).toEqual([200, 200]);
  await patch(`/Users/${id}`, { op: 'Replace', path: 'active', value: 'False' }); expect([(await s.web('/v1/me')).status, (await s.agent('GET', '/v1/emails')).status, (await s.renew()).status]).toEqual([401, 401, 400]);
  await patch(`/Users/${id}`, { op: 'Replace', path: 'active', value: 'True' }); expect((await row(id)).disabled).toBe(false); expect([(await s.web('/v1/me')).status, (await s.agent('GET', '/v1/emails')).status, (await s.renew()).status]).toEqual([401, 401, 400]);
  // The same when a super admin does it by hand.
  const again = await signedIn(id); await admin('PATCH', `/v1/users/${id}`, { disabled: true }); await admin('PATCH', `/v1/users/${id}`, { disabled: false }); expect((await again.web('/v1/me')).status).toBe(401);
});
it('delete switches off and hides, and hiring again brings the same account back', async () => {
  const id = await make('edsger'), s = await signedIn(id), g = (await scim('POST', '/Groups', { displayName: 'Builders', members: [{ value: id }] })).body; expect((await access(id))[0]).toBe('marketer');
  const gone = await scim('DELETE', `/Users/${id}`); expect([gone.status, gone.raw.length]).toEqual([204, 0]); expect((await s.web('/v1/me')).status).toBe(401);
  expect([(await scim('GET', `/Users/${id}`)).status, (await scim('DELETE', `/Users/${id}`)).status, (await find('/Users', 'userName eq "edsger@acme.example"')).body.totalResults, (await scim('GET', `/Groups/${g.id}`)).body.members]).toEqual([404, 404, 0, []]);
  expect(await row(id)).toMatchObject({ disabled: true, name: 'edsger Person' });
  const back = await scim('POST', '/Users', entra('edsger')); expect([back.status, back.body.id, back.body.active]).toEqual([201, id, true]); expect((await access(id))[0]).toBe('viewer');
});
it('someone switched off by hand stays off, and a role set by hand stays', async () => {
  const id = await make('donald'), g = (await find('/Groups', 'displayName eq "Builders"')).body.Resources[0].id;
  await admin('PATCH', `/v1/users/${id}`, { role: 'marketing_lead' }); await patch(`/Groups/${g}`, { op: 'add', path: 'members', value: [{ value: id }] }); expect((await access(id))[0]).toBe('marketing_lead');
  expect((await admin('PATCH', `/v1/users/${id}`, { role_source: 'directory' })).body.data).toMatchObject({ role: 'marketer', role_source: 'directory' });
  await admin('PATCH', `/v1/users/${id}`, { disabled: true }); const put = await scim('PUT', `/Users/${id}`, entra('donald', { displayName: 'D' })); expect([put.status, put.body.active, put.body.displayName]).toEqual([200, false, 'D']);
  await scim('DELETE', `/Users/${id}`); expect((await scim('POST', '/Users', entra('donald'))).body.active).toBe(false); await admin('PATCH', `/v1/users/${id}`, { disabled: false }); expect((await scim('GET', `/Users/${id}`)).body.active).toBe(true);
  const list = (await admin('GET', '/v1/users')).body.data.find((u: any) => u.id === id); expect(list).toMatchObject({ scim_managed: true, has_password: false, disabled_by: null });
  // Someone added by hand joins a group: the directory now knows them, but the role they were given stays.
  const lead = w.seeded.actors.lead!.userId; await patch(`/Groups/${g}`, { op: 'add', path: 'members', value: [{ value: lead }] }); expect((await access(lead))[0]).toBe('marketing_lead');
});
it('the directory cannot make, change or bring back a super admin, or remove the last one', async () => {
  const boss = w.seeded.actors.admin!.userId, g = (await find('/Groups', 'displayName eq "Builders"')).body.Resources[0].id;
  await patch(`/Groups/${g}`, { op: 'add', path: 'members', value: [{ value: boss }] }); expect((await row(boss)).role).toBe('super_admin');
  // Moving a super admin's address would let someone else sign in as them.
  const moved = await patch(`/Users/${boss}`, { op: 'Replace', path: 'emails[type eq "work"].value', value: 'intruder@acme.example' }, { op: 'Replace', path: 'userName', value: 'intruder@acme.example' }); expect([moved.status, moved.body.emails[0].value]).toEqual([200, 'admin@acme.example']);
  for (const r of [await patch(`/Users/${boss}`, { op: 'replace', value: { active: false } }), await scim('DELETE', `/Users/${boss}`), await scim('PUT', `/Users/${boss}`, entra('admin', { active: false }))]) expect([r.status, r.body.schemas]).toEqual([403, ['urn:ietf:params:scim:api:messages:2.0:Error']]); expect(await row(boss)).toMatchObject({ disabled: false, role: 'super_admin' });
  const two = await make('second'); await admin('PATCH', `/v1/users/${two}`, { role: 'super_admin' });
  // Both at the same moment: exactly one may go.
  const both = await Promise.all([boss, two].map((id) => patch(`/Users/${id}`, { op: 'replace', path: 'active', value: false }))); expect(both.map((r) => r.status).sort()).toEqual([200, 403]);
  const off = (await row(boss)).disabled ? boss : two; expect((await patch(`/Users/${off}`, { op: 'replace', path: 'active', value: true })).body.active).toBe(false);
  await w.d.db.update(t.users).set({ disabled: false, disabledBy: null }).where(eq(t.users.id, boss)); admin = await w.as('admin'); await admin('PATCH', `/v1/users/${two}`, { role: 'viewer', disabled: true });
  expect((await scim('POST', '/Users', entra('climber', { roles: [{ value: 'super_admin' }], role: 'super_admin' }))).status).toBe(201); expect((await w.d.db.select().from(t.users).where(eq(t.users.email, 'climber@acme.example')))[0]!.role).toBe('viewer');
});
it('a directory token opens only /scim, and nothing else opens /scim', async () => {
  for (const [m, u] of [['GET', '/v1/me'], ['GET', '/v1/users'], ['GET', '/v1/emails'], ['GET', '/v1/settings/sso'], ['POST', '/v1/settings/scim/tokens'], ['GET', '/v1/audit']] as const) expect([u, (await w.token(token)(m, u, m === 'POST' ? { name: 'x' } : undefined)).status]).toEqual([u, 401]);
  expect((await w.anon('GET', '/v1/me', undefined, { cookie: `${COOKIE}=${token}` })).status).toBe(401); expect((await w.anon('POST', '/oauth/token', { grant_type: 'refresh_token', client_id: 'x', refresh_token: token })).status).toBe(400);
  const s = await signedIn(w.seeded.actors.admin!.userId);
  for (const r of [await w.anon('GET', '/scim/v2/Users'), await w.token(s.access)('GET', '/scim/v2/Users'), await w.token('gsc_made-up')('GET', '/scim/v2/Users'), await w.anon('GET', '/scim/v2/Users', undefined, { cookie: s.cookie }), await w.anon('GET', '/scim/v2/ServiceProviderConfig')]) expect([r.status, r.body.schemas]).toEqual([401, ['urn:ietf:params:scim:api:messages:2.0:Error']]);
});
it('tokens are made by a super admin, shown once, kept as hashes and can be revoked', async () => {
  const brand = await w.as('brand'); expect((await brand('POST', '/v1/settings/scim/tokens', { name: 'x' })).status).toBe(403); expect((await brand('GET', '/v1/settings/scim/tokens')).status).toBe(403);
  const s = await signedIn(w.seeded.actors.admin!.userId); expect((await s.agent('POST', '/v1/settings/scim/tokens', { name: 'x' })).status).toBe(403);
  const made = (await admin('POST', '/v1/settings/scim/tokens', { name: 'Okta' })).body.data; expect(made.token).toMatch(/^gsc_/); expect(made.last_used_at).toBeNull();
  const use = () => w.token(made.token)('GET', '/scim/v2/Users?count=1'), first = await use(); expect(first.status).toBe(200); expect(Number(first.headers['ratelimit-limit'] ?? /(?:^|[;,\s])(?:q|limit)=(\d+)/.exec(String(first.headers['ratelimit-policy'] ?? first.headers.ratelimit))?.[1])).toBe(1800);
  const list = await admin('GET', '/v1/settings/scim/tokens'); expect(list.body.data.find((k: any) => k.id === made.id).last_used_at).toBeTruthy(); expect(JSON.stringify([list.body, (await admin('GET', '/v1/audit?limit=500')).body])).not.toContain(made.token);
  const stored = await w.pool.query('select * from scim_tokens'); expect(JSON.stringify(stored.rows)).not.toContain(made.token);
  expect((await admin('DELETE', `/v1/settings/scim/tokens/${made.id}`)).status).toBe(200); expect((await use()).status).toBe(401); expect((await admin('DELETE', `/v1/settings/scim/tokens/${made.id}`)).status).toBe(404); expect((await scim('GET', '/Users?count=1')).status).toBe(200);
});
it('single sign-on uses SCIM’s groups for people the directory manages, and leaves a deleted person out', async () => {
  const id = await make('viewer2'), signIn = async (claims: object) => {
    const a = await w.app.inject({ method: 'GET', url: '/v1/auth/sso/start?domain=acme.example' }), to = new URL(a.headers.location as string); await fetch(`${w.sandbox}/idp/_next`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ claims }) });
    const b = await fetch(`${to.origin}${to.pathname}`, { method: 'POST', body: new URLSearchParams([...to.searchParams, ['email', 'viewer@acme.example']]), redirect: 'manual' }), back = new URL(b.headers.get('location')!);
    return new URL((await w.app.inject({ method: 'GET', url: `${back.pathname.replace('/api', '')}${back.search}`, cookies: { galley_sso: a.cookies[0]!.value } })).headers.location as string).searchParams.get('sso_error');
  };
  expect(await signIn({ sub: 'v2', email: 'viewer2@acme.example', groups: ['grp-legal'] })).toBeNull(); expect((await access(id))[0]).toBe('viewer');
  await scim('DELETE', `/Users/${id}`); expect(await signIn({ sub: 'v2', email: 'viewer2@acme.example' })).toBe('account_disabled');
  // Hired again with a new directory identity.
  await make('viewer2'); expect(await signIn({ sub: 'v2-new', email: 'viewer2@acme.example' })).toBeNull();
});
it('the audit chain still verifies', async () => {
  expect((await admin('GET', '/v1/audit/verify')).body.data.valid).toBe(true);
});
