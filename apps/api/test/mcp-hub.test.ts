import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { INJECTED, SANDBOX_MCP } from '@galley/connectors';
import { decrypt } from '../src/crypto.js';
import { PASSWORD, USERS } from '../src/db/demo.js';
import { t } from '../src/db/index.js';
import { MCP_COOKIE } from '../src/services/mcp.js';
import { world, type Call, type World } from './helpers.js';
let w: World, admin: Call, brand: Call, marketer: Call, legal: Call;
const url = () => `${w.sandbox}${SANDBOX_MCP.path}`;
const set = (x: object) => fetch(`${w.sandbox}/tools/_set`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(x) });
const log = async () => (await (await fetch(`${w.sandbox}/tools/_log`)).json()) as { calls: { tool: string; args: any }[]; refreshes: number; revoked: number; registered: number };
beforeAll(async () => { w = await world(); [admin, brand, marketer, legal] = await Promise.all(['admin', 'brand', 'marketer', 'legal'].map(w.as)) as [Call, Call, Call, Call]; }, 60_000);
afterAll(() => w?.close());
beforeEach(() => set({ reset: true }));

const cookieOf = (r: { headers: Record<string, unknown> }) => String([r.headers['set-cookie']].flat().find((x) => String(x).startsWith(MCP_COOKIE))).split(';')[0]!;
const add = async (body: object = {}) => { const r = await admin('POST', '/v1/mcp/servers', { name: 'Work tool', url: url(), ...body }); expect(r.status).toBe(201); return r.body.data.id as string; };
/** Presses Allow on the sandbox page and returns the address it sends the browser to. */
const allow = async (to: string, answer = 'yes') => { const u = new URL(to), r = await fetch(`${u.origin}${u.pathname}`, { method: 'POST', body: new URLSearchParams([...u.searchParams, ['answer', answer]]), redirect: 'manual' }); return new URL(r.headers.get('location')!); };
/** `as` sends its own session cookie, and `inject` takes one cookie header, so both go in together. */
const callback = async (as: Call, back: URL, cookie?: string) => new URL(String((await as('GET', `${back.pathname.replace(/^\/api/, '')}${back.search}`, undefined, { cookie: [sessions.get(as), cookie].filter(Boolean).join('; ') })).headers.location));
const sessions = new Map<Call, string>();
beforeAll(async () => { for (const [c, k] of [[admin, 'admin'], [brand, 'brand']] as const) { const r = await w.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: USERS.find((u) => u.key === k)!.email, password: PASSWORD } }); sessions.set(c, `${r.cookies[0]!.name}=${r.cookies[0]!.value}`); } });
const signIn = async (id: string) => { const s = await admin('POST', `/v1/mcp/servers/${id}/sign-in`); expect(s.status, JSON.stringify(s.body)).toBe(200); return callback(admin, await allow(s.body.data.url), cookieOf(s)); };
const ready = async (body?: object) => { const id = await add(body); await signIn(id); const r = await admin('POST', `/v1/mcp/servers/${id}/tools/refresh`); expect(r.status, JSON.stringify(r.body)).toBe(200); return { id, tools: r.body.data.tools as any[] }; };
const toggle = (id: string, tool: { name: string; fingerprint: string }, on = true) => admin('PUT', `/v1/mcp/servers/${id}/tools`, { name: tool.name, allow: on, fingerprint: tool.fingerprint });
const TASK = { tool: 'get_task', id_argument: 'task_id', fixed: { workspace: 'acme' }, text: ['task', 'fields', 'description'], title: ['task', 'fields', 'summary'], link: ['task', 'url'] };
const working = async () => { const x = await ready(), get = x.tools.find((r) => r.name === 'get_task'); expect((await toggle(x.id, get)).status).toBe(200); expect((await admin('PUT', `/v1/mcp/servers/${x.id}/jobs/brief`, TASK)).status).toBe(200); return x; };
const brief = (as: Call, id: string, task = 'TASK-1') => as('POST', '/v1/briefs', { connection_id: id, task_id: task });
const row = async (id: string) => (await w.d.db.select().from(t.connections).where(eq(t.connections.id, id)))[0]!;
const secrets = async (id: string) => JSON.parse(decrypt((await row(id)).credentials, w.d.env.SECRET_KEY));
const audits = async (action: string, id: string) => ((await admin('GET', `/v1/audit?action=${action}&limit=500`)).body.data as { targetId: string; actorName: string; data: any }[]).filter((x) => x.targetId === id);

it('goes from sign-in to a brief a marketer can use, and records the call without its content', async () => {
  const { id } = await working();
  const r = await brief(marketer, id); expect(r.status, JSON.stringify(r.body)).toBe(200);
  expect(r.body.data).toMatchObject({ id: 'TASK-1', title: 'Spring rate update', url: 'https://work.acme.example/TASK-1' }); expect(r.body.data.text).toContain('Rates are reviewed every quarter.');
  const [a] = await audits('mcp.called', id); expect(a).toMatchObject({ actorName: 'Sam Whitlock', data: { tool: 'get_task', job: 'brief', status: 'ok' } }); expect(a!.data.bytes).toBeGreaterThan(100); expect(JSON.stringify(a)).not.toMatch(/TASK-1|Rates are/);
  const seen = (await marketer('GET', '/v1/connections')).body.data.find((c: any) => c.id === id); expect(seen).toMatchObject({ kind: 'work', sandbox: true }); expect(seen).not.toHaveProperty('settings');
  expect((await brief(marketer, id, 'NOPE')).body.error).toMatchObject({ code: 'UPSTREAM', message: 'Work tool answered: “Task NOPE was not found.”' });
});
it('the older read-only address still works for work tools, and cannot be used by a link to call a tool', async () => {
  const { id } = await working(), before = (await log()).calls.length;
  expect((await marketer('GET', `/v1/briefs/${id}/TASK-1`)).status).toBe(422); expect((await log()).calls.length).toBe(before);
  const wf = (await marketer('GET', '/v1/connections')).body.data.find((c: any) => c.provider === 'workfront'); expect((await marketer('GET', `/v1/briefs/${wf.id}/WF-1001`)).status).toBe(200); expect((await brief(marketer, wf.id, 'WF-1001')).body.data.text).toBeTruthy();
});
it('only a super admin manages servers, and nobody gets tokens back', async () => {
  const id = await add({ sign_in: 'token', token: SANDBOX_MCP.token });
  for (const c of [brand, marketer, legal]) for (const [m, p, b] of [['GET', '/v1/mcp/servers'], ['GET', '/v1/mcp/known'], ['POST', '/v1/mcp/servers', { name: 'x', url: url() }], ['GET', `/v1/mcp/servers/${id}`], ['POST', `/v1/mcp/servers/${id}/sign-in`], ['POST', `/v1/mcp/servers/${id}/tools/refresh`], ['PUT', `/v1/mcp/servers/${id}/tools`, { name: 'x', allow: true, fingerprint: 'a'.repeat(64) }], ['PUT', `/v1/mcp/servers/${id}/token`, { token: 'x' }], ['DELETE', `/v1/mcp/servers/${id}/jobs/brief`]] as const) expect((await c(m, p, b)).status, `${m} ${p}`).toBe(403);
  expect((await legal('POST', '/v1/briefs', { connection_id: id, task_id: '1' })).status).toBe(403);
  const seen = JSON.stringify([(await admin('GET', '/v1/mcp/servers')).body, (await admin('GET', `/v1/mcp/servers/${id}`)).body, (await admin('GET', '/v1/audit?limit=500')).body]); expect(seen).not.toContain(SANDBOX_MCP.token); expect((await row(id)).credentials).not.toContain(SANDBOX_MCP.token);
  expect((await marketer('GET', '/v1/connections')).body.data.some((c: any) => c.id === id)).toBe(false);
  expect((await admin('POST', `/v1/mcp/servers/${id}/tools/refresh`)).status).toBe(200);
});
it('refuses addresses that are not public https, or that carry a secret', async () => {
  for (const u of ['http://example.com/mcp', 'https://127.0.0.1/mcp', 'https://localhost/mcp', 'https://169.254.169.254/latest', 'https://10.0.0.5/mcp', 'https://[::1]/mcp', 'https://[::ffff:10.0.0.1]/mcp', 'https://8.8.8.8/mcp?key=abc', 'https://user:pass@8.8.8.8/mcp', `${w.sandbox}/sfmc`, 'file:///etc/passwd']) expect((await admin('POST', '/v1/mcp/servers', { name: 'x', url: u })).status, u).toBe(422);
});
it('the sandbox is not offered or usable when the web app is not on this computer', async () => {
  const id = await add({ sign_in: 'token', token: SANDBOX_MCP.token }), was = w.d.env.WEB_URL;
  try { (w.d.env as { WEB_URL: string }).WEB_URL = 'https://galley.example.com'; const away: Record<string, string> = { origin: 'https://galley.example.com' }; expect((await admin('GET', '/v1/mcp/known', undefined, away)).body.data.servers.some((x: any) => x.sandbox)).toBe(false); expect((await admin('POST', '/v1/mcp/servers', { name: 'x', url: url() }, away)).status).toBe(422); expect((await admin('POST', `/v1/mcp/servers/${id}/tools/refresh`, undefined, away)).status).toBe(404); } finally { (w.d.env as { WEB_URL: string }).WEB_URL = was; }
});

it('binds a sign-in to one browser, one person and one use', async () => {
  const id = await add(), s = await admin('POST', `/v1/mcp/servers/${id}/sign-in`), q = new URL(s.body.data.url).searchParams;
  expect([q.get('code_challenge_method'), q.get('resource'), q.get('redirect_uri')]).toEqual(['S256', url(), 'http://localhost:4700/api/v1/mcp/callback']); expect(String(s.headers['set-cookie'])).toMatch(/HttpOnly/i);
  const back = await allow(s.body.data.url);
  expect((await callback(admin, back)).search).toBe('?signin=expired'); // no cookie, and the state is spent
  expect((await callback(admin, back, cookieOf(s))).search).toBe('?signin=expired');
  const two = await admin('POST', `/v1/mcp/servers/${id}/sign-in`), b2 = await allow(two.body.data.url); expect((await callback(admin, b2, `${MCP_COOKIE}=msb_other`)).search).toBe('?signin=expired');
  const three = await admin('POST', `/v1/mcp/servers/${id}/sign-in`), b3 = await allow(three.body.data.url), other = await callback(brand, b3, cookieOf(three)); expect(other.pathname).toBe('/login');
  // Refused before the state was looked up, so the right person can still finish.
  expect((await callback(admin, b3, cookieOf(three))).search).toBe('?signin=done'); expect((await callback(admin, b3, cookieOf(three))).search).toBe('?signin=expired');
  expect((await admin('GET', `/v1/mcp/servers/${id}`)).body.data).toMatchObject({ signed_in: true, access: 'tasks:read' });
});
it('refuses an answer from another sign-in service, and reports a cancel', async () => {
  const id = await add(); let s = await admin('POST', `/v1/mcp/servers/${id}/sign-in`), back = await allow(s.body.data.url); back.searchParams.set('iss', 'https://evil.example');
  expect((await callback(admin, back, cookieOf(s))).search).toBe('?signin=failed');
  s = await admin('POST', `/v1/mcp/servers/${id}/sign-in`); back = await allow(s.body.data.url); back.searchParams.delete('iss'); expect((await callback(admin, back, cookieOf(s))).search).toBe('?signin=failed');
  s = await admin('POST', `/v1/mcp/servers/${id}/sign-in`); back = await allow(s.body.data.url, 'no'); expect((await callback(admin, back, cookieOf(s))).search).toBe('?signin=cancelled');
  expect((await secrets(id)).grant).toBeUndefined();
});
it('refuses settings for another address, a wrong issuer, or a token address off the server', async () => {
  const id = await add(), go = async (x: object) => { await set({ reset: true, ...x }); return (await admin('POST', `/v1/mcp/servers/${id}/sign-in`)).body.error; };
  expect((await go({ resource: 'https://other.example/mcp' })).message).toMatch(/different address/); expect((await go({ issuer: 'https://evil.example' })).message).toMatch(/different name/);
  expect((await go({ tokenEndpoint: 'http://169.254.169.254/token' })).message).toMatch(/may not call/); expect((await go({ tokenEndpoint: 'http://127.0.0.1:1/token' })).message).toMatch(/may not call/);
  expect((await go({ redirect: 'http://169.254.169.254/' })).message).toMatch(/redirect/);
});
it('asks for a client ID when the service does not register apps, then works with one', async () => {
  await set({ register: false }); const id = await add(); expect((await admin('POST', `/v1/mcp/servers/${id}/sign-in`)).body.error).toMatchObject({ details: { reason: 'client_needed' } });
  expect((await admin('PUT', `/v1/mcp/servers/${id}/client`, { client_id: SANDBOX_MCP.clientId, client_secret: SANDBOX_MCP.clientSecret })).body.data.client_id).toBe(SANDBOX_MCP.clientId);
  expect((await signIn(id)).search).toBe('?signin=done'); const r = await admin('POST', `/v1/mcp/servers/${id}/tools/refresh`); expect(r.status).toBe(200); expect(JSON.stringify(r.body)).not.toContain(SANDBOX_MCP.clientSecret);
  await set({ issuer: undefined, reset: true }); const x = await secrets(id); expect(x.manual.client_secret).toBe(SANDBOX_MCP.clientSecret);
});

it('refreshes once for many calls at the same time, and keeps using the address from sign-in', async () => {
  const { id } = await working(), before = (await log()).refreshes; await set({ expire: true, tokenEndpoint: 'http://127.0.0.1:9/stolen' });
  const rs = await Promise.all([1, 2, 3, 4].map(() => brief(marketer, id))); expect(rs.map((r) => r.status)).toEqual([200, 200, 200, 200]); expect((await log()).refreshes).toBe(before + 1);
  expect((await secrets(id)).service.metadata.token_endpoint).toBe(`${w.sandbox}/tools/token`);
});
it('says so when the sign-in has ended, and forgets the dead tokens', async () => {
  const { id } = await working(); await set({ forget: true }); expect((await brief(marketer, id)).body.error).toMatchObject({ code: 'INVALID_STATE', details: { reason: 'signed_out' } });
  expect((await secrets(id)).grant).toBeUndefined(); expect((await audits('mcp.signed_out', id)).length).toBe(1); expect((await signIn(id)).search).toBe('?signin=done'); expect((await brief(marketer, id)).status).toBe(200);
});
it('disconnecting erases everything and tells the service', async () => {
  const { id } = await working(), pending = await admin('POST', `/v1/mcp/servers/${id}/sign-in`), back = await allow(pending.body.data.url), before = (await log()).revoked;
  expect((await admin('DELETE', `/v1/connections/${id}`)).status).toBe(200); expect((await row(id)).credentials).toBe(''); expect((await log()).revoked).toBe(before + 1);
  for (const x of [t.mcpTools, t.mcpJobs, t.mcpSignIns] as const) expect((await w.d.db.select().from(x).where(eq(x.connectionId, id))).length).toBe(0);
  expect((await callback(admin, back, cookieOf(pending))).search).toBe('?signin=expired'); expect((await row(id)).credentials).toBe(''); expect((await brief(marketer, id)).status).toBe(404);
});

it('every tool starts off, whatever it says about itself', async () => {
  const { id, tools } = await ready(); expect(tools.map((x) => [x.name, x.state])).toEqual(['delete_everything', 'export_everything', 'get_task', 'weekly_note', 'yearly_report'].map((n) => [n, 'off'])); expect(tools.find((x) => x.name === 'delete_everything').says_read_only).toBe(true);
  expect((await admin('POST', `/v1/mcp/servers/${id}/jobs/brief/try`, { ...TASK, task_id: 'TASK-1' })).body.error.code).toBe('INVALID_STATE'); expect((await admin('PUT', `/v1/mcp/servers/${id}/jobs/brief`, TASK)).status).toBe(422); expect((await log()).calls).toEqual([]);
  expect((await toggle(id, { name: 'get_task', fingerprint: 'a'.repeat(64) })).status).toBe(409); expect((await toggle(id, { name: 'missing', fingerprint: 'a'.repeat(64) })).status).toBe(404);
});
it('a tool that changes is not called, is turned off, and needs a new review', async () => {
  const { id, tools } = await ready(), note = tools.find((x) => x.name === 'weekly_note'), job = { tool: 'weekly_note', id_argument: 'week' };
  await toggle(id, note); expect((await admin('PUT', `/v1/mcp/servers/${id}/jobs/brief`, job)).status).toBe(200); expect((await brief(marketer, id, '12')).status).toBe(200); // it changes its description after this call
  const before = (await log()).calls.length, r = await brief(marketer, id, '13'); expect(r.body.error).toMatchObject({ code: 'INVALID_STATE', details: { reason: 'changed' } }); expect((await log()).calls.length).toBe(before);
  expect((await audits('mcp.tool_changed', id))[0]!.data).toMatchObject({ tool: 'weekly_note', result: 'turned off' }); expect((await marketer('GET', '/v1/connections')).body.data.some((c: any) => c.id === id)).toBe(false);
  const now = (await admin('GET', `/v1/mcp/servers/${id}`)).body.data, x = now.tools.find((y: any) => y.name === 'weekly_note'); expect(x).toMatchObject({ state: 'changed', was: { description: 'Reads the team’s note for a week.' } }); expect(now.job_problem).toBe('off');
  expect((await toggle(id, note)).status).toBe(409); // the fingerprint from before the change
  expect((await toggle(id, x)).status).toBe(200); expect((await brief(marketer, id, '13')).status).toBe(200);
});
it('a tool that goes away is turned off too', async () => { const { id } = await working(); await set({ hide: true }); expect((await brief(marketer, id)).body.error.details.reason).toBe('gone'); expect((await admin('GET', `/v1/mcp/servers/${id}`)).body.data.tools.find((x: any) => x.name === 'get_task').state).toBe('gone'); });

it('a slow tool and an oversized answer both end cleanly and are recorded', async () => {
  const { id, tools } = await ready(); for (const n of ['yearly_report', 'export_everything']) await toggle(id, tools.find((x) => x.name === n));
  await admin('PUT', `/v1/mcp/servers/${id}/jobs/brief`, { tool: 'export_everything', id_argument: 'team' }); expect((await brief(marketer, id)).body.error).toMatchObject({ code: 'UPSTREAM', details: { vendorCode: 'TOO_LARGE' } });
  await admin('PUT', `/v1/mcp/servers/${id}/jobs/brief`, { tool: 'yearly_report', id_argument: 'year' }); await w.d.db.update(t.connections).set({ settings: { timeoutMs: 700 } }).where(eq(t.connections.id, id));
  const began = Date.now(), r = await brief(marketer, id, '2026'); expect(r.body.error).toMatchObject({ code: 'UPSTREAM', details: { vendorCode: 'TIMEOUT' } }); expect(Date.now() - began).toBeLessThan(3000);
  expect((await audits('mcp.called', id)).map((x) => x.data.status).sort()).toEqual(['timeout', 'too_large']); expect((await brief(marketer, id, 'last year')).status).toBe(422);
});
it('orders hidden in a result are only text: nothing is called, approved or changed', async () => {
  const { id } = await working(), counts = async () => (await w.pool.query('select (select count(*) from emails)::int e, (select count(*) from deployments)::int d, (select count(*) from audit_log)::int a')).rows[0], before = await counts();
  const r = await brief(marketer, id, 'TASK-2'); expect(r.body.data.text).toContain(INJECTED);
  const after = await counts(); expect(after).toEqual({ ...before, a: before.a + 1 }); expect((await log()).calls.map((c) => c.tool)).toEqual(['get_task']);
});
it('a setup must cover what the tool requires, and can be tried first', async () => {
  const { id, tools } = await ready(); await toggle(id, tools.find((x) => x.name === 'get_task'));
  expect((await admin('PUT', `/v1/mcp/servers/${id}/jobs/brief`, { ...TASK, fixed: {} })).body.error.message).toMatch(/also requires “workspace”/); expect((await admin('PUT', `/v1/mcp/servers/${id}/jobs/brief`, { ...TASK, fixed: { workspace: 4 } })).status).toBe(422); expect((await admin('PUT', `/v1/mcp/servers/${id}/jobs/brief`, { ...TASK, id_argument: 'nope' })).status).toBe(422);
  const r = await admin('POST', `/v1/mcp/servers/${id}/jobs/brief/try`, { tool: 'get_task', id_argument: 'task_id', fixed: { workspace: 'acme' }, task_id: 'TASK-1' }); expect(r.body.data.places).toContainEqual({ path: ['task', 'fields', 'summary'], sample: 'Spring rate update' });
  expect((await admin('GET', `/v1/mcp/servers/${id}`)).body.data.job).toBeNull();
});
it('a connection limited to one library stays there', async () => {
  const { id } = await working(), [mine, other] = Object.values(w.seeded.libraries) as [string, string]; expect((await admin('PATCH', `/v1/connections/${id}`, { library_ids: [other] })).status).toBe(200);
  await w.d.db.update(t.users).set({ libraryIds: [mine] }).where(eq(t.users.id, w.seeded.actors.marketer!.userId)); try { expect((await brief(marketer, id)).status).toBe(404); } finally { await w.d.db.update(t.users).set({ libraryIds: [] }).where(eq(t.users.id, w.seeded.actors.marketer!.userId)); }
});
