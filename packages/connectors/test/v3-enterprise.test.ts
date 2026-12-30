import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Package } from '@galley/compiler';
import {
  ConnectorError,
  OKTA_FIELDS,
  PROVIDERS,
  RIPPLING_FIELDS,
  SANDBOX_ECOSYSTEM,
  SANDBOX_OKTA,
  SANDBOX_RIPPLING,
  SANDBOX_STAFF,
  SANDBOX_WORKDAY,
  WORKDAY_FIELDS,
  clearTokenCache,
  createRelayServer,
  emailConnector,
  extractSenderEmail,
  hrConnector,
  sandboxConfig,
  startSandbox,
  testSendConnector,
  verifyConnection,
  type ConnectionConfig,
  type MimeSignature,
  type ProviderId,
} from '../src/index.js';

let sb: Awaited<ReturnType<typeof startSandbox>>, seq = 0;
beforeAll(async () => { sb = await startSandbox(); });
afterAll(() => sb.close());
beforeEach(clearTokenCache);

const post = async (path: string, body: unknown = {}) => {
  const r = await fetch(sb.url + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  expect(r.ok).toBe(true);
  return r.json() as Promise<any>;
};
const state = async (p: ProviderId) => (await fetch(`${sb.url}/_state/${p}`)).json() as Promise<any>;
const cfg = (p: ProviderId, o: Partial<ConnectionConfig> = {}) => ({ ...sandboxConfig(p, sb.url), ...o });
const pkg = (copy = 'Héllo Postmark'): Package => ({
  target: 'braze',
  subject: `Subject ${copy}`,
  preheader: 'Preheader text',
  text: `Plain ${copy}`,
  companions: [],
  html: `<!DOCTYPE html>\n<html lang="en"><body><p>${copy}</p></body></html>\n`,
});
const fails = async (p: Promise<unknown>): Promise<ConnectorError> => {
  try { await p; } catch (e) { expect(e).toBeInstanceOf(ConnectorError); return e as ConnectorError; }
  throw new Error('expected ConnectorError');
};

const SENSITIVE_HR_RE = /145000|91000|000-00-0000|X0000000|1984-05-17|14 Private Lane|Hometown|private@home|555 010 0000|CC-91|salary|ssn|dateOfBirth|homeAddress|payRate/i;

describe('Workday connector', () => {
  it('reads all paginated workers with strict work-only allowlisted fields', async () => {
    expect(PROVIDERS.workday.kind).toBe('people');
    const conn = hrConnector(cfg('workday'));
    expect(conn.source).toBe('hr');
    expect(conn.fields).toEqual([...WORKDAY_FIELDS, 'mobilePhone']);

    const people = await conn.people();
    expect(people).toHaveLength(SANDBOX_STAFF.length);
    // Sandbox caps page size at 4 -> 12 staff requires 3 pages.
    expect(((await state('workday')).requests as any[]).length).toBeGreaterThanOrEqual(3);

    expect(people[0]).toEqual({
      key: '101',
      email: 'amara.osei@acme.example',
      active: true,
      facts: {
        name: 'Amara Osei',
        title: 'Senior Wealth Advisor',
        department: 'Advisory',
        office: 'Boston',
        phone: '+1 617 555 0131',
        mobile: '+1 617 555 0190',
      },
      groups: ['Wealth Management'],
    });
    expect(people.find((p) => p.key === '106')!.facts.name).toBe('Tomek Zielinski');
    expect(people.find((p) => p.key === '110')!.active).toBe(false);

    // Sensitive HR fields (salary, SSN, birthday, home address, personal email, cost center) are NEVER leaked.
    expect(JSON.stringify(people)).not.toMatch(SENSITIVE_HR_RE);
  });

  it('respects mobile opt-in toggle and ignores attempts to widen fields', async () => {
    const conn = hrConnector(cfg('workday', { settings: { tenant: SANDBOX_WORKDAY.tenant, mobile: false, fields: 'salary,ssn,dateOfBirth' } }));
    expect(conn.fields).toEqual([...WORKDAY_FIELDS]);
    const people = await conn.people();
    expect('mobile' in people[0]!.facts).toBe(false);
    expect(JSON.stringify(people)).not.toMatch(/0190/);
    expect(JSON.stringify(people)).not.toMatch(SENSITIVE_HR_RE);
  });

  it('handles pagination faults, infinite paging, bad tenant, bad token, and verifyConnection', async () => {
    await post('/_fault/workday', [
      { status: 200, body: { total: 10, data: [{ id: '1', descriptor: 'Only One' }] } },
      { status: 500, body: { error: 'Workday outage' } },
    ]);
    expect((await fails(hrConnector(cfg('workday')).people())).message).toContain('Nothing was changed');

    // Server claims more workers than returned (0 rows while offset < total) -> PAGING error.
    await post('/_fault/workday', [{ status: 200, body: { total: 10, data: [] } }]);
    expect((await fails(hrConnector(cfg('workday')).people())).vendorCode).toBe('PAGING');

    // Without a total, only an empty page proves the end. A short one doesn't, because the server may cap pages lower than asked.
    const worker = (n: number) => ({ id: String(n), descriptor: `Worker ${n}`, primaryWorkEmail: `w${n}@acme.example` }), pages = (...x: number[][]) => post('/_fault/workday', x.map((ids) => ({ status: 200, body: { data: ids.map(worker) } })));
    await pages([1, 2], [3], []); expect((await hrConnector(cfg('workday')).people()).map((p) => p.key)).toEqual(['1', '2', '3']);
    // A server that gives the same page again has only that one. If the page was full, nobody can tell.
    await pages([1, 2], [1, 2]); expect(await hrConnector(cfg('workday')).people()).toHaveLength(2);
    const full = Array.from({ length: 100 }, (_, i) => i); await pages(full, full); expect((await fails(hrConnector(cfg('workday')).people())).vendorCode).toBe('PAGING');
    await pages([1, 2], [3], [3]); expect((await fails(hrConnector(cfg('workday')).people())).vendorCode).toBe('PAGING');

    // Path traversal tenant rejected at construction.
    expect(() => hrConnector(cfg('workday', { settings: { tenant: '../evil' } }))).toThrow(ConnectorError);

    // Bad Bearer token rejected without echoing secret.
    const secret = 'wd-top-secret-token-991';
    const err = await fails(hrConnector(cfg('workday', { credentials: { accessToken: secret } })).people());
    expect(err.status).toBe(401);
    expect(JSON.stringify(err) + err.message).not.toContain(secret);

    const okRes = await verifyConnection(cfg('workday'));
    expect(okRes).toMatchObject({ ok: true, provider: 'workday', account: SANDBOX_WORKDAY.tenant });
    const badRes = await verifyConnection(cfg('workday', { credentials: { accessToken: secret } }));
    expect(badRes.ok).toBe(false);
    expect(badRes.detail).not.toContain(secret);
  });
});

describe('Rippling connector', () => {
  it('reads all paginated employees with strict work-only fields and employmentState active check', async () => {
    expect(PROVIDERS.rippling.kind).toBe('people');
    const conn = hrConnector(cfg('rippling'));
    expect(conn.source).toBe('hr');
    expect(conn.fields).toEqual([...RIPPLING_FIELDS, 'mobilePhone']);

    const people = await conn.people();
    expect(people).toHaveLength(SANDBOX_STAFF.length);
    expect(((await state('rippling')).requests as any[]).length).toBeGreaterThanOrEqual(3);

    expect(people[0]).toEqual({
      key: 'rip_101',
      email: 'amara.osei@acme.example',
      active: true,
      facts: {
        name: 'Amara Osei',
        title: 'Senior Wealth Advisor',
        department: 'Advisory',
        office: 'Boston',
        phone: '+1 617 555 0131',
        mobile: '+1 617 555 0190',
      },
      groups: ['Wealth Management'],
    });
    // Terminated employee has active: false.
    expect(people.find((p) => p.key === 'rip_110')!.active).toBe(false);
    // Sensitive fields NEVER leak.
    expect(JSON.stringify(people)).not.toMatch(SENSITIVE_HR_RE);
  });

  it('supports opt-in mobile toggle, direct array responses, and guards against cross-origin pagination', async () => {
    const noMobile = await hrConnector(cfg('rippling', { settings: { mobile: false } })).people();
    expect('mobile' in noMobile[0]!.facts).toBe(false);
    expect(JSON.stringify(noMobile)).not.toMatch(/0190/);

    // Direct array format (no results wrapper) + INACTIVE / missing employmentState handling.
    await post('/_fault/rippling', [{
      status: 200,
      body: [
        { id: 'r1', firstName: 'Ada', lastName: 'Lovelace', workEmail: 'ada@acme.example', title: 'Engineer', employmentState: 'ACTIVE', salary: '250000', ssn: '123-45-6789' },
        { id: 'r2', firstName: 'Grace', lastName: 'Hopper', workEmail: 'grace@acme.example', employmentState: 'INACTIVE' },
        { id: 'r3', firstName: 'Alan', lastName: 'Turing', workEmail: 'alan@acme.example' },
        // On leave, and hired but not here yet: neither has left. A place described in some other way is unknown, not empty.
        { id: 'r4', displayName: 'Mary Jackson', workEmail: 'mary@acme.example', roleState: 'LEAVE_OF_ABSENCE', workLocation: { streetLine1: '1 Private Lane', city: 'Hampton' } },
        { id: 'r5', displayName: 'Dorothy Vaughan', workEmail: 'dorothy@acme.example', roleState: 'TERMINATED' },
      ],
    }, { status: 200, body: [] }]);
    const direct = await hrConnector(cfg('rippling', { settings: { mobile: false } })).people();
    expect(direct.map((p) => [p.key, p.facts.name, p.active])).toEqual([
      ['r1', 'Ada Lovelace', true],
      ['r2', 'Grace Hopper', false],
      ['r3', 'Alan Turing', null],
      ['r4', 'Mary Jackson', null],
      ['r5', 'Dorothy Vaughan', false],
    ]);
    expect(direct[3]!.facts).toEqual({ name: 'Mary Jackson' }); expect(JSON.stringify(direct)).not.toMatch(/250000|123-45-6789|Private Lane|Hampton/);

    // It also follows a list that names its next page.
    await post('/_fault/rippling', [{ status: 200, body: { results: [{ id: 'r1', displayName: 'Ada' }], next: `${sb.url}/rippling/platform/api/employees?cursor=2` } }, { status: 200, body: { results: [{ id: 'r2', displayName: 'Grace' }], next: null } }]);
    expect((await hrConnector(cfg('rippling')).people()).map((p) => p.key)).toEqual(['r1', 'r2']);

    // Never forwards Bearer token to a different origin via next link.
    await post('/_fault/rippling', [{
      status: 200,
      body: { results: [], next: 'https://attacker.example/platform/api/employees?cursor=1' },
    }]);
    expect((await fails(hrConnector(cfg('rippling')).people())).vendorCode).toBe('PAGING');

    // Bad API token rejected cleanly without echoing secret.
    const secret = 'rip-secret-token-772';
    const err = await fails(hrConnector(cfg('rippling', { credentials: { apiToken: secret } })).people());
    expect(err.status).toBe(401);
    expect(JSON.stringify(err) + err.message).not.toContain(secret);

    expect(await verifyConnection(cfg('rippling'))).toMatchObject({ ok: true, provider: 'rippling' });
    const badVerify = await verifyConnection(cfg('rippling', { credentials: { apiToken: secret } }));
    expect(badVerify.ok).toBe(false);
    expect(badVerify.detail).not.toContain(secret);
    expect(SANDBOX_RIPPLING.apiToken).toBeTruthy();
  });
});

describe('Okta Directory connector', () => {
  it('reads all pages via Link header with SSWS auth, active/deprovisioned/suspended states, and work-only profile fields', async () => {
    expect(PROVIDERS.okta.kind).toBe('people');
    const conn = hrConnector(cfg('okta'));
    expect(conn.source).toBe('hr');
    expect(conn.fields).toEqual([...OKTA_FIELDS]);

    const people = await conn.people();
    // 12 SANDBOX_STAFF + 1 SUSPENDED user = 13 users across 4 pages (page size 4).
    expect(people).toHaveLength(SANDBOX_STAFF.length + 1);
    expect(((await state('okta')).requests as any[]).length).toBeGreaterThanOrEqual(4);

    expect(people[0]).toEqual({
      key: '00u000000000101',
      email: 'amara.osei@acme.example',
      active: true,
      facts: {
        name: 'Amara Osei',
        title: 'Senior Wealth Advisor',
        department: 'Advisory',
        office: 'Boston',
        phone: '+1 617 555 0131',
      },
    });
    // Fallback from displayName to firstName + lastName (Leo Tan, 104).
    expect(people.find((p) => p.key === '00u000000000104')!.facts.name).toBe('Leo Tan');
    // Fallback from city to organization (Wren Abernathy, 111).
    expect(people.find((p) => p.key === '00u000000000111')!.facts.office).toBe('Acme Remote');
    // Okta's list leaves out deactivated accounts, so they are asked for by name, and only the recent ones.
    expect(((await state('okta')).requests as any[]).filter((x) => x.filter).map((x) => x.filter)).toEqual([expect.stringMatching(/^status eq "DEPROVISIONED" and lastUpdated gt "20\d\d-\d\d-\d\dT[\d:.]+Z"$/)]);
    expect(people.find((p) => p.key === '00u000000000110')!.active).toBe(false);
    expect(people.find((p) => p.key === '00u000000000113')!.active).toBe(false);
    // Locked out after a few wrong passwords is still at work, and an account nobody has opened yet says nothing.
    const user = (id: string, status: string, email = `${id}@acme.example`) => ({ id, status, profile: { displayName: id, email } });
    await post('/_fault/okta', [{ status: 200, body: [user('a', 'LOCKED_OUT'), user('b', 'PASSWORD_EXPIRED'), user('c', 'RECOVERY'), user('d', 'STAGED'), user('e', 'PROVISIONED')] }, { status: 200, body: [user('old', 'DEPROVISIONED', 'A@acme.example'), user('f', 'DEPROVISIONED')] }]);
    // An old account doesn't count against someone who has a new one.
    expect((await conn.people()).map((p) => [p.key, p.active])).toEqual([['a', true], ['b', true], ['c', true], ['d', null], ['e', null], ['f', false]]);
    // If Okta won't answer the second question, the first answer still counts.
    await post('/_fault/okta', [{ status: 200, body: [user('a', 'ACTIVE')] }, { status: 400, body: { errorCode: 'E0000031' } }]); expect(await conn.people()).toHaveLength(1);

    // Mobile off by default, and sensitive fields NEVER leaked.
    expect('mobile' in people[0]!.facts).toBe(false);
    expect(JSON.stringify(people)).not.toMatch(/0190/);
    expect(JSON.stringify(people)).not.toMatch(SENSITIVE_HR_RE);
  });

  it('supports opt-in mobilePhone, blocks cross-origin Link pagination, handles auth errors, and verifies connection', async () => {
    const withMobile = hrConnector(cfg('okta', { settings: { mobile: true } }));
    expect(withMobile.fields).toContain('profile.mobilePhone');
    const people = await withMobile.people();
    expect(people[0]!.facts.mobile).toBe('+1 617 555 0190');

    // Cross-origin next Link must be refused before sending SSWS token.
    await post('/_fault/okta', [{
      status: 200,
      headers: { link: '<https://evil.example/api/v1/users?after=1>; rel="next"' },
      body: [],
    }]);
    expect((await fails(hrConnector(cfg('okta')).people())).vendorCode).toBe('PAGING');

    // Repeating next Link terminates with PAGING error.
    const sameLink = { status: 200, headers: { link: `<${sb.url}/okta/api/v1/users?after=loop&limit=4>; rel="next"` }, body: [] };
    await post('/_fault/okta', [sameLink, sameLink]);
    expect((await fails(hrConnector(cfg('okta')).people())).vendorCode).toBe('PAGING');

    // Bad SSWS token fails with 401 and never echoes token.
    const secret = 'okta-ssws-secret-555';
    const err = await fails(hrConnector(cfg('okta', { credentials: { apiToken: secret } })).people());
    expect(err.status).toBe(401);
    expect(JSON.stringify(err) + err.message).not.toContain(secret);

    expect(await verifyConnection(cfg('okta'))).toMatchObject({ ok: true, provider: 'okta' });
    const badVerify = await verifyConnection(cfg('okta', { credentials: { apiToken: secret } }));
    expect(badVerify.ok).toBe(false);
    expect(badVerify.detail).not.toContain(secret);
    expect(SANDBOX_OKTA.apiToken).toBeTruthy();
  });
});

describe('Postmark connector (EmailConnector + TestSendConnector)', () => {
  it('supports preflight and template create/read/update without sending, and reports no results', async () => {
    expect(PROVIDERS.postmark.kind).toBe('email');
    const c = emailConnector(cfg('postmark'));
    const name = `Postmark Template ${++seq}`;

    const pre = await c.preflight(pkg());
    expect(pre.missing).toEqual([]);

    const created = await c.deploy({ name, package: pkg('Initial body') });
    expect(created).toMatchObject({ status: 'created', externalId: expect.any(String) });

    const read1 = await c.read(created.externalId);
    expect(read1.name).toBe(name);
    expect(read1.subject).toBe('Subject Initial body');
    expect(read1.html).toContain('<p>Initial body</p>');

    const updated = await c.deploy({ name: `${name} v2`, package: pkg('Updated body'), externalId: created.externalId });
    expect(updated).toMatchObject({ status: 'updated', externalId: created.externalId });
    const read2 = await c.read(created.externalId);
    expect(read2.name).toBe(`${name} v2`);
    expect(read2.html).toContain('<p>Updated body</p>');
    expect(read2.html).not.toContain('Initial body');

    // Deploying templates never triggers email sends.
    expect((await state('postmark')).sent ?? []).toEqual([]);

    expect((await fails(c.read('999999'))).status).toBe(404);
    // Postmark counts clicks for each link, not each person, so it can't judge a test.
    expect(c.pullMetrics).toBeUndefined();
  });

  it('supports testSendConnector via POST /email, auth hygiene, and verifyConnection', async () => {
    const sender = testSendConnector(cfg('postmark', { settings: { from: 'Acme <news@acme.example>', messageStream: 'outbound' } }));
    const res = await sender.sendTest({
      to: ['qa1@acme.example', 'qa2@acme.example'],
      subject: 'Postmark QA preview',
      html: '<p>Hello Postmark test</p>',
      text: 'Hello Postmark test',
      replyTo: 'reply@acme.example',
    });
    expect(res).toMatchObject({ provider: 'postmark', accepted: ['qa1@acme.example', 'qa2@acme.example'], messageId: expect.any(String) });
    expect(res.messageId.length).toBeGreaterThan(0);

    const sent = (await state('postmark')).sent as any[];
    expect(sent.at(-1)).toMatchObject({
      From: 'Acme <news@acme.example>',
      To: 'qa1@acme.example, qa2@acme.example',
      Subject: 'Postmark QA preview',
      ReplyTo: 'reply@acme.example',
      MessageStream: 'outbound',
    });

    // Validation & config checks.
    expect((await fails(sender.sendTest({ to: [], subject: 'X', html: '<p>x</p>' }))).vendorCode).toBe('VALIDATION');
    const noFrom = testSendConnector(cfg('postmark', { settings: {} }));
    expect((await fails(noFrom.sendTest({ to: ['a@b.example'], subject: 'X', html: '<p>x</p>' }))).vendorCode).toBe('CONFIG');

    // Auth failure never leaks server token.
    const secret = 'pm-secret-server-token-888';
    const err = await fails(emailConnector(cfg('postmark', { credentials: { serverToken: secret } })).deploy({ name: 'Bad', package: pkg() }));
    expect(err.status).toBe(401);
    expect(JSON.stringify(err) + err.message).not.toContain(secret);

    expect(await verifyConnection(cfg('postmark'))).toMatchObject({ ok: true, provider: 'postmark', account: 'Acme Sandbox Postmark' });
    const badVerify = await verifyConnection(cfg('postmark', { credentials: { serverToken: secret } }));
    expect(badVerify.ok).toBe(false);
    expect(badVerify.detail).not.toContain(secret);
    expect(SANDBOX_ECOSYSTEM.postmarkServerToken).toBeTruthy();
  });
});

describe('In-VPC Transport Relay Server (createRelayServer)', () => {
  const RELAY_SECRET = 'vpc-relay-super-secret-0123456789';
  const AMARA_SIG: MimeSignature = {
    html: '<table role="presentation"><tr><td><strong>Amara Osei</strong><br>Acme Global Financial</td></tr></table>',
    text: 'Amara Osei\nAcme Global Financial',
  };
  const HTML_MIME = [
    'From: Amara Osei <amara.osei@acme.example>',
    'To: Client <client@other.example>',
    'Subject: Quarterly Review',
    'Content-Type: text/html; charset=utf-8',
    '',
    '<html><body><p>Hello from Acme.</p></body></html>',
  ].join('\r\n');

  const MULTIPART_WITH_ATTACHMENT = [
    'From: Amara Osei <amara.osei@acme.example>',
    'To: Client <client@other.example>',
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="mix-relay-1"',
    '',
    '--mix-relay-1',
    'Content-Type: text/html; charset=utf-8',
    '',
    '<html><body><p>Attached report.</p></body></html>',
    '--mix-relay-1',
    'Content-Type: application/pdf; name="brief.pdf"',
    'Content-Disposition: attachment; filename="brief.pdf"',
    'Content-Transfer-Encoding: base64',
    '',
    'JVBERi0xLjcgUkVMQVlfUERGX0JZVEVT',
    '--mix-relay-1--',
  ].join('\r\n');

  const SMIME_SIGNED = [
    'From: Amara Osei <amara.osei@acme.example>',
    'To: Client <client@other.example>',
    'Content-Type: multipart/signed; boundary="sig-boundary"; protocol="application/pkcs7-signature"',
    '',
    '--sig-boundary',
    'Content-Type: text/plain; charset=utf-8',
    '',
    'Digitally signed message.',
    '--sig-boundary--',
  ].join('\r\n');

  it('extracts sender email from RFC 2822 From headers', () => {
    expect(extractSenderEmail(HTML_MIME)).toBe('amara.osei@acme.example');
    expect(extractSenderEmail('From: plain@acme.example\nSubject: Hi\n\nBody')).toBe('plain@acme.example');
    expect(extractSenderEmail('Subject: No sender\r\n\r\nBody')).toBeUndefined();
  });

  it('enforces timing-safe Bearer authentication on /stamp and /stamp/batch while leaving /health accessible', async () => {
    const relay = createRelayServer({
      secret: RELAY_SECRET,
      resolveSignature: async () => AMARA_SIG,
    });
    try {
      const health = await relay.app.inject({ method: 'GET', url: '/health' });
      expect(health.statusCode).toBe(200);
      expect(health.json()).toMatchObject({ ok: true, stamped: 0, skipped: 0, errors: 0, cacheSize: 0 });

      for (const auth of [undefined, 'Basic dXNlcjpwYXNz', 'Bearer wrong-secret', `Bearer ${RELAY_SECRET}x`, 'Bearer ']) {
        const res = await relay.app.inject({
          method: 'POST',
          url: '/stamp',
          headers: { ...(auth ? { authorization: auth } : {}), 'content-type': 'application/json' },
          payload: { rawMime: HTML_MIME, senderEmail: 'amara.osei@acme.example' },
        });
        expect(res.statusCode).toBe(401);

        const batchRes = await relay.app.inject({
          method: 'POST',
          url: '/stamp/batch',
          headers: { ...(auth ? { authorization: auth } : {}), 'content-type': 'application/json' },
          payload: { messages: [{ rawMime: HTML_MIME }] },
        });
        expect(batchRes.statusCode).toBe(401);
      }
    } finally {
      await relay.close();
    }
  });

  it('stamps JSON and raw message/rfc822 payloads, preserves attachments & S/MIME, and stays idempotent', async () => {
    const seenContexts: { sender: string; mode?: string; recipients?: string[] }[] = [];
    const relay = createRelayServer({
      secret: RELAY_SECRET,
      resolveSignature: async (sender, ctx) => {
        seenContexts.push({ sender, ...(ctx.mode ? { mode: ctx.mode } : {}), ...(ctx.recipients ? { recipients: ctx.recipients } : {}) });
        return sender === 'amara.osei@acme.example' ? AMARA_SIG : null;
      },
    });
    try {
      // 1. JSON request + JSON response.
      const jsonRes = await relay.app.inject({
        method: 'POST',
        url: '/stamp',
        headers: { authorization: `Bearer ${RELAY_SECRET}`, 'content-type': 'application/json' },
        payload: { rawMime: HTML_MIME, senderEmail: 'amara.osei@acme.example', recipients: ['client@other.example'], mode: 'external' },
      });
      expect(jsonRes.statusCode).toBe(200);
      const body1 = jsonRes.json();
      expect(body1.stamped).toBe(true);
      expect(body1.mime).toContain('data-galley-sig="1"');
      expect(body1.mime).toContain('Amara Osei');
      expect(seenContexts[0]).toEqual({ sender: 'amara.osei@acme.example', mode: 'external', recipients: ['client@other.example'] });

      // 2. Idempotent double-stamp protection.
      const doubleRes = await relay.app.inject({
        method: 'POST',
        url: '/stamp',
        headers: { authorization: `Bearer ${RELAY_SECRET}`, 'content-type': 'application/json' },
        payload: { rawMime: body1.mime, senderEmail: 'amara.osei@acme.example', mode: 'external' },
      });
      expect(doubleRes.statusCode).toBe(200);
      expect(doubleRes.json()).toEqual({ stamped: false, reason: 'already_stamped', mime: body1.mime });

      // 3. Raw message/rfc822 input + Accept: message/rfc822 output (sender auto-extracted from From: header).
      const rawRes = await relay.app.inject({
        method: 'POST',
        url: '/stamp',
        headers: {
          authorization: `Bearer ${RELAY_SECRET}`,
          'content-type': 'message/rfc822',
          accept: 'message/rfc822',
        },
        payload: MULTIPART_WITH_ATTACHMENT,
      });
      expect(rawRes.statusCode).toBe(200);
      expect(rawRes.headers['content-type']).toContain('message/rfc822');
      expect(rawRes.headers['x-galley-stamped']).toBe('true');
      expect(rawRes.body).toContain('data-galley-sig="1"');
      expect(rawRes.body).toContain('JVBERi0xLjcgUkVMQVlfUERGX0JZVEVT');

      // 4. S/MIME signed message passes through unmodified.
      const smimeRes = await relay.app.inject({
        method: 'POST',
        url: '/stamp',
        headers: {
          authorization: `Bearer ${RELAY_SECRET}`,
          'content-type': 'message/rfc822',
          accept: 'message/rfc822',
        },
        payload: SMIME_SIGNED,
      });
      expect(smimeRes.statusCode).toBe(200);
      expect(smimeRes.headers['x-galley-stamped']).toBe('false');
      expect(smimeRes.headers['x-galley-reason']).toBe('signed_or_encrypted');
      expect(smimeRes.body).toBe(SMIME_SIGNED);

      // 5. Verify /health stats.
      const health = (await relay.app.inject({ method: 'GET', url: '/health' })).json();
      expect(health).toMatchObject({ ok: true, stamped: 2, skipped: 2, errors: 0, cacheSize: 2 });
    } finally {
      await relay.close();
    }
  });

  it('caches signatures in LRU with TTL and never caches transient lookup failures', async () => {
    let clock = 1_000_000;
    let calls = 0;
    let shouldFail = false;
    const relay = createRelayServer({
      secret: RELAY_SECRET,
      cacheTtlMs: 5_000,
      cacheMaxEntries: 2,
      now: () => clock,
      resolveSignature: async (sender) => {
        calls++;
        if (shouldFail) throw new Error('Upstream Galley unavailable');
        return { html: `<b>${sender}</b>`, text: sender };
      },
    });
    try {
      const stampFor = (email: string) => relay.app.inject({
        method: 'POST',
        url: '/stamp',
        headers: { authorization: `Bearer ${RELAY_SECRET}`, 'content-type': 'application/json' },
        payload: { rawMime: HTML_MIME, senderEmail: email },
      });

      // Miss -> Hit -> Hit (only 1 resolver call).
      expect((await stampFor('a@acme.example')).json().stamped).toBe(true);
      expect((await stampFor('a@acme.example')).json().stamped).toBe(true);
      expect((await stampFor('a@acme.example')).json().stamped).toBe(true);
      expect(calls).toBe(1);
      expect(relay.stats()).toMatchObject({ stamped: 3, cacheSize: 1, cacheHits: 2, cacheMisses: 1 });

      // LRU eviction when exceeding cacheMaxEntries=2.
      await stampFor('b@acme.example');
      await stampFor('c@acme.example');
      expect(relay.stats().cacheSize).toBe(2);
      // 'a@acme.example' was evicted -> triggers fresh lookup.
      await stampFor('a@acme.example');
      expect(calls).toBe(4);

      // Advance clock past TTL -> expires cache.
      clock += 6_000;
      expect(relay.stats().cacheSize).toBe(0);

      // Transient error fails open and is NOT cached -> next call retries and succeeds.
      shouldFail = true;
      const errRes = (await stampFor('flaky@acme.example')).json();
      expect(errRes).toEqual({ stamped: false, reason: 'lookup_unavailable', mime: HTML_MIME });
      expect(relay.stats().errors).toBe(1);

      shouldFail = false;
      const recovered = (await stampFor('flaky@acme.example')).json();
      expect(recovered.stamped).toBe(true);
      expect(recovered.mime).toContain('flaky@acme.example');
    } finally {
      await relay.close();
    }
  });

  it('fails open when signature lookup times out, returns 404, or Galley API returns 503', async () => {
    const mockGalley = http.createServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (req.headers.authorization !== 'Bearer galley-api-token') {
        res.statusCode = 401;
        return res.end(JSON.stringify({ error: 'unauthorized' }));
      }
      const email = u.searchParams.get('email');
      if (email === 'amara.osei@acme.example') {
        res.setHeader('content-type', 'application/json');
        return res.end(JSON.stringify({ data: AMARA_SIG }));
      }
      if (email === 'nobody@acme.example') {
        res.statusCode = 404;
        return res.end(JSON.stringify({ error: 'not_found' }));
      }
      if (email === 'down@acme.example') {
        res.statusCode = 503;
        return res.end(JSON.stringify({ error: 'service_unavailable' }));
      }
      if (email === 'slow@acme.example') {
        // Intentionally hang past relay timeoutMs to prove fail-open timeout!
        const t = setTimeout(() => {
          if (!res.writableEnded) { res.statusCode = 200; res.end('{}'); }
        }, 5_000);
        res.on('close', () => clearTimeout(t));
        return;
      }
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>((ok) => mockGalley.listen(0, '127.0.0.1', ok));
    const galleyUrl = `http://127.0.0.1:${(mockGalley.address() as AddressInfo).port}`;

    const relay = createRelayServer({
      secret: RELAY_SECRET,
      galleyApiUrl: galleyUrl,
      galleyApiToken: 'galley-api-token',
      timeoutMs: 80,
    });
    const relayUrl = await relay.listen(0, '127.0.0.1');

    try {
      const callStamp = async (senderEmail: string) => {
        const r = await fetch(`${relayUrl}/stamp`, {
          method: 'POST',
          headers: { authorization: `Bearer ${RELAY_SECRET}`, 'content-type': 'application/json' },
          body: JSON.stringify({ rawMime: HTML_MIME, senderEmail }),
        });
        expect(r.status).toBe(200);
        return r.json() as Promise<any>;
      };

      // 200 from Galley API -> stamped.
      const okStamp = await callStamp('amara.osei@acme.example');
      expect(okStamp.stamped).toBe(true);
      expect(okStamp.mime).toContain('data-galley-sig="1"');

      // 404 from Galley API -> fail open with no_signature.
      const missing = await callStamp('nobody@acme.example');
      expect(missing).toEqual({ stamped: false, reason: 'no_signature', mime: HTML_MIME });

      // 503 from Galley API -> fail open with lookup_unavailable.
      const down = await callStamp('down@acme.example');
      expect(down).toEqual({ stamped: false, reason: 'lookup_unavailable', mime: HTML_MIME });

      // Timeout -> fail open with lookup_unavailable within timeoutMs.
      const t0 = Date.now();
      const timedOut = await callStamp('slow@acme.example');
      expect(Date.now() - t0).toBeLessThan(1_000);
      expect(timedOut).toEqual({ stamped: false, reason: 'lookup_unavailable', mime: HTML_MIME });

      // Health endpoint over real TCP socket.
      const health = await (await fetch(`${relayUrl}/health`)).json();
      expect(health).toMatchObject({ ok: true, stamped: 1, skipped: 1, errors: 2, cacheSize: 2 });
    } finally {
      await relay.close();
      mockGalley.closeAllConnections();
      mockGalley.close();
    }
  });

  it('supports POST /stamp/batch up to 50 messages and rejects >50', async () => {
    let resolverCalls = 0;
    const relay = createRelayServer({
      secret: RELAY_SECRET,
      resolveSignature: async (sender) => {
        resolverCalls++;
        if (sender === 'amara.osei@acme.example') return AMARA_SIG;
        if (sender === 'broken@acme.example') throw new Error('boom');
        return null;
      },
    });
    try {
      // Mixed batch of 4 messages (same sender coalesced/cached + no_signature + S/MIME + fail-open error).
      const mixed = await relay.app.inject({
        method: 'POST',
        url: '/stamp/batch',
        headers: { authorization: `Bearer ${RELAY_SECRET}`, 'content-type': 'application/json' },
        payload: {
          messages: [
            { rawMime: HTML_MIME, senderEmail: 'amara.osei@acme.example' },
            { rawMime: HTML_MIME, senderEmail: 'nobody@acme.example' },
            { rawMime: SMIME_SIGNED, senderEmail: 'amara.osei@acme.example' },
            { rawMime: HTML_MIME, senderEmail: 'broken@acme.example' },
          ],
        },
      });
      expect(mixed.statusCode).toBe(200);
      const { results } = mixed.json();
      expect(results).toHaveLength(4);
      expect(results[0].stamped).toBe(true);
      expect(results[1]).toEqual({ stamped: false, reason: 'no_signature', mime: HTML_MIME });
      expect(results[2]).toEqual({ stamped: false, reason: 'signed_or_encrypted', mime: SMIME_SIGNED });
      expect(results[3]).toEqual({ stamped: false, reason: 'lookup_unavailable', mime: HTML_MIME });
      // amara was coalesced into a single resolver call!
      expect(resolverCalls).toBe(3);

      // Exactly 50 messages succeeds.
      const fifty = await relay.app.inject({
        method: 'POST',
        url: '/stamp/batch',
        headers: { authorization: `Bearer ${RELAY_SECRET}`, 'content-type': 'application/json' },
        payload: { messages: Array.from({ length: 50 }, () => ({ rawMime: HTML_MIME, senderEmail: 'amara.osei@acme.example' })) },
      });
      expect(fifty.statusCode).toBe(200);
      expect(fifty.json().results).toHaveLength(50);
      expect(fifty.json().results.every((x: any) => x.stamped === true)).toBe(true);

      // 51 messages rejected with 400.
      const fiftyOne = await relay.app.inject({
        method: 'POST',
        url: '/stamp/batch',
        headers: { authorization: `Bearer ${RELAY_SECRET}`, 'content-type': 'application/json' },
        payload: { messages: Array.from({ length: 51 }, () => ({ rawMime: HTML_MIME })) },
      });
      expect(fiftyOne.statusCode).toBe(400);
    } finally {
      await relay.close();
    }
  });
});
