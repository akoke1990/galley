import { createHmac } from 'node:crypto';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Duplex, PassThrough } from 'node:stream';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { Api } from '../src/client.js';
import { buildHttpApp, resolveAllowedHosts } from '../src/server.js';
import { buildServer } from '../src/tools.js';
import { call, type Tool } from './setup.js';

const API_URL = 'https://api.galley.example';

const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

describe('v3 MCP tools & read/draft-only security boundary', () => {
  interface Recorded { method: string; path: string; query: Record<string, string>; body: any; auth: string | null }
  let recorded: Recorded[] = [];
  let responder: (req: Recorded) => { status?: number; body?: any; raw?: Buffer; contentType?: string };
  let client: Client;
  let tool: Tool;

  beforeAll(async () => {
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
      const rawBody = typeof init?.body === 'string' ? init.body : undefined;
      const headers = new Headers(init?.headers);
      const rec: Recorded = {
        method: init?.method ?? 'GET',
        path: u.pathname,
        query: Object.fromEntries(u.searchParams.entries()),
        body: rawBody ? JSON.parse(rawBody) : undefined,
        auth: headers.get('authorization'),
      };
      recorded.push(rec);
      const out = responder(rec);
      if (out.raw) {
        return new Response(new Uint8Array(out.raw), {
          status: out.status ?? 200,
          headers: { 'content-type': out.contentType ?? 'application/octet-stream' },
        });
      }
      return new Response(JSON.stringify(out.body), {
        status: out.status ?? 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const api = new Api(API_URL, { source: 'environment', token: async () => 'test-token', rejected: async () => {} });
    const server = buildServer(() => api);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    client = new Client({ name: 'v3-test', version: '1.0.0' }, { versionNegotiation: { mode: 'auto' } });
    await client.connect(clientTransport);
    tool = call(client);
  });

  afterAll(async () => {
    await client?.close();
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    recorded = [];
    responder = () => ({ body: { data: {} } });
  });

  it('registers all 36 tools and enforces the read/draft-only security boundary across every tool', async () => {
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(36);
    expect(tools.filter((t) => /preset|blueprint/i.test(`${t.name} ${t.title} ${t.description}`))).toEqual([]);
    expect(tools.find((t) => t.name === 'galley_get_evidence')?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(tools.find((t) => t.name === 'galley_list_presence')?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });

    const RELEASE = /\b(sends?|deploys?|publish(es)?|schedules?|approves?|launch(es)?|release|releases)\b/i;
    const NAME = /send|deploy|publish|schedul|approv|recipient|(^|_)review|release|launch|export/i;
    const READS = new Set(['galley_list_emails:in_review', 'galley_list_emails:approved', 'galley_list_emails:deployed']);
    const walk = (x: any, seen: { names: string[]; values: string[]; prose: string[] }, properties = false) => {
      if (!x || typeof x !== 'object') return seen;
      for (const [k, v] of Object.entries<any>(x)) {
        if (properties) seen.names.push(k);
        else if (k === 'enum') seen.values.push(...v.map(String));
        else if (k === 'const') seen.values.push(String(v));
        else if (k === 'description') seen.prose.push(v);
        walk(v, seen, !properties && k === 'properties');
      }
      return seen;
    };
    for (const t of tools) {
      const all = walk(t.inputSchema, { names: [], values: [], prose: [t.description!, t.title!] });
      expect(t.name).toMatch(/^galley_[a-z_]+$/);
      for (const n of [t.name, ...all.names]) expect(n).not.toMatch(NAME);
      for (const v of all.values) if (!READS.has(`${t.name}:${v}`)) expect(`${t.name}:${v}`).not.toMatch(NAME);
      for (const p of all.prose) {
        expect(p.replace(/\bsend (it when you have one|all of that audience's elements|variation alone|module_id)/gi, '').replace('before a person can release the email', '')).not.toMatch(RELEASE);
      }
    }
  });

  it('galley_get_evidence hands over the record as the server issued it, and passes on a refusal', async () => {
    const record = { schemaVersion: 'galley.evidence.v2', document: { id: 'em_ev_1', version: 5 }, approval: { stages: [{ stage: 'Legal', name: 'Sam Patel', invitedBy: null }] }, seal: 'a'.repeat(64) };
    responder = () => ({ body: { data: record } });
    const got = await tool('galley_get_evidence', { emailId: 'em_ev_1' });
    expect(got.error).toBe(false); expect(got.data).toEqual(record);
    expect(recorded[0]).toMatchObject({ method: 'GET', path: '/v1/emails/em_ev_1/evidence', query: { format: 'json' } });

    responder = () => ({ status: 409, body: { error: { code: 'RELEASE_BLOCKED', message: 'It is not approved.', details: { reasons: ['It is not approved.'] } } } });
    const refused = await tool('galley_get_evidence', { emailId: 'em_ev_1' });
    expect(refused.error).toBe(true); expect(JSON.stringify(refused.data)).toContain('It is not approved.');
  });

  it('galley_list_presence queries GET /v1/emails/:id/presence and returns active editors', async () => {
    const editors = [
      { userId: 'usr_1', name: 'Maya Lin', role: 'marketer', tab: 'editor', at: '2026-12-29T17:40:00.000Z' },
      { userId: 'usr_2', name: 'Sam Patel', role: 'legal', tab: 'review', at: '2026-12-29T17:41:00.000Z' },
    ];
    responder = () => ({ body: { data: { active: editors } } });

    const r1 = await tool('galley_list_presence', { emailId: 'em_1' });
    expect(r1.error).toBe(false);
    expect(recorded[0]).toMatchObject({ method: 'GET', path: '/v1/emails/em_1/presence', query: {} });
    expect(r1.data).toEqual({
      email_id: 'em_1',
      active: editors,
      count: 2,
    });

    // Also supports array directly under data
    responder = () => ({ body: { data: [editors[0]] } });
    const r2 = await tool('galley_list_presence', { emailId: 'em_2' });
    expect(r2.error).toBe(false);
    expect(recorded[1]).toMatchObject({ method: 'GET', path: '/v1/emails/em_2/presence' });
    expect(r2.data).toEqual({
      email_id: 'em_2',
      active: [editors[0]],
      count: 1,
    });
  });
});

describe('production container compatibility (MCP_HOST, allowedHosts, API_INTERNAL_URL)', () => {
  it('resolveAllowedHosts builds DNS-rebinding allow-lists for local dev and Caddy production', () => {
    expect(resolveAllowedHosts('http://localhost:4720', '127.0.0.1')).toEqual([
      'localhost',
      '127.0.0.1',
      '[::1]',
    ]);

    expect(resolveAllowedHosts('https://galley.company.com', '0.0.0.0')).toEqual([
      'localhost',
      '127.0.0.1',
      '[::1]',
      'galley.company.com',
      'mcp',
    ]);

    expect(resolveAllowedHosts('https://Galley.Company.COM:8443/mcp', '::')).toEqual([
      'localhost',
      '127.0.0.1',
      '[::1]',
      'galley.company.com',
      'mcp',
    ]);

    expect(resolveAllowedHosts('https://galley.company.com', '127.0.0.1')).toEqual([
      'localhost',
      '127.0.0.1',
      '[::1]',
      'galley.company.com',
    ]);

    expect(resolveAllowedHosts('https://galley.company.com', '0.0.0.0', ['proxy.internal:443', 'galley.company.com'])).toEqual([
      'localhost',
      '127.0.0.1',
      '[::1]',
      'galley.company.com',
      'mcp',
      'proxy.internal',
    ]);
  });

  /** Invokes the Express app in-memory (no TCP sockets) to exercise real host/origin/OAuth/MCP middleware. */
  const invoke = (
    app: ReturnType<typeof buildHttpApp>['app'],
    method: string,
    url: string,
    headers: Record<string, string> = {},
    body?: string,
  ): Promise<{ status: number; body: string }> =>
    new Promise((resolve, reject) => {
      const wireOut: Buffer[] = [];
      const reqSocket = new PassThrough() as PassThrough & { remoteAddress?: string };
      reqSocket.remoteAddress = '127.0.0.1';
      const resSocket = new Duplex({
        allowHalfOpen: true,
        autoDestroy: false,
        read() {},
        write(chunk, _enc, cb) {
          wireOut.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          cb();
        },
      }) as Duplex & { remoteAddress?: string };
      resSocket.remoteAddress = '127.0.0.1';

      const req = new IncomingMessage(reqSocket as never);
      req.method = method;
      req.url = url;
      req.httpVersion = '1.1';
      req.httpVersionMajor = 1;
      req.httpVersionMinor = 1;
      const lowerHeaders: Record<string, string> = {};
      for (const [k, v] of Object.entries(headers)) lowerHeaders[k.toLowerCase()] = v;
      if (body !== undefined && !lowerHeaders['content-length']) {
        lowerHeaders['content-length'] = String(Buffer.byteLength(body));
      }
      req.headers = lowerHeaders;

      const res = new ServerResponse(req);
      res.assignSocket(resSocket as never);
      res.on('finish', () => {
        const raw = Buffer.concat(wireOut).toString('utf8');
        const split = raw.indexOf('\r\n\r\n');
        let payload = split >= 0 ? raw.slice(split + 4) : raw;
        if (String(res.getHeader('transfer-encoding') ?? '').toLowerCase().includes('chunked')) {
          const decoded: string[] = [];
          let i = 0;
          while (i < payload.length) {
            const lineEnd = payload.indexOf('\r\n', i);
            if (lineEnd < 0) break;
            const size = parseInt(payload.slice(i, lineEnd), 16);
            if (!Number.isFinite(size) || size === 0) break;
            const start = lineEnd + 2;
            decoded.push(payload.slice(start, start + size));
            i = start + size + 2;
          }
          payload = decoded.join('');
        }
        resolve({ status: res.statusCode, body: payload });
      });
      res.on('error', reject);

      app(req as never, res as never);
      if (body !== undefined) req.push(body);
      req.push(null);
    });

  it('buildHttpApp allows Caddy public Host & internal mcp Host, blocks untrusted Host/Origin, and separates API_INTERNAL_URL from public OAuth metadata', async () => {
    const secretKey = 'a'.repeat(64);
    const expectedInternalHeader = createHmac('sha256', secretKey).update('galley-mcp-token-exchange').digest('hex');
    const publicOrigin = 'https://galley.company.com';
    const apiInternalUrl = 'http://api:4710';
    const internalHits: { method: string; url: string; internal: string | null; auth: string | null }[] = [];

    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const u = new URL(urlStr);
      const headers = new Headers(init?.headers);
      internalHits.push({
        method: init?.method ?? 'GET',
        url: u.toString(),
        internal: headers.get('x-galley-internal'),
        auth: headers.get('authorization'),
      });
      if (u.origin === apiInternalUrl && u.pathname === '/oauth/token') {
        return new Response(JSON.stringify({
          access_token: 'internal_api_tok',
          scope: 'libraries:read emails:read',
          client_id: 'cli_prod',
          subject_expires_at: Math.floor(Date.now() / 1000) + 3600,
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (u.origin === apiInternalUrl && u.pathname === '/v1/emails/em1/presence') {
        return new Response(JSON.stringify({ data: { active: [{ userId: 'u1', name: 'Theo Marchetti', role: 'marketing_lead', tab: 'review', at: 1 }] } }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (u.origin === apiInternalUrl && u.pathname === '/share/tok1/0.png') {
        return new Response(new Uint8Array(TINY_PNG), { status: 200, headers: { 'content-type': 'image/png' } });
      }
      return new Response('{"error":{"code":"NOT_FOUND","message":"Not found"}}', { status: 404, headers: { 'content-type': 'application/json' } });
    });

    try {
      const built = buildHttpApp({
        apiUrl: publicOrigin,
        apiInternalUrl,
        mcpUrl: publicOrigin,
        secretKey,
        host: '0.0.0.0',
      });
      expect(built.host).toBe('0.0.0.0');
      expect(built.apiBase).toBe(apiInternalUrl);
      expect(built.publicApiUrl).toBe(publicOrigin);
      expect(built.allowedHosts).toEqual(['localhost', '127.0.0.1', '[::1]', 'galley.company.com', 'mcp']);

      // Default host falls back to 127.0.0.1 and apiBase falls back to apiUrl
      const localBuilt = buildHttpApp({ apiUrl: 'http://localhost:4710', mcpUrl: 'http://localhost:4720', secretKey });
      expect(localBuilt.host).toBe('127.0.0.1');
      expect(localBuilt.apiBase).toBe('http://localhost:4710');
      expect(localBuilt.allowedHosts).toEqual(['localhost', '127.0.0.1', '[::1]']);

      // 1. Loopback healthcheck host allowed
      expect((await invoke(built.app, 'GET', '/health', { host: '127.0.0.1:4720' })).status).toBe(200);

      // 2. Caddy-proxied public production Host allowed
      expect((await invoke(built.app, 'GET', '/health', { host: 'galley.company.com' })).status).toBe(200);

      // 3. Docker internal container Host `mcp:4720` allowed when bound to 0.0.0.0
      expect((await invoke(built.app, 'GET', '/health', { host: 'mcp:4720' })).status).toBe(200);

      // 4. Untrusted Host rejected by DNS-rebinding middleware
      expect((await invoke(built.app, 'GET', '/health', { host: 'evil.attacker.example' })).status).toBe(403);

      // 5. Untrusted browser Origin rejected, while public production Origin is permitted
      expect((await invoke(built.app, 'GET', '/health', { host: 'galley.company.com', origin: 'https://evil.attacker.example' })).status).toBe(403);
      expect((await invoke(built.app, 'GET', '/health', { host: 'galley.company.com', origin: publicOrigin })).status).toBe(200);

      // 6. OAuth Protected Resource & Authorization Server metadata point at PUBLIC API_URL / MCP_URL (never API_INTERNAL_URL)
      const prm = await invoke(built.app, 'GET', '/.well-known/oauth-protected-resource/mcp', { host: 'galley.company.com' });
      expect(prm.status).toBe(200);
      expect(JSON.parse(prm.body)).toMatchObject({
        resource: `${publicOrigin}/mcp`,
        authorization_servers: [publicOrigin],
      });

      const asm = await invoke(built.app, 'GET', '/.well-known/oauth-authorization-server', { host: 'galley.company.com' });
      expect(asm.status).toBe(200);
      expect(JSON.parse(asm.body)).toMatchObject({
        issuer: publicOrigin,
        authorization_endpoint: `${publicOrigin}/oauth/authorize`,
        token_endpoint: `${publicOrigin}/oauth/token`,
      });
      expect(asm.body).not.toContain(apiInternalUrl);

      // 7. Server-to-server token exchange and tool API requests go to API_INTERNAL_URL
      const rpc = await invoke(
        built.app,
        'POST',
        '/mcp',
        {
          host: 'galley.company.com',
          authorization: 'Bearer mcp_subject_token',
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'galley_list_presence', arguments: { emailId: 'em1' } },
        }),
      );
      expect(rpc.status).toBe(200);
      expect(rpc.body).toContain('Theo Marchetti');
      expect(internalHits.some((h) => h.method === 'POST' && h.url === `${apiInternalUrl}/oauth/token` && h.internal === expectedInternalHeader)).toBe(true);
      expect(internalHits.some((h) => h.method === 'GET' && h.url === `${apiInternalUrl}/v1/emails/em1/presence` && h.auth === 'Bearer internal_api_tok')).toBe(true);

      // 8. Api.file rewrites public API origin to internal API origin and blocks third-party origins
      const apiClient = new Api(apiInternalUrl, { source: 'http-bearer', token: async () => 'internal_api_tok', rejected: async () => {} }, publicOrigin);
      const fetched = await apiClient.file(`${publicOrigin}/share/tok1/0.png`);
      expect(fetched?.equals(TINY_PNG)).toBe(true);
      expect(await apiClient.file('https://evil.example/share/tok1/0.png')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
