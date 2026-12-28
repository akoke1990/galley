import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { deviceSession } from '../src/device.js';
import { freePort } from '../../api/test/helpers.js';
import { call, stack, type Stack } from './setup.js';
let s: Stack; beforeAll(async () => { s = await stack(); }, 60_000); afterAll(() => s?.close());
const raw = (headers: Record<string, string> = {}) => fetch(s.mcp, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) });

it('no token: 401 that points to where to sign in', async () => {
  const r = await raw(), url = /resource_metadata="([^"]+)"/.exec(r.headers.get('www-authenticate') ?? '')![1]!;
  expect(r.status).toBe(401);
  expect(await (await fetch(url)).json()).toMatchObject({ resource: s.mcp, authorization_servers: [expect.stringContaining(s.api)] });
  expect((await (await fetch(`${s.api}/.well-known/oauth-authorization-server`)).json())).toMatchObject({ code_challenge_methods_supported: ['S256'] });
  expect((await fetch(s.mcp.replace('/mcp', '/health'))).status).toBe(200);
});
it('a token for the API, or a made-up one, is refused', async () => {
  const { access } = await s.signIn('marketer', undefined, s.api);
  for (const t of [access, 'gat_made_up']) expect((await raw({ authorization: `Bearer ${t}` })).status).toBe(401);
});
it('other websites cannot call the server from a browser', async () => { const { access } = await s.signIn('marketer'); expect((await raw({ authorization: `Bearer ${access}`, origin: 'https://evil.example' })).status).toBe(403); });
it('a missing scope is challenged with the scope it needs', async () => {
  const { access } = await s.signIn('marketer', 'libraries:read');
  const r = await fetch(s.mcp, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${access}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'galley_list_emails', arguments: {} } }) });
  expect(r.status).toBe(403); expect(r.headers.get('www-authenticate')).toMatch(/insufficient_scope.*emails:read|emails:read.*insufficient_scope/);
});
it('a revoked connection stops working at once, even while cached', async () => {
  const { access } = await s.signIn('marketer'), c = await s.connect(access);
  expect((await c.tool('galley_get_libraries')).error).toBe(false);
  await fetch(`${s.api}/oauth/revoke`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: access }) });
  expect((await c.tool('galley_get_libraries')).data.error.code).toBe('UNAUTHENTICATED');
  expect((await raw({ authorization: `Bearer ${access}` })).status).toBe(401);
});
it('a role change applies to a connection that is already open', async () => {
  const { eq } = await import('../../api/node_modules/drizzle-orm/index.js' as string), { t } = await import('../../api/src/db/index.js'), c = await s.connect((await s.signIn('lead')).access), make = () => c.tool('galley_create_email', { library_key: 'wealth_management', name: 'x' });
  expect((await make()).error).toBe(false);
  await s.w.d.db.update(t.users).set({ role: 'viewer' }).where(eq(t.users.id, s.w.seeded.actors.lead!.userId));
  expect((await make()).data.error.code).toBe('PERMISSION_DENIED');
});

const stdio = async (env: Record<string, string>) => {
  const dir = fileURLToPath(new URL('..', import.meta.url)), c = new Client({ name: 't', version: '1' }, { versionNegotiation: { mode: 'auto' } });
  await c.connect(new StdioClientTransport({ command: join(dir, '../../node_modules/.bin/tsx'), args: [join(dir, 'src/stdio.ts')], env: { PATH: process.env.PATH!, HOME: process.env.HOME!, API_URL: s.api, ...env }, stderr: 'ignore' }));
  return { c, tool: call(c) };
};
it('stdio: signs in with a code, keeps a private token file, and the API still enforces scopes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'galley-mcp-')), { c, tool } = await stdio({ GALLEY_CONFIG_DIR: dir });
  try {
    expect((await tool('galley_check_auth')).data).toMatchObject({ signed_in: false });
    expect((await tool('galley_get_libraries')).data.error.code).toBe('UNAUTHENTICATED');
    const a = (await tool('galley_get_auth_url')).data; expect(a.url).toContain(a.code);
    expect((await (await s.w.as('marketer'))('POST', `/oauth/device/${a.code}`, { approve: true })).status).toBe(200);
    for (let i = 0; i < 40 && !(await tool('galley_check_auth')).data.signed_in; i++) await new Promise((r) => setTimeout(r, 250));
    expect((await tool('galley_get_libraries')).data.total).toBe(2);
    const [f] = await readdir(dir); expect((await stat(join(dir, f!))).mode & 0o777).toBe(0o600);
    // Expire it. Two apps then need a new token at the same moment, and using a refresh token twice would end the sign-in.
    const path = join(dir, f!), read = async () => JSON.parse(await readFile(path, 'utf8')), before = await read(), two = await stdio({ GALLEY_CONFIG_DIR: dir });
    try {
      await writeFile(path, JSON.stringify({ ...before, expiresAt: 0 }));
      const both = await Promise.all([tool('galley_get_libraries'), two.tool('galley_get_libraries')]); expect(both.map((r) => r.error)).toEqual([false, false]);
      const after = await read(); expect(after.refresh).not.toBe(before.refresh); expect(await readdir(dir)).toEqual([f]); expect((await stat(path)).mode & 0o777).toBe(0o600);
      await fetch(`${s.api}/oauth/revoke`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: after.access }) });
      expect((await tool('galley_get_libraries')).data.error.code).toBe('UNAUTHENTICATED');
      expect((await tool('galley_check_auth')).data.signed_in).toBe(false); expect((await read()).refresh).toBeUndefined();
    } finally { await two.c.close(); }
  } finally { await c.close(); await rm(dir, { recursive: true, force: true }); }
  const { access } = await s.signIn('marketer', 'libraries:read', s.api), env = await stdio({ GALLEY_TOKEN: access });
  try { expect((await env.tool('galley_get_libraries')).error).toBe(false); expect((await env.tool('galley_list_emails')).data.error).toMatchObject({ code: 'INSUFFICIENT_SCOPE', status: 403 }); } finally { await env.c.close(); }
}, 30_000);
it('a busy server does not end a saved sign-in', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'galley-mcp-')), port = await freePort(), url = `http://127.0.0.1:${port}`; let code = 429, hits = 0;
  const fake = createServer(async (_q, r) => { hits++; await new Promise((ok) => setTimeout(ok, 150)); r.writeHead(code, { 'content-type': 'application/json' }).end(code === 200 ? JSON.stringify({ access_token: 'new', refresh_token: 'r2', expires_in: 900 }) : '{"error":"slow_down"}'); }); await new Promise<void>((ok) => fake.listen(port, '127.0.0.1', ok));
  try {
    const d = deviceSession(url, dir); expect(await d.token()).toBeNull(); expect(hits).toBe(0);
    await writeFile(join(dir, `mcp-${createHash('sha256').update(url).digest('hex').slice(0, 12)}.json`), JSON.stringify({ clientId: 'c', refresh: 'r1', expiresAt: 0 }));
    for (code of [429, 500]) await expect(d.token()).rejects.toMatchObject({ code: 'UNREACHABLE' });
    // Two apps share the file: only one may use the refresh token.
    code = 200; hits = 0; expect(await Promise.all([d.token(), deviceSession(url, dir).token()])).toEqual(['new', 'new']); expect(hits).toBe(1);
  } finally { fake.close(); await rm(dir, { recursive: true, force: true }); }
});
