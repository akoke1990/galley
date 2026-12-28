import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
// Stands in for a name that points inside the network, or that changes between two lookups.
const answers = vi.hoisted(() => ({ list: [] as { address: string; family: number }[] }));
vi.mock('node:dns', async (real) => ({ ...(await real<typeof import('node:dns')>()), lookup: (_h: string, _o: unknown, cb: (e: null, a: unknown) => void) => cb(null, answers.list) }));
const { Outbound, isPublicIp } = await import('../src/guard.js');
const { Client } = await import('../src/http.js');
const { mcp } = await import('../src/index.js');

let site: Server, base: string; const hits: { url: string; auth: string | undefined }[] = [];
beforeAll(async () => { site = createServer((q, r) => { hits.push({ url: q.url!, auth: q.headers.authorization }); if (q.url === '/hop') { r.writeHead(307, { location: '/landed' }); return r.end(); } if (q.url === '/slow') { r.writeHead(200); r.write('a'); return undefined; } if (q.url === '/big') { r.writeHead(200); return r.end(Buffer.alloc(5000)); } return r.end('ok'); }); await new Promise<void>((ok) => site.listen(0, '127.0.0.1', ok)); base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`; });
afterAll(() => { site.closeAllConnections(); site.close(); });
const get = (url: string, o: ConstructorParameters<typeof Outbound>[0] = {}) => { const out = new Outbound(o); return out.run(async () => (await out.fetch(url, { headers: { authorization: 'Bearer secret' } })).text()); };

it('knows which addresses are public', () => {
  expect(['8.8.8.8', '1.1.1.1', '2606:4700::1111', '::ffff:8.8.8.8'].filter((x) => !isPublicIp(x))).toEqual([]);
  expect(['0.0.0.0', '10.1.1.1', '127.0.0.1', '100.64.0.1', '169.254.169.254', '172.16.0.1', '192.168.1.1', '192.0.0.1', '198.18.0.1', '224.0.0.1', '255.255.255.255', '::', '::1', 'fd00:ec2::254', 'fe80::1', '64:ff9b::a00:1', '::ffff:10.0.0.1', '::ffff:7f00:1', '2002:a00:1::', '2001::1', '2001:0:4136:e378::1', '2001:db8::1'].filter(isPublicIp)).toEqual([]);
});
it('refuses anything but public https, including a public name with a private address', async () => {
  for (const u of ['http://example.com/', 'https://127.0.0.1/', 'https://localhost/', 'https://169.254.169.254/latest/meta-data', 'https://[::ffff:169.254.169.254]/', 'https://2130706433/', 'https://user:p@example.com/', 'ftp://example.com/', 'nonsense', `${base}/`]) await expect(get(u), u).rejects.toMatchObject({ code: 'BLOCKED' });
  for (const list of [[{ address: '10.0.0.7', family: 4 }], [{ address: '169.254.169.254', family: 4 }], [{ address: '8.8.8.8', family: 4 }, { address: '127.0.0.1', family: 4 }], [{ address: 'fd00::1', family: 6 }]]) { answers.list = list; await expect(get('https://tools.example.com/mcp')).rejects.toMatchObject({ code: 'BLOCKED' }); }
  expect(hits).toEqual([]);
});
it('applies the same check to the other connectors', async () => {
  answers.list = [{ address: '10.0.0.7', family: 4 }]; const c = new (Client as any)({ provider: 'workfront', baseUrl: 'https://work.example.com', credentials: {}, settings: {} });
  await expect(c.request('GET', '/x')).rejects.toThrow(); expect(hits).toEqual([]);
});
it('a sandbox connection reaches the sandbox and nothing else', async () => {
  expect(await get(`${base}/`, { local: base })).toBe('ok'); for (const u of ['http://127.0.0.1:1/', 'https://example.com/', base.replace('127.0.0.1', 'localhost')]) await expect(get(u, { local: base }), u).rejects.toMatchObject({ code: 'BLOCKED' });
});
it('never follows a redirect, and stops at the time and size limits', async () => {
  hits.length = 0; await expect(get(`${base}/hop`, { local: base })).rejects.toMatchObject({ code: 'REDIRECT' }); expect(hits.map((h) => h.url)).toEqual(['/hop']);
  await expect(get(`${base}/big`, { local: base, maxBytes: 4000 })).rejects.toMatchObject({ code: 'TOO_LARGE' }); await expect(get(`${base}/slow`, { local: base, timeoutMs: 200 })).rejects.toMatchObject({ code: 'TIMEOUT' });
});
it('counts size across a whole operation, and stopping early is safe', async () => {
  const two = new Outbound({ local: base, maxBytes: 8000 }); await expect(two.run(async () => { await (await two.fetch(`${base}/big`)).text(); await (await two.fetch(`${base}/big`)).text(); })).rejects.toMatchObject({ code: 'TOO_LARGE' });
  const one = new Outbound({ local: base }); await one.run(async () => { await (await one.fetch(`${base}/big`)).body!.cancel(); }); await new Promise((r) => setTimeout(r, 30));
});

const tool = (inputSchema: object, x = {}): any => ({ name: 'get', description: 'd', inputSchema, ...x }), m = (x: object): any => ({ id: 'id', fixed: {}, text: null, title: null, link: null, ...x });
it('a fingerprint covers name, title, description, schema and hints, but not key order', () => {
  const a = tool({ type: 'object', properties: { id: { type: 'string' } } }), f = mcp.fingerprint; expect(f(tool({ properties: { id: { type: 'string' } }, type: 'object' }))).toBe(f(a));
  for (const b of [{ ...a, description: 'e' }, { ...a, name: 'got' }, { ...a, title: 't' }, { ...a, annotations: { readOnlyHint: true } }, tool({ type: 'object', properties: { id: { type: 'number' } } })]) expect(f(b)).not.toBe(f(a));
});
it('reads only the place an admin pointed at, and cleans it', () => {
  const r = (x: object): any => ({ content: [{ type: 'text', text: JSON.stringify(x) }] }), data = { a: { t: 'Hi\u202e\u0000 there\r\nyou', n: 4, tags: ['x', 'y'] }, u: 'javascript:alert(1)' };
  expect(mcp.readBriefResult(r(data), m({ text: ['a', 't'], title: ['a', 'n'], link: ['u'] }))).toEqual({ title: '4', text: 'Hi there\nyou' }); expect(mcp.readBriefResult(r(data), m({ text: ['a', 'tags'] })).text).toBe('x\ny');
  expect(mcp.readBriefResult(r(data), m({ text: ['constructor', 'name'] })).text).toBe(''); expect(mcp.readBriefResult({ content: [{ type: 'text', text: 'plain' }, { type: 'image', data: '', mimeType: 'image/png' }] } as any, m({})).text).toBe('plain');
});
it('checks a setup against the tool’s own schema', () => {
  const d = tool({ type: 'object', properties: { id: { type: ['integer', 'null'] }, board: { type: 'string' }, deep: { type: 'object' } }, required: ['id', 'board'] });
  expect(mcp.mappingProblem(d, m({ fixed: { board: 'x' } }))).toBeNull(); expect(mcp.mappingProblem(d, m({}))).toMatch(/board/); expect(mcp.mappingProblem(d, m({ id: 'deep' }))).toMatch(/no text or number/); expect(mcp.mappingProblem(tool({ properties: { id: {}, deep: { type: 'object' } }, required: ['deep'] }), m({}))).toMatch(/deep/);
  expect(mcp.briefArguments(d, m({ fixed: { board: 'x' } }), '12')).toEqual({ id: 12, board: 'x' }); expect(mcp.briefArguments(d, m({}), '1.5')).toBeNull(); expect(mcp.briefArguments(d, m({}), 'abc')).toBeNull();
});
