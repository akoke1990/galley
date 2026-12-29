import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { SANDBOX_SSO, sandboxGroupId } from '@galley/connectors';
import { COOKIE } from '../src/auth.js';
import { hashToken } from '../src/crypto.js';
import { t } from '../src/db/index.js';
import { PASSWORD } from '../src/db/demo.js';
import { linkByEmail } from '../src/services/passwords.js';
import { STATE_COOKIE, kindOf } from '../src/services/sso.js';
import { world, type Call, type World } from './helpers.js';
/** Microsoft and Google sign-in side by side, and passwords. */
let w: World, admin: Call, brand: Call, google: string, microsoft: string, plain: string;
const ORIGIN = { origin: 'http://localhost:4700' }, NEXT = 'a brand new password';
type Provider = { id: string; kind: string; enabled: boolean; proven_at: string | null };
const providers = async () => (await admin('GET', '/v1/settings/sso')).body.data.providers as Provider[], service = (id: string, b: object) => admin('PATCH', `/v1/settings/sso/providers/${id}`, b), rules = (b: object) => admin('PATCH', '/v1/settings/sso', b);
beforeAll(async () => {
  w = await world(); [admin, brand] = (await Promise.all(['admin', 'brand'].map(w.as))) as [Call, Call]; plain = (await providers())[0]!.id;
  for (const like of ['microsoft', 'google']) expect((await admin('POST', '/v1/settings/sso/providers', { kind: 'sandbox', like })).status).toBe(201);
  const all = await providers(); expect(all.map((p) => [p.kind, p.enabled])).toEqual([['custom', true], ['microsoft', false], ['google', false]]); microsoft = all[1]!.id; google = all[2]!.id;
  for (const id of [microsoft, google]) expect((await service(id, { enabled: true })).status).toBe(200);
  await rules({ group_map: [{ group: sandboxGroupId('Marketing'), role: 'marketer' }], default_role: 'viewer', create_people: true });
}, 60_000);
afterAll(() => w?.close());
const twist = (like: 'microsoft' | 'google', x: object) => fetch(`${w.sandbox}${SANDBOX_SSO.paths[like]}/_next`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(x) });
beforeEach(async () => { await twist('google', {}); await twist('microsoft', {}); });
const signIn = async (like: 'microsoft' | 'google', email: string, claims?: object) => {
  const s = await w.app.inject({ method: 'GET', url: `/v1/auth/sso/start?${new URLSearchParams({ domain: 'acme.example', provider: like === 'google' ? google : microsoft })}` }), to = new URL(s.headers.location as string);
  if (claims) await twist(like, { claims });
  const back = new URL((await fetch(`${to.origin}${to.pathname}`, { method: 'POST', body: new URLSearchParams([...to.searchParams, ['email', email]]), redirect: 'manual' })).headers.get('location')!);
  const r = await w.app.inject({ method: 'GET', url: `${back.pathname.replace(/^\/api/, '')}${back.search}`, cookies: { [STATE_COOKIE]: s.cookies.find((c) => c.name === STATE_COOKIE)!.value } });
  return { error: new URL(r.headers.location as string).searchParams.get('sso_error'), session: r.cookies.find((c) => c.name === COOKIE)?.value, asked: to.searchParams };
};
const person = async (email: string) => (await w.d.db.select().from(t.users).where(eq(t.users.email, email)))[0]!, links = async (email: string) => (await w.d.db.select().from(t.ssoIdentities).where(eq(t.ssoIdentities.userId, (await person(email)).id))).length;
const login = (email: string, password: string) => w.anon('POST', '/v1/auth/login', { email, password }, ORIGIN), withSession = (s: string) => ({ ...ORIGIN, cookie: `${COOKIE}=${s}` });
const sessionOf = async (email: string, password = PASSWORD) => /galley_session=([^;]+)/.exec(String((await login(email, password)).headers['set-cookie']))![1]!;
const linkTo = async (email: string) => new URL((await admin('POST', `/v1/users/${(await person(email)).id}/password-link`)).body.data.url as string).hash.slice(1);
const set = (token: string, password = NEXT, headers: Record<string, string> = ORIGIN) => w.anon('POST', '/v1/auth/password-link/use', { token, password }, headers);

it('the kind follows from the real address, whatever it was added as', () => {
  expect(['https://accounts.google.com', 'https://accounts.google.com/', 'https://login.microsoftonline.com/11111111-2222-3333-4444-555555555555/v2.0', 'https://acme.okta.com'].map((x) => kindOf(w.d.env, x))).toEqual(['google', 'google', 'microsoft', 'custom']);
});
it('the sign-in page offers each service that is on, and nothing else', async () => {
  const look = async () => (await w.anon('POST', '/v1/auth/sso/lookup', { email: 'x@acme.example' })).body.data.providers.map((p: { kind: string }) => p.kind); expect(await look()).toEqual(['custom', 'microsoft', 'google']);
  await service(plain, { enabled: false }); expect(await look()).toEqual(['microsoft', 'google']);
});
it('one person can use both, and Google does not take away the role Microsoft gave', async () => {
  const email = 'new.marketer@acme.example', a = await signIn('microsoft', email); expect(a.session).toBeTruthy(); expect((await person(email)).role).toBe('marketer');
  const b = await signIn('google', email); expect(b.session).toBeTruthy(); expect(b.asked.get('hd')).toBe('acme.example'); expect((await person(email)).role).toBe('marketer'); expect(await links(email)).toBe(2);
});
it('Google: only accounts the company itself controls get in, new or linked', async () => {
  for (const claims of [{ hd: null }, { hd: 'elsewhere.example' }, { hd: '' }, { hd: ['acme.example'] }]) for (const email of ['new.hire@acme.example', 'new.marketer@acme.example']) expect([claims, (await signIn('google', email, claims)).error]).toEqual([claims, 'not_company_account']);
  for (const email_verified of [false, null, 'false']) expect((await signIn('google', 'new.marketer@acme.example', { email_verified })).error).toBe('email_unverified');
  expect(await w.d.db.select().from(t.users).where(eq(t.users.email, 'new.hire@acme.example'))).toEqual([]);
  // Workspace companies can have several domains, so the organization need not match the address.
  await rules({ domains: ['acme.example', 'acme-group.example'] }); expect((await signIn('google', 'new.marketer@acme.example', { hd: 'acme-group.example' })).session).toBeTruthy(); await rules({ domains: ['acme.example'] });
});
it('Google: someone new gets the default role', async () => { expect((await signIn('google', 'new.hire@acme.example')).session).toBeTruthy(); expect(await person('new.hire@acme.example')).toMatchObject({ role: 'viewer', roleSource: 'directory' }); });
it('changing one service leaves links to the other alone', async () => {
  const email = 'new.marketer@acme.example'; expect((await service(google, { client_id: 'other' })).status).toBe(422); expect((await service(google, { client_id: 'other', client_secret: 'x' })).status).toBe(200); expect(await links(email)).toBe(1);
  await service(google, { client_id: SANDBOX_SSO.clientId, client_secret: SANDBOX_SSO.clientSecret }); expect((await signIn('google', email)).session).toBeTruthy(); expect(await links(email)).toBe(2);
});
it('while work accounts are required, the last one that works cannot go', async () => {
  expect((await rules({ required: true })).status).toBe(200); expect((await service(google, { enabled: false })).status).toBe(200);
  for (const r of [await service(microsoft, { enabled: false }), await service(microsoft, { client_id: 'o', client_secret: 'x' }), await admin('DELETE', `/v1/settings/sso/providers/${microsoft}`)]) expect([r.status, r.body.error.code]).toEqual([409, 'INVALID_STATE']);
  // Passwords do nothing for these people now, so none can be set.
  const viewer = await person('viewer@acme.example'); expect((await admin('POST', `/v1/users/${viewer.id}/password-link`)).status).toBe(409); expect((await login('viewer@acme.example', PASSWORD)).status).toBe(403);
  await rules({ required: false }); expect((await service(google, { enabled: true })).status).toBe(200);
});
it('real services are added by what their admin pages show, and only by a super admin', async () => {
  const add = (b: object, who = admin) => who('POST', '/v1/settings/sso/providers', b), id = { client_id: 'c', client_secret: 's' };
  expect((await add({ kind: 'google', ...id }, brand)).status).toBe(403); expect((await add({ kind: 'microsoft', directory_id: 'common', ...id })).status).toBe(422); expect((await add({ kind: 'google', issuer: 'https://x.example', ...id })).status).toBe(422); expect((await add({ kind: 'sandbox', like: 'google' })).status).toBe(422);
  expect(JSON.stringify((await admin('GET', '/v1/settings/sso')).body)).not.toMatch(/secret/);
});
it('removing a service forgets its links and keeps the people', async () => {
  const email = 'new.marketer@acme.example'; expect((await admin('DELETE', `/v1/settings/sso/providers/${google}`)).status).toBe(200); expect(await links(email)).toBe(1); expect((await person(email)).disabled).toBe(false);
});

it('you change your own password, and every other session ends', async () => {
  const email = 'marketer@acme.example', [a, b] = [await sessionOf(email), await sessionOf(email)], change = (current: string, password: string) => w.anon('POST', '/v1/me/password', { current, password }, withSession(a!));
  expect((await w.anon('GET', '/v1/me', undefined, withSession(a!))).body.data.can_change_password).toBe(true);
  expect((await change('wrong password', NEXT)).status).toBe(422); expect((await change(PASSWORD, 'short')).status).toBe(422); expect((await change(PASSWORD, PASSWORD)).status).toBe(422); expect((await w.anon('POST', '/v1/me/password', { current: PASSWORD, password: NEXT }, { cookie: `${COOKIE}=${a}` })).status).toBe(401);
  expect((await change(PASSWORD, NEXT)).status).toBe(200); expect((await w.anon('GET', '/v1/me', undefined, withSession(a!))).status).toBe(200); expect((await w.anon('GET', '/v1/me', undefined, withSession(b!))).status).toBe(401);
  expect((await login(email, PASSWORD)).status).toBe(401); expect((await login(email, NEXT)).status).toBe(200);
});
it('someone without a password has none to change', async () => {
  const s = (await signIn('microsoft', 'new.marketer@acme.example')).session!; expect((await w.anon('GET', '/v1/me', undefined, withSession(s))).body.data.can_change_password).toBe(false); expect((await w.anon('POST', '/v1/me/password', { current: 'x', password: NEXT }, withSession(s))).status).toBe(409);
});
it('a super admin makes a link that works once and signs the person out everywhere', async () => {
  const email = 'lead@acme.example', was = await sessionOf(email), first = await linkTo(email), token = await linkTo(email);
  expect((await set(first)).status).toBe(404); expect((await w.anon('POST', '/v1/auth/password-link', { token }, ORIGIN)).body.data).toMatchObject({ email }); expect((await set(token, NEXT, { origin: 'https://evil.example' })).status).toBe(401); expect((await set(token, 'short')).status).toBe(422);
  const two = await Promise.all([set(token), set(token, 'another long password')]); expect(two.map((r) => r.status).sort()).toEqual([200, 404]); expect((await set(token)).status).toBe(404);
  expect((await w.anon('GET', '/v1/me', undefined, withSession(was))).status).toBe(401); expect((await login(email, PASSWORD)).status).toBe(401); expect((await login(email, two[0]!.status === 200 ? NEXT : 'another long password')).status).toBe(200);
});
it('a link ends when it is old, when access is removed, and when the password changes', async () => {
  const email = 'legal@acme.example', u = await person(email), old = await linkTo(email); await w.d.db.update(t.passwordLinks).set({ expiresAt: new Date(Date.now() - 1) }).where(eq(t.passwordLinks.userId, u.id)); expect((await set(old)).status).toBe(404);
  const gone = await linkTo(email); await admin('PATCH', `/v1/users/${u.id}`, { disabled: true }); expect((await set(gone)).status).toBe(404); expect((await admin('POST', `/v1/users/${u.id}/password-link`)).status).toBe(409); await admin('PATCH', `/v1/users/${u.id}`, { disabled: false }); expect((await set(gone)).status).toBe(404);
  const third = await linkTo(email), s = await sessionOf(email); expect((await w.anon('POST', '/v1/me/password', { current: PASSWORD, password: NEXT }, withSession(s))).status).toBe(200); expect((await set(third)).status).toBe(404);
});
it('nobody else can make a link, nobody makes one for themselves, and only its hash is kept', async () => {
  const [viewer, me] = [await person('viewer@acme.example'), await person('admin@acme.example')]; expect((await brand('POST', `/v1/users/${viewer.id}/password-link`)).status).toBe(403); expect((await admin('POST', `/v1/users/${me.id}/password-link`)).status).toBe(422); expect((await admin('POST', '/v1/users/nobody/password-link')).status).toBe(404);
  const token = await linkTo('viewer@acme.example'), [row] = await w.d.db.select().from(t.passwordLinks).where(and(eq(t.passwordLinks.userId, viewer.id))); expect(row!.tokenHash).toBe(hashToken(token)); expect(JSON.stringify((await admin('GET', '/v1/audit?limit=500')).body)).not.toContain(token);
});
it('the server command lets the only super admin back in', async () => {
  const { url } = await linkByEmail(w.d.db, w.d.env, ' Admin@acme.example'); expect((await set(new URL(url).hash.slice(1))).status).toBe(200); expect((await login('admin@acme.example', NEXT)).status).toBe(200); await expect(linkByEmail(w.d.db, w.d.env, 'nobody@acme.example')).rejects.toThrow('Nobody has');
});
it('the audit chain still verifies', async () => { const s = await sessionOf('admin@acme.example', NEXT); expect((await w.anon('GET', '/v1/audit/verify', undefined, withSession(s))).body.data.valid).toBe(true); });
