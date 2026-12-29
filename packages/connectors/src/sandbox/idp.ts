import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';

/**
 * A stand-in for a company's sign-in service (OpenID Connect), so single sign-on can be tried without an account anywhere.
 * It asks for no password: whoever opens the page can choose any person. It therefore only ever sends people back to this
 * computer, and the API refuses it unless the web app is on this computer too.
 */
export const SANDBOX_SSO = { path: '/idp', /** Answers with the same quirks as the real services. */ paths: { custom: '/idp', microsoft: '/idp-microsoft', google: '/idp-google' }, clientId: 'galley-sandbox', clientSecret: 'sandbox-oidc-secret', groupsClaim: 'groups' } as const;
/** The first eight match the demo company's people. The last two have no Galley account until they sign in. */
export const SANDBOX_PEOPLE: { email: string; name: string; groups: string[] }[] = [
  { email: 'admin@acme.example', name: 'Robin Okafor', groups: ['IT'] },
  { email: 'brand@acme.example', name: 'Ines Valverde', groups: ['Brand team'] },
  { email: 'marketer@acme.example', name: 'Sam Whitlock', groups: ['Marketing'] },
  { email: 'retail@acme.example', name: 'Dana Kowalczyk', groups: ['Retail marketing'] },
  { email: 'lead@acme.example', name: 'Theo Marchetti', groups: ['Marketing leads', 'Marketing'] },
  { email: 'reviewer@acme.example', name: 'Mina Farouk', groups: ['Brand reviewers'] },
  { email: 'legal@acme.example', name: 'Jordan Pryce', groups: ['Legal'] },
  { email: 'viewer@acme.example', name: 'Alex Lindqvist', groups: [] },
  { email: 'new.marketer@acme.example', name: 'Noor Haddad', groups: ['Marketing'] },
  { email: 'new.hire@acme.example', name: 'Kit Moreau', groups: ['Finance'] },
];
type Query = Record<string, string | undefined>;
interface Code { sub: string; redirect: string; challenge: string; nonce: string | undefined; expires: number }
/** Changes the next ID token only, to test how Galley handles a bad one. A claim set to null is left out. */
interface Twist { claims?: Record<string, unknown>; badSignature?: boolean }
const esc = (x: string) => x.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const local = (uri: string) => { try { const u = new URL(uri); return u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname) && !u.username; } catch { return false; } };
type Flavor = keyof typeof SANDBOX_SSO.paths;
/** Microsoft lists groups by object ID, not by name. */
export const sandboxGroupId = (name: string) => createHash('sha256').update(`group:${name}`).digest('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/, '$1-$2-$3-$4-$5');
const subject = (email: string) => createHash('sha256').update(`sandbox:${email}`).digest('hex').slice(0, 24);
const page = (body: string) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Sandbox sign-in</title><style>body{font:16px/1.5 system-ui;max-width:34rem;margin:8vh auto;padding:0 1rem;color:#16202c}.note{border:2px solid #9a5b00;background:#fff6e5;padding:.75rem 1rem;border-radius:6px}ul{list-style:none;padding:0}button{font:inherit;text-align:left;width:100%;margin:.25rem 0;padding:.6rem 1rem;background:#fff;border:1px solid #8a94a3;border-radius:6px;cursor:pointer}button:hover,button:focus-visible{background:#eef3f3;border-color:#0e4c49}small{display:block;color:#4b5663}</style>${body}</html>`;

export async function idpRoutes(a: FastifyInstance, { flavor }: { flavor: Flavor }): Promise<void> {
  const path = SANDBOX_SSO.paths[flavor], label = { custom: 'Sandbox sign-in', microsoft: 'Sandbox sign-in, Microsoft style', google: 'Sandbox sign-in, Google style' }[flavor], scopes = ['openid', 'profile', 'email', ...(flavor === 'custom' ? ['groups'] : [])];
  const kid = randomUUID(), good = await generateKeyPair('RS256'), other = await generateKeyPair('RS256'), jwk = { ...(await exportJWK(good.publicKey)), kid, alg: 'RS256', use: 'sig' };
  const codes = new Map<string, Code>(), access = new Map<string, string>(); let twist: Twist | null = null;
  const issuer = (r: FastifyRequest) => `http://${r.headers.host}${path}`;
  const claims = (sub: string) => { const p = SANDBOX_PEOPLE.find((x) => subject(x.email) === sub)!; const who = { sub: flavor === 'custom' ? sub : `${flavor}-${sub}`, name: p.name, email: p.email }; return flavor === 'google' ? { ...who, email_verified: true, hd: p.email.split('@')[1]! } : flavor === 'microsoft' ? { ...who, preferred_username: p.email, groups: p.groups.map(sandboxGroupId) } : { ...who, email_verified: true, groups: p.groups }; };
  const problem = (q: Query) => (q.client_id !== SANDBOX_SSO.clientId ? 'Unknown client ID.' : !local(q.redirect_uri ?? '') ? 'This sandbox only signs people in to an app on this computer.' : q.response_type !== 'code' || q.code_challenge_method !== 'S256' || !/^[\w-]{43}$/.test(q.code_challenge ?? '') || !q.scope?.split(' ').includes('openid') ? 'The sign-in request is not complete.' : null);

  a.get('/.well-known/openid-configuration', async (r) => { const i = issuer(r); return { issuer: i, authorization_endpoint: `${i}/authorize`, token_endpoint: `${i}/token`, jwks_uri: `${i}/jwks`, userinfo_endpoint: `${i}/userinfo`, response_types_supported: ['code'], grant_types_supported: ['authorization_code'], subject_types_supported: ['public'], id_token_signing_alg_values_supported: ['RS256'], scopes_supported: scopes, claims_supported: ['sub', 'name', 'email', 'email_verified', 'groups'], token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'], code_challenge_methods_supported: ['S256'], authorization_response_iss_parameter_supported: true }; });
  a.get('/jwks', async () => ({ keys: [jwk] }));
  a.get<{ Querystring: Query }>('/authorize', async (r, rep) => {
    rep.type('text/html').header('cache-control', 'no-store').header('x-frame-options', 'DENY').header('referrer-policy', 'no-referrer');
    const q = r.query, bad = problem(q), keep = ['client_id', 'redirect_uri', 'response_type', 'scope', 'state', 'nonce', 'code_challenge', 'code_challenge_method'];
    if (bad) return rep.code(400).send(page(`<h1>Sandbox sign-in</h1><p>${esc(bad)}</p>`));
    return page(`<h1>${label}</h1><p class="note"><strong>This is a sandbox, not a real sign-in service.</strong> It runs on this computer and asks for no password, so anyone can sign in as anyone. The people are invented.</p><p>Continue to Galley as:</p><form method="post" action="${esc(issuer(r))}/authorize">${keep.filter((k) => q[k]).map((k) => `<input type="hidden" name="${k}" value="${esc(q[k]!)}">`).join('')}<ul>${SANDBOX_PEOPLE.map((p) => `<li><button name="email" value="${esc(p.email)}"${q.login_hint?.toLowerCase() === p.email ? ' autofocus' : ''}>${esc(p.name)}<small>${esc(p.email)}. Groups: ${esc(p.groups.join(', ') || 'none')}</small></button></li>`).join('')}</ul><button name="email" value="">Cancel</button></form>`);
  });
  a.post<{ Body: Query }>('/authorize', async (r, rep) => {
    const q = r.body ?? {}, bad = problem(q), who = SANDBOX_PEOPLE.find((p) => p.email === q.email);
    if (bad) return rep.code(400).type('text/html').send(page(`<h1>Sandbox sign-in</h1><p>${esc(bad)}</p>`));
    const to = new URL(q.redirect_uri!); if (q.state) to.searchParams.set('state', q.state); to.searchParams.set('iss', issuer(r));
    if (!who) to.searchParams.set('error', 'access_denied');
    else { const code = randomUUID(); codes.set(code, { sub: subject(who.email), redirect: q.redirect_uri!, challenge: q.code_challenge!, nonce: q.nonce, expires: Date.now() + 60_000 }); to.searchParams.set('code', code); }
    return rep.header('cache-control', 'no-store').redirect(to.toString(), 303);
  });
  a.post<{ Body: Query }>('/token', async (r, rep) => {
    const b = r.body ?? {}, basic = /^Basic (.+)$/i.exec(r.headers.authorization ?? '')?.[1], [id, secret] = basic ? Buffer.from(basic, 'base64').toString().split(':').map(decodeURIComponent) : [b.client_id, b.client_secret];
    rep.header('cache-control', 'no-store');
    if (id !== SANDBOX_SSO.clientId || secret !== SANDBOX_SSO.clientSecret) return rep.code(401).send({ error: 'invalid_client' });
    const c = codes.get(b.code ?? ''); codes.delete(b.code ?? '');
    if (b.grant_type !== 'authorization_code' || !c || c.expires < Date.now() || c.redirect !== b.redirect_uri || createHash('sha256').update(b.code_verifier ?? '').digest('base64url') !== c.challenge) return rep.code(400).send({ error: 'invalid_grant' });
    const now = Math.floor(Date.now() / 1000), change = twist, token = randomUUID(); twist = null; access.set(token, c.sub);
    const body = Object.fromEntries(Object.entries({ iss: issuer(r), aud: id, iat: now, exp: now + 300, nonce: c.nonce ?? null, ...claims(c.sub), ...change?.claims }).filter(([, v]) => v !== null));
    return { access_token: token, token_type: 'Bearer', expires_in: 300, id_token: await new SignJWT(body).setProtectedHeader({ alg: 'RS256', kid }).sign(change?.badSignature ? other.privateKey : good.privateKey) };
  });
  a.get('/userinfo', async (r, rep) => { const sub = access.get((r.headers.authorization ?? '').replace(/^Bearer /i, '')); return sub ? claims(sub) : rep.code(401).send({ error: 'invalid_token' }); });
  // Test control
  a.post<{ Body: Twist }>('/_next', async (r) => { twist = r.body; return { ok: true }; });
}
