import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRelayServer } from '@galley/connectors';
import { hashToken, newToken } from '../src/crypto.js';
import { addSignatureSamples } from '../src/db/demo-signatures.js';
import { t } from '../src/db/index.js';
import { GENESIS, entryHash } from '../src/services/audit.js';
import { world, type Call, type World } from './helpers.js';

const RELAY_API_TOKEN = 'galley-v3-test-relay-token-0123456789abcdef';
const RELAY_SECRET = 'relay-ingress-secret-0123456789abcdef';

let w: World;
let admin: Call, brand: Call, marketer: Call, lead: Call, reviewer: Call, legal: Call, viewer: Call;
let sigId: string;

const box = async (path: string, body?: unknown) => {
  const r = await fetch(`${w.sandbox}${path}`, body === undefined ? {} : {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return r.json() as Promise<any>;
};

const settled = async (id: string) => {
  for (let i = 0; i < 400; i++) {
    const r = (await brand('GET', `/v1/signatures/rollouts/${id}`)).body.data;
    if (r.status === 'done') return r;
    await new Promise((ok) => setTimeout(ok, 25));
  }
  throw new Error('Rollout did not finish.');
};

const dayOffset = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

beforeAll(async () => {
  w = await world({ campaigns: true, listen: true, relayApiToken: RELAY_API_TOKEN });
  const added = await addSignatureSamples(w.d);
  expect(added).toMatchObject({ added: true, approved: true });
  sigId = added.signatureId!;
  [admin, brand, marketer, lead, reviewer, legal, viewer] = await Promise.all(
    ['admin', 'brand', 'marketer', 'lead', 'reviewer', 'legal', 'viewer'].map((u) => w.as(u)),
  ) as [Call, Call, Call, Call, Call, Call, Call];
}, 60_000);

afterAll(async () => {
  await w?.close();
});

describe('OpenAPI 3.1 schema and seeded v3 baseline', () => {
  it('generates valid OpenAPI 3.1 JSON containing all v3 routes and preserves exact demo counts', async () => {
    const r = await w.anon('GET', '/docs/json');
    expect(r.status).toBe(200);
    expect(r.body.openapi).toMatch(/^3\.1/);
    for (const path of [
      '/v1/emails/{id}/presence',
      '/v1/users/mentionable',
      '/v1/people/{id}/aliases',
      '/v1/relay/signature',
      '/v1/emails/{id}/render-vendor',
      '/v1/emails/{id}/render-vendor/{testId}',
      '/v1/emails/{id}/evidence',
      '/v1/evidence/check',
      '/v1/audit/anchor',
      '/v1/scheduler/sla-check',
    ]) {
      expect(r.body.paths[path], `missing OpenAPI path ${path}`).toBeDefined();
    }

    const emails = (await admin('GET', '/v1/emails?page_size=50')).body.data;
    const users = (await admin('GET', '/v1/users')).body.data;
    const people = (await brand('GET', '/v1/people?page_size=50')).body.data;
    expect(emails).toHaveLength(7);
    expect(users).toHaveLength(8);
    expect(people).toHaveLength(7);
  });
});

describe('Real-Time Presence & @mention Threads', () => {
  it('tracks heartbeats, lists active users, removes on DELETE, and streams live SSE presence updates', async () => {
    const emailId = w.seeded.emails.review!;

    const hb1 = await marketer('POST', `/v1/emails/${emailId}/presence`, { tab: 'edit' });
    expect(hb1.status).toBe(200);
    expect(hb1.body.data.active).toHaveLength(1);
    expect(hb1.body.data.active[0]).toMatchObject({ role: 'marketer', tab: 'edit' });

    const hb2 = await reviewer('POST', `/v1/emails/${emailId}/presence`, { tab: 'review' });
    expect(hb2.status).toBe(200);
    expect(hb2.body.data.active).toHaveLength(2);

    const list = await viewer('GET', `/v1/emails/${emailId}/presence`);
    expect(list.status).toBe(200);
    expect(list.body.data.active).toHaveLength(2);

    // Live SSE check over real listening socket
    const login = await fetch(`${w.d.env.API_URL}/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:4700' },
      body: JSON.stringify({ email: 'viewer@acme.example', password: 'galley-demo' }),
    });
    const cookie = login.headers.get('set-cookie')?.split(';')[0] ?? '';
    const ac = new AbortController();
    const sseRes = await fetch(`${w.d.env.API_URL}/v1/emails/${emailId}/presence`, {
      headers: { accept: 'text/event-stream', cookie },
      signal: ac.signal,
    });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get('content-type')).toContain('text/event-stream');

    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    const firstChunk = await reader.read();
    const firstText = decoder.decode(firstChunk.value);
    expect(firstText).toContain('event: presence');
    expect(firstText).toContain('"active"');

    // Removing marketer broadcasts an SSE update
    const left = await marketer('DELETE', `/v1/emails/${emailId}/presence`);
    expect(left.status).toBe(200);
    expect(left.body.data.active).toHaveLength(1);
    expect(left.body.data.active[0].role).toBe('brand_reviewer');

    const secondChunk = await reader.read();
    const secondText = decoder.decode(secondChunk.value);
    expect(secondText).toContain('event: presence');
    expect(secondText).not.toContain('"marketer"');

    // Signing out ends it. The stream would otherwise go on for as long as the tab is open.
    w.d.liveCheckMs = 50; const later = await fetch(`${w.d.env.API_URL}/v1/emails/${emailId}/presence`, { headers: { accept: 'text/event-stream', cookie } }), open = later.body!.getReader(); await open.read();
    expect(decoder.decode((await open.read()).value)).toBe(': keepalive\n\n');
    await fetch(`${w.d.env.API_URL}/v1/auth/logout`, { method: 'POST', headers: { cookie, origin: 'http://localhost:4700' } });
    const ended = async () => { for (;;) if ((await open.read()).done) return true; }; expect(await Promise.race([ended(), new Promise((ok) => setTimeout(() => ok(false), 3000))])).toBe(true); delete w.d.liveCheckMs;

    ac.abort();
    await reviewer('DELETE', `/v1/emails/${emailId}/presence`);
  });

  it('lists mentionable users for marketers/reviewers, parses @Name/@"Full Name"/@email in comments, audits mentions, and dispatches comment_mention', async () => {
    const emailId = w.seeded.emails.review!;

    // Marketer and viewer can read mentionable users even without user.manage
    const mUsers = await marketer('GET', '/v1/users/mentionable');
    expect(mUsers.status).toBe(200);
    expect(mUsers.body.data).toHaveLength(8);
    expect((await viewer('GET', '/v1/users/mentionable')).status).toBe(200);

    const legalUser = mUsers.body.data.find((u: any) => u.role === 'legal_reviewer');
    const brandUser = mUsers.body.data.find((u: any) => u.role === 'brand_reviewer');
    const leadUser = mUsers.body.data.find((u: any) => u.role === 'marketing_lead');
    expect(legalUser && brandUser && leadUser).toBeTruthy();

    // Subscribe Slack channel to comment_mention
    const ch = await admin('POST', '/v1/notifications/channels', {
      connection_id: w.seeded.connections.slack!,
      events: ['comment_mention', 'review_requested', 'signature_drift'],
    });
    expect(ch.status).toBe(201);
    try {
      const slackBefore = ((await box('/_state/slack')).messages ?? []).length;

      const firstToken = leadUser.name.split(' ')[0];
      const posted = await marketer('POST', `/v1/emails/${emailId}/comments`, {
        body: `Please review @${legalUser.email} and @"${brandUser.name}" plus @${firstToken} (not support@acme.example).`,
      });
      expect(posted.status).toBe(201);
      const mentionedIds = (posted.body.data.mentions as any[]).map((x) => x.id).sort();
      expect(mentionedIds).toEqual([legalUser.id, brandUser.id, leadUser.id].sort());

      // Audit entry records mentions
      const audits = (await admin('GET', `/v1/audit?target_id=${emailId}&action=comment.added`)).body.data;
      expect(audits[0].data.mentions).toHaveLength(3);

      // Wait briefly for non-blocking Slack notification dispatch
      await new Promise((r) => setTimeout(r, 150));
      const slackAfter = ((await box('/_state/slack')).messages ?? []).length;
      expect(slackAfter).toBeGreaterThan(slackBefore);
    } finally {
      await admin('DELETE', `/v1/notifications/channels/${ch.body.data.id}`);
    }
  });
});

describe('SchedulerService (SLA Check + Deduplication + Scheduled Signature Sync + Repeatable Jobs)', () => {
  it('detects overdue review stages, deduplicates same-day reminders, and registers BullMQ repeatable jobs safely', async () => {
    const ch = await admin('POST', '/v1/notifications/channels', {
      connection_id: w.seeded.connections.slack!,
      events: ['review_requested', 'signature_drift'],
    });
    expect(ch.status).toBe(201);
    const conns = (await admin('GET', '/v1/connections')).body.data as any[];
    const bambooId = conns.find((c) => c.provider === 'bamboohr').id;

    try {
      // Backdate open review stage on seeded `market` campaign (waiting on Legal)
      const [rv] = await w.d.db.select().from(t.reviews).where(eq(t.reviews.emailId, w.seeded.emails.market!));
      expect(rv).toBeTruthy();
      const stages = await w.d.db.select().from(t.reviewStages).where(eq(t.reviewStages.reviewId, rv!.id));
      const pending = stages.find((st) => !st.decision)!;
      expect(pending).toBeTruthy();
      await w.d.db.update(t.reviewStages).set({ dueAt: new Date(Date.now() - 3 * 3600_000) }).where(eq(t.reviewStages.id, pending.id));

      // Viewer cannot trigger SLA check
      expect((await viewer('POST', '/v1/scheduler/sla-check')).status).toBe(403);

      const slackBefore = ((await box('/_state/slack')).messages ?? []).length;
      const first = await admin('POST', '/v1/scheduler/sla-check');
      expect(first.status).toBe(200);
      expect(first.body.data.checked).toBeGreaterThanOrEqual(1);
      expect(first.body.data.notified).toBe(1);
      expect(first.body.data.overdueStages.some((s: any) => s.emailId === w.seeded.emails.market && s.stageKey === pending.key)).toBe(true);

      const slackAfterFirst = ((await box('/_state/slack')).messages ?? []).length;
      expect(slackAfterFirst).toBe(slackBefore + 1);

      // Second run same day is deduplicated
      const second = await admin('POST', '/v1/scheduler/sla-check');
      expect(second.status).toBe(200);
      expect(second.body.data.notified).toBe(0);
      expect(second.body.data.overdueStages.length).toBeGreaterThanOrEqual(1);
      expect(((await box('/_state/slack')).messages ?? []).length).toBe(slackAfterFirst);

      // registerRepeatableJobs registers both schedulers on a BullMQ-compatible queue and does not crash on minimal mocks
      const registeredCalls: string[] = [];
      const reg = await w.s.scheduler.registerRepeatableJobs({
        add: async () => undefined as never,
        upsertJobScheduler: async (id: string) => {
          registeredCalls.push(id);
          return undefined as never;
        },
      });
      expect(reg.registered).toEqual(['scheduler:sla', 'scheduler:signature-sync']);
      expect(registeredCalls).toEqual(['scheduler:sla', 'scheduler:signature-sync']);
      const safeMock = await w.s.scheduler.registerRepeatableJobs(w.d.queue);
      expect(safeMock.registered).toEqual([]);

      // Scheduled signature syncs: enable with autoRollout: true BEFORE pilot rollout -> must NOT bypass pilot gate
      await brand('PUT', '/v1/signatures/sync-schedule', {
        enabled: true,
        interval_minutes: 60,
        auto_rollout: true,
        connection_ids: [bambooId],
      });
      // Ensure lastRunAt is NULL so it is immediately due
      await w.d.db.update(t.signatureSyncSchedules).set({ lastRunAt: null }).where(eq(t.signatureSyncSchedules.tenantId, w.seeded.tenantId));

      const run1 = await w.s.scheduler.runScheduledSignatureSyncs();
      expect(run1.ran).toBe(1);
      expect(run1.results[0]).toMatchObject({ tenantId: w.seeded.tenantId, checked_connections: 1, auto_rollout: { enabled: true, started: false, reason: expect.stringContaining('pilot group') } });
      expect(run1.results[0]!.total_changes).toBeGreaterThan(0);
    } finally {
      await brand('PUT', '/v1/signatures/sync-schedule', { enabled: false, interval_minutes: 360, auto_rollout: false, connection_ids: [bambooId] });
      await admin('DELETE', `/v1/notifications/channels/${ch.body.data.id}`);
    }
  });
});

describe('Event Badges, Multi-Alias Gmail Rollout, and In-VPC Relay Server Integration', () => {
  it('enforces badge guardrails, exposes active/upcoming badges on /my-signature, rejects unapproved keys (422), rolls out verified Gmail aliases, and stamps MIME via createRelayServer', async () => {
    // 1. Prohibited term in event badge is declined by guardrails
    const badBadge = await marketer('PATCH', `/v1/emails/${sigId}/content`, {
      ops: [{
        op: 'set_signature_meta',
        eventBadges: [{
          key: 'bad-badge',
          label: 'Bad',
          text: 'Guaranteed returns at Summit 2027',
        }],
      }],
    });
    expect(badBadge.status).toBe(403);

    // 2. Add one active event badge and one expired event badge to the signature
    const activeBadgeKey = 'wealth-summit-2026';
    const expiredBadgeKey = 'past-summit-2020';
    const edited = await marketer('PATCH', `/v1/emails/${sigId}/content`, {
      ops: [{
        op: 'set_signature_meta',
        eventBadges: [
          {
            key: activeBadgeKey,
            label: 'Wealth Summit 2026',
            text: 'Meet me at Acme Wealth Summit in Boston',
            url: 'https://www.acme.example/events/summit',
            from: dayOffset(-2),
            to: dayOffset(30),
          },
          {
            key: expiredBadgeKey,
            label: 'Past Event',
            text: 'Old summit event',
            from: '2020-01-01',
            to: '2020-01-10',
          },
        ],
      }],
    });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    const sigRow = edited.body.data.email;

    // Re-approve the updated signature
    expect((await marketer('POST', `/v1/emails/${sigId}/review`, { save_version: sigRow.save_version })).status).toBe(200);
    for (const approver of [lead, reviewer, legal]) {
      const dec = await approver('POST', `/v1/emails/${sigId}/review/decision`, {
        decision: 'approved',
        content_hash: sigRow.content_hash,
      });
      expect(dec.status, JSON.stringify(dec.body)).toBe(200);
    }

    // 3. Register extra verified + unverified Gmail aliases for Amara (pilot on Google)
    const people = (await brand('GET', '/v1/people?page_size=50')).body.data as any[];
    const amara = people.find((x) => x.email === 'amara.osei@acme.example');
    expect(amara).toBeTruthy();

    await box('/gmail/_alias', {
      email: 'amara.osei@acme.example',
      sendAsEmail: 'advisory@acme.example',
      verificationStatus: 'accepted',
    });
    await box('/gmail/_alias', {
      email: 'amara.osei@acme.example',
      sendAsEmail: 'pending@acme.example',
      verificationStatus: 'pending',
    });

    // Check GET /v1/people/:id/aliases
    expect((await marketer('GET', `/v1/people/${amara.id}/aliases`)).status).toBe(403);
    const aliasesRes = await brand('GET', `/v1/people/${amara.id}/aliases`);
    expect(aliasesRes.status).toBe(200);
    expect(aliasesRes.body.data.email).toBe('amara.osei@acme.example');
    expect(aliasesRes.body.data.aliases.some((a: any) => a.address === 'advisory@acme.example' && a.verified)).toBe(true);
    expect(aliasesRes.body.data.aliases.some((a: any) => a.address === 'pending@acme.example' && !a.verified)).toBe(true);

    // 4. Pilot rollout with include_aliases: true
    const pilotStart = await brand('POST', '/v1/signatures/rollouts', { audience: 'pilot', include_aliases: true });
    expect(pilotStart.status, JSON.stringify(pilotStart.body)).toBe(202);
    expect(pilotStart.body.data.includeAliases).toBe(true);
    const pilotDone = await settled(pilotStart.body.data.id);
    const amaraRes = pilotDone.results.find((r: any) => r.person.email === 'amara.osei@acme.example');
    expect(amaraRes).toMatchObject({ status: 'done', system: 'google' });
    expect(amaraRes.message).toMatch(/Also set on 2 other addresses/);

    const gmailState = await box('/_state/gmail');
    const writes = (gmailState.writes ?? []) as { email: string; address: string }[];
    expect(writes.some((x) => x.address === 'amara.osei@acme.example')).toBe(true);
    expect(writes.some((x) => x.address === 'alias.amara.osei@acme.example')).toBe(true);
    expect(writes.some((x) => x.address === 'advisory@acme.example')).toBe(true);
    expect(writes.some((x) => x.address === 'pending@acme.example')).toBe(false);

    // 5. Personal page (/v1/my-signature): toggle approved event badge, reject unapproved/expired keys with 422
    const [link] = (await brand('POST', '/v1/people/links', { ids: [amara.id] })).body.data;
    const token = link.url.split('#')[1];

    const opened = await w.anon('POST', '/v1/my-signature', { token });
    expect(opened.status).toBe(200);
    expect(opened.body.data.event_badge).toBeNull();
    expect(opened.body.data.available_badges.map((b: any) => b.key)).toEqual([activeBadgeKey]);

    // Unapproved & expired keys are refused with 422
    expect((await w.anon('PATCH', '/v1/my-signature', { token, event_badge: 'unapproved-key' })).status).toBe(422);
    expect((await w.anon('PATCH', '/v1/my-signature', { token, event_badge: expiredBadgeKey })).status).toBe(422);

    // Opt in to approved event badge -> rendered in signature HTML & audited
    const opted = await w.anon('PATCH', '/v1/my-signature', { token, event_badge: activeBadgeKey });
    expect(opted.status).toBe(200);
    expect(opted.body.data.event_badge).toBe(activeBadgeKey);
    expect(opted.body.data.signature.html).toContain('Meet me at Acme Wealth Summit in Boston');

    const badgeAudits = (await admin('GET', `/v1/audit?target_id=${amara.id}&action=employee.badge_changed`)).body.data;
    expect(badgeAudits).toHaveLength(1);
    expect(badgeAudits[0].data).toMatchObject({ from: null, to: activeBadgeKey });

    // 6. Scheduled signature sync with autoRollout: true AFTER pilot gate is satisfied triggers rollout for everyone
    const conns = (await admin('GET', '/v1/connections')).body.data as any[];
    const bambooId = conns.find((c) => c.provider === 'bamboohr').id;
    await brand('PUT', '/v1/signatures/sync-schedule', {
      enabled: true,
      interval_minutes: 60,
      auto_rollout: true,
      connection_ids: [bambooId],
    });
    await w.d.db.update(t.signatureSyncSchedules).set({ lastRunAt: null }).where(eq(t.signatureSyncSchedules.tenantId, w.seeded.tenantId));
    const autoRun = await w.s.scheduler.runScheduledSignatureSyncs();
    expect(autoRun.results[0]?.auto_rollout, JSON.stringify(autoRun)).toMatchObject({ started: true });
    await settled(autoRun.results[0]!.auto_rollout.rollout_id!);
    await brand('PUT', '/v1/signatures/sync-schedule', { enabled: false, interval_minutes: 360, auto_rollout: false, connection_ids: [bambooId] });

    // 7. In-VPC Transport Relay Lookup Endpoint (GET /v1/relay/signature) + end-to-end createRelayServer
    expect((await w.anon('GET', '/v1/relay/signature?email=amara.osei@acme.example')).status).toBe(401);
    expect((await marketer('GET', '/v1/relay/signature?email=amara.osei@acme.example')).status).toBe(403);
    expect((await w.token(RELAY_API_TOKEN)('GET', '/v1/relay/signature?email=nobody@acme.example')).status).toBe(404);

    // Works with the relay's own key and for a brand admin in the app
    const relayLookup = await w.token(RELAY_API_TOKEN)('GET', '/v1/relay/signature?email=amara.osei@acme.example&mode=full');
    expect(relayLookup.status).toBe(200);
    expect(relayLookup.body.data.marker).toBe('data-galley-sig');
    expect(relayLookup.body.data.html).toContain('Amara Osei');
    expect(relayLookup.body.data.html).toContain('Meet me at Acme Wealth Summit in Boston');

    const compactLookup = await brand('GET', '/v1/relay/signature?email=amara.osei@acme.example&mode=compact');
    expect(compactLookup.status).toBe(200);
    expect(compactLookup.body.data.html).toContain('Amara Osei');
    // This design has no reply layout, so a reply carries the whole approved signature.
    expect(compactLookup.body.data.html).toContain('Investing involves risk');

    // A service token for a brand admin
    const [client] = await w.d.db.insert(t.oauthClients).values({
      name: 'Relay OAuth Client',
      kind: 'service',
      scopes: ['signature.rollout'],
      tenantId: w.seeded.tenantId,
      ownerId: w.seeded.actors.brand!.userId,
    }).returning();
    const oauthTok = newToken('gat');
    await w.d.db.insert(t.oauthTokens).values({
      tokenHash: hashToken(oauthTok),
      kind: 'access',
      familyId: 'relay-family',
      clientId: client!.id,
      userId: w.seeded.actors.brand!.userId,
      scopes: ['signature.rollout'],
      resource: w.d.env.API_URL,
      expiresAt: new Date(Date.now() + 3600_000),
    });
    // Employee details are for people in the app and for the relay's own key. No connection's token opens them, whatever scopes it claims.
    await w.d.db.update(t.oauthTokens).set({ scopes: ['signature.rollout', 'emails:read'] }).where(eq(t.oauthTokens.tokenHash, hashToken(oauthTok)));
    const refused = await w.token(oauthTok)('GET', '/v1/relay/signature?email=amara.osei@acme.example');
    expect([refused.status, refused.body.error.code]).toEqual([403, 'INSUFFICIENT_SCOPE']);
    expect((await w.token(oauthTok)('GET', '/v1/users/mentionable')).status).toBe(403);

    // The relay's key speaks for one company. A second company on the server is never searched.
    const [other] = await w.d.db.insert(t.tenants).values({ name: 'Other Co', slug: 'other-co' }).returning();
    try {
      expect((await w.token(RELAY_API_TOKEN)('GET', '/v1/relay/signature?email=amara.osei@acme.example')).status).toBe(409);
      w.d.env.RELAY_TENANT = 'other-co';
      expect((await w.token(RELAY_API_TOKEN)('GET', '/v1/relay/signature?email=amara.osei@acme.example')).status).toBe(404);
      w.d.env.RELAY_TENANT = (await w.d.db.select().from(t.tenants).where(eq(t.tenants.id, w.seeded.tenantId)))[0]!.slug;
      expect((await w.token(RELAY_API_TOKEN)('GET', '/v1/relay/signature?email=amara.osei@acme.example')).status).toBe(200);
    } finally { delete w.d.env.RELAY_TENANT; await w.d.db.delete(t.tenants).where(eq(t.tenants.id, other!.id)); }

    // End-to-end integration with real createRelayServer pointing at the live Galley API
    const relay = createRelayServer({
      secret: RELAY_SECRET,
      galleyApiUrl: w.d.env.API_URL,
      galleyApiToken: RELAY_API_TOKEN,
      timeoutMs: 5000,
    });
    try {
      const rawMime = [
        'From: Amara Osei <amara.osei@acme.example>',
        'To: Client <client@partner.example>',
        'Subject: Quarterly review',
        'MIME-Version: 1.0',
        'Content-Type: multipart/alternative; boundary="b1"',
        '',
        '--b1',
        'Content-Type: text/plain; charset=utf-8',
        '',
        'Looking forward to our call.',
        '--b1',
        'Content-Type: text/html; charset=utf-8',
        '',
        '<html><body><p>Looking forward to our call.</p></body></html>',
        '--b1--',
        '',
      ].join('\r\n');

      const stampedRes = await relay.app.inject({
        method: 'POST',
        url: '/stamp',
        headers: { authorization: `Bearer ${RELAY_SECRET}`, 'content-type': 'application/json' },
        payload: JSON.stringify({ rawMime }),
      });
      expect(stampedRes.statusCode).toBe(200);
      const stamped = JSON.parse(stampedRes.body);
      expect(stamped.stamped).toBe(true);
      expect(stamped.mime).toContain('data-galley-sig');
      expect(stamped.mime).toContain('Meet me at Acme Wealth Summit in Boston');

      // Re-stamping the already-stamped MIME is idempotent
      const again = JSON.parse((await relay.app.inject({
        method: 'POST',
        url: '/stamp',
        headers: { authorization: `Bearer ${RELAY_SECRET}`, 'content-type': 'application/json' },
        payload: JSON.stringify({ rawMime: stamped.mime }),
      })).body);
      expect(again.stamped).toBe(false);
      expect(again.reason).toBe('already_stamped');
    } finally {
      await relay.close();
    }

    // Clear event badge cleanly
    const cleared = await w.anon('PATCH', '/v1/my-signature', { token, event_badge: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body.data.event_badge).toBeNull();
    expect(cleared.body.data.signature.html).not.toContain('Meet me at Acme Wealth Summit in Boston');
  });
});

describe('Workday, Rippling, Okta Directory Imports & Postmark Deploy / Send-Test / Sync-Metrics', () => {
  it('verifies and previews Workday, Rippling, and Okta directories without leaking sensitive HR fields', async () => {
    for (const prov of ['workday', 'rippling', 'okta'] as const) {
      const connId = w.seeded.connections[prov]!;
      expect(connId, `seeded ${prov} connection`).toBeTruthy();

      const verified = await admin('POST', `/v1/connections/${connId}/verify`);
      expect(verified.status).toBe(200);
      expect(verified.body.data).toMatchObject({ ok: true, provider: prov });

      const preview = await brand('POST', '/v1/people/imports/connection', { connection_id: connId });
      expect(preview.status, `preview ${prov}: ${JSON.stringify(preview.body)}`).toBe(200);
      expect(preview.body.data.changes.length).toBeGreaterThanOrEqual(8);
      const serialized = JSON.stringify(preview.body.data);
      expect(serialized).not.toMatch(/145000|000-00-0000|1984-05-17|14 Private Lane|private@home\.example/);
    }
  });

  it('verifies, test-sends and deploys to Postmark', async () => {
    const postmarkId = w.seeded.connections.postmark!;
    expect(postmarkId).toBeTruthy();

    const verified = await admin('POST', `/v1/connections/${postmarkId}/verify`);
    expect(verified.status).toBe(200);
    expect(verified.body.data).toMatchObject({ ok: true, provider: 'postmark' });

    // The Wealth Management header has a view-in-browser link, which Postmark has no way to fill in.
    const emailId = w.seeded.emails.deposit!;

    // Test send via Postmark
    const testSend = await marketer('POST', `/v1/emails/${emailId}/send-test`, {
      to: ['qa@acme.example'],
      connection_id: postmarkId,
    });
    expect(testSend.status, JSON.stringify(testSend.body)).toBe(200);
    expect(testSend.body.data).toMatchObject({ provider: 'postmark', accepted: ['qa@acme.example'] });

    // Preflight & Deploy approved email to Postmark
    const preflight = await marketer('POST', `/v1/emails/${emailId}/preflight`, { connection_id: postmarkId });
    expect(preflight.status).toBe(200);
    expect(preflight.body.data.missing).toEqual([]);

    const deployed = await marketer('POST', `/v1/emails/${emailId}/deploy`, { connection_id: postmarkId });
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
    expect(deployed.body.data.status).toBe('done');
    expect(deployed.body.data.externalId).toBeTruthy();

    const pmState = await box('/_state/postmark');
    expect(pmState.items.length).toBeGreaterThanOrEqual(1);
    expect((pmState.sent ?? []).length).toBeGreaterThanOrEqual(1);
  });
});

describe('Real-Device Render Vendors (Litmus & Email on Acid)', () => {
  it('submits compiled email HTML and polls screenshot captures for both Litmus and Email on Acid', async () => {
    const emailId = w.seeded.emails.review!, retail = await w.as('retail');
    expect((await retail('GET', `/v1/emails/${emailId}`)).status).toBe(404);

    for (const provider of ['litmus', 'eoa'] as const) {
      const connId = w.seeded.connections[provider]!;
      const submitted = await marketer('POST', `/v1/emails/${emailId}/render-vendor`, {
        connection_id: connId,
        clients: ['gmail_web', 'outlook_365'],
      });
      expect(submitted.status, `submit ${provider}: ${JSON.stringify(submitted.body)}`).toBe(201);
      expect(submitted.body.data).toMatchObject({
        connection_id: connId,
        provider,
      });
      expect(submitted.body.data.test_id).toBeTruthy();
      expect(submitted.body.data.preview_url).toBeTruthy();

      const polled = await marketer('GET', `/v1/emails/${emailId}/render-vendor/${submitted.body.data.test_id}?connection_id=${connId}`);
      expect(polled.status, `poll ${provider}: ${JSON.stringify(polled.body)}`).toBe(200);
      expect(polled.body.data).toMatchObject({
        connection_id: connId,
        provider,
        test_id: submitted.body.data.test_id,
        status: 'done',
      });
      expect(polled.body.data.captures).toHaveLength(2);
      expect(polled.body.data.captures[0].imageUrl).toMatch(/^https:\/\//);

      // Someone who can't open that email can't read its pictures through one of their own.
      const theirs = await retail('GET', `/v1/emails/${w.seeded.emails.deposit}/render-vendor/${submitted.body.data.test_id}?connection_id=${connId}`);
      expect([theirs.status, theirs.body.error.message]).toEqual([404, 'That test wasn’t run for this email.']);
    }

    const audits = (await admin('GET', `/v1/audit?target_id=${emailId}&action=render.vendor_submitted`)).body.data;
    expect(audits.length).toBeGreaterThanOrEqual(2);
  });
});

describe('External Audit Head Anchor', () => {
  const check = (receipt: unknown, who = admin) => who('POST', '/v1/audit/anchor/check', receipt as object);

  it('gives a receipt that can be checked later, by people who may read the log', async () => {
    for (const who of [marketer, viewer]) { expect((await who('GET', '/v1/audit/anchor')).status).toBe(403); expect((await check({}, who)).status).toBe(403); }
    const got = await admin('GET', '/v1/audit/anchor'), receipt = got.body.data;
    expect(got.status).toBe(200);
    expect(receipt).toMatchObject({ tenantId: w.seeded.tenantId, valid: true, seq: expect.any(Number), entries: receipt.seq, hash: expect.stringMatching(/^[0-9a-f]{64}$/), signature: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(receipt.seq).toBeGreaterThan(0);
    expect((await check(receipt)).body.data).toMatchObject({ genuine: true, matches: true, entries: receipt.entries, anchoredAt: receipt.anchoredAt });

    // What deploy/scripts/anchor-audit-head.sh stores.
    const stored = { schema: 'galley.audit_anchor.v1', anchored_at: '2026-12-29T00:00:00Z', source_url: 'https://galley.example', endpoint: '/v1/audit/anchor', valid: true, entries: receipt.entries, head: receipt.hash, server_tenantId: receipt.tenantId, server_seq: receipt.seq, server_anchoredAt: receipt.anchoredAt, server_signature: receipt.signature, record_sha256: 'x' };
    expect((await check(stored)).body.data).toMatchObject({ genuine: true, matches: true });

    for (const x of [{ ...receipt, entries: receipt.entries + 1 }, { ...receipt, hash: 'f'.repeat(64) }, { ...receipt, signature: '0'.repeat(64) }, { ...receipt, signature: undefined }, { ...stored, head: 'f'.repeat(64) }, { signature: 7 }, {}]) {
      const r = await check(x); expect(r.status).toBe(200); expect(r.body.data).toEqual({ genuine: false, reason: expect.stringMatching(/changed afterwards/) });
    }
  });

  it('notices a log that was rewritten from the start, which looks intact by itself', async () => {
    const receipt = (await admin('GET', '/v1/audit/anchor')).body.data, tenant = eq(t.auditLog.tenantId, w.seeded.tenantId);
    const was = await w.d.db.select().from(t.auditLog).where(tenant).orderBy(asc(t.auditLog.seq)), put = async (rows: typeof was) => {
      await w.d.db.transaction(async (tx) => { await tx.delete(t.auditLog).where(tenant); for (let i = 0; i < rows.length; i += 200) await tx.insert(t.auditLog).values(rows.slice(i, i + 200)); await tx.update(t.auditHeads).set({ seq: rows.at(-1)!.seq, hash: rows.at(-1)!.hash }).where(eq(t.auditHeads.tenantId, w.seeded.tenantId)); });
    };
    let prevHash = GENESIS;
    const forged = was.map(({ hash: _h, ...r }, i) => { const x = { ...r, ...(i === 2 ? { actorName: 'Someone Else' } : {}), prevHash }; prevHash = entryHash(x); return { ...x, hash: prevHash }; });
    await w.pool.query('alter table audit_log disable trigger all');
    try {
      await put(forged);
      expect((await admin('GET', '/v1/audit/verify')).body.data.valid, 'the forged log is consistent').toBe(true);
      expect((await check(receipt)).body.data).toMatchObject({ genuine: true, matches: false });
    } finally { await put(was); await w.pool.query('alter table audit_log enable trigger all'); }
    expect((await check(receipt)).body.data).toMatchObject({ genuine: true, matches: true, since: 0 });

    // Full audit hash chain remains 100% intact after all v3 operations
    const verifiedChain = await admin('GET', '/v1/audit/verify');
    expect(verifiedChain.status).toBe(200);
    expect(verifiedChain.body.data.valid).toBe(true);
  }, 60_000);
});
