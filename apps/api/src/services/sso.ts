import * as oidc from 'openid-client';
import { and, asc, eq, lt } from 'drizzle-orm';
import { SANDBOX_SSO } from '@galley/connectors';
import { GalleyError } from '@galley/governance';
import { decrypt, encrypt, hashToken, newToken } from '../crypto.js';
import { t, type Tx } from '../db/index.js';
import type { Deps } from '../deps.js';
import type { Env } from '../env.js';
import { assertPublicUrl, fetchPublicUrl } from './assets.js';
import { audit } from './audit.js';
import { accessFor, applyAccess, directoryActor, domainOf, lockPeople, scimDecides, ssoConfig, syncPerson, type SsoRow, type UserRow } from './directory.js';

/** Shown on the sign-in page as `/login?sso_error=<code>`. The provider's own wording never reaches the page. */
export const SSO_ERRORS = ['not_available', 'expired', 'cancelled', 'failed', 'email_missing', 'email_unverified', 'domain_not_allowed', 'not_company_account', 'no_account', 'account_disabled', 'account_conflict'] as const;
export class SsoFail extends Error { constructor(readonly code: (typeof SSO_ERRORS)[number], readonly why?: string, readonly next = '/') { super(code); } }
export const STATE_COOKIE = 'galley_sso', STATE_MINUTES = 10;
/** The browser reaches the API through the web app, so this is the address the provider must know and the cookie must match. */
export const redirectUri = (env: Env) => `${new URL(env.WEB_URL).origin}/api/v1/auth/sso/callback`;

/** Only a path inside the web app. Anything a browser could read as another site becomes the start page. */
export function safeNext(next: string | undefined, env: Env): string {
  // eslint-disable-next-line no-control-regex
  if (!next || next.length > 2000 || !next.startsWith('/') || /^\/[/\\]|[\\\u0000-\u0020\u007f]/.test(next)) return '/';
  try { const base = new URL(env.WEB_URL).origin, u = new URL(next, base); return u.origin === base && !u.pathname.startsWith('//') && !/^\/(api|login)(\/|$)/.test(u.pathname) ? u.pathname + u.search + u.hash : '/'; } catch { return '/'; }
}

// ---------- Which addresses may be called ----------
const onThisComputer = (url: string) => ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname);
/** The bundled sandbox lets anyone sign in as anyone, so it counts only while the web app itself is on this computer. */
/** Stand-ins may vouch for people only while the app and the sandbox both run on this computer. */
export const sandboxAllowed = (env: Env) => onThisComputer(env.WEB_URL) && onThisComputer(env.SANDBOX_URL);
export const isSandboxIssuer = (env: Env, issuer: string) => { const u = new URL(issuer); return sandboxAllowed(env) && u.origin === new URL(env.SANDBOX_URL).origin && !u.username && !u.password && (Object.values(SANDBOX_SSO.paths) as string[]).includes(u.pathname.replace(/\/$/, '')); };
export type ProviderKind = 'microsoft' | 'google' | 'custom';
export const GOOGLE_ISSUER = 'https://accounts.google.com', microsoftIssuer = (directoryId: string) => `https://login.microsoftonline.com/${directoryId.toLowerCase()}/v2.0`;
/** Read from the issuer and never from a label someone chose, because the checks below depend on it. */
export function kindOf(env: Env, issuer: string): ProviderKind {
  const u = new URL(issuer);
  if (isSandboxIssuer(env, issuer)) return (Object.entries(SANDBOX_SSO.paths).find(([, p]) => p === u.pathname.replace(/\/$/, ''))?.[0] ?? 'custom') as ProviderKind;
  return u.hostname === 'accounts.google.com' ? 'google' : MICROSOFT.test(u.hostname) ? 'microsoft' : 'custom';
}
const MICROSOFT = /^login\.(microsoftonline\.(com|us)|partner\.microsoftonline\.cn|chinacloudapi\.cn)$/;
async function assertEndpoint(env: Env, issuer: string, url: string): Promise<void> {
  const refuse = () => new GalleyError('VALIDATION', 'The sign-in service must use public https addresses.');
  let u: URL; try { u = new URL(url); } catch { throw refuse(); }
  if (isSandboxIssuer(env, issuer)) { if (u.origin !== new URL(env.SANDBOX_URL).origin || u.username) throw refuse(); return; }
  await assertPublicUrl(url).catch(() => { throw refuse(); });
}
export async function assertIssuer(env: Env, issuer: string): Promise<void> {
  const u = new URL(issuer);
  if (u.search || u.hash || u.href.includes('/.well-known/')) throw new GalleyError('VALIDATION', 'Enter the issuer address itself, without anything after it.');
  // These answer for every Microsoft customer, so another company could assert your people's addresses.
  if (MICROSOFT.test(u.hostname) && !/^\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\/|$)/i.test(u.pathname)) throw new GalleyError('VALIDATION', 'Use the issuer for your own Microsoft Entra tenant. It contains your directory (tenant) ID.');
  await assertEndpoint(env, issuer, issuer);
}
const fetcher = (env: Env, issuer: string): oidc.CustomFetch => async (url, o) => {
  const body = o.body === undefined || o.body === null ? undefined : String(o.body), init = { method: o.method, headers: o.headers, ...(body === undefined ? {} : { body }), ...(o.signal ? { signal: o.signal } : {}) };
  await assertEndpoint(env, issuer, url);
  return isSandboxIssuer(env, issuer) ? fetch(url, { ...init, redirect: 'manual' }) : fetchPublicUrl(url, init);
};

// ---------- The provider ----------
const known = new Map<string, { meta: oidc.ServerMetadata; until: number }>();
/** Reads the provider's published settings and checks every address in them. Kept for five minutes. */
export async function discover(env: Env, issuer: string, fresh = false): Promise<oidc.ServerMetadata> {
  await assertIssuer(env, issuer);
  const hit = known.get(issuer); if (!fresh && hit && hit.until > Date.now()) return hit.meta;
  const c = await oidc.discovery(new URL(issuer), 'discovery', undefined, oidc.None(), { [oidc.customFetch]: fetcher(env, issuer), timeout: 10, ...(isSandboxIssuer(env, issuer) ? { execute: [oidc.allowInsecureRequests] } : {}) }), meta = structuredClone({ ...c.serverMetadata() }) as oidc.ServerMetadata;
  delete (meta as Record<string, unknown>).supportsPKCE;
  if (new URL(meta.issuer).href !== new URL(issuer).href) throw new GalleyError('VALIDATION', 'The service gives a different issuer. Enter the exact issuer it publishes.');
  if (!meta.authorization_endpoint || !meta.token_endpoint || !meta.jwks_uri) throw new GalleyError('VALIDATION', 'The service does not publish everything needed to sign in.');
  for (const [k, v] of Object.entries(meta)) if (typeof v === 'string' && (k.endsWith('_endpoint') || k === 'jwks_uri')) await assertEndpoint(env, issuer, v);
  if (known.size > 200) known.clear();
  known.set(issuer, { meta, until: Date.now() + 5 * 60_000 });
  return meta;
}
async function provider(env: Env, c: { issuer: string; clientId: string; clientSecret: string }): Promise<oidc.Configuration> {
  const meta = await discover(env, c.issuer), secret = decrypt(c.clientSecret, env.SECRET_KEY), ways = meta.token_endpoint_auth_methods_supported;
  const out = new oidc.Configuration(meta, c.clientId, undefined, ways?.includes('client_secret_post') ? oidc.ClientSecretPost(secret) : oidc.ClientSecretBasic(secret));
  out[oidc.customFetch] = fetcher(env, c.issuer); out.timeout = 10;
  if (isSandboxIssuer(env, c.issuer)) oidc.allowInsecureRequests(out);
  // The library trusts the TLS connection alone unless told to check the token's signature as well.
  oidc.enableNonRepudiationChecks(out);
  return out;
}
export type ProviderRow = typeof t.ssoProviders.$inferSelect;
/** The services people at this domain can use now, in the order they were added. */
export async function providersForDomain(d: Deps, domain: string): Promise<ProviderRow[]> {
  const rows = await d.db.select({ p: t.ssoProviders }).from(t.ssoDomains).innerJoin(t.ssoProviders, eq(t.ssoProviders.tenantId, t.ssoDomains.tenantId)).where(and(eq(t.ssoDomains.domain, domain.toLowerCase()), eq(t.ssoProviders.enabled, true))).orderBy(asc(t.ssoProviders.createdAt), asc(t.ssoProviders.id));
  // A copied database must not open a real deployment to the sandbox.
  return rows.map((r) => r.p).filter((p) => p.issuer.startsWith('https:') || isSandboxIssuer(d.env, p.issuer));
}

// ---------- Signing in ----------
export async function startSignIn(d: Deps, x: { domain: string; provider?: string; next?: string; hint?: string }): Promise<{ url: string; browser: string }> {
  const { db, env } = d, next = safeNext(x.next, env), all = await providersForDomain(d, x.domain), c = x.provider ? all.find((p) => p.id === x.provider) : all[0];
  if (!c) throw new SsoFail('not_available', 'no enabled configuration', next);
  let p: oidc.Configuration; try { p = await provider(env, c); } catch (e) { throw new SsoFail('not_available', reason(e), next); }
  const state = newToken('sst'), browser = newToken('ssb'), nonce = oidc.randomNonce(), verifier = oidc.randomPKCECodeVerifier();
  await db.delete(t.ssoStates).where(lt(t.ssoStates.expiresAt, new Date(Date.now() - 3600_000)));
  await db.insert(t.ssoStates).values({ stateHash: hashToken(state), browserHash: hashToken(browser), tenantId: c.tenantId, issuer: c.issuer, clientId: c.clientId, secret: encrypt(JSON.stringify({ nonce, verifier }), env.SECRET_KEY), next, expiresAt: new Date(Date.now() + STATE_MINUTES * 60_000) });
  // Okta wants the scope to send groups. Microsoft Entra refuses scopes it does not know.
  const scope = ['openid', 'profile', 'email', ...(p.serverMetadata().scopes_supported?.includes('groups') ? ['groups'] : [])].join(' ');
  const url = oidc.buildAuthorizationUrl(p, { redirect_uri: redirectUri(env), scope, state, nonce, code_challenge: await oidc.calculatePKCECodeChallenge(verifier), code_challenge_method: 'S256', ...(x.hint ? { login_hint: x.hint } : {}), /* Only narrows the list of accounts shown. What counts is checked on the way back. */ ...(kindOf(env, c.issuer) === 'google' ? { hd: x.domain.toLowerCase() } : {}) });
  return { url: url.href, browser };
}
/** For the server's own log. Error classes and codes only, since messages may quote the provider. */
const reason = (e: unknown): string => { const x = e as { name?: string; code?: string; cause?: { code?: string } }; return e instanceof GalleyError ? e.message : [x.name, x.code ?? x.cause?.code].filter(Boolean).join(' '); };
const no = (v: unknown) => v === false || v === 0 || (typeof v === 'string' && ['false', '0'].includes(v.toLowerCase()));

interface Person { subject: string; email: string | null; verified: boolean; name: string | null; /** Null when the provider says there are too many to list. */ groups: string[] | null; /** Google only: the organization that owns the account. */ org?: string | null }
async function readClaims(kind: ProviderKind, rules: SsoRow | undefined, p: oidc.Configuration, tokens: oidc.TokenEndpointResponse & oidc.TokenEndpointResponseHelpers, c: ProviderRow): Promise<Person> {
  const id = tokens.claims()!; let x: Record<string, unknown> = id;
  if (kind === 'google') {
    // Google never sends groups. Null says "unknown", so a role someone got from elsewhere is left alone.
    const s = (k: string) => (typeof id[k] === 'string' && (id[k] as string).trim() ? (id[k] as string).trim() : null);
    return { subject: id.sub, email: s('email')?.toLowerCase() ?? null, verified: id.email_verified === true || id.email_verified === 'true', name: s('name'), groups: null, org: s('hd')?.toLowerCase() ?? null };
  }
  const names = id._claim_names as Record<string, unknown> | undefined, sources = id._claim_sources, claim = id[c.groupsClaim];
  // The ways Microsoft Entra says "too many groups to list".
  const tooMany = (!!names && typeof names === 'object' && Object.hasOwn(names, c.groupsClaim)) || (typeof claim === 'string' && !!sources && typeof sources === 'object' && Object.hasOwn(sources, claim)) || (id.hasgroups === true && claim === undefined), needGroups = !!rules?.groupMap.length && !Object.hasOwn(id, c.groupsClaim) && !tooMany;
  // Some providers put only the basics in the ID token. The library checks that this answer is about the same person.
  if ((!id.email || needGroups) && p.serverMetadata().userinfo_endpoint) { const u = await oidc.fetchUserInfo(p, tokens.access_token, id.sub); x = id.email && u.email !== id.email ? { ...u, email_verified: undefined, ...id } : { ...u, ...id }; }
  const text = (k: string) => (typeof x[k] === 'string' && (x[k] as string).trim() ? (x[k] as string).trim() : null), g = Object.hasOwn(x, c.groupsClaim) ? x[c.groupsClaim] : undefined;
  return { subject: id.sub, email: text('email')?.toLowerCase() ?? null, verified: !no(x.email_verified) && !no(x.xms_edov), name: text('name') ?? ([text('given_name'), text('family_name')].filter(Boolean).join(' ') || null), groups: tooMany ? null : typeof g === 'string' ? [g] : Array.isArray(g) ? g.filter((v): v is string => typeof v === 'string') : [] };
}

/** Finds, links or creates the account. Runs in the transaction that also starts the session. */
async function account(tx: Tx, kind: ProviderKind, c: ProviderRow, rules: SsoRow | undefined, p: Person): Promise<UserRow> {
  const who = directoryActor(c.tenantId, 'single sign-on'), domains = (await tx.select().from(t.ssoDomains).where(eq(t.ssoDomains.tenantId, c.tenantId))).map((d) => d.domain);
  // One Google service answers for every Google account, and a personal one can carry a company address. Only the organization
  // in the signed token shows that the company controls the account, so it is checked every time, also for people linked before.
  if (kind === 'google') { if (!p.org || !domains.includes(p.org)) throw new SsoFail('not_company_account'); if (!p.verified) throw new SsoFail('email_unverified'); }
  const [linked] = await tx.select({ u: t.users }).from(t.ssoIdentities).innerJoin(t.users, eq(t.users.id, t.ssoIdentities.userId)).where(and(eq(t.ssoIdentities.tenantId, c.tenantId), eq(t.ssoIdentities.issuer, c.issuer), eq(t.ssoIdentities.subject, p.subject), eq(t.users.tenantId, c.tenantId)));
  let u = linked?.u;
  if (u) { if (!domains.includes(domainOf(u.email))) throw new SsoFail('domain_not_allowed'); }
  else {
    // The first time, the email address is the only link, so it has to be one this company controls.
    if (!p.email || !/^[^\s@]+@[^\s@]+$/.test(p.email)) throw new SsoFail('email_missing');
    if (!domains.includes(domainOf(p.email))) throw new SsoFail('domain_not_allowed');
    if (!p.verified) throw new SsoFail('email_unverified');
    [u] = await tx.select().from(t.users).where(eq(t.users.email, p.email));
    if (u && u.tenantId !== c.tenantId) throw new SsoFail('account_conflict', 'the address belongs to another company');
    if (u?.disabled) throw new SsoFail('account_disabled');
    if (!u) {
      if (!rules?.createPeople) throw new SsoFail('no_account');
      const a = accessFor(rules, p.groups ?? []);
      [u] = await tx.insert(t.users).values({ tenantId: c.tenantId, email: p.email, name: (p.name ?? p.email.split('@')[0]!).slice(0, 200), role: a.role, libraryIds: a.libraryIds, roleSource: 'directory' }).onConflictDoNothing().returning();
      if (!u) throw new SsoFail('account_conflict');
      await audit(tx, who, 'user.created', { type: 'user', id: u.id }, { name: u.name, role: u.role, libraries: u.libraryIds, group: a.rule });
    }
    // A second identity with the same address usually means the mailbox was given to someone else.
    const [mine] = await tx.insert(t.ssoIdentities).values({ tenantId: c.tenantId, issuer: c.issuer, subject: p.subject, userId: u.id }).onConflictDoNothing().returning();
    if (!mine) throw new SsoFail('account_conflict', 'the account is linked to another identity');
    await audit(tx, who, 'user.sso_linked', { type: 'user', id: u.id }, { name: u.name, issuer: c.issuer });
  }
  if (u.disabled) throw new SsoFail('account_disabled');
  await tx.update(t.ssoIdentities).set({ lastSignInAt: new Date() }).where(and(eq(t.ssoIdentities.userId, u.id), eq(t.ssoIdentities.issuer, c.issuer)));
  if (await scimDecides(tx, c.tenantId, u.id)) return syncPerson(tx, who, u);
  return p.groups ? applyAccess(tx, who, u, p.groups, rules) : u;
}

export interface Callback { state?: string | undefined; search: string; browser: string | undefined }
/** Finishes a sign-in. `begin` starts the session inside the same transaction as any change to the account. */
export async function finishSignIn(d: Deps, x: Callback, begin: (tx: Tx, userId: string) => Promise<unknown>): Promise<string> {
  const { db, env } = d;
  if (!x.state) throw new SsoFail('expired', 'no state');
  // Deleting is what makes it single use: of two requests with the same state, one gets the row.
  const [s] = await db.delete(t.ssoStates).where(eq(t.ssoStates.stateHash, hashToken(x.state))).returning();
  if (!s) throw new SsoFail('expired', 'unknown or used state');
  if (!x.browser || hashToken(x.browser) !== s.browserHash) throw new SsoFail('expired', 'another browser');
  if (s.expiresAt <= new Date()) throw new SsoFail('expired', 'too late', s.next);
  const current = async (x: typeof db | Tx) => (await x.select().from(t.ssoProviders).where(and(eq(t.ssoProviders.tenantId, s.tenantId), eq(t.ssoProviders.issuer, s.issuer), eq(t.ssoProviders.clientId, s.clientId), eq(t.ssoProviders.enabled, true))))[0];
  const c = await current(db), kind = kindOf(env, s.issuer);
  if (!c) throw new SsoFail('not_available', 'the configuration changed', s.next);
  const q = new URLSearchParams(x.search);
  let person: Person;
  try {
    const p = await provider(env, c), { nonce, verifier } = JSON.parse(decrypt(s.secret, env.SECRET_KEY)) as { nonce: string; verifier: string };
    const tokens = await oidc.authorizationCodeGrant(p, new URL(`${redirectUri(env)}?${q}`), { expectedState: x.state, expectedNonce: nonce, pkceCodeVerifier: verifier, idTokenExpected: true });
    person = await readClaims(kind, await ssoConfig(db, s.tenantId), p, tokens, c);
  } catch (e) { throw new SsoFail((e as { error?: string }).error === 'access_denied' ? 'cancelled' : 'failed', reason(e), s.next); }
  try {
    await db.transaction(async (tx) => {
      await lockPeople(tx, s.tenantId);
      const now = await current(tx); if (!now) throw new SsoFail('not_available', 'the configuration changed');
      const u = await account(tx, kind, now, await ssoConfig(tx, s.tenantId), person);
      await tx.update(t.ssoProviders).set({ provenAt: new Date() }).where(eq(t.ssoProviders.id, now.id));
      await begin(tx, u.id);
    });
  } catch (e) { if (e instanceof SsoFail) throw new SsoFail(e.code, e.why, s.next); throw e; }
  return s.next;
}
