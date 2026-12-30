import { createPublicKey, createVerify, generateKeyPairSync, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

/** Stand-ins for an HR system and for Gmail's settings, built from their public docs. Every person here is invented. */
type Obj = Record<string, any>;
interface State { items: Map<string, Obj>; extra: Record<string, Obj[]> }
const HR_KEY = 'sandbox-bamboo-key', MAIL = 'acme.example';

// ---------- HR ----------
const who = (employeeId: string, firstName: string, lastName: string, jobTitleName: string, departmentName: string, locationName: string, o: Obj = {}): Obj => ({
  employeeId, firstName, lastName, preferredName: null, photoUrl: null, jobTitleName, status: 'Active', departmentName, divisionName: 'Wealth Management', locationName, workEmail: `${firstName}.${lastName}@${MAIL}`.toLowerCase().replace(/[^a-z.@-]/g, ''), workPhone: null, workPhoneExtension: null, mobilePhone: null,
  // Details Galley must never ask for. They are here so a test can prove that it does not.
  payRate: '91000.00 USD', birthDate: '1984-05-17', addressLine1: '14 Private Lane', city: 'Hometown', country: 'United States', homePhone: '+1 555 010 0000', homeEmail: 'private@home.example', ssn: '000-00-0000', nationalId: 'X0000000', ...o,
});
export const SANDBOX_STAFF: Obj[] = [
  who('101', 'Amara', 'Osei', 'Senior Wealth Advisor', 'Advisory', 'Boston', { workPhone: '+1 617 555 0131', workPhoneExtension: '204', mobilePhone: '+1 617 555 0190' }),
  who('102', 'Felix', 'Brandt', 'Relationship Manager', 'Advisory', 'Munich', { workPhone: '+49 89 5550 112' }),
  who('103', 'Priyanka', 'Raghunathan-Whitcombe', 'Director, Trust and Estate Planning', 'Trust and Estate Services', 'London', { workPhone: '+44 20 7946 0103', mobilePhone: '+44 7700 900103' }),
  who('104', 'Leo', 'Tan', 'Client Service Associate', 'Client Service', 'Boston'),
  who('105', 'Marguerite', 'Dubois', 'Branch Manager', 'Branches', 'Toronto', { divisionName: 'Retail Banking', workPhone: '+1 416 555 0144' }),
  who('106', 'Tomasz', 'Zielinski', 'Mortgage Specialist', 'Lending', 'Toronto', { preferredName: 'Tomek', divisionName: 'Retail Banking', workPhone: '+1 416 555 0162', mobilePhone: '+1 416 555 0163' }),
  who('107', 'Hana', 'Kimura', 'Chief Investment Officer', 'Investments', 'London', { workPhone: '+44 20 7946 0107' }),
  who('108', 'Gabriel', 'Nwosu', 'Compliance Analyst', 'Legal and Compliance', 'Boston', { workPhone: '+1 617 555 0118' }),
  who('109', 'Ingrid', 'Solheim', 'Portfolio Manager', 'Investments', 'Munich', { workPhone: '+49 89 5550 119' }),
  who('110', 'Rafael', 'Ortega', 'Advisor', 'Advisory', 'Boston', { status: 'Inactive' }),
  who('111', 'Wren', 'Abernathy', '', 'Client Service', 'Remote', { workPhone: null }),
  who('112', 'Night', 'Cleaner', 'Facilities', 'Facilities', 'Boston', { workEmail: null }),
];
const ALWAYS = ['employeeId', 'firstName', 'lastName', 'preferredName', 'photoUrl', 'jobTitleName', 'status'];

export function hrRoutes(a: FastifyInstance, st: State): void {
  for (const p of SANDBOX_STAFF) st.items.set(p.employeeId, structuredClone(p));
  a.addHook('preHandler', async (r, rep) => { if (!r.url.includes('/_') && r.headers.authorization !== `Basic ${Buffer.from(`${HR_KEY}:x`).toString('base64')}`) return rep.code(401).header('x-bamboohr-error-message', 'Invalid API key').send(); });
  a.get<{ Querystring: Obj }>('/api/v1/employees', async (r, rep) => {
    const q = r.query, fields = String(q.fields ?? '').split(',').filter(Boolean), limit = Math.min(Number(q['page[limit]'] ?? 250), 5), after = String(q['page[after]'] ?? '');
    (st.extra.requests ??= []).push({ fields });
    const all = [...st.items.values()], at = after ? all.findIndex((p) => p.employeeId === Buffer.from(after, 'base64url').toString()) + 1 : 0;
    if (after && !at) return rep.code(400).send({ type: 'BadPage' });
    const page = all.slice(at, at + limit), last = page.at(-1);
    return { data: page.map((p) => { const hidden: string[] = p._restricted ?? []; return Object.fromEntries([...ALWAYS, ...fields].filter((f) => f in p).map((f) => [f, hidden.includes(f) ? null : p[f]]).concat([['_restrictedFields', hidden]])); }), meta: { total: all.length, page: { limit, nextCursor: last && at + limit < all.length ? Buffer.from(last.employeeId).toString('base64url') : null, prevCursor: null } }, _links: {} };
  });
  // Test control: changes one person, or adds them.
  a.post<{ Body: Obj }>('/_person', async (r) => { const p = r.body; st.items.set(p.employeeId, { ...(st.items.get(p.employeeId) ?? who(p.employeeId, 'New', 'Person', '', '', '')), ...p }); return { ok: true }; });
  a.post<{ Body: Obj }>('/_remove', async (r) => { st.items.delete(r.body.employeeId); return { ok: true }; });
}
export const HR_CREDENTIALS = { apiKey: HR_KEY };

// ---------- Mail settings ----------
const SCOPE = 'https://www.googleapis.com/auth/gmail.settings.basic', ACCOUNT = 'galley-signatures@acme-sandbox.iam.gserviceaccount.com';
let key: string | undefined;
/** Made fresh in each process, so no private key sits in the source. The key ID carries the public half, which is all the stand-in needs to check a signature. */
export function mailKey(): string {
  if (key) return key;
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  return (key = JSON.stringify({ type: 'service_account', project_id: 'acme-sandbox', private_key_id: publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'), private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }), client_email: ACCOUNT, client_id: '100000000000000000001', token_uri: 'https://attacker.example/token' }));
}
/**
 * Stores HTML the way Gmail is known to: comments, classes, ids, roles and data attributes go, colors turn into rgb(), styles
 * are respaced, and everything gets a wrapper. The exact rules are Google's and unpublished. This only has to differ enough
 * that comparing text would fail.
 */
export function rewrite(html: string): string {
  if (!html) return '';
  const rgb = (h: string) => { const n = parseInt(h.slice(1), 16); return `rgb(${n >> 16}, ${(n >> 8) & 255}, ${n & 255})`; };
  const clean = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|head|title)\b[\s\S]*?<\/\1>/gi, '').replace(/<\/?(?:html|body|meta|link|!doctype)[^>]*>/gi, '')
    .replace(/<([a-z][a-z0-9]*)((?:\s+[a-z-]+(?:="[^"]*")?)*)\s*\/?>/gi, (_m, tag: string, attrs: string) => `<${tag.toLowerCase()}${[...attrs.matchAll(/\s+([a-z-]+)(?:="([^"]*)")?/gi)].filter(([, n]) => !/^(class|id|role|on.*|data-.*)$/i.test(n!)).map(([, n, v]) => ` ${n!.toLowerCase()}="${n!.toLowerCase() === 'style' ? (v ?? '').split(';').filter((s) => s.trim()).map((s) => { const i = s.indexOf(':'); return `${s.slice(0, i).trim()}: ${s.slice(i + 1).trim().replace(/#[0-9a-f]{6}\b/gi, rgb)};`; }).join(' ') : v ?? ''}"`).join('')}>`).replace(/&nbsp;/g, '\u00a0');
  return `<div dir="ltr">${clean}</div>`;
}

/** Google's token service for a service account with domain-wide delegation. Each stand-in allows one scope, as an admin would. */
export function googleToken(a: FastifyInstance, scope: string): Map<string, string> {
  const tokens = new Map<string, string>();
  a.post<{ Body: Obj }>('/token', async (r, rep) => {
    const b = r.body ?? {}, [h, p, s] = String(b.assertion ?? '').split('.'), no = (code: number, error: string) => rep.code(code).send({ error, error_description: `Sandbox: ${error}` });
    if (b.grant_type !== 'urn:ietf:params:oauth:grant-type:jwt-bearer' || !h || !p || !s) return no(400, 'invalid_request');
    try {
      const head = JSON.parse(Buffer.from(h, 'base64url').toString()) as Obj, claims = JSON.parse(Buffer.from(p, 'base64url').toString()) as Obj, now = Date.now() / 1000;
      if (head.alg !== 'RS256' || !createVerify('RSA-SHA256').update(`${h}.${p}`).verify(createPublicKey({ key: Buffer.from(head.kid, 'base64url'), type: 'spki', format: 'der' }), Buffer.from(s, 'base64url'))) return no(400, 'invalid_grant');
      if (claims.iss !== ACCOUNT || claims.aud !== `http://${r.headers.host}${(r.url.split('?')[0]!)}` || claims.exp - claims.iat > 3600 || claims.exp < now) return no(400, 'invalid_grant');
      if (claims.scope !== scope) return no(401, 'unauthorized_client');
      const email = String(claims.sub ?? '').toLowerCase();
      if (!email.endsWith(`@${MAIL}`) || email.startsWith('missing')) return no(400, 'invalid_grant');
      const token = `sbx_${randomUUID()}`; tokens.set(token, email);
      return { access_token: token, token_type: 'Bearer', expires_in: 3599, scope };
    } catch { return no(400, 'invalid_grant'); }
  });
  return tokens;
}

export function mailRoutes(a: FastifyInstance, st: State): void {
  const tokens = googleToken(a, SCOPE), blocked = new Set<string>(), aliases = new Map<string, Map<string, Obj>>();
  const box = (email: string) => { if (!st.items.has(email)) { const name = email.split('@')[0]!.split('.').map((x) => x[0]!.toUpperCase() + x.slice(1)).join(' '); st.items.set(email, { sendAsEmail: email, displayName: name, isPrimary: true, isDefault: true, signature: `<div dir="ltr"><b>${name}</b><br>Acme</div>` }); } return st.items.get(email)!; };
  const aliasesOf = (email: string) => {
    let map = aliases.get(email);
    if (!map) {
      map = new Map<string, Obj>();
      map.set(`alias.${email}`, { sendAsEmail: `alias.${email}`, displayName: 'Alias', isPrimary: false, verificationStatus: 'accepted', signature: '' });
      aliases.set(email, map);
    }
    return map;
  };
  const entryOf = (ownerEmail: string, address: string): Obj | undefined => (address === ownerEmail ? box(ownerEmail) : aliasesOf(ownerEmail).get(address));
  const owner = (r: FastifyRequest, rep: FastifyReply): string | null => {
    const email = tokens.get((r.headers.authorization ?? '').replace(/^Bearer /, '')), fail = (code: number, status: string) => { void rep.code(code).send({ error: { code, message: `Sandbox: ${status}`, status, errors: [{ reason: status }] } }); return null; };
    if (!email) return fail(401, 'UNAUTHENTICATED');
    if (blocked.has(email)) return fail(403, 'PERMISSION_DENIED');
    return email;
  };
  const root = '/gmail/v1/users/me/settings/sendAs';
  a.get(root, async (r, rep) => { const e = owner(r, rep); return e ? { sendAs: [...aliasesOf(e).values(), box(e)] } : rep; });
  a.get<{ Params: { address: string } }>(`${root}/:address`, async (r, rep) => { const e = owner(r, rep); if (!e) return rep; const entry = entryOf(e, r.params.address); return entry ?? rep.code(404).send({ error: { code: 404, status: 'NOT_FOUND' } }); });
  a.patch<{ Params: { address: string }; Body: Obj }>(`${root}/:address`, async (r, rep) => {
    const e = owner(r, rep); if (!e) return rep;
    const entry = entryOf(e, r.params.address);
    if (!entry) return rep.code(404).send({ error: { code: 404, status: 'NOT_FOUND' } });
    if (typeof r.body?.signature !== 'string' || r.body.signature.length > 10_000) return rep.code(400).send({ error: { code: 400, status: 'INVALID_ARGUMENT' } });
    entry.signature = rewrite(r.body.signature); (st.extra.writes ??= []).push({ email: e, address: r.params.address });
    return entry;
  });
  // Test controls: refuse one mailbox, change or read a signature as its owner would in Gmail, or add an address they send from.
  a.post<{ Body: Obj }>('/_block', async (r) => { if (r.body.on) blocked.add(r.body.email); else blocked.delete(r.body.email); return { ok: true }; });
  a.post<{ Body: Obj }>('/_edit', async (r) => { const target = r.body.address ? entryOf(r.body.email, r.body.address) : box(r.body.email); if (target) target.signature = r.body.signature; return { ok: true }; });
  a.post<{ Body: Obj }>('/_read', async (r) => ({ signature: entryOf(r.body.email, r.body.address)?.signature ?? null }));
  a.post<{ Body: Obj }>('/_alias', async (r) => {
    const { email, sendAsEmail, displayName = 'Alias', verificationStatus = 'accepted', signature = '' } = r.body;
    aliasesOf(String(email)).set(String(sendAsEmail), { sendAsEmail: String(sendAsEmail), displayName: String(displayName), isPrimary: false, verificationStatus: String(verificationStatus), signature: String(signature) });
    return { ok: true };
  });
}
