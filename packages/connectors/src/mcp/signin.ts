import { checkResourceAllowed, discoverAuthorizationServerMetadata, discoverOAuthProtectedResourceMetadata, exchangeAuthorization, extractWWWAuthenticateParams, refreshAuthorization, registerClient, startAuthorization, type AuthorizationServerMetadata, type OAuthClientInformationMixed, type OAuthTokens } from '@modelcontextprotocol/client';
import type { Outbound } from '../guard.js';

/** What stops a sign-in from starting. The message is safe to show. */
export class SignInError extends Error { constructor(readonly code: 'not_found' | 'not_supported' | 'client_needed' | 'refused', message: string) { super(message); this.name = 'SignInError'; } }
type Metadata = AuthorizationServerMetadata & { revocation_endpoint?: string };
export interface SignInService { issuer: string; metadata: Metadata; resource: string; scope?: string }
export interface McpClient { client_id: string; client_secret?: string; client_secret_expires_at?: number; token_endpoint_auth_method?: string }
export interface Grant { access: string; refresh?: string; expires?: number; scope?: string }

const KEEP = ['issuer', 'authorization_endpoint', 'token_endpoint', 'registration_endpoint', 'revocation_endpoint', 'response_types_supported', 'code_challenge_methods_supported', 'token_endpoint_auth_methods_supported', 'authorization_response_iss_parameter_supported'] as const;
/**
 * Asks the server who handles its sign-in, then reads that service's published settings. Every address in them is checked before use.
 * The SDK confirms the issuer matches. What the server says it protects must cover the address the admin entered.
 */
export async function findSignIn(url: string, out: Outbound): Promise<SignInService> {
  const probe = await out.fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'Galley', version: '1.0.0' } } }) });
  const hint = probe.status === 401 ? extractWWWAuthenticateParams(probe) : {}; await probe.body?.cancel().catch(() => undefined);
  if (probe.ok) throw new SignInError('not_supported', 'This server answers without asking anyone to sign in, so there is no account to connect.');
  if (probe.status === 404) throw new SignInError('not_found', 'There is no tool server at this address.');
  const about = await discoverOAuthProtectedResourceMetadata(url, hint.resourceMetadataUrl ? { resourceMetadataUrl: hint.resourceMetadataUrl } : {}, out.fetch).catch((e: Error) => { if (/does not implement OAuth 2.0 Protected/.test(e.message) && !hint.resourceMetadataUrl) return undefined; throw new SignInError('not_supported', 'The server’s sign-in settings could not be read.'); });
  if (about && !checkResourceAllowed({ requestedResource: url, configuredResource: about.resource })) throw new SignInError('refused', 'The server’s sign-in settings are for a different address.');
  // Older servers publish no settings of their own and handle sign-in themselves.
  const at = about?.authorization_servers?.[0] ?? new URL('/', url).href, full: Metadata | undefined = await discoverAuthorizationServerMetadata(at, { fetchFn: out.fetch }).catch((e: Error) => { throw new SignInError('refused', e.name === 'IssuerMismatchError' ? 'The sign-in service gives a different name for itself than the server does.' : 'The sign-in service’s settings could not be read.'); });
  if (!full) throw new SignInError('not_supported', 'The server does not say where to sign in.');
  if (!full.code_challenge_methods_supported?.includes('S256')) throw new SignInError('not_supported', 'The sign-in service does not support PKCE, which Galley requires.');
  const metadata = Object.fromEntries(KEEP.flatMap((k) => (full[k] === undefined ? [] : [[k, full[k]]]))) as unknown as Metadata;
  for (const k of ['authorization_endpoint', 'token_endpoint', 'registration_endpoint', 'revocation_endpoint'] as const) if (metadata[k]) out.check(metadata[k]);
  const scope = hint.scope ?? (about?.scopes_supported?.length ? about.scopes_supported.join(' ') : undefined);
  return { issuer: full.issuer, metadata, resource: about?.resource ?? url, ...(scope ? { scope } : {}) };
}
export async function register(x: SignInService, redirect: string, web: string, out: Outbound): Promise<McpClient> {
  if (!x.metadata.registration_endpoint) throw new SignInError('client_needed', 'This service does not register new apps by itself. Create an app with it, then enter the client ID it gives you.');
  try {
    const c = await registerClient(x.issuer, { metadata: x.metadata, fetchFn: out.fetch, ...(x.scope ? { scope: x.scope } : {}), clientMetadata: { client_name: 'Galley', client_uri: web, redirect_uris: [redirect], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], application_type: /^https:/.test(redirect) ? 'web' : 'native', token_endpoint_auth_method: x.metadata.token_endpoint_auth_methods_supported?.includes('none') ?? false ? 'none' : 'client_secret_basic' } });
    return { client_id: c.client_id, ...(c.client_secret ? { client_secret: c.client_secret } : {}), ...(c.client_secret_expires_at ? { client_secret_expires_at: c.client_secret_expires_at } : {}), ...(c.token_endpoint_auth_method ? { token_endpoint_auth_method: c.token_endpoint_auth_method } : {}) };
  } catch (e) { if ((e as Error).name === 'OutboundError') throw e; throw new SignInError('client_needed', 'This service refused to register Galley. Create an app with it, then enter the client ID it gives you.'); }
}
export const begin = (x: SignInService, client: McpClient, redirectUrl: string, state: string) => startAuthorization(x.issuer, { metadata: x.metadata, clientInformation: client as OAuthClientInformationMixed, redirectUrl, state, resource: x.resource, ...(x.scope ? { scope: x.scope } : {}) }).then((r) => ({ url: r.authorizationUrl.href, verifier: r.codeVerifier }));

const grant = (t: OAuthTokens): Grant => {
  if (t.token_type.toLowerCase() !== 'bearer') throw new SignInError('not_supported', 'The sign-in service gave a kind of token Galley does not use.');
  return { access: t.access_token, ...(t.refresh_token ? { refresh: t.refresh_token } : {}), ...(t.expires_in ? { expires: Date.now() + t.expires_in * 1000 } : {}), ...(t.scope ? { scope: t.scope } : {}) };
};
/** The SDK checks `iss` against the issuer kept from the start of the sign-in before it sends the code anywhere. */
export const exchange = async (x: SignInService, client: McpClient, a: { code: string; iss?: string | undefined; verifier: string; redirect: string }, out: Outbound): Promise<Grant> => grant(await exchangeAuthorization(x.issuer, { metadata: x.metadata, clientInformation: client as OAuthClientInformationMixed, authorizationCode: a.code, codeVerifier: a.verifier, redirectUri: a.redirect, resource: x.resource, fetchFn: out.fetch, ...(a.iss ? { iss: a.iss } : {}) }));
/** Uses the addresses kept from sign-in, never newly discovered ones, so a changed server cannot collect a refresh token. */
export const refresh = async (x: SignInService, client: McpClient, token: string, out: Outbound): Promise<Grant> => grant(await refreshAuthorization(x.issuer, { metadata: x.metadata, clientInformation: client as OAuthClientInformationMixed, refreshToken: token, resource: x.resource, fetchFn: out.fetch }));
/** Best effort. The local copy is erased whatever the service answers. */
export async function revoke(x: SignInService, client: McpClient, g: Grant, out: Outbound): Promise<void> {
  const to = x.metadata.revocation_endpoint; if (!to) return;
  const basic = client.client_secret && client.token_endpoint_auth_method !== 'client_secret_post';
  const r = await out.fetch(to, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...(basic ? { authorization: `Basic ${Buffer.from(`${encodeURIComponent(client.client_id)}:${encodeURIComponent(client.client_secret!)}`).toString('base64')}` } : {}) }, body: new URLSearchParams({ token: g.refresh ?? g.access, token_type_hint: g.refresh ? 'refresh_token' : 'access_token', ...(basic ? {} : { client_id: client.client_id, ...(client.client_secret ? { client_secret: client.client_secret } : {}) }) }) });
  await r.body?.cancel().catch(() => undefined);
}
