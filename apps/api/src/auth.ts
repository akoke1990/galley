import { and, eq, gt, isNull } from 'drizzle-orm';
import '@fastify/cookie';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { GalleyError, type Actor } from '@galley/governance';
import type { Deps } from './deps.js';
import { t, type Db, type Tx } from './db/index.js';
import { hashToken, newToken } from './crypto.js';

export const COOKIE = 'galley_session';
const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);
type UserRow = typeof t.users.$inferSelect;
const actorOf = (u: UserRow, x: Pick<Actor, 'via' | 'scopes' | 'clientName'>): Actor => {
  if (u.disabled) throw new GalleyError('UNAUTHENTICATED', 'This account is disabled.');
  return { tenantId: u.tenantId, userId: u.id, name: u.name, role: u.role, libraryIds: u.libraryIds, ...x };
};
const HOURS = 12;
/** The one place a web session begins, whether by password or by single sign-on. */
export async function startSession(db: Db | Tx, env: Deps['env'], reply: Pick<FastifyReply, 'setCookie'>, userId: string): Promise<void> {
  const token = newToken('ses');
  await db.insert(t.sessions).values({ tokenHash: hashToken(token), userId, expiresAt: new Date(Date.now() + HOURS * 3600_000) });
  reply.setCookie(COOKIE, token, { path: '/', httpOnly: true, sameSite: 'lax', secure: env.WEB_URL.startsWith('https:'), maxAge: HOURS * 3600 });
}
/** Who a request counts against. Only a live session or token earns its own allowance, so made-up credentials share their address's. */
export async function rateKey(d: Deps, req: FastifyRequest): Promise<string> {
  const bearer = /^Bearer (.+)$/i.exec(req.headers.authorization ?? '')?.[1], cookie = req.cookies?.[COOKIE] ?? new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`).exec(req.headers.cookie ?? '')?.[1];
  if (bearer) { const h = hashToken(bearer), [x] = await d.db.select({ u: t.oauthTokens.userId, c: t.oauthTokens.clientId }).from(t.oauthTokens).where(and(eq(t.oauthTokens.tokenHash, h), isNull(t.oauthTokens.revokedAt), gt(t.oauthTokens.expiresAt, new Date()))); if (x) return `who:${x.u}:${x.c}`;
    if (req.url.startsWith('/scim/')) { const [k] = await d.db.select({ id: t.scimTokens.id }).from(t.scimTokens).where(and(eq(t.scimTokens.tokenHash, h), isNull(t.scimTokens.revokedAt))); if (k) return `scim:${k.id}`; } }
  else if (cookie) { const [x] = await d.db.select({ u: t.sessions.userId }).from(t.sessions).where(and(eq(t.sessions.tokenHash, hashToken(cookie)), gt(t.sessions.expiresAt, new Date()))); if (x) return `who:${x.u}`; }
  return `ip:${req.ip}`;
}
/** Role and library access are read on every request, so changes apply at once to sessions and tokens alike. */
export async function resolveActor(d: Deps, req: FastifyRequest): Promise<Actor> {
  const bearer = /^Bearer (.+)$/i.exec(req.headers.authorization ?? '')?.[1];
  if (bearer) {
    const [x] = await d.db.select().from(t.oauthTokens).innerJoin(t.users, eq(t.users.id, t.oauthTokens.userId)).innerJoin(t.oauthClients, eq(t.oauthClients.id, t.oauthTokens.clientId)).where(and(eq(t.oauthTokens.tokenHash, hashToken(bearer)), eq(t.oauthTokens.kind, 'access'), isNull(t.oauthTokens.revokedAt), gt(t.oauthTokens.expiresAt, new Date())));
    // A token minted for another service, such as the MCP server, is not accepted here.
    if (!x || (x.oauth_tokens.resource && x.oauth_tokens.resource !== d.env.API_URL)) throw new GalleyError('UNAUTHENTICATED', 'Authentication expired or missing. Sign in again.');
    return actorOf(x.users, { via: x.oauth_clients.kind, scopes: x.oauth_tokens.scopes, clientName: x.oauth_clients.name });
  }
  const cookie = req.cookies[COOKIE];
  if (!cookie) throw new GalleyError('UNAUTHENTICATED', 'Sign in to continue.');
  if (!SAFE.has(req.method) && req.headers.origin !== new URL(d.env.WEB_URL).origin) throw new GalleyError('UNAUTHENTICATED', 'This request did not come from Galley.');
  const [x] = await d.db.select().from(t.sessions).innerJoin(t.users, eq(t.users.id, t.sessions.userId)).where(and(eq(t.sessions.tokenHash, hashToken(cookie)), gt(t.sessions.expiresAt, new Date())));
  if (!x) throw new GalleyError('UNAUTHENTICATED', 'Your session ended. Sign in again.');
  return actorOf(x.users, { via: 'session', scopes: [] });
}
