import { createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { GalleyError, SCOPES } from '@galley/governance';
import { resolveActor } from '../auth.js';
import { hashToken, newToken, pkce } from '../crypto.js';
import { t, type Tx } from '../db/index.js';
import type { Deps } from '../deps.js';
import { audit } from '../services/audit.js';
import type { App } from '../server.js';

/** Shared by the API and the MCP server, both of which hold SECRET_KEY. Lets the MCP server exchange tokens. */
export const internalKey = (secret: string) => createHmac('sha256', secret).update('galley-mcp-token-exchange').digest('hex');
const HOUR = 3600_000;
class OAuthFail extends Error { constructor(readonly code: string, message: string, readonly status = 400) { super(message); } }
const loopback = (u: URL) => u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
/** Desktop apps such as editors register a scheme of their own. PKCE protects the code. Schemes that browsers act on are refused. */
const appScheme = (u: URL) => /^[a-z][a-z0-9+.-]{2,}:$/.test(u.protocol) && !['http:', 'https:', 'javascript:', 'data:', 'blob:', 'file:', 'about:', 'vbscript:', 'view-source:', 'filesystem:', 'ftp:', 'mailto:', 'tel:', 'ws:', 'wss:'].includes(u.protocol);
/** Exact match, except that native apps may use any port on loopback. */
function redirectAllowed(list: string[], uri: string): boolean {
  if (list.includes(uri)) return true;
  try { const u = new URL(uri); return loopback(u) && list.some((x) => { const r = new URL(x); return loopback(r) && r.hostname === u.hostname && r.pathname === u.pathname; }); } catch { return false; }
}
const parseScopes = (s: string | undefined, allowed: string[]) => { const want = s?.split(/[ +]/).filter(Boolean) ?? allowed; if (want.some((x) => !allowed.includes(x))) throw new OAuthFail('invalid_scope', 'Invalid scope(s) provided.'); return [...new Set(want)]; };

export function oauthRoutes(app: App, d: Deps) {
  const { db, env } = d;
  const resources = [env.API_URL, `${env.MCP_URL}/mcp`];
  const meta = { issuer: env.API_URL, authorization_endpoint: `${env.API_URL}/oauth/authorize`, token_endpoint: `${env.API_URL}/oauth/token`, registration_endpoint: `${env.API_URL}/oauth/register`, revocation_endpoint: `${env.API_URL}/oauth/revoke`, device_authorization_endpoint: `${env.API_URL}/oauth/device`, response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token', 'urn:ietf:params:oauth:grant-type:device_code'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'], scopes_supported: SCOPES, authorization_response_iss_parameter_supported: true };
  const tags = ['Sign-in and connections'];
  app.get('/.well-known/oauth-authorization-server', { schema: { tags, summary: 'OAuth server metadata' } }, async () => meta);

  const client = async (id: string) => { const [c] = await db.select().from(t.oauthClients).where(eq(t.oauthClients.id, id)); if (!c) throw new OAuthFail('invalid_client', 'Unknown client.', 401); return c; };
  async function issue(tx: Tx, x: { clientId: string; userId: string; scopes: string[]; resource: string | null; familyId?: string; ttl?: number; refresh?: boolean }) {
    const access = newToken('gat'), refresh = newToken('grt'), familyId = x.familyId ?? randomUUID(), ttl = x.ttl ?? HOUR;
    const base = { familyId, clientId: x.clientId, userId: x.userId, scopes: x.scopes, resource: x.resource };
    await tx.insert(t.oauthTokens).values([{ ...base, tokenHash: hashToken(access), kind: 'access', expiresAt: new Date(Date.now() + ttl) }, ...(x.refresh === false ? [] : [{ ...base, tokenHash: hashToken(refresh), kind: 'refresh' as const, expiresAt: new Date(Date.now() + 30 * 24 * HOUR) }])]);
    return { access_token: access, token_type: 'Bearer', expires_in: ttl / 1000, scope: x.scopes.join(' '), ...(x.refresh === false ? {} : { refresh_token: refresh }) };
  }
  const guard = <T>(f: () => Promise<T>, reply: { code(n: number): { send(b: unknown): unknown }; header(k: string, v: string): unknown }) => { reply.header('cache-control', 'no-store'); return f().catch((e: unknown) => { if (e instanceof OAuthFail) return reply.code(e.status).send({ error: e.code, error_description: e.message }); throw e; }); };

  app.post('/oauth/register', { config: { rateLimit: { max: 20, timeWindow: '1 hour' } }, schema: { tags, summary: 'Register a client', body: z.looseObject({ client_name: z.string().max(100).default('AI assistant'), redirect_uris: z.array(z.string().max(500)).max(10).default([]), scope: z.string().optional() }) } }, async (req, reply) => guard(async () => {
    for (const u of req.body.redirect_uris) { let x: URL; try { x = new URL(u); } catch { throw new OAuthFail('invalid_redirect_uri', 'A redirect URI is not valid.'); } if ((x.protocol !== 'https:' && !loopback(x) && !appScheme(x)) || x.hash) throw new OAuthFail('invalid_redirect_uri', 'Redirect URIs must use https, http on this computer, or an app’s own scheme.'); }
    const scopes = parseScopes(req.body.scope, [...SCOPES]);
    const [c] = await db.insert(t.oauthClients).values({ name: req.body.client_name, redirectUris: req.body.redirect_uris, scopes }).returning();
    return reply.code(201).send({ client_id: c!.id, client_name: c!.name, redirect_uris: c!.redirectUris, scope: scopes.join(' '), token_endpoint_auth_method: 'none', grant_types: meta.grant_types_supported, response_types: ['code'] });
  }, reply));

  const Authorize = z.object({ response_type: z.literal('code'), client_id: z.string(), redirect_uri: z.string(), code_challenge: z.string().min(43).max(128), code_challenge_method: z.literal('S256'), scope: z.string().optional(), state: z.string().max(1000).optional(), resource: z.string().optional() });
  const check = async (q: z.infer<typeof Authorize>) => {
    const c = await client(q.client_id);
    // Until the redirect target is proven, errors are shown here rather than sent to it.
    if (!redirectAllowed(c.redirectUris, q.redirect_uri)) throw new OAuthFail('invalid_request', 'The redirect address does not match this connection.');
    if (q.resource && !resources.includes(q.resource.replace(/\/$/, ''))) throw new OAuthFail('invalid_target', 'Unknown resource.');
    return { c, scopes: parseScopes(q.scope, c.scopes) };
  };
  app.get('/oauth/authorize', { schema: { tags, summary: 'Start sign-in', querystring: Authorize } }, async (req, reply) => guard(async () => { await check(req.query); return reply.redirect(`${env.WEB_URL}/connect?${new URLSearchParams(req.query as Record<string, string>)}`); }, reply));
  app.get('/oauth/authorize/details', { schema: { tags, summary: 'Describe a pending sign-in', querystring: Authorize } }, async (req, reply) => guard(async () => { await resolveActor(d, req); const { c, scopes } = await check(req.query); return { client: c.name, scopes, redirectHost: ((u) => u.host && u.protocol.startsWith('http') ? u.host : `the ${u.protocol.slice(0, -1)} app`)(new URL(req.query.redirect_uri)) }; }, reply));
  app.post('/oauth/authorize', { schema: { tags, summary: 'Approve or decline a sign-in', body: Authorize.extend({ approve: z.boolean() }) } }, async (req, reply) => guard(async () => {
    const actor = await resolveActor(d, req);
    if (actor.via !== 'session') throw new GalleyError('PERMISSION_DENIED', 'A person must approve this.');
    const { c, scopes } = await check(req.body), to = new URL(req.body.redirect_uri);
    if (req.body.state) to.searchParams.set('state', req.body.state);
    to.searchParams.set('iss', env.API_URL);
    if (!req.body.approve) { to.searchParams.set('error', 'access_denied'); return { redirect: to.toString() }; }
    const code = newToken('gac');
    await db.transaction(async (tx) => {
      await tx.insert(t.oauthCodes).values({ codeHash: hashToken(code), clientId: c.id, userId: actor.userId, redirectUri: req.body.redirect_uri, challenge: req.body.code_challenge, scopes, resource: req.body.resource?.replace(/\/$/, '') ?? null, expiresAt: new Date(Date.now() + 60_000) });
      await audit(tx, actor, 'connection.approved', { type: 'oauth_client', id: c.id }, { client: c.name, scopes });
    });
    to.searchParams.set('code', code);
    return { redirect: to.toString() };
  }, reply));

  // Device flow, for hosts that can't receive a redirect (Figma, terminals).
  app.post('/oauth/device', { config: { rateLimit: { max: 30, timeWindow: '1 hour' } }, schema: { tags, summary: 'Start device sign-in', body: z.looseObject({ client_id: z.string(), scope: z.string().optional() }) } }, async (req, reply) => guard(async () => {
    const c = await client(req.body.client_id), scopes = parseScopes(req.body.scope, c.scopes), device = newToken('gdc');
    const A = 'BCDFGHJKLMNPQRSTVWXZ', code = Array.from({ length: 8 }, () => A[randomInt(A.length)]).join(''), userCode = `${code.slice(0, 4)}-${code.slice(4)}`;
    await db.insert(t.oauthDevices).values({ deviceHash: hashToken(device), userCode, clientId: c.id, scopes, expiresAt: new Date(Date.now() + 600_000) });
    return { device_code: device, user_code: userCode, verification_uri: `${env.WEB_URL}/connect/device`, verification_uri_complete: `${env.WEB_URL}/connect/device?code=${userCode}`, expires_in: 600, interval: 3 };
  }, reply));
  const pending = async (code: string) => { const [x] = await db.select().from(t.oauthDevices).innerJoin(t.oauthClients, eq(t.oauthClients.id, t.oauthDevices.clientId)).where(and(eq(t.oauthDevices.userCode, code.toUpperCase().trim()), gt(t.oauthDevices.expiresAt, new Date()), isNull(t.oauthDevices.userId))); if (!x || x.oauth_devices.denied) throw new GalleyError('NOT_FOUND', 'That code is not valid or has expired.'); return x; };
  app.get('/oauth/device/:code', { config: { rateLimit: { max: 30, timeWindow: '10 minutes' } }, schema: { tags, summary: 'Describe a device sign-in', params: z.object({ code: z.string() }) } }, async (req) => { await resolveActor(d, req); const x = await pending(req.params.code); return { client: x.oauth_clients.name, scopes: x.oauth_devices.scopes }; });
  app.post('/oauth/device/:code', { config: { rateLimit: { max: 30, timeWindow: '10 minutes' } }, schema: { tags, summary: 'Approve or decline a device sign-in', params: z.object({ code: z.string() }), body: z.object({ approve: z.boolean() }) } }, async (req) => {
    const actor = await resolveActor(d, req);
    if (actor.via !== 'session') throw new GalleyError('PERMISSION_DENIED', 'A person must approve this.');
    const x = await pending(req.params.code);
    await db.transaction(async (tx) => { await tx.update(t.oauthDevices).set(req.body.approve ? { userId: actor.userId } : { denied: true }).where(eq(t.oauthDevices.deviceHash, x.oauth_devices.deviceHash)); if (req.body.approve) await audit(tx, actor, 'connection.approved', { type: 'oauth_client', id: x.oauth_clients.id }, { client: x.oauth_clients.name, scopes: x.oauth_devices.scopes, flow: 'device' }); });
    return { ok: true };
  });

  const TokenBody = z.looseObject({ grant_type: z.string(), client_id: z.string().optional(), code: z.string().optional(), redirect_uri: z.string().optional(), code_verifier: z.string().optional(), refresh_token: z.string().optional(), device_code: z.string().optional(), resource: z.string().optional(), subject_token: z.string().optional() });
  app.post('/oauth/token', { config: { rateLimit: { max: 600, timeWindow: '1 minute' } }, schema: { tags, summary: 'Get or refresh a token', body: TokenBody } }, async (req, reply) => guard(async () => {
    const b = req.body, live = (x: { expiresAt: Date }) => x.expiresAt > new Date();
    if (b.grant_type === 'authorization_code') return db.transaction(async (tx) => {
      const [c] = await tx.select().from(t.oauthCodes).where(eq(t.oauthCodes.codeHash, hashToken(b.code ?? ''))).for('update');
      if (!c || c.usedAt || !live(c) || c.clientId !== b.client_id || c.redirectUri !== b.redirect_uri || pkce(b.code_verifier ?? '') !== c.challenge) throw new OAuthFail('invalid_grant', 'The sign-in code is not valid. Start again.');
      await tx.update(t.oauthCodes).set({ usedAt: new Date() }).where(eq(t.oauthCodes.codeHash, c.codeHash));
      return issue(tx, c);
    });
    if (b.grant_type === 'refresh_token') {
      const r = await db.transaction(async (tx) => {
        const [x] = await tx.select().from(t.oauthTokens).where(and(eq(t.oauthTokens.tokenHash, hashToken(b.refresh_token ?? '')), eq(t.oauthTokens.kind, 'refresh'))).for('update');
        if (!x || !live(x) || x.clientId !== b.client_id) return null;
        // A refresh token used twice means it leaked: end the whole sign-in.
        if (x.revokedAt) { await tx.update(t.oauthTokens).set({ revokedAt: new Date() }).where(and(eq(t.oauthTokens.familyId, x.familyId), isNull(t.oauthTokens.revokedAt))); return null; }
        await tx.update(t.oauthTokens).set({ revokedAt: new Date() }).where(eq(t.oauthTokens.tokenHash, x.tokenHash));
        return issue(tx, x);
      });
      if (!r) throw new OAuthFail('invalid_grant', 'Sign in again.');
      return r;
    }
    if (b.grant_type === 'urn:ietf:params:oauth:grant-type:device_code') return db.transaction(async (tx) => {
      const [x] = await tx.select().from(t.oauthDevices).where(eq(t.oauthDevices.deviceHash, hashToken(b.device_code ?? ''))).for('update');
      if (!x || x.clientId !== b.client_id) throw new OAuthFail('invalid_grant', 'Unknown device code.');
      if (!live(x)) throw new OAuthFail('expired_token', 'The code expired. Start again.');
      if (x.denied) throw new OAuthFail('access_denied', 'The request was declined.');
      if (!x.userId) throw new OAuthFail('authorization_pending', 'Waiting for approval.');
      await tx.delete(t.oauthDevices).where(eq(t.oauthDevices.deviceHash, x.deviceHash));
      return issue(tx, { clientId: x.clientId, userId: x.userId, scopes: x.scopes, resource: env.API_URL });
    });
    if (b.grant_type === 'urn:ietf:params:oauth:grant-type:token-exchange') {
      const given = Buffer.from(String(req.headers['x-galley-internal'] ?? '')), want = Buffer.from(internalKey(env.SECRET_KEY));
      if (given.length !== want.length || !timingSafeEqual(given, want)) throw new OAuthFail('unauthorized_client', 'Not allowed.', 403);
      const [x] = await db.select().from(t.oauthTokens).where(and(eq(t.oauthTokens.tokenHash, hashToken(b.subject_token ?? '')), eq(t.oauthTokens.kind, 'access'), isNull(t.oauthTokens.revokedAt)));
      if (!x || !live(x) || x.resource !== `${env.MCP_URL}/mcp`) throw new OAuthFail('invalid_grant', 'The token is not valid for this server.');
      const ttl = Math.min(300_000, x.expiresAt.getTime() - Date.now());
      const out = await db.transaction((tx) => issue(tx, { ...x, resource: env.API_URL, ttl, refresh: false }));
      return { ...out, client_id: x.clientId, subject: x.userId, subject_expires_at: Math.floor(x.expiresAt.getTime() / 1000) };
    }
    throw new OAuthFail('unsupported_grant_type', 'Unsupported grant type.');
  }, reply));
  app.post('/oauth/revoke', { schema: { tags, summary: 'Revoke a token', body: z.looseObject({ token: z.string() }) } }, async (req) => { const [x] = await db.select().from(t.oauthTokens).where(eq(t.oauthTokens.tokenHash, hashToken(req.body.token))); if (x) await db.update(t.oauthTokens).set({ revokedAt: new Date() }).where(and(eq(t.oauthTokens.familyId, x.familyId), isNull(t.oauthTokens.revokedAt))); return {}; });
}
