import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PROVIDERS, SANDBOX_ECOSYSTEM, clearTokenCache, sandboxConfig, startSandbox, verifyConnection, verifyLlmConnection, type ConnectionConfig, type ProviderId } from '../src/index.js';

/** Nothing can be learned about these without posting, sending or paying for something. */
const UNKNOWABLE: ProviderId[] = ['smtp', 'slack', 'teams', 'litmus', 'gmail'];
const ALL = Object.keys(PROVIDERS) as ProviderId[], READABLE = ALL.filter((p) => !UNKNOWABLE.includes(p));

let sb: Awaited<ReturnType<typeof startSandbox>>, other: http.Server, at: string, seen: string[] = [], reply: { status: number; type: string; body: string };
const json = (body: unknown, status = 200) => ({ status, type: 'application/json', body: JSON.stringify(body) });
beforeAll(async () => {
  sb = await startSandbox();
  other = http.createServer((q, r) => { seen.push(`${q.method} ${q.url}`); r.writeHead(reply.status, { 'content-type': reply.type }); r.end(reply.body); });
  await new Promise<void>((ok) => other.listen(0, '127.0.0.1', ok)); at = `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
});
afterAll(async () => { await sb.close(); await new Promise((ok) => other.close(ok)); });
beforeEach(() => { clearTokenCache(); seen = []; reply = json({}); });
const cfg = (p: ProviderId, o: Partial<ConnectionConfig> = {}) => ({ ...sandboxConfig(p, sb.url), ...o });
/** The same settings, pointed at a server that is not the platform. */
const elsewhere = (p: ProviderId) => cfg(p, { baseUrl: at, ...(PROVIDERS[p].needsAuthUrl ? { authUrl: at } : {}) });

describe('verifyConnection', () => {
  it.each(READABLE)('%s: works when the platform itself answers, and says what was read', async (p) => {
    const r = await verifyConnection(cfg(p)); expect(r, r.detail).toMatchObject({ ok: true, state: 'ok', provider: p }); expect(r.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it.each(READABLE)('%s: does not mistake another server for the platform', async (p) => {
    // A sign-in page, a proxy's answer, and a server that says yes to everything.
    for (const body of [{ status: 200, type: 'text/html', body: '<html><title>Sign in</title></html>' }, json({}), json({ ok: true, status: 'ok', access_token: 'x', expires_in: 60 }), { status: 204, type: 'text/plain', body: '' }]) {
      clearTokenCache(); reply = body; const r = await verifyConnection(elsewhere(p)); expect(r, `${p} ${body.body}`).toMatchObject({ ok: false, state: 'failed' }); expect(r.detail.length).toBeGreaterThan(10);
    }
    expect(seen.length).toBeGreaterThan(0);
  });

  it.each(UNKNOWABLE)('%s: says it was not checked, says how to try it, and contacts nobody', async (p) => {
    const r = await verifyConnection(elsewhere(p)); expect(r).toMatchObject({ ok: false, state: 'not_checked' }); expect(r.detail).toMatch(/[Ss]end|[Oo]rder/); expect(seen, 'requests made').toEqual([]);
  });

  it('checks a Slack bot token, and one mailbox when Gmail names one', async () => {
    const bot = { ...cfg('slack'), baseUrl: `${sb.url}/slack`, credentials: { botToken: 'nope' } }; expect(await verifyConnection({ ...bot, credentials: { botToken: SANDBOX_ECOSYSTEM.slackBotToken } })).toMatchObject({ ok: true, state: 'ok', account: 'Acme Sandbox' }); expect(await verifyConnection(bot)).toMatchObject({ ok: false, state: 'failed', detail: expect.stringContaining('invalid_auth') });
    reply = json({ ok: true }); expect(await verifyConnection({ ...bot, baseUrl: at })).toMatchObject({ ok: false, state: 'failed' });
    expect(await verifyConnection(cfg('gmail', { settings: { probeEmail: 'amara.osei@acme.example' } }))).toMatchObject({ ok: true, state: 'ok', account: 'amara.osei@acme.example' });
    expect(await verifyConnection(cfg('gmail', { credentials: { serviceAccountKey: '{}' } }))).toMatchObject({ ok: false, state: 'failed' });
  });

  it('needs more than a sign-in: the platform must answer a read as well', async () => {
    for (const p of ['sfmc', 'marketo', 'eloqua', 'ajo', 'workfront', 'entra'] as const) { reply = json({ message: 'Not here' }, 404); expect(await verifyConnection(cfg(p, { baseUrl: at })), p).toMatchObject({ ok: false, state: 'failed' }); expect(seen.length, p).toBeGreaterThan(0); seen = []; }
  });

  it('accepts a Workday list without a total, because reading people does too', async () => {
    reply = json({ data: [{ id: 'w-1', descriptor: 'Amara Osei' }] }); expect(await verifyConnection(elsewhere('workday'))).toMatchObject({ ok: true, state: 'ok' });
    reply = json({ data: [] }); expect(await verifyConnection(elsewhere('workday'))).toMatchObject({ ok: false, state: 'failed' });
  });

  it('says what it left untried', async () => {
    for (const p of ['sfmc', 'braze', 'mailgun', 'resend', 'postmark'] as const) expect((await verifyConnection(cfg(p))).detail, p).toMatch(/wasn’t tried/);
  });
});

describe('verifyLlmConnection', () => {
  const ask = (provider: 'anthropic' | 'openai' | 'google' | 'compatible', o: { model?: string } = { model: 'm-1' }) => verifyLlmConnection({ provider, baseUrl: at, apiKey: 'k-1', ...o });

  it('asks the provider for the chosen model by name', async () => {
    reply = json({ type: 'model', id: 'm-1', lifecycle: 'active' }); expect(await ask('anthropic')).toMatchObject({ ok: true, state: 'ok', model: 'm-1' });
    reply = json({ object: 'model', id: 'm-1' }); expect(await ask('openai')).toMatchObject({ ok: true, state: 'ok' });
    reply = json({ name: 'models/m-1' }); expect(await ask('google')).toMatchObject({ ok: true, state: 'ok' });
    expect(seen).toEqual(['GET /v1/models/m-1', 'GET /models/m-1', 'GET /v1beta/models/m-1']);
    reply = json({ error: { message: 'model: m-1' } }, 404); for (const p of ['anthropic', 'openai', 'google'] as const) expect(await ask(p), p).toMatchObject({ ok: false, state: 'failed', detail: expect.stringContaining('m-1') });
  });

  it('does not call a retired model available', async () => { reply = json({ type: 'model', id: 'm-1', lifecycle: 'retired' }); expect(await ask('anthropic')).toMatchObject({ ok: false, state: 'failed', detail: expect.stringMatching(/retired/) }); });

  it('does not mistake another server for the provider', async () => {
    for (const body of [{ status: 200, type: 'text/html', body: '<html>Sign in</html>' }, json({}), json({ ok: true })]) for (const p of ['anthropic', 'openai', 'google', 'compatible'] as const) { reply = body; for (const o of [{ model: 'm-1' }, {}]) { const r = await ask(p, o); expect(r, `${p} ${body.body}`).toMatchObject({ ok: false, state: 'failed' }); expect(r).not.toHaveProperty('model'); } }
  });

  it('is sure about a compatible server only when the server lists the model', async () => {
    reply = json({ data: [{ id: 'm-1' }] }); expect(await ask('compatible')).toMatchObject({ ok: true, state: 'ok', model: 'm-1' });
    reply = json({ data: [{ id: 'm-1:latest' }] }); expect(await ask('compatible')).toMatchObject({ ok: false, state: 'not_checked', detail: expect.stringContaining('m-1') });
    });

  it('says so when no model was named', async () => {
    reply = json({ data: [{ id: 'm-1' }] }); for (const p of ['anthropic', 'openai', 'compatible'] as const) { const r = await ask(p, {}); expect(r, p).toMatchObject({ ok: true, detail: expect.stringMatching(/No model was named/) }); expect(r).not.toHaveProperty('model'); }
  });
});
