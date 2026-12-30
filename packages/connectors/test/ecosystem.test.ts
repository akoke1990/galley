import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DIALECTS, type Package } from '@galley/compiler';
import {
  ConnectorError,
  PRACTICE_RESULTS,
  PROVIDERS,
  SANDBOX_ECOSYSTEM,
  SANDBOX_MAILGUN,
  adfToText,
  chatConnector,
  clearTokenCache,
  emailConnector,
  formatSlackBlocks,
  formatTeamsCard,
  gmail,
  mailboxConnector,
  renderVendorConnector,
  sandboxConfig,
  startSandbox,
  testSendConnector,
  verifyConnection,
  verifyLlmConnection,
  workConnector,
  type ChatNotificationInput,
  type ConnectionConfig,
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
const pkg = (copy = 'Héllo & welcome'): Package => ({
  target: 'braze',
  subject: `Subject ${copy}`,
  preheader: 'Preheader text',
  text: `Plain ${copy}`,
  companions: [],
  html: `<!DOCTYPE html>\n<html lang="en"><head><style>p{margin:0}</style></head><body style="margin:0">\n<p>${copy}</p>\n</body></html>\n`,
});
const fails = async (p: Promise<unknown>): Promise<ConnectorError> => {
  try { await p; } catch (e) { expect(e).toBeInstanceOf(ConnectorError); return e as ConnectorError; }
  throw new Error('expected ConnectorError');
};

describe('modern ESP connectors', () => {
  const MODERN = ['klaviyo', 'resend'] as const;

  describe.each(MODERN)('%s', (p) => {
    it('creates draft, reads back, updates in place, and never sends', async () => {
      const c = emailConnector(cfg(p)), name = `Modern Campaign ${++seq}`;
      const pre = await c.preflight(pkg());
      expect(pre.missing).toEqual([]);
      const made = await c.deploy({ name, package: pkg() });
      expect(made).toMatchObject({ status: 'created', externalId: expect.any(String) });

      const got = await c.read(made.externalId);
      expect(got.name).toBe(name);
      expect(got.html).toContain('<p>Héllo & welcome</p>');
      if (p !== 'klaviyo') expect(got.subject).toBe('Subject Héllo & welcome');

      const upd = await c.deploy({ name, package: pkg('Updated'), externalId: made.externalId });
      expect(upd).toMatchObject({ status: 'updated', externalId: made.externalId });
      const again = await c.read(made.externalId);
      expect(again.html).toContain('<p>Updated</p>');
      expect(again.html).not.toContain('Héllo');
      if (p !== 'klaviyo') expect(again.subject).toBe('Subject Updated');

      // Confirm draft state and zero accidental sends.
      const st = await state(p);
      expect(st.sent ?? []).toEqual([]);
      if (p === 'resend') expect(st.items.find((x: any) => x.id === made.externalId)?.status).toBe('draft');
    });

    it('rejects bad credentials without leaking secrets and fails on unknown id', async () => {
      const bad = cfg(p), secret = 'super-secret-leak-991';
      for (const k of Object.keys(bad.credentials)) bad.credentials[k] = secret;
      const err = await fails(emailConnector(bad).deploy({ name: 'Bad', package: pkg() }));
      expect(err.provider).toBe(p);
      expect(err.status).toBe(401);
      expect(JSON.stringify(err) + err.message + err.stack).not.toContain(secret);
      expect((await fails(emailConnector(cfg(p)).read('missing-999999'))).status).toBe(404);
    });
  });
});

describe('test-send adapters', () => {
  const SENDERS = ['resend', 'mailgun', 'smtp'] as const;

  describe.each(SENDERS)('%s', (p) => {
    it('sends a test email and records delivery in sandbox', async () => {
      const c = testSendConnector(cfg(p));
      const before = ((await state(p)).sent ?? []).length;
      const res = await c.sendTest({
        to: ['qa1@acme.example', 'qa2@acme.example'],
        subject: `Test send via ${p}`,
        html: '<p>Preview body</p>',
        text: 'Preview body',
        replyTo: 'reply@acme.example',
      });
      expect(res).toMatchObject({ provider: p, accepted: ['qa1@acme.example', 'qa2@acme.example'], messageId: expect.any(String) });
      expect(res.messageId.length).toBeGreaterThan(0);
      const sent = (await state(p)).sent as any[];
      expect(sent.length).toBe(before + 1);
      expect(sent.at(-1).subject).toBe(`Test send via ${p}`);
    });

    it('rejects empty recipients and bad credentials without leaking secrets', async () => {
      const c = testSendConnector(cfg(p));
      expect((await fails(c.sendTest({ to: [], subject: 'X', html: '<p>x</p>' }))).vendorCode).toBe('VALIDATION');
      const bad = cfg(p), secret = 'bad-test-send-secret-77';
      for (const k of Object.keys(bad.credentials)) bad.credentials[k] = secret;
      const err = await fails(testSendConnector(bad).sendTest({ to: ['a@b.example'], subject: 'X', html: '<p>x</p>' }));
      expect(err.status).toBe(401);
      expect(JSON.stringify(err) + err.message).not.toContain(secret);
    });
  });

  it('smtp supports HTTP Basic auth in addition to Bearer token', async () => {
    const c = testSendConnector(cfg('smtp', { credentials: { username: 'sandbox', password: SANDBOX_ECOSYSTEM.smtpKey } }));
    const res = await c.sendTest({ to: ['basic@acme.example'], subject: 'Basic SMTP', html: '<p>Hi</p>' });
    expect(res.provider).toBe('smtp');
    expect(res.accepted).toEqual(['basic@acme.example']);
  });
});

describe('results: how many people each message reached', () => {
  const REPORTS = ['braze', 'klaviyo', 'resend', 'mailgun'] as const;
  const ask = (p: ProviderId, ids: string[]) => emailConnector(cfg(p)).pullMetrics!(ids);

  it.each(REPORTS)('%s gives every message its own numbers, in the order asked', async (p) => {
    expect(await ask(p, ['practice-b', 'practice-a'])).toEqual([PRACTICE_RESULTS['practice-b'], PRACTICE_RESULTS['practice-a']]);
    const mine = { sent: 4200, opens: 2100, clicks: 631, unsubscribes: 13, bounces: 18 }, id = `mine-${p}`;
    await post(`/_provision/${p}`, { collection: 'metrics', item: { name: id, ...mine } });
    expect(await ask(p, [id, 'practice-a'])).toEqual([mine, PRACTICE_RESULTS['practice-a']]);
  });

  // Each reply says everything except how many people clicked.
  const NO_CLICKS: Record<(typeof REPORTS)[number], unknown[]> = {
    braze: [{ message: 'success', data: [{ time: '2026-12-01', messages: { email: [{ variation_api_id: 'v', sent: 10, unique_opens: 4, clicks: 9, unsubscribes: 0, bounces: 0 }] } }] }],
    klaviyo: [{ data: [{ id: 'M1' }] }, { data: { attributes: { results: [{ groupings: { campaign_id: 'x', send_channel: 'email' }, statistics: { recipients: 10, opens_unique: 4, clicks: 9, unsubscribe_uniques: 0, bounced: 0 } }] } } }],
    resend: [{ object: 'metrics', totals: { sent: 10, unique_opened: 4, clicked: 9, unsubscribed: 0, bounced: 0 } }],
    mailgun: [{ items: [{ dimensions: [{ dimension: 'tag', value: 'x' }], metrics: { accepted_count: 10, unique_opened_count: 4, clicked_count: 9, unsubscribed_count: 0, bounced_count: 0 } }] }],
  };
  it.each(REPORTS)('%s: a count that is missing is refused, never read as zero', async (p) => {
    await post(`/_fault/${p}`, NO_CLICKS[p].map((body) => ({ status: 200, body })));
    expect(await fails(ask(p, ['x']))).toMatchObject({ vendorCode: 'NO_COUNT', message: expect.stringContaining('left out') });
  });
  it.each(['braze', 'klaviyo', 'mailgun'] as const)('%s: a message that was never sent is an error', async (p) => { expect((await fails(ask(p, ['practice-a', 'never-sent']))).message).toMatch(/never-sent|Invalid campaign/); });
  it('Resend answers with zeros for a broadcast that was never sent', async () => { expect(await ask('resend', ['never-sent'])).toEqual([{ sent: 0, opens: 0, clicks: 0, unsubscribes: 0, bounces: 0 }]); });

  it('asks the way each platform documents, and Klaviyo only once for all versions', async () => {
    const seen: { method: string; url: string; body: any }[] = [], replies: Record<string, unknown> = {
      '/campaigns/data_series': { data: [{ messages: { email: [{ variation_api_id: 'v1', sent: 5, unique_opens: 2, unique_clicks: 1, unsubscribes: 0, bounces: 0 }, { variation_api_id: 'v2', sent: 7, unique_opens: 3, unique_clicks: 2, unsubscribes: 0, bounces: 0 }] } }] },
      '/api/metrics': { data: [{ id: 'M1' }] },
      '/api/campaign-values-reports': { data: { attributes: { results: ['a', 'b', 'c'].flatMap((id) => [{ groupings: { campaign_id: id, send_channel: 'email' }, statistics: { recipients: 5, opens_unique: 2, clicks_unique: 1, unsubscribe_uniques: 0, bounced: 0 } }, { groupings: { campaign_id: id, send_channel: 'sms' }, statistics: { recipients: 900 } }]) } } },
      '/emails/metrics': { totals: { sent: 5, unique_opened: 2, unique_clicked: 1, unsubscribed: 0, bounced: 0 } },
      '/v1/analytics/metrics': { items: [{ dimensions: [{ dimension: 'tag', value: 'spring-a' }], metrics: { accepted_count: 5, unique_opened_count: 2, unique_clicked_count: 1, unsubscribed_count: 0, bounced_count: 0 } }] },
    };
    const srv = http.createServer((q, r) => { let b = ''; q.on('data', (d) => { b += d; }); q.on('end', () => { seen.push({ method: q.method!, url: q.url!, body: b ? JSON.parse(b) : undefined }); r.setHeader('content-type', 'application/json'); r.end(JSON.stringify(replies[q.url!.split('?')[0]!] ?? {})); }); });
    await new Promise<void>((ok) => { srv.listen(0, '127.0.0.1', ok); });
    try {
      const at = { baseUrl: `http://127.0.0.1:${(srv.address() as AddressInfo).port}` }, run = (p: ProviderId, ids: string[]) => { seen.length = 0; return emailConnector(cfg(p, at)).pullMetrics!(ids); };
      expect((await run('braze', ['camp:v2']))[0]).toMatchObject({ sent: 7, clicks: 2 });
      expect(seen).toEqual([{ method: 'GET', url: '/campaigns/data_series?campaign_id=camp&length=100', body: undefined }]);
      expect(await run('klaviyo', ['a', 'b', 'c'])).toHaveLength(3);
      expect(seen.map((x) => `${x.method} ${x.url}`)).toEqual(['GET /api/metrics', 'POST /api/campaign-values-reports']);
      expect(seen[1]!.body.data.attributes).toEqual({ statistics: ['recipients', 'opens_unique', 'clicks_unique', 'unsubscribe_uniques', 'bounced'], timeframe: { key: 'last_365_days' }, conversion_metric_id: 'M1', filter: 'contains-any(campaign_id,["a","b","c"])' });
      await run('resend', ['b-1']);
      expect(seen[0]!.url).toMatch(/^\/emails\/metrics\?broadcast_id=b-1&metrics=sent,unique_opened,unique_clicked,unsubscribed,bounced&start_date=\d{4}-\d\d-\d\d$/);
      await run('mailgun', ['spring-a']);
      expect(seen[0]).toMatchObject({ method: 'POST', url: '/v1/analytics/metrics', body: { duration: '90d', dimensions: ['tag'], filter: { AND: [{ attribute: 'domain', comparator: '=', values: [{ value: SANDBOX_MAILGUN.domain }] }, { attribute: 'tag', comparator: '=', values: [{ value: 'spring-a' }] }] } } });
      expect((await fails(run('klaviyo', ['x"),equals(a,"b']))).vendorCode).toBe('VALIDATION'); expect(seen).toEqual([]);
    } finally { srv.close(); }
  });

  it('is offered only by platforms that count people, and every email platform has its own template syntax', () => {
    const email = Object.values(PROVIDERS).filter((p) => p.kind === 'email');
    for (const p of email) expect(Boolean(emailConnector(cfg(p.id)).pullMetrics), p.id).toBe(Boolean(p.results));
    expect(email.filter((p) => p.results).map((p) => p.id).sort()).toEqual([...REPORTS].sort());
    expect(email.map((p) => p.id).sort()).toEqual([...DIALECTS].sort());
  });
});

describe('modern work connectors (Jira & Linear)', () => {
  it('jira: extracts ADF and plain-text briefs, posts ADF comments, and supports Bearer auth', async () => {
    const c = workConnector(cfg('jira'));
    const adfBrief = await c.getBrief('MKT-101');
    expect(adfBrief.id).toBe('MKT-101');
    expect(adfBrief.title).toBe('Q4 Advisory Check-In email');
    expect(adfBrief.text).toContain('Campaign: Q4 Advisory Check-In');
    expect(adfBrief.text).toContain('- Target: High Net Worth & Mass Affluent');
    expect(adfBrief.text).toContain('Book a review (https://www.acme.example/q4-checkin)');
    expect(adfBrief.url).toContain('/browse/MKT-101');

    const plainBrief = await c.getBrief('MKT-102');
    expect(plainBrief.text).toContain('https://www.acme.example/hours');

    await c.comment('MKT-101', 'Draft ready for legal review.\n\nPreview link attached.');
    const comments = (await state('jira')).comments as any[];
    expect(comments.at(-1).body).toMatchObject({ type: 'doc', version: 1 });
    expect(JSON.stringify(comments.at(-1).body)).toContain('Draft ready for legal review.');

    // Bearer token auth (no email) also works.
    const bearerJira = workConnector(cfg('jira', { credentials: { apiToken: SANDBOX_ECOSYSTEM.jiraToken } }));
    expect((await bearerJira.getBrief('MKT-101')).id).toBe('MKT-101');

    expect((await fails(c.getBrief('NOPE-404'))).status).toBe(404);
    const badErr = await fails(workConnector(cfg('jira', { credentials: { email: 'x@y.z', apiToken: 'wrong-jira-secret-11' } })).getBrief('MKT-101'));
    expect(badErr.status).toBe(401);
    expect(badErr.message).not.toContain('wrong-jira-secret-11');
  });

  it('adfToText handles ordered lists, mentions, inlineCards, tables, and hardBreaks', () => {
    const doc = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'mention', attrs: { text: '@maya' } }, { type: 'text', text: ' check ' }, { type: 'inlineCard', attrs: { url: 'https://acme.example/brief' } }, { type: 'hardBreak' }, { type: 'text', text: 'line 2' }] },
        { type: 'orderedList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'First' }] }] }, { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Second' }] }] }] },
      ],
    };
    const out = adfToText(doc);
    expect(out).toContain('@maya check https://acme.example/brief\nline 2');
    expect(out).toContain('1. First\n2. Second');
  });

  it('linear: reads brief by identifier or UUID, posts comments, and handles errors', async () => {
    const c = workConnector(cfg('linear'));
    const byKey = await c.getBrief('MKT-42');
    expect(byKey).toMatchObject({
      id: 'MKT-42',
      title: 'Spring IRA Contribution Reminder',
      url: 'https://linear.app/acme/issue/MKT-42/spring-ira-contribution-reminder',
    });
    expect(byKey.text).toContain('https://www.acme.example/ira');

    const uuid = '11111111-1111-4111-8111-111111111142';
    expect((await c.getBrief(uuid)).id).toBe('MKT-42');

    await c.comment('MKT-42', 'Galley draft approved by compliance.');
    await c.comment(uuid, 'Deployed to HubSpot.');
    const comments = (await state('linear')).comments as any[];
    expect(comments.map((x) => x.body)).toContain('Galley draft approved by compliance.');
    expect(comments.map((x) => x.body)).toContain('Deployed to HubSpot.');

    expect((await fails(c.getBrief('MKT-9999'))).status).toBe(404);
    const badErr = await fails(workConnector(cfg('linear', { credentials: { apiKey: 'lin_api_wrong_secret_99' } })).getBrief('MKT-42'));
    expect(badErr.status).toBe(401);
    expect(badErr.message).not.toContain('lin_api_wrong_secret_99');
  });
});

describe('chat connectors (Slack & Microsoft Teams)', () => {
  const sample: ChatNotificationInput = {
    kind: 'review_requested',
    title: 'Q4 Wealth Review ready for compliance',
    summary: 'Maya Chen requested legal & compliance approval.',
    url: 'https://galley.acme.example/emails/em_123',
    fields: [
      { label: 'Library', value: 'Wealth Management' },
      { label: 'Audiences', value: 'HNW, Mass Affluent' },
    ],
    actions: [
      { label: 'Review Email', url: 'https://galley.acme.example/emails/em_123/review' },
      { label: 'Blocked Link', url: 'javascript:alert(1)' },
    ],
  };

  it('formats Slack Block Kit payloads cleanly and strips unsafe URLs', () => {
    const out = formatSlackBlocks(sample);
    expect(out.text).toContain('Review requested');
    expect(out.blocks[0]).toMatchObject({ type: 'header', text: { type: 'plain_text', text: sample.title } });
    expect(out.blocks[2]).toMatchObject({
      type: 'section',
      fields: [
        { type: 'mrkdwn', text: '*Library*\nWealth Management' },
        { type: 'mrkdwn', text: '*Audiences*\nHNW, Mass Affluent' },
      ],
    });
    const actionsBlock = out.blocks[3] as { type: string; elements: { text: { text: string }; url: string; style?: string }[] };
    expect(actionsBlock.type).toBe('actions');
    expect(actionsBlock.elements.map((e) => e.url)).toEqual([
      'https://galley.acme.example/emails/em_123',
      'https://galley.acme.example/emails/em_123/review',
    ]);
    expect(actionsBlock.elements[0]!.style).toBe('primary');
  });

  it('formats Microsoft Teams Adaptive Card 1.4 payloads with FactSet and OpenUrl ActionSet', () => {
    const card = formatTeamsCard({ ...sample, kind: 'signature_drift' }) as any;
    expect(card.type).toBe('message');
    expect(card.attachments).toHaveLength(1);
    expect(card.attachments[0].contentType).toBe('application/vnd.microsoft.card.adaptive');
    const content = card.attachments[0].content;
    expect(content).toMatchObject({ type: 'AdaptiveCard', version: '1.4' });
    const factSet = content.body.find((b: any) => b.type === 'FactSet');
    expect(factSet.facts).toEqual([
      { title: 'Library', value: 'Wealth Management' },
      { title: 'Audiences', value: 'HNW, Mass Affluent' },
    ]);
    const actionSet = content.body.find((b: any) => b.type === 'ActionSet');
    expect(actionSet.actions).toEqual([
      { type: 'Action.OpenUrl', title: 'Open in Galley', url: 'https://galley.acme.example/emails/em_123' },
      { type: 'Action.OpenUrl', title: 'Review Email', url: 'https://galley.acme.example/emails/em_123/review' },
    ]);
  });

  it('delivers Slack notifications via Incoming Webhook and Bot API chat.postMessage', async () => {
    const hook = chatConnector(cfg('slack'));
    expect(await hook.notify(sample)).toEqual({ ok: true, status: 200 });

    const bot = chatConnector({
      provider: 'slack',
      baseUrl: `${sb.url}/slack`,
      credentials: { botToken: SANDBOX_ECOSYSTEM.slackBotToken },
      settings: { channel: 'C01REVIEW' },
    });
    expect(await bot.notify({ ...sample, kind: 'review_approved' })).toEqual({ ok: true, status: 200 });

    const msgs = (await state('slack')).messages as any[];
    expect(msgs.some((m) => m.mode === 'webhook' && Array.isArray(m.blocks))).toBe(true);
    expect(msgs.some((m) => m.mode === 'api' && m.channel === 'C01REVIEW')).toBe(true);

    // Bot token without channel fails at construction.
    expect(() => chatConnector({ provider: 'slack', baseUrl: `${sb.url}/slack`, credentials: { botToken: 'xoxb-123' }, settings: {} })).toThrow(/channel/i);
    // Bad bot token surfaces Slack ok:false error without leaking token.
    const badBot = chatConnector({ provider: 'slack', baseUrl: `${sb.url}/slack`, credentials: { botToken: 'xoxb-bad-secret-777' }, settings: { channel: 'C1' } });
    const err = await fails(badBot.notify(sample));
    expect(err.vendorCode).toBe('invalid_auth');
    expect(err.message).not.toContain('xoxb-bad-secret-777');
  });

  it('delivers Microsoft Teams Adaptive Card notifications', async () => {
    const t = chatConnector(cfg('teams'));
    expect(await t.notify({ ...sample, kind: 'rollout_complete' })).toEqual({ ok: true, status: 200 });
    const msgs = (await state('teams')).messages as any[];
    expect(msgs.at(-1).attachments[0].content.version).toBe('1.4');
  });

  it('never repeats a webhook address, even when the platform does', async () => {
    const echo = http.createServer((q, r) => { r.statusCode = 404; r.end(`no_service: http://${q.headers.host}${q.url} (${q.url})`); });
    await new Promise<void>((ok) => echo.listen(0, '127.0.0.1', ok));
    try {
      for (const provider of ['slack', 'teams'] as const) {
        const err = await fails(chatConnector({ provider, baseUrl: `http://127.0.0.1:${(echo.address() as AddressInfo).port}/services/T0/B0/s3cr3t?sig=abc`, credentials: {}, settings: {} }).notify(sample));
        expect(err.message).toContain('no_service: [redacted]');
        expect(err.message).not.toMatch(/s3cr3t|sig=abc/);
      }
    } finally { echo.close(); }
  });
});

describe('real-device render vendors (Litmus & Email on Acid)', () => {
  describe.each(['litmus', 'eoa'] as const)('%s', (p) => {
    it('submits HTML previews, polls captures, handles status transitions and bad credentials', async () => {
      const c = renderVendorConnector(cfg(p));
      const submitted = await c.submit({
        name: 'Q4 Check-In',
        subject: 'Your Q4 review',
        html: '<html><body><p>Hello</p></body></html>',
        clients: ['gmail_web', 'outlook_win_2021'],
      });
      expect(submitted).toMatchObject({ testId: expect.any(String), status: 'queued', previewUrl: expect.stringMatching(/^https:\/\//) });

      const done = await c.status(submitted.testId);
      expect(done.status).toBe('done');
      expect(done.captures).toHaveLength(2);
      expect(done.captures.map((x) => x.client)).toEqual(['gmail_web', 'outlook_win_2021']);
      expect(done.captures[0]!.imageUrl).toMatch(/\.png$/);

      await post(`/${p}/_set_status/${submitted.testId}`, { status: 'processing' });
      expect((await c.status(submitted.testId)).status).toBe('running');

      await post(`/${p}/_set_status/${submitted.testId}`, { status: 'failed' });
      expect((await c.status(submitted.testId)).status).toBe('failed');

      expect((await fails(c.status('missing-test-id'))).status).toBe(404);

      const bad = cfg(p), secret = 'render-secret-888';
      for (const k of Object.keys(bad.credentials)) bad.credentials[k] = secret;
      const err = await fails(renderVendorConnector(bad).submit({ name: 'X', subject: 'X', html: '<p>x</p>' }));
      expect(err.status).toBe(401);
      expect(JSON.stringify(err) + err.message).not.toContain(secret);
    });
  });
});

describe('Gmail multi-alias support', () => {
  const A = 'amara.osei@acme.example', B = 'felix.brandt@acme.example';

  it('lists primary and secondary aliases (including verification status) and writes alias independently of primary', async () => {
    await post('/gmail/_alias', { email: A, sendAsEmail: 'wealth.desk@acme.example', verificationStatus: 'pending' });
    const g = gmail(cfg('gmail'));
    const aliases = await g.listAliases(A);
    expect(aliases).toEqual(expect.arrayContaining([
      expect.objectContaining({ address: A, isPrimary: true, verified: true }),
      expect.objectContaining({ address: `alias.${A}`, isPrimary: false, verified: true }),
      expect.objectContaining({ address: 'wealth.desk@acme.example', isPrimary: false, verified: false }),
    ]));

    // Primary signature stays unchanged when writing an alias.
    const primaryBefore = await g.read(A);
    const updatedAlias = await g.writeAlias(A, `alias.${A}`, '<p style="color:#123456">Alias Signature</p>');
    expect(updatedAlias.address).toBe(`alias.${A}`);
    expect(updatedAlias.html).toContain('Alias Signature');
    expect(updatedAlias.html).toContain('rgb(18, 52, 86)');
    expect(await g.read(A)).toEqual(primaryBefore);

    // Also exposed via mailboxConnector factory.
    const mb = mailboxConnector(cfg('gmail'));
    expect(await mb.listAliases!(A)).toHaveLength(aliases.length);

    // Cross-user isolation: Amara cannot write Felix's address.
    expect((await fails(g.writeAlias(A, B, '<b>nope</b>'))).status).toBe(404);
  });
});

describe('live connection verifier (verifyConnection & verifyLlmConnection)', () => {
  it('reports auth failure without leaking secrets and blocks private/non-HTTPS endpoints', async () => {
    const secret = 'verify-top-secret-4242';
    const bad = await verifyConnection(cfg('braze', { credentials: { apiKey: secret } }));
    expect(bad.ok).toBe(false);
    expect(bad.detail).not.toContain(secret);

    const httpBlocked = await verifyConnection(cfg('klaviyo', { baseUrl: 'http://a.klaviyo.com' }));
    expect(httpBlocked.ok).toBe(false);
    expect(httpBlocked.detail).toMatch(/https/i);

    const ssrfBlocked = await verifyConnection(cfg('klaviyo', { baseUrl: 'https://169.254.169.254' }));
    expect(ssrfBlocked.ok).toBe(false);
  });

  it('verifies LLM connections (anthropic, openai, google/gemini, compatible, mock) with SSRF & secret hygiene', async () => {
    const llmServer = http.createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/v1/models/claude-sonnet-4-5' && req.headers['x-api-key'] === 'sk-ant-ok') {
        return res.end(JSON.stringify({ type: 'model', id: 'claude-sonnet-4-5' }));
      }
      if (req.headers.authorization === 'Bearer sk-openai-ok') {
        if (req.url === '/models') return res.end(JSON.stringify({ data: [{ id: 'gpt-4.1' }] }));
        if (req.url === '/models/gpt-4.1') return res.end(JSON.stringify({ object: 'model', id: 'gpt-4.1' }));
        res.statusCode = 404;
        return res.end(JSON.stringify({ error: { message: 'No such model' } }));
      }
      if (req.url === '/v1beta/models/gemini-2.5-pro' && req.headers['x-goog-api-key'] === 'gk-gemini-ok') {
        return res.end(JSON.stringify({ name: 'models/gemini-2.5-pro' }));
      }
      res.statusCode = 401;
      res.end(JSON.stringify({ error: { message: `Rejected key ${req.headers['x-api-key'] ?? req.headers.authorization ?? ''}` } }));
    });
    await new Promise<void>((ok) => llmServer.listen(0, '127.0.0.1', ok));
    const base = `http://127.0.0.1:${(llmServer.address() as AddressInfo).port}`;

    try {
      expect(await verifyLlmConnection({ provider: 'mock' })).toMatchObject({ ok: true, provider: 'mock' });
      expect(await verifyLlmConnection({ provider: 'anthropic', baseUrl: base, apiKey: 'sk-ant-ok', model: 'claude-sonnet-4-5' })).toMatchObject({ ok: true, provider: 'anthropic', model: 'claude-sonnet-4-5' });
      expect(await verifyLlmConnection({ provider: 'openai', baseUrl: base, apiKey: 'sk-openai-ok', model: 'gpt-4.1' })).toMatchObject({ ok: true, provider: 'openai', model: 'gpt-4.1' });
      expect(await verifyLlmConnection({ provider: 'google', baseUrl: base, apiKey: 'gk-gemini-ok', model: 'gemini-2.5-pro' })).toMatchObject({ ok: true, provider: 'google', model: 'gemini-2.5-pro' });
      expect(await verifyLlmConnection({ provider: 'gemini', baseUrl: base, apiKey: 'gk-gemini-ok', model: 'gemini-2.5-pro' })).toMatchObject({ ok: true, provider: 'gemini', model: 'gemini-2.5-pro' });
      expect(await verifyLlmConnection({ provider: 'compatible', baseUrl: base, apiKey: 'sk-openai-ok', model: 'gpt-4.1' })).toMatchObject({ ok: true, provider: 'compatible' });

      // Unknown model flagged cleanly.
      const missingModel = await verifyLlmConnection({ provider: 'openai', baseUrl: base, apiKey: 'sk-openai-ok', model: 'does-not-exist' });
      expect(missingModel.ok).toBe(false);
      expect(missingModel.detail).toContain('does-not-exist');

      // Bad key rejected and never echoed.
      const badKey = 'sk-secret-do-not-leak-999';
      const rejected = await verifyLlmConnection({ provider: 'anthropic', baseUrl: base, apiKey: badKey });
      expect(rejected.ok).toBe(false);
      expect(rejected.detail).not.toContain(badKey);

      // SSRF / non-HTTPS blocked.
      const ssrf = await verifyLlmConnection({ provider: 'compatible', baseUrl: 'https://169.254.169.254/v1', apiKey: 'k' });
      expect(ssrf.ok).toBe(false);
      const insecure = await verifyLlmConnection({ provider: 'compatible', baseUrl: 'http://llm.example.com/v1', apiKey: 'k' });
      expect(insecure.ok).toBe(false);
      expect(insecure.detail).toMatch(/https/i);
    } finally {
      llmServer.closeAllConnections();
      llmServer.close();
    }
  });
});
