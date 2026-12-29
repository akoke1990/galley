import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { SANDBOX_PEOPLE } from '@galley/connectors';
import { COOKIE } from '../src/auth.js';
import { hashPassword } from '../src/crypto.js';
import { t } from '../src/db/index.js';
import { PASSWORD, USERS } from '../src/db/demo.js';
import { accessFor } from '../src/services/directory.js';
import { STATE_COOKIE, providersForDomain, safeNext } from '../src/services/sso.js';
import { world, type Call, type World } from './helpers.js';
let w: World, admin: Call, brand: Call, retailLib: string;
const WEB = 'http://localhost:4700', seeded = () => ({ issuer: `${w.sandbox}/idp`, client_id: 'galley-sandbox', client_secret: 'sandbox-oidc-secret' });
beforeAll(async () => { w = await world(); [admin, brand] = await Promise.all(['admin', 'brand'].map(w.as)) as [Call, Call]; retailLib = w.seeded.libraries.retail_banking!; }, 60_000);
afterAll(() => w?.close());
const twist = (x: object) => fetch(`${w.sandbox}/idp/_next`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(x) });
beforeEach(() => twist({}));

const start = async (q: Record<string, string> = {}) => {
  const r = await w.app.inject({ method: 'GET', url: `/v1/auth/sso/start?${new URLSearchParams({ domain: 'acme.example', ...q })}` });
  return { r, to: new URL(r.headers.location as string), browser: r.cookies.find((c) => c.name === STATE_COOKIE) };
};
/** Chooses a person on the sandbox page and returns the address it sends the browser to. */
const choose = async (to: URL, email: string) => { const r = await fetch(`${to.origin}${to.pathname}`, { method: 'POST', body: new URLSearchParams([...to.searchParams, ['email', email]]), redirect: 'manual' }); return new URL(r.headers.get('location')!); };
const finish = (back: URL, browser?: string) => w.app.inject({ method: 'GET', url: `${back.pathname.replace(/^\/api/, '')}${back.search}`, cookies: browser ? { [STATE_COOKIE]: browser } : {} });
const outcome = (r: Awaited<ReturnType<typeof finish>>) => { const u = new URL(r.headers.location as string); return { error: u.searchParams.get('sso_error'), to: `${u.pathname}${u.search}`, origin: u.origin, session: r.cookies.find((c) => c.name === COOKIE)?.value }; };
const signIn = async (email: string, q: Record<string, string> = {}, change?: object) => { const s = await start(q); if (change) await twist(change); return outcome(await finish(await choose(s.to, email), s.browser!.value)); };
const me = async (session: string) => (await w.anon('GET', '/v1/me', undefined, { cookie: `${COOKIE}=${session}` })).body.data;
const person = async (email: string) => (await w.d.db.select().from(t.users).where(eq(t.users.email, email)))[0];
const SERVICE = ['issuer', 'client_id', 'client_secret', 'groups_claim', 'enabled'];
/** Sends each part where it belongs, the service itself or the rules around it, and answers with both together. */
const settings = async (body: object) => {
  const all = Object.entries(body), of = (yes: boolean) => Object.fromEntries(all.filter(([k]) => SERVICE.includes(k) === yes)), id = (await admin('GET', '/v1/settings/sso')).body.data.providers[0].id as string; let r = await admin('GET', '/v1/settings/sso');
  if (Object.keys(of(true)).length) r = await admin('PATCH', `/v1/settings/sso/providers/${id}`, of(true));
  if (r.status === 200 && Object.keys(of(false)).length) r = await admin('PATCH', '/v1/settings/sso', of(false));
  return r.status === 200 ? { ...r, body: { data: { ...r.body.data, ...r.body.data.providers[0] } } } : r;
};
const audits = async (action: string) => (await admin('GET', `/v1/audit?action=${action}&limit=500`)).body.data as { action: string; actorName: string; via: string; targetId: string; data: any }[];

it('the sandbox lists the demo company’s people, and its groups match their roles', async () => {
  expect(SANDBOX_PEOPLE.slice(0, USERS.length).map((p) => [p.email, p.name])).toEqual(USERS.map((u) => [u.email, u.name]));
  const c = (await w.d.db.select().from(t.ssoConfigs))[0]!;
  for (const u of USERS.filter((x) => x.role !== 'super_admin')) { const a = accessFor(c, SANDBOX_PEOPLE.find((p) => p.email === u.email)!.groups); expect([u.key, a.role, a.libraryIds]).toEqual([u.key, u.role, u.library ? [w.seeded.libraries[u.library]] : []]); }
  const s = await start(), html = await (await fetch(s.to)).text(); expect(html).toContain('This is a sandbox, not a real sign-in service.'); expect(html).toContain('new.hire@acme.example');
  const off = new URL(s.to); off.searchParams.set('redirect_uri', 'https://galley.example/api/v1/auth/sso/callback'); expect((await fetch(off)).status).toBe(400);
});
it('signs someone in from start to finish, and password sign-in still works', async () => {
  const s = await start({ next: '/emails?tab=mine' }), q = s.to.searchParams;
  expect(s.r.statusCode).toBe(302); expect([q.get('code_challenge_method'), q.get('response_type'), q.get('redirect_uri')]).toEqual(['S256', 'code', `${WEB}/api/v1/auth/sso/callback`]); expect(q.get('nonce')).toBeTruthy();
  expect(s.browser).toMatchObject({ httpOnly: true, sameSite: 'Lax', maxAge: 600, path: '/api/v1/auth/sso' });
  const r = await finish(await choose(s.to, 'marketer@acme.example'), s.browser!.value), o = outcome(r);
  expect(o).toMatchObject({ error: null, to: '/emails?tab=mine', origin: WEB }); expect(r.cookies.find((c) => c.name === COOKIE)).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/', maxAge: 12 * 3600 });
  expect(await me(o.session!)).toMatchObject({ name: 'Sam Whitlock', role: 'marketer', via: 'session' });
  expect((await audits('user.sso_linked'))[0]).toMatchObject({ actorName: 'Directory sync', via: 'service: single sign-on', targetId: w.seeded.actors.marketer!.userId });
  expect((await (await w.as('marketer'))('GET', '/v1/me')).status).toBe(200);
});
it('a new person is created with the role of the first matching group', async () => {
  const a = await signIn('new.marketer@acme.example'); expect(await me(a.session!)).toMatchObject({ name: 'Noor Haddad', role: 'marketer' });
  const b = await signIn('new.hire@acme.example'); expect((await me(b.session!)).role).toBe('viewer');
  const u = (await person('new.marketer@acme.example'))!; expect([u.roleSource, u.passwordHash]).toEqual(['directory', null]);
  expect((await audits('user.created')).find((x) => x.targetId === u.id)).toMatchObject({ actorName: 'Directory sync', data: { group: 'Marketing', role: 'marketer' } });
  // Two groups: the order of the map decides, not the order in the token.
  expect((await me((await signIn('new.marketer@acme.example', {}, { claims: { groups: ['Marketing', 'Legal'] } })).session!)).role).toBe('legal_reviewer');
  expect((await me((await signIn('new.marketer@acme.example', {}, { claims: { groups: ['Retail marketing'] } })).session!)).role).toBe('marketer'); expect((await person('new.marketer@acme.example'))!.libraryIds).toEqual([retailLib]);
  // Too many groups to list says nothing about which ones, so nothing changes.
  expect((await me((await signIn('new.marketer@acme.example', {}, { claims: { groups: null, _claim_names: { groups: 'src1' }, _claim_sources: { src1: { endpoint: 'https://graph.example/x' } } } })).session!)).role).toBe('marketer'); expect((await person('new.marketer@acme.example'))!.libraryIds).toEqual([retailLib]);
});
it('someone without a password cannot sign in with one', async () => {
  for (const password of ['decoy', '', 'null', PASSWORD]) expect((await w.anon('POST', '/v1/auth/login', { email: 'new.marketer@acme.example', password })).status).toBe(401);
});
it('refuses a state that is missing, forged, used, expired or from another browser', async () => {
  const s = await start(), back = await choose(s.to, 'viewer@acme.example'), none = new URL(back); none.searchParams.delete('state');
  expect(outcome(await finish(none, s.browser!.value)).error).toBe('expired');
  const forged = new URL(back); forged.searchParams.set('state', 'sst_made-up'); expect(outcome(await finish(forged, s.browser!.value)).error).toBe('expired');
  expect(outcome(await finish(back)).error).toBe('expired');
  // The attempt without the cookie used it up.
  expect(outcome(await finish(back, s.browser!.value)).error).toBe('expired');
  const a = await start(), b = await start(); expect(outcome(await finish(await choose(a.to, 'viewer@acme.example'), b.browser!.value)).error).toBe('expired');
  const ok = await start(), once = await choose(ok.to, 'viewer@acme.example'); expect(outcome(await finish(once, ok.browser!.value)).session).toBeTruthy(); const again = outcome(await finish(once, ok.browser!.value)); expect([again.error, again.session]).toEqual(['expired', undefined]);
  const both = await start(), at = await choose(both.to, 'viewer@acme.example'), two = (await Promise.all([finish(at, both.browser!.value), finish(at, both.browser!.value)])).map(outcome); expect(two.filter((x) => x.session)).toHaveLength(1);
  const late = await start(); await w.d.db.update(t.ssoStates).set({ expiresAt: new Date(Date.now() - 1000) }); expect(outcome(await finish(await choose(late.to, 'viewer@acme.example'), late.browser!.value)).error).toBe('expired');
});
it('refuses a token with the wrong nonce, audience, issuer, date or signature', async () => {
  const old = Math.floor(Date.now() / 1000) - 3600;
  for (const x of [{ claims: { nonce: 'other' } }, { claims: { nonce: null } }, { claims: { aud: 'another-app' } }, { claims: { iss: 'https://evil.example' } }, { claims: { exp: old, iat: old - 300 } }, { badSignature: true }]) { const r = await signIn('viewer@acme.example', {}, x); expect([x, r.error, r.session]).toEqual([x, 'failed', undefined]); }
  const s = await start(), back = await choose(s.to, 'viewer@acme.example'); back.searchParams.set('iss', 'https://evil.example'); expect(outcome(await finish(back, s.browser!.value)).error).toBe('failed');
  const c = await start(); expect(outcome(await finish(await choose(c.to, ''), c.browser!.value))).toMatchObject({ error: 'cancelled', to: '/login?sso_error=cancelled' });
});
it('refuses an address that is unverified, missing or outside the company', async () => {
  const as = (claims: object) => signIn('viewer@acme.example', {}, { claims: { sub: `s${Math.random()}`, ...claims } }).then((r) => [r.error, r.session]);
  expect(await as({ email: 'someone@acme.example', email_verified: false })).toEqual(['email_unverified', undefined]); expect(await as({ email: 'someone@acme.example', email_verified: 'false' })).toEqual(['email_unverified', undefined]);
  expect(await as({ email: 'someone@acme.example', email_verified: null, xms_edov: false })).toEqual(['email_unverified', undefined]);
  expect(await as({ email: 'someone@elsewhere.example' })).toEqual(['domain_not_allowed', undefined]); expect(await as({ email: 'someone@sub.acme.example' })).toEqual(['domain_not_allowed', undefined]);
  expect(await as({ email: 'x@evil.example@acme.example' })).toEqual(['email_missing', undefined]);
  // Claims missing from the token are read from the userinfo address, whose answer must be about the same person.
  expect(await as({ email: null })).toEqual(['failed', undefined]); expect((await signIn('new.hire@acme.example', {}, { claims: { email: null, groups: null } })).session).toBeTruthy();
  expect(await person('someone@acme.example')).toBeUndefined();
  // The same address under a second identity: the mailbox may have been given to someone else.
  expect(await as({ email: 'marketer@acme.example' })).toEqual(['account_conflict', undefined]);
  expect((await admin('DELETE', `/v1/users/${w.seeded.actors.marketer!.userId}/sso-link`)).status).toBe(200); expect((await as({ email: 'marketer@acme.example' }))[0]).toBe(null);
});
it('another company’s people and domains stay out of reach', async () => {
  const [other] = await w.d.db.insert(t.tenants).values({ name: 'Other', slug: 'other' }).returning(), [boss] = await w.d.db.insert(t.users).values({ tenantId: other!.id, email: 'boss@other.example', name: 'Boss', role: 'super_admin', passwordHash: await hashPassword('other-password') }).returning();
  const l = await w.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: 'boss@other.example', password: 'other-password' }, remoteAddress: '10.1.0.1' }), cookie = `${COOKIE}=${l.cookies[0]!.value}`, them = (m: 'GET' | 'POST' | 'PATCH' | 'DELETE', u: string, b?: unknown) => w.anon(m, u, b, { cookie, origin: WEB });
  expect((await them('PATCH', '/v1/settings/sso', { domains: ['acme.example'] })).status).toBe(422); expect((await them('PATCH', '/v1/settings/sso', { domains: ['other.example'], create_people: true })).status).toBe(200); const { issuer, client_id, client_secret } = seeded(), theirs = (await them('POST', '/v1/settings/sso/providers', { kind: 'custom', issuer, client_id, client_secret })).body.data.providers[0]; expect((await them('PATCH', `/v1/settings/sso/providers/${theirs.id}`, { enabled: true })).status).toBe(200); expect((await admin('PATCH', `/v1/settings/sso/providers/${theirs.id}`, { enabled: false })).status).toBe(404);
  expect((await them('PATCH', '/v1/settings/sso', { group_map: [{ group: 'x', role: 'viewer', library_ids: [retailLib] }] })).status).toBe(404);
  // Signing in through their settings with our address, and through ours with theirs.
  expect((await signIn('viewer@acme.example', { domain: 'other.example' })).error).toBe('domain_not_allowed');
  expect((await signIn('viewer@acme.example', {}, { claims: { sub: 'boss', email: 'boss@other.example' } })).error).toBe('domain_not_allowed');
  // An account at our domain that another company already holds.
  await w.d.db.insert(t.users).values({ tenantId: other!.id, email: 'shared@acme.example', name: 'Shared', role: 'viewer' }); expect((await signIn('viewer@acme.example', {}, { claims: { sub: 'shared', email: 'shared@acme.example' } })).error).toBe('account_conflict');
  expect((await them('DELETE', `/v1/users/${w.seeded.actors.viewer!.userId}/sso-link`)).status).toBe(404); expect(boss!.tenantId).toBe(other!.id);
});
it('a disabled person stays out, linked or not', async () => {
  const id = w.seeded.actors.legal!.userId; await admin('PATCH', `/v1/users/${id}`, { disabled: true });
  expect((await signIn('legal@acme.example')).error).toBe('account_disabled'); await admin('PATCH', `/v1/users/${id}`, { disabled: false }); expect((await signIn('legal@acme.example')).session).toBeTruthy();
  await admin('PATCH', `/v1/users/${id}`, { disabled: true }); expect((await signIn('legal@acme.example')).error).toBe('account_disabled'); await admin('PATCH', `/v1/users/${id}`, { disabled: false });
});
it('no setting or claim makes a super admin, and an existing one is left alone', async () => {
  expect((await settings({ default_role: 'super_admin' })).status).toBe(422); expect((await settings({ group_map: [{ group: 'IT', role: 'super_admin' }] })).status).toBe(422);
  // Even if the stored map were tampered with.
  const [c] = await w.d.db.select().from(t.ssoConfigs).where(eq(t.ssoConfigs.tenantId, w.seeded.tenantId)); await w.d.db.update(t.ssoConfigs).set({ groupMap: [{ group: 'IT', role: 'super_admin' as never, library_ids: [] }] }).where(eq(t.ssoConfigs.tenantId, w.seeded.tenantId));
  const r = await signIn('viewer@acme.example', {}, { claims: { sub: 'climber', email: 'climber@acme.example', groups: ['IT'], role: 'super_admin' } }); expect((await me(r.session!)).role).toBe('viewer');
  await w.d.db.update(t.ssoConfigs).set({ groupMap: c!.groupMap }).where(eq(t.ssoConfigs.tenantId, w.seeded.tenantId));
  await w.d.db.update(t.users).set({ roleSource: 'directory' }).where(eq(t.users.email, 'admin@acme.example'));
  expect((await me((await signIn('admin@acme.example', {}, { claims: { groups: ['Marketing'] } })).session!)).role).toBe('super_admin'); await w.d.db.update(t.users).set({ roleSource: 'hand' }).where(eq(t.users.email, 'admin@acme.example'));
});
it('a role set by hand stays until it is given back to the directory', async () => {
  const u = (await person('new.marketer@acme.example'))!; expect((await signIn(u.email)).session).toBeTruthy();
  expect((await admin('PATCH', `/v1/users/${u.id}`, { role: 'brand_admin', library_ids: [] })).body.data).toMatchObject({ role: 'brand_admin', role_source: 'hand' });
  expect((await me((await signIn(u.email)).session!)).role).toBe('brand_admin');
  expect((await admin('PATCH', `/v1/users/${u.id}`, { role_source: 'directory' })).body.data.role_source).toBe('directory'); expect((await me((await signIn(u.email)).session!)).role).toBe('marketer');
  // Saving the form without a change is not a decision.
  expect((await admin('PATCH', `/v1/users/${u.id}`, { role: 'marketer', library_ids: [] })).body.data.role_source).toBe('directory');
  expect((await admin('PATCH', `/v1/users/${w.seeded.actors.admin!.userId}`, { role_source: 'directory' })).status).toBe(422);
});
it('unknown people are turned away when accounts are not created automatically', async () => {
  await settings({ create_people: false }); expect((await signIn('viewer@acme.example', {}, { claims: { sub: 'nobody', email: 'nobody@acme.example' } })).error).toBe('no_account'); await settings({ create_people: true });
});
it('never redirects off the site', async () => {
  for (const next of ['https://evil.example', '//evil.example', '/\\evil.example', '/\t/evil.example', '\\\\evil.example', 'javascript:alert(1)', '/%09/../..//evil.example', '/x\r\nset-cookie: a=b', '/api/v1/auth/logout', '/login?next=//evil', '/./\\evil.example', '/.//evil.example']) { const r = await signIn('viewer@acme.example', { next }); expect([next, r.origin]).toEqual([next, WEB]); expect(r.to.startsWith('//')).toBe(false); }
  expect(['//evil.example', '/\t/evil.example', '/api/x', '/.//evil.example', '/a/..//evil.example'].map((n) => safeNext(n, w.d.env))).toEqual(['/', '/', '/', '/', '/']); expect(safeNext('/emails/1?a=b#c', w.d.env)).toBe('/emails/1?a=b#c');
  const s = await start({ domain: 'unknown.example', next: '//evil.example' }); expect([s.to.origin, s.to.search]).toEqual([WEB, '?sso_error=not_available']);
});
it('the lookup answers for the domain, not the person', async () => {
  const ask = (email: string, h = {}) => w.anon('POST', '/v1/auth/sso/lookup', { email }, h);
  const a = await ask('admin@acme.example'), b = await ask('not-a-person@ACME.example'), c = await ask('x@nowhere.example');
  expect(a.body.data).toEqual({ sso: true, required: false, providers: [{ kind: 'custom', sandbox: true, start_url: expect.stringMatching(/^\/api\/v1\/auth\/sso\/start\?domain=acme\.example&provider=\w+$/) }] }); expect(b.body).toEqual(a.body); expect(c.body.data).toEqual({ sso: false, required: false, providers: [] });
  expect((await ask('admin@acme.example', { origin: 'https://evil.example' })).status).toBe(401);
});
it('only a super admin in the app sees or changes the settings, and never the secret', async () => {
  expect((await brand('GET', '/v1/settings/sso')).status).toBe(403); expect((await brand('PATCH', '/v1/settings/sso', { required: false })).status).toBe(403); expect((await w.anon('GET', '/v1/settings/sso')).status).toBe(401);
  const g = await settings({}); expect(g.body.data).toMatchObject({ domains: ['acme.example'], enabled: true, required: false, sandbox: true, redirect_uri: `${WEB}/api/v1/auth/sso/callback`, scim_url: `${w.d.env.API_URL}/scim/v2` }); expect(g.body.data.roles).not.toContain('super_admin');
  const p = await settings({ client_secret: 'sandbox-oidc-secret' }); expect(p.status).toBe(200);
  const all = JSON.stringify([g.body, p.body, await audits('')]); expect(all).not.toContain('sandbox-oidc-secret'); expect((await audits('sso.updated'))[0]!.data).toMatchObject({ clientSecret: 'replaced' });
  expect((await admin('POST', `/v1/settings/sso/providers/${g.body.data.id}/test`)).body.data).toMatchObject({ ok: true }); expect((await brand('POST', `/v1/settings/sso/providers/${g.body.data.id}/test`)).status).toBe(403);
});
it('the issuer must be public https, or exactly the bundled sandbox on this computer', async () => {
  for (const issuer of ['http://127.0.0.1:5432', 'https://127.0.0.1/idp', 'https://169.254.169.254', 'https://10.0.0.5', 'http://example.com', `${w.sandbox}/braze`, w.sandbox.replace('http://', 'http://a@') + '/idp', 'https://login.microsoftonline.com/common/v2.0', 'https://login.microsoftonline.com/organizations/v2.0', 'https://login.microsoftonline.com/contoso.com/v2.0', 'https://8.8.8.8/?x=1']) expect([issuer, (await settings({ issuer, client_secret: 'x' })).status]).toEqual([issuer, 422]);
  // The same database behind a public address: the sandbox is no longer accepted.
  const far = { ...w.d, env: { ...w.d.env, WEB_URL: 'https://galley.example' } }; expect(await providersForDomain(w.d, 'acme.example')).toHaveLength(1); expect(await providersForDomain(far, 'acme.example')).toEqual([]);
  expect((await settings({ domains: ['gmail.com'] })).status).toBe(422); expect((await settings({ domains: ['not a domain'] })).status).toBe(422);
});
it('requiring single sign-on needs proof, spares super admins, and the proof ends when the service changes', async () => {
  const login = (email: string, password = PASSWORD) => w.anon('POST', '/v1/auth/login', { email, password });
  // Changing the client ID and back clears the proof.
  expect((await settings({ client_id: 'other' })).status).toBe(422); expect((await settings({ client_id: 'other', client_secret: 'x' })).body.data.proven_at).toBeNull(); expect((await settings(seeded())).body.data.proven_at).toBeNull();
  const early = await settings({ required: true }); expect([early.status, early.body.error.code]).toEqual([409, 'INVALID_STATE']);
  // A sign-in that ends in a refusal is not proof.
  await signIn('viewer@acme.example', {}, { claims: { sub: 'q', email: 'q@elsewhere.example' } }); expect((await settings({ required: true })).status).toBe(409);
  expect((await signIn('viewer@acme.example')).session).toBeTruthy(); expect((await settings({ required: true })).body.data).toMatchObject({ required: true });
  const no = await login('marketer@acme.example'); expect([no.status, no.body.error.details]).toEqual([403, { reason: 'sso_required' }]); expect((await login('marketer@acme.example', 'wrong')).status).toBe(401); expect((await login('admin@acme.example')).status).toBe(200);
  expect((await signIn('viewer@acme.example')).session).toBeTruthy(); expect((await w.anon('POST', '/v1/auth/sso/lookup', { email: 'a@acme.example' })).body.data.required).toBe(true);
  // The service cannot be swapped while it is required, and turning it off gives passwords back.
  expect((await settings({ client_id: 'other', client_secret: 'x' })).status).toBe(409); expect((await settings({ enabled: false })).status).toBe(409); await settings({ required: false });
  expect((await settings({ enabled: false })).body.data).toMatchObject({ enabled: false, required: false }); expect((await login('marketer@acme.example')).status).toBe(200); expect((await start()).to.searchParams.get('sso_error')).toBe('not_available');
  await settings({ enabled: true });
});
it('a new client ID lets everyone link again, since Microsoft then gives each person a new ID', async () => {
  const anew = () => signIn('lead@acme.example', {}, { claims: { sub: 'lead-under-new-client' } });
  expect((await signIn('lead@acme.example')).session).toBeTruthy(); expect((await anew()).error).toBe('account_conflict');
  await settings({ client_id: 'other', client_secret: 'x' }); await settings(seeded()); expect((await anew()).session).toBeTruthy();
  expect((await audits('sso.updated')).some((x) => x.data.accountsUnlinked > 0)).toBe(true);
});
it('a sign-in under way does not survive a change of settings', async () => {
  const s = await start(), back = await choose(s.to, 'viewer@acme.example'); await settings({ client_id: 'other', client_secret: 'x' });
  expect(outcome(await finish(back, s.browser!.value)).error).toBe('not_available'); expect((await settings({})).body.data.proven_at).toBeNull(); await settings(seeded());
  expect((await w.d.db.select().from(t.ssoStates).where(and(eq(t.ssoStates.clientId, 'other')))).length).toBe(0);
});
it('the audit chain still verifies', async () => { expect((await admin('GET', '/v1/audit/verify')).body.data.valid).toBe(true); });
