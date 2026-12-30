import { createHash, createHmac } from 'node:crypto';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createMcpExpressApp, getOAuthProtectedResourceMetadataUrl, mcpAuthMetadataRouter, requireBearerAuth, type OAuthTokenVerifier } from '@modelcontextprotocol/express';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { OAuthError, OAuthErrorCode, createMcpHandler } from '@modelcontextprotocol/server';
import { SCOPES } from '@galley/governance';
import { Api, ApiError } from './client.js';
import { buildServer } from './tools.js';

export interface HttpOptions {
  apiUrl: string;
  apiInternalUrl?: string;
  mcpUrl: string;
  secretKey: string;
  port: number;
  host?: string;
  allowedHosts?: string[];
}
/** Must match `internalKey` in the API. Proves the exchange request comes from this server. */
const internalKey = (secret: string) => createHmac('sha256', secret).update('galley-mcp-token-exchange').digest('hex');
const CACHE_MS = 60_000;

const normalizeHostname = (raw: string): string | null => {
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  // Bracketed IPv6 with optional :port
  const bracketed = /^(\[[^\]]+\])(?::\d+)?$/.exec(s);
  if (bracketed) return bracketed[1]!;
  // Bare IPv6 address (contains multiple colons) -> wrap in brackets for hostHeaderValidation
  if (s.includes(':') && s.indexOf(':') !== s.lastIndexOf(':')) return `[${s}]`;
  // Hostname or IPv4 with optional :port
  return s.replace(/:\d+$/, '');
};

/**
 * Computes the DNS-rebinding allow-list for Express `hostHeaderValidation`.
 * Always permits loopback (`localhost`, `127.0.0.1`, `[::1]`) and the public `MCP_URL`
 * hostname, plus the Docker service name `mcp` when binding to `0.0.0.0` / `::`.
 */
export function resolveAllowedHosts(mcpUrl: string, host = '127.0.0.1', extra: readonly string[] = []): string[] {
  const allowed = new Set<string>(['localhost', '127.0.0.1', '[::1]']);
  try {
    const u = new URL(mcpUrl);
    const parsed = normalizeHostname(u.hostname);
    if (parsed) allowed.add(parsed);
  } catch { /* ignore invalid URL; caller validates separately */ }
  const bindHost = host.trim().toLowerCase();
  if (bindHost === '0.0.0.0' || bindHost === '::') {
    allowed.add('mcp');
  } else if (bindHost) {
    const normalized = normalizeHostname(bindHost);
    if (normalized) allowed.add(normalized);
  }
  for (const h of extra) {
    const normalized = normalizeHostname(h);
    if (normalized) allowed.add(normalized);
  }
  return [...allowed];
}

export function buildHttpApp(o: Omit<HttpOptions, 'port'>) {
  const host = o.host?.trim() || '127.0.0.1';
  const publicApiUrl = o.apiUrl.replace(/\/$/, '');
  const apiBase = (o.apiInternalUrl?.trim() || publicApiUrl).replace(/\/$/, '');
  const allowedHosts = o.allowedHosts ?? resolveAllowedHosts(o.mcpUrl, host);
  const allowedOrigins = allowedHosts.filter((h) => h !== 'mcp');
  const resource = new URL('/mcp', o.mcpUrl), cache = new Map<string, { until: number; info: Awaited<ReturnType<OAuthTokenVerifier['verifyAccessToken']>> }>(), id = (t: string) => createHash('sha256').update(t).digest('hex');
  /**
   * Tokens issued for this server are not valid at the API. Each is swapped for a short-lived API token for the same person and scopes.
   * The cache only saves the swap: the API still checks its token on every call, so revoking a connection takes effect at once.
   */
  const verifier: OAuthTokenVerifier = {
    async verifyAccessToken(token) {
      const k = id(token), hit = cache.get(k), now = Date.now();
      if (hit && hit.until > now) return hit.info;
      const r = await fetch(new URL('/oauth/token', apiBase), { method: 'POST', headers: { 'content-type': 'application/json', 'x-galley-internal': internalKey(o.secretKey) }, body: JSON.stringify({ grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', subject_token: token }), signal: AbortSignal.timeout(10_000) });
      const b = (await r.json().catch(() => ({}))) as { error?: string; access_token: string; scope: string; client_id: string; subject_expires_at: number };
      if (b.error === 'invalid_grant') throw new OAuthError(OAuthErrorCode.InvalidToken, 'Authentication expired or missing. Sign in again.');
      if (!r.ok) throw new Error(`Token exchange failed (${r.status} ${b.error ?? ''})`);
      const info = { token, clientId: b.client_id, scopes: b.scope.split(' ').filter(Boolean), expiresAt: b.subject_expires_at, resource, extra: { apiToken: b.access_token, key: k } };
      if (cache.size > 1000) for (const [x, v] of cache) if (v.until <= now) cache.delete(x);
      cache.set(k, { until: Math.min(now + CACHE_MS, b.subject_expires_at * 1000), info });
      return info;
    },
  };
  const app = createMcpExpressApp({ host, allowedHosts, allowedOrigins, jsonLimit: '2mb' });
  app.get('/health', (_q: IncomingMessage, r: ServerResponse) => void r.setHeader('content-type', 'application/json').end('{"ok":true}'));
  app.use(mcpAuthMetadataRouter({ resourceServerUrl: resource, resourceName: 'Galley', scopesSupported: [...SCOPES], oauthMetadata: { issuer: publicApiUrl, authorization_endpoint: `${publicApiUrl}/oauth/authorize`, token_endpoint: `${publicApiUrl}/oauth/token`, registration_endpoint: `${publicApiUrl}/oauth/register`, revocation_endpoint: `${publicApiUrl}/oauth/revoke`, response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'], scopes_supported: [...SCOPES] } }));
  const handler = toNodeHandler(createMcpHandler(() => buildServer((ctx) => {
    const x = ctx.http?.authInfo?.extra as { apiToken: string; key: string } | undefined;
    if (!x) throw new ApiError(401, 'UNAUTHENTICATED', 'Nobody is signed in.');
    return new Api(apiBase, { source: 'http-bearer', token: async () => x.apiToken, rejected: async () => { cache.delete(x.key); } }, publicApiUrl);
  })));
  app.all('/mcp', requireBearerAuth({ verifier, expectedResource: resource, resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(resource) }), (q: IncomingMessage & { body?: unknown }, r: ServerResponse) => void handler(q, r, q.body));
  return { app, host, allowedHosts, allowedOrigins, apiBase, publicApiUrl };
}

export async function startHttp(o: HttpOptions): Promise<{ close(): Promise<void> }> {
  const { app, host } = buildHttpApp(o);
  const listener = await new Promise<Server>((yes, no) => { const l: Server = app.listen(o.port, host, () => yes(l)); l.once('error', no); });
  return { close: () => new Promise((done) => { listener.close(() => done()); listener.closeAllConnections(); }) };
}
