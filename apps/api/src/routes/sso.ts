import { and, asc, desc, eq, isNotNull, isNull, notInArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { SANDBOX_SSO } from '@galley/connectors';
import { GalleyError, ROLES, authorize, type Role } from '@galley/governance';
import { startSession } from '../auth.js';
import { encrypt, hashToken, newToken } from '../crypto.js';
import { t, type Tx } from '../db/index.js';
import { audit } from '../services/audit.js';
import { domainOf, lockPeople, ssoConfig, syncEveryone, type SsoRow } from '../services/directory.js';
import { loadLibrary } from '../services/library.js';
import { GOOGLE_ISSUER, STATE_COOKIE, STATE_MINUTES, SsoFail, assertIssuer, discover, finishSignIn, isSandboxIssuer, kindOf, microsoftIssuer, providersForDomain, redirectUri, safeNext, sandboxAllowed, startSignIn, type ProviderRow } from '../services/sso.js';
import type { App, Services } from '../server.js';

type MappedRole = Exclude<Role, 'super_admin'>;
/** A directory can give out every role except super admin. */
export const MAPPED_ROLES = ROLES.filter((r): r is MappedRole => r !== 'super_admin') as [MappedRole, ...MappedRole[]];
const MappedRoles = z.enum(MAPPED_ROLES);
/** Anyone can open a mailbox at these, so they say nothing about who someone works for. */
const PUBLIC_MAIL = new Set(['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'yahoo.com', 'icloud.com', 'me.com', 'aol.com', 'proton.me', 'protonmail.com', 'gmx.com', 'mail.com', 'zoho.com', 'yandex.com', 'qq.com', '163.com']);
const Domain = z.string().trim().toLowerCase().transform((x) => x.replace(/^@/, '')).pipe(z.string().max(253).regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/, 'Enter a domain such as company.com'));
const ids = z.array(z.string().max(100)).max(200);
const SsoPatch = z.object({
  domains: z.array(Domain).max(50), required: z.boolean(), create_people: z.boolean(), default_role: MappedRoles, default_library_ids: ids,
  group_map: z.array(z.object({ group: z.string().trim().min(1).max(300), role: MappedRoles, library_ids: ids.default([]) }).strict()).max(200),
}).partial().strict();
const ClientId = z.string().trim().min(1).max(300), Secret = z.string().min(1).max(2000), Issuer = z.url({ protocol: /^https?$/ }).max(500), DirectoryId = z.string().trim().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'Enter the directory (tenant) ID, such as 1b2c3d4e-0000-0000-0000-000000000000'), Claim = z.string().trim().min(1).max(200);
const NewProvider = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('microsoft'), directory_id: DirectoryId, client_id: ClientId, client_secret: Secret }).strict(),
  z.object({ kind: z.literal('google'), client_id: ClientId, client_secret: Secret }).strict(),
  z.object({ kind: z.literal('custom'), issuer: Issuer, client_id: ClientId, client_secret: Secret, groups_claim: Claim.default('groups') }).strict(),
  z.object({ kind: z.literal('sandbox'), like: z.enum(['microsoft', 'google', 'custom']) }).strict(),
]);
const ProviderPatch = z.object({ directory_id: DirectoryId, issuer: Issuer, client_id: ClientId, client_secret: Secret, groups_claim: Claim, enabled: z.boolean() }).partial().strict();

export function ssoRoutes(app: App, s: Services) {
  const { d } = s, { db, env } = d, secure = env.WEB_URL.startsWith('https:'), web = new URL(env.WEB_URL).origin;

  // ---------- Signing in ----------
  const pub = ['Session'], cookie = { path: '/api/v1/auth/sso', httpOnly: true, sameSite: 'lax' as const, secure };
  // Everyone behind the web app shares one address, so these count by email or domain as well.
  const limit = (max: number) => ({ rateLimit: { max, timeWindow: '1 minute', hook: 'preHandler' as const, keyGenerator: (r: { ip: string; body?: unknown; query?: unknown }) => { const x = { ...(r.query as object), ...(r.body as object) } as { email?: string; domain?: string }; return `sso:${r.ip}:${String(x.email ?? x.domain).toLowerCase()}`; } } });
  const fail = (e: SsoFail) => `${web}/login?${new URLSearchParams({ sso_error: e.code, ...(e.next === '/' ? {} : { next: e.next }) })}`;
  app.post('/v1/auth/sso/lookup', { config: limit(20), schema: { tags: pub, summary: 'Does this email domain use single sign-on?', description: 'Answers from the domain alone, so it says nothing about whether an account exists.', body: z.object({ email: z.email().max(320), next: z.string().max(2000).optional() }) } }, async (req, reply) => {
    if (req.headers.origin && req.headers.origin !== web) throw new GalleyError('UNAUTHENTICATED', 'This request did not come from Galley.');
    const domain = domainOf(req.body.email), all = await providersForDomain(d, domain), next = safeNext(req.body.next, env), required = !!all[0] && !!(await ssoConfig(db, all[0].tenantId))?.required;
    return reply.header('cache-control', 'no-store').send({ data: { sso: all.length > 0, required, providers: all.map((p) => ({ kind: kindOf(env, p.issuer), sandbox: isSandboxIssuer(env, p.issuer), start_url: `/api/v1/auth/sso/start?${new URLSearchParams({ domain, provider: p.id, ...(next === '/' ? {} : { next }) })}` })) } });
  });
  app.get('/v1/auth/sso/start', { config: limit(300), schema: { tags: pub, summary: 'Start single sign-on', description: 'Open in the browser. Redirects to the sign-in service, or back to the sign-in page with sso_error.', querystring: z.object({ domain: z.string().max(253), provider: z.string().max(100).optional(), next: z.string().max(4000).optional(), login_hint: z.string().max(320).optional() }) } }, async (req, reply) => {
    reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer');
    try {
      const r = await startSignIn(d, { domain: req.query.domain, ...(req.query.provider ? { provider: req.query.provider } : {}), ...(req.query.next ? { next: req.query.next } : {}), ...(req.query.login_hint ? { hint: req.query.login_hint } : {}) });
      return reply.setCookie(STATE_COOKIE, r.browser, { ...cookie, maxAge: STATE_MINUTES * 60 }).redirect(r.url);
    } catch (e) { if (!(e instanceof SsoFail)) throw e; req.log.warn({ sso: e.code, why: e.why }, 'single sign-on did not start'); return reply.redirect(fail(e)); }
  });
  app.get('/v1/auth/sso/callback', { schema: { tags: pub, summary: 'Finish single sign-on', description: 'The redirect URI to register with the sign-in service, through the web app’s address.' } }, async (req, reply) => {
    reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer').clearCookie(STATE_COOKIE, cookie);
    const i = req.url.indexOf('?'), search = i < 0 ? '' : req.url.slice(i + 1), state = new URLSearchParams(search).get('state') ?? undefined;
    try { return reply.redirect(`${web}${await finishSignIn(d, { state, search, browser: req.cookies[STATE_COOKIE] }, (tx, userId) => startSession(tx, env, reply, userId))}`); }
    catch (e) { if (!(e instanceof SsoFail)) throw e; req.log.warn({ sso: e.code, why: e.why }, 'single sign-on refused'); return reply.redirect(fail(e)); }
  });

  // ---------- Settings ----------
  const set = ['Settings'], admin = async (req: Parameters<typeof s.actor>[0]) => { const a = await s.actor(req); authorize(a, 'settings.manage'); return a; };
  const domainsOf = async (tenantId: string) => (await db.select().from(t.ssoDomains).where(eq(t.ssoDomains.tenantId, tenantId)).orderBy(asc(t.ssoDomains.domain))).map((x) => x.domain);
  const providersOf = (q: typeof db | Tx, tenantId: string) => q.select().from(t.ssoProviders).where(eq(t.ssoProviders.tenantId, tenantId)).orderBy(asc(t.ssoProviders.createdAt), asc(t.ssoProviders.id));
  const show = (p: ProviderRow) => ({ id: p.id, kind: kindOf(env, p.issuer), issuer: p.issuer, client_id: p.clientId, enabled: p.enabled, groups_claim: p.groupsClaim, proven_at: p.provenAt, sandbox: isSandboxIssuer(env, p.issuer), updated_at: p.updatedAt });
  const view = async (tenantId: string) => { const [c, domains, providers] = await Promise.all([ssoConfig(db, tenantId), domainsOf(tenantId), providersOf(db, tenantId)]); return {
    domains, required: c?.required ?? false, create_people: c?.createPeople ?? false, default_role: c?.defaultRole ?? 'viewer', default_library_ids: c?.defaultLibraryIds ?? [], group_map: c?.groupMap ?? [], updated_at: c?.updatedAt ?? null, providers: providers.map(show),
    /** To paste into the directory. SCIM calls the API directly, because the web app does not pass bearer tokens on. */ redirect_uri: redirectUri(env), scim_url: `${env.API_URL.replace(/\/+$/, '')}/scim/v2`, roles: MAPPED_ROLES, sandbox_available: sandboxAllowed(env),
  }; };
  app.get('/v1/settings/sso', { schema: { tags: set, summary: 'Single sign-on settings' } }, async (req) => ({ data: await view((await admin(req)).tenantId) }));
  app.patch('/v1/settings/sso', { schema: { tags: set, summary: 'Change who gets in with a work account, and as what', description: 'Send only what changes. Lists are replaced whole. The services themselves have their own addresses.', body: SsoPatch } }, async (req) => {
    const a = await admin(req), b = req.body;
    for (const l of new Set([...(b.default_library_ids ?? []), ...(b.group_map ?? []).flatMap((r) => r.library_ids)])) await loadLibrary(db, a, l);
    if (b.group_map && new Set(b.group_map.map((r) => r.group)).size !== b.group_map.length) throw new GalleyError('VALIDATION', 'A group is listed twice. Only its first line would count.');
    const open = b.domains?.find((x) => PUBLIC_MAIL.has(x)); if (open) throw new GalleyError('VALIDATION', `Anyone can have an address at ${open}. Use a domain your company owns.`);
    await db.transaction(async (tx) => {
      await lockPeople(tx, a.tenantId);
      const old = await ssoConfig(tx, a.tenantId), had = (await tx.select().from(t.ssoDomains).where(eq(t.ssoDomains.tenantId, a.tenantId))).map((x) => x.domain).sort(), domains = b.domains ? [...new Set(b.domains)].sort() : had, on = (await providersOf(tx, a.tenantId)).filter((p) => p.enabled), required = b.required ?? old?.required ?? false;
      if (!domains.length && on.length) throw new GalleyError('VALIDATION', 'Keep at least one email domain while a sign-in service is on.');
      if (b.required && !old?.required) {
        if (!on.length) throw new GalleyError('VALIDATION', 'Turn on single sign-on before requiring it.');
        if (!on.some((p) => p.provenAt)) throw new GalleyError('INVALID_STATE', 'Sign in once with single sign-on first. It can be required after that has worked.');
        // The way back in only works for a super admin who has a password.
        if (!(await tx.select({ id: t.users.id }).from(t.users).where(and(eq(t.users.tenantId, a.tenantId), eq(t.users.role, 'super_admin'), eq(t.users.disabled, false), isNotNull(t.users.passwordHash))).limit(1)).length) throw new GalleyError('INVALID_STATE', 'Keep one super admin with a password, so you can get in if single sign-on breaks.');
      }
      const v = { required, createPeople: b.create_people ?? old?.createPeople ?? false, defaultRole: b.default_role ?? old?.defaultRole ?? 'viewer' as const, defaultLibraryIds: b.default_library_ids ?? old?.defaultLibraryIds ?? [], groupMap: b.group_map ?? old?.groupMap ?? [], updatedAt: new Date() };
      await tx.insert(t.ssoConfigs).values({ tenantId: a.tenantId, ...v }).onConflictDoUpdate({ target: t.ssoConfigs.tenantId, set: v });
      if (b.domains) {
        await tx.delete(t.ssoDomains).where(and(eq(t.ssoDomains.tenantId, a.tenantId), ...(domains.length ? [notInArray(t.ssoDomains.domain, domains)] : [])));
        const add = domains.filter((x) => !had.includes(x)), got = add.length ? await tx.insert(t.ssoDomains).values(add.map((domain) => ({ domain, tenantId: a.tenantId }))).onConflictDoNothing().returning() : [];
        const taken = add.find((x) => !got.some((g) => g.domain === x)); if (taken) throw new GalleyError('VALIDATION', `${taken} is already used by another company here.`);
      }
      const pick = (c: SsoRow | typeof v | undefined, dom: string[]) => ({ domains: dom, required: c?.required ?? false, createPeople: c?.createPeople ?? false, defaultRole: c?.defaultRole ?? 'viewer', defaultLibraries: c?.defaultLibraryIds ?? [], groupMap: c?.groupMap ?? [] });
      const from = pick(old, had), to = pick(v, domains), changed = (Object.keys(to) as (keyof typeof to)[]).filter((k) => JSON.stringify(from[k]) !== JSON.stringify(to[k]));
      if (changed.length) await audit(tx, a, 'sso.updated', { type: 'settings', id: 'sso' }, { changed: Object.fromEntries(changed.map((k) => [k, { from: from[k], to: to[k] }])) });
      if (['defaultRole', 'defaultLibraries', 'groupMap'].some((k) => changed.includes(k as keyof typeof to))) await syncEveryone(tx, a, a.tenantId);
    });
    return { data: await view(a.tenantId) };
  });

  /** While work accounts are required, one that is on and has worked must remain. Otherwise everyone but super admins is locked out. */
  const keepOne = async (tx: Tx, tenantId: string) => { if ((await ssoConfig(tx, tenantId))?.required && !(await providersOf(tx, tenantId)).some((p) => p.enabled && p.provenAt)) throw new GalleyError('INVALID_STATE', 'People need this one to sign in. Stop requiring work accounts first.'); };
  const own = async (tx: Tx, tenantId: string, id: string) => { const [p] = await tx.select().from(t.ssoProviders).where(and(eq(t.ssoProviders.id, id), eq(t.ssoProviders.tenantId, tenantId))); if (!p) throw new GalleyError('NOT_FOUND', 'Sign-in service not found.'); return p; };
  /** Microsoft gives a person a different ID for each client ID, so old links would lock everyone out. They link again by email. Links to other services stay. */
  const unlink = async (tx: Tx, p: ProviderRow) => (await tx.delete(t.ssoIdentities).where(and(eq(t.ssoIdentities.tenantId, p.tenantId), eq(t.ssoIdentities.issuer, p.issuer))).returning({ id: t.ssoIdentities.userId })).length;
  app.post('/v1/settings/sso/providers', { schema: { tags: set, summary: 'Add a sign-in service', description: 'It starts switched off.', body: NewProvider } }, async (req, reply) => {
    const a = await admin(req), b = req.body;
    if (b.kind === 'sandbox' && !sandboxAllowed(env)) throw new GalleyError('VALIDATION', 'Practice sign-in works only while Galley runs on this computer.');
    const x = b.kind === 'sandbox' ? { issuer: `${new URL(env.SANDBOX_URL).origin}${SANDBOX_SSO.paths[b.like]}`, clientId: SANDBOX_SSO.clientId as string, secret: SANDBOX_SSO.clientSecret as string, groupsClaim: 'groups' } : { issuer: b.kind === 'google' ? GOOGLE_ISSUER : b.kind === 'microsoft' ? microsoftIssuer(b.directory_id) : b.issuer, clientId: b.client_id, secret: b.client_secret, groupsClaim: b.kind === 'custom' ? b.groups_claim : 'groups' };
    await assertIssuer(env, x.issuer);
    await db.transaction(async (tx) => {
      await lockPeople(tx, a.tenantId);
      if ((await providersOf(tx, a.tenantId)).length >= 10) throw new GalleyError('VALIDATION', 'That is as many sign-in services as one company can have.');
      const [p] = await tx.insert(t.ssoProviders).values({ tenantId: a.tenantId, issuer: x.issuer, clientId: x.clientId, clientSecret: encrypt(x.secret, env.SECRET_KEY), groupsClaim: x.groupsClaim }).onConflictDoNothing().returning();
      if (!p) throw new GalleyError('VALIDATION', 'That sign-in service is already here. Change it instead.');
      await audit(tx, a, 'sso.provider_added', { type: 'settings', id: p.id }, { issuer: p.issuer, clientId: p.clientId });
    });
    return reply.code(201).send({ data: await view(a.tenantId) });
  });
  app.patch('/v1/settings/sso/providers/:id', { schema: { tags: set, summary: 'Change a sign-in service, or switch it on or off', description: 'The client secret is never returned.', params: z.object({ id: z.string() }), body: ProviderPatch } }, async (req) => {
    const a = await admin(req), b = req.body;
    await db.transaction(async (tx) => {
      await lockPeople(tx, a.tenantId);
      const old = await own(tx, a.tenantId, req.params.id), kind = kindOf(env, old.issuer);
      if ((b.directory_id && kind !== 'microsoft') || (b.issuer && kind !== 'custom')) throw new GalleyError('VALIDATION', 'Add that as another sign-in service instead.');
      const issuer = b.directory_id ? microsoftIssuer(b.directory_id) : b.issuer ?? old.issuer, clientId = b.client_id ?? old.clientId, moved = issuer !== old.issuer || clientId !== old.clientId;
      if (issuer !== old.issuer) { await assertIssuer(env, issuer); if (kindOf(env, issuer) !== kind) throw new GalleyError('VALIDATION', 'Add that as another sign-in service instead.'); if ((await providersOf(tx, a.tenantId)).some((p) => p.issuer === issuer)) throw new GalleyError('VALIDATION', 'That sign-in service is already here. Change it instead.'); }
      // A saved secret stays with the service it was entered for, so it can't be sent to another address.
      if (moved && !b.client_secret) throw new GalleyError('VALIDATION', 'Enter the client secret again when the issuer or client ID changes.');
      const v = { issuer, clientId, clientSecret: b.client_secret ? encrypt(b.client_secret, env.SECRET_KEY) : old.clientSecret, enabled: b.enabled ?? old.enabled, groupsClaim: b.groups_claim ?? old.groupsClaim, provenAt: moved ? null : old.provenAt, updatedAt: new Date() };
      if (v.enabled && !old.enabled && !(await tx.select().from(t.ssoDomains).where(eq(t.ssoDomains.tenantId, a.tenantId)).limit(1)).length) throw new GalleyError('VALIDATION', 'Add your email domains before turning this on.');
      await tx.update(t.ssoProviders).set(v).where(eq(t.ssoProviders.id, old.id));
      const unlinked = moved ? await unlink(tx, old) : 0; if (moved || (old.enabled && !v.enabled)) await keepOne(tx, a.tenantId);
      const changed = (['issuer', 'clientId', 'enabled', 'groupsClaim'] as const).filter((k) => v[k] !== old[k]);
      if (changed.length || b.client_secret) await audit(tx, a, 'sso.updated', { type: 'settings', id: old.id }, { service: issuer, changed: Object.fromEntries(changed.map((k) => [k, { from: old[k], to: v[k] }])), ...(b.client_secret ? { clientSecret: 'replaced' } : {}), ...(unlinked ? { accountsUnlinked: unlinked } : {}) });
    });
    return { data: await view(a.tenantId) };
  });
  app.delete('/v1/settings/sso/providers/:id', { schema: { tags: set, summary: 'Remove a sign-in service', description: 'Erases its secret and forgets who was linked through it. The people keep their Galley accounts.', params: z.object({ id: z.string() }) } }, async (req) => {
    const a = await admin(req);
    await db.transaction(async (tx) => { await lockPeople(tx, a.tenantId); const p = await own(tx, a.tenantId, req.params.id); await tx.delete(t.ssoProviders).where(eq(t.ssoProviders.id, p.id)); await keepOne(tx, a.tenantId); const n = await unlink(tx, p); await audit(tx, a, 'sso.provider_removed', { type: 'settings', id: p.id }, { issuer: p.issuer, ...(n ? { accountsUnlinked: n } : {}) }); });
    return { data: await view(a.tenantId) };
  });
  app.post('/v1/settings/sso/providers/:id/test', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } }, schema: { tags: set, summary: 'Check that the sign-in service answers', description: 'Reads the service’s published settings. Only a real sign-in proves the client ID and secret.', params: z.object({ id: z.string() }) } }, async (req) => {
    const a = await admin(req), p = await db.transaction((tx) => own(tx, a.tenantId, req.params.id));
    try { const m = await discover(env, p.issuer, true); return { data: { ok: true, message: 'The sign-in service answers. Sign in once to prove the client ID and secret.', issuer: m.issuer } }; }
    catch (e) { return { data: { ok: false, message: e instanceof GalleyError ? e.message : 'The sign-in service did not give a usable answer. Check the details.' } }; }
  });
  app.delete('/v1/users/:id/sso-link', { schema: { tags: ['People and libraries'], summary: 'Forget which work account a person signs in with', description: 'Use when someone’s directory account was made again. The next sign-in links by email address.', params: z.object({ id: z.string() }) } }, async (req) => {
    const a = await s.actor(req); authorize(a, 'user.manage');
    return db.transaction(async (tx) => { await lockPeople(tx, a.tenantId); const gone = await tx.delete(t.ssoIdentities).where(and(eq(t.ssoIdentities.userId, req.params.id), eq(t.ssoIdentities.tenantId, a.tenantId))).returning(); if (!gone.length) throw new GalleyError('NOT_FOUND', 'This person has no linked work account.'); await audit(tx, a, 'user.sso_unlinked', { type: 'user', id: req.params.id }, {}); return { ok: true }; });
  });

  // ---------- SCIM tokens ----------
  const tview = (k: typeof t.scimTokens.$inferSelect) => ({ id: k.id, name: k.name, created_at: k.createdAt, last_used_at: k.lastUsedAt, revoked_at: k.revokedAt });
  app.get('/v1/settings/scim/tokens', { schema: { tags: set, summary: 'List directory sync tokens' } }, async (req) => { const a = await admin(req); return { data: (await db.select().from(t.scimTokens).where(eq(t.scimTokens.tenantId, a.tenantId)).orderBy(desc(t.scimTokens.createdAt))).map(tview) }; });
  app.post('/v1/settings/scim/tokens', { schema: { tags: set, summary: 'Create a directory sync token', description: 'The token is shown in this answer only.', body: z.object({ name: z.string().trim().min(1).max(100) }).strict() } }, async (req, reply) => {
    const a = await admin(req), token = newToken('gsc');
    return db.transaction(async (tx) => { const [k] = await tx.insert(t.scimTokens).values({ tenantId: a.tenantId, name: req.body.name, tokenHash: hashToken(token), createdBy: a.userId }).returning(); await audit(tx, a, 'scim.token_created', { type: 'scim_token', id: k!.id }, { name: k!.name }); return { data: { ...tview(k!), token } }; }).then((x) => reply.code(201).header('cache-control', 'no-store').send(x));
  });
  app.delete('/v1/settings/scim/tokens/:id', { schema: { tags: set, summary: 'Revoke a directory sync token', params: z.object({ id: z.string() }) } }, async (req) => {
    const a = await admin(req);
    return db.transaction(async (tx) => { const [k] = await tx.update(t.scimTokens).set({ revokedAt: new Date() }).where(and(eq(t.scimTokens.id, req.params.id), eq(t.scimTokens.tenantId, a.tenantId), isNull(t.scimTokens.revokedAt))).returning(); if (!k) throw new GalleyError('NOT_FOUND', 'Token not found.'); await audit(tx, a, 'scim.token_revoked', { type: 'scim_token', id: k.id }, { name: k.name }); return { ok: true }; });
  });
  app.get('/v1/settings/scim/groups', { schema: { tags: set, summary: 'Groups the directory has sent', description: 'Either the name or the external ID can be used in the group map.' } }, async (req) => { const a = await admin(req); return { data: await db.select({ id: t.scimGroups.id, name: t.scimGroups.displayName, external_id: t.scimGroups.externalId, members: sql<number>`(select count(*)::int from scim_members m where m.group_id = ${t.scimGroups.id})` }).from(t.scimGroups).where(eq(t.scimGroups.tenantId, a.tenantId)).orderBy(asc(t.scimGroups.displayName)) }; });
}
