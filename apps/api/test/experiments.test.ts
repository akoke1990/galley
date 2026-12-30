import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { h, p } from '@galley/ast';
import { PRACTICE_RESULTS } from '@galley/connectors';
import { t } from '../src/db/index.js';
import { world, type Call, type World } from './helpers.js';

/** A split test may only show what a platform reported, and may only be decided by a person. */
type Json = Record<string, any>;
let w: World, marketer: Call, retail: Call, lead: Call, n = 0;
beforeAll(async () => { w = await world({ campaigns: true }); [marketer, retail, lead] = await Promise.all(['marketer', 'retail', 'lead'].map((u) => w.as(u))) as [Call, Call, Call]; }, 60_000);
afterAll(async () => { await w?.close(); });

const draft = async () => (await marketer('POST', '/v1/emails', { name: `Split ${++n}`, template_id: w.seeded.templates['Client invitation'], settings: { title: 'Split', subject: 'Plan ahead with us', preheader: 'Choose a time to meet.' }, tracking: { utm_campaign: `split-${n}` } })).body.data.email as Json;
const A = { key: 'a', label: 'Control', subject: 'Plan ahead with us' }, B = { key: 'b', label: 'Question', subject: 'Is your plan ready for the new year?' };
const create = (id: string, more: Json = {}, as = marketer) => as('POST', `/v1/emails/${id}/ab-tests`, { name: 'Subject test', focus: 'subject', variants: [A, B], ...more });
const pull = (id: string, test: string, body: Json, as = marketer) => as('POST', `/v1/emails/${id}/ab-tests/${test}/sync-metrics`, body);
const change = (id: string, test: string, body: Json, as = marketer) => as('PATCH', `/v1/emails/${id}/ab-tests/${test}`, body);
const only = async (id: string) => (await marketer('GET', `/v1/emails/${id}/ab-tests`)).body.data[0] as Json;
const klaviyo = (a: string, b: string) => ({ connection_id: w.seeded.connections.klaviyo, external_ids: { a, b } });
const trail = async (id: string, action: string) => ((await lead('GET', `/v1/audit?target_id=${id}`)).body.data as Json[]).filter((x) => x.action === action);
async function agent(scopes: string[]): Promise<Call> {
  const token = `t_${randomBytes(12).toString('hex')}`, id = `c_${token.slice(2, 10)}`; await w.d.db.insert(t.oauthClients).values({ id, name: 'Test agent', kind: 'agent', scopes });
  await w.d.db.insert(t.oauthTokens).values({ tokenHash: createHash('sha256').update(token).digest('hex'), kind: 'access', familyId: id, clientId: id, userId: w.seeded.actors.marketer!.userId, scopes, expiresAt: new Date(Date.now() + 6e5), resource: w.d.env.API_URL }); return w.token(token);
}

describe('the brand rules cover every version', () => {
  it.each([
    ['a banned phrase', { ...B, subject: 'A risk-free start to the year' }, 403, 'GUARDRAIL_VIOLATION'],
    ['a color outside the palette', { ...B, ops: [{ op: 'update_element', moduleId: 2, elementId: 2, patch: { style: { color: '#FF0000' } } }] }, 403, 'GUARDRAIL_VIOLATION'],
    ['locked legal text', { ...B, ops: [{ op: 'update_element', moduleId: 7, elementId: 1, patch: { content: [h(1, 'x')] } }] }, 403, 'LOCKED_CONTENT'],
    ['different sections', { ...B, ops: [{ op: 'reorder', order: [1, 3, 2, 4, 5, 6, 7] }] }, 422, 'VALIDATION'],
    ['the same words as the control', { ...B, subject: A.subject }, 422, 'VALIDATION'],
    ['its own numbers', { ...B, metrics: { sent: 50_000, opens: 40_000, clicks: 30_000, unsubscribes: 0, bounces: 0 } }, 422, 'VALIDATION'],
  ])('refuses a version with %s', async (_what, version, status, code) => {
    const { id } = await draft(), r = await create(id, { variants: [A, version] });
    expect([r.status, r.body.error.code], JSON.stringify(r.body)).toEqual([status, code]); expect(await only(id)).toBeUndefined();
  });
  it('says which version broke the rule', async () => { const { id } = await draft(); expect((await create(id, { variants: [A, { ...B, subject: 'Risk-free planning' }] })).body.error.message).toMatch(/^Question: /); });
  it('leaves the email itself alone', async () => {
    const e = await draft(), r = await create(e.id); expect(r.status, JSON.stringify(r.body)).toBe(201); expect(r.body.data).toMatchObject({ status: 'draft', reading: { verdict: 'no_data', needed: 13_914 } });
    expect((await marketer('GET', `/v1/emails/${e.id}`)).body.data).toMatchObject({ save_version: e.save_version, content_hash: e.content_hash });
  });
});

describe('numbers come from the platform or not at all', () => {
  it.each([
    ['no platform is chosen', () => ({}), 422, /Choose the platform/],
    ['a version has no message ID', () => ({ connection_id: w.seeded.connections.klaviyo, external_ids: { a: 'practice-a' } }), 422, /message ID for Question/],
    ['two versions share a message ID', () => klaviyo('practice-a', 'practice-a'), 422, /same message ID/],
    ['the platform doesn’t count people', () => ({ connection_id: w.seeded.connections.postmark, external_ids: { a: '1', b: '2' } }), 422, /doesn't report results/],
    ['the platform isn’t connected to this library', () => ({ connection_id: w.seeded.connections.braze, external_ids: { a: 'practice-a', b: 'practice-b' } }), 422, /not connected to this library/],
    ['one version was never sent', () => klaviyo('practice-a', 'never-sent'), 502, /never-sent/],
    ['the ID is for a version that doesn’t exist', () => ({ connection_id: w.seeded.connections.klaviyo, external_ids: { a: 'practice-a', b: 'practice-b', z: 'x' } }), 422, /no version "z"/],
  ])('stores nothing when %s', async (_when, body, status, message) => {
    const { id } = await draft(), test = (await create(id)).body.data.id, r = await pull(id, test, body());
    expect(r.status, JSON.stringify(r.body)).toBe(status); expect(r.body.error.message).toMatch(message);
    const now = await only(id); expect(now.variants.every((v: Json) => v.metrics === undefined)).toBe(true); expect(now).toMatchObject({ status: 'draft', connection_id: null, reading: { verdict: 'no_data' } });
  });

  it('keeps exactly what the platform said, where it came from, and that it was practice', async () => {
    const { id } = await draft(), test = (await create(id)).body.data.id, r = await pull(id, test, klaviyo('practice-a', 'practice-b')); expect(r.status, JSON.stringify(r.body)).toBe(200);
    const now = await only(id); expect(now.variants.map((v: Json) => [v.externalId, v.metrics])).toEqual(['practice-a', 'practice-b'].map((k) => [k, { ...PRACTICE_RESULTS[k], provider: 'klaviyo', source: 'Klaviyo sandbox', sandbox: true, syncedAt: expect.any(String) }]));
    expect(now).toMatchObject({ status: 'running', connection_id: w.seeded.connections.klaviyo }); expect((await trail(id, 'ab_test.metrics_synced'))[0]!.data).toMatchObject({ sandbox: true, versions: [{ externalId: 'practice-a', clicks: 426 }, { externalId: 'practice-b', clicks: 539 }] });
    // The IDs are remembered, so the next look needs nothing typed.
    expect((await pull(id, test, {})).status).toBe(200);
  });
  it('freezes the versions and the plan once they have results', async () => {
    const { id } = await draft(), test = (await create(id)).body.data.id; expect((await change(id, test, { plan: { baseline: 0.02, lift: 0.3 } })).body.data.plan).toEqual({ baseline: 0.02, lift: 0.3 }); await pull(id, test, klaviyo('practice-a', 'practice-b'));
    for (const body of [{ variants: [A, { ...B, subject: 'Something else entirely' }] }, { plan: { baseline: 0.5, lift: 1 } }]) expect((await change(id, test, body)).body.error.code).toBe('INVALID_STATE');
    expect((await change(id, test, { name: 'Better name' })).status).toBe(200);
  });
});

describe('a person decides', () => {
  const measured = async (a: string, b: string) => { const { id } = await draft(), test = (await create(id)).body.data.id as string; return { id, test, reading: (await pull(id, test, klaviyo(a, b))).body.data.reading as Json }; };
  it.each([['practice-a', 'practice-b', 'winner', 'b'], ['practice-b', 'practice-a', 'control_wins', 'a'], ['practice-a', 'practice-c', 'no_clear_winner', null], ['practice-early-a', 'practice-early-b', 'collecting', null]] as const)('%s against %s reads as %s', async (a, b, verdict, best) => {
    expect((await measured(a, b)).reading).toMatchObject({ verdict, best });
  });
  it('early numbers never name a winner, however good they look', async () => {
    const { reading } = await measured('practice-early-a', 'practice-early-b'); expect(reading.arms[1].rate / reading.arms[0].rate).toBeGreaterThan(1.35); expect(reading.missing).toBe(13_914 - 900); expect(reading.summary).toMatch(/^Too early to call\. .*13,914/);
  });
  it('an assistant can’t choose the winner or put it in the email', async () => {
    const { id, test } = await measured('practice-a', 'practice-b'), bot = await agent(['emails:read', 'emails:write']);
    expect((await bot('GET', `/v1/emails/${id}/ab-tests`)).status).toBe(200); expect((await change(id, test, { winner_key: 'b' }, bot)).body.error.code).toBe('INSUFFICIENT_SCOPE');
    expect((await bot('POST', `/v1/emails/${id}/ab-tests/${test}/use`, {})).body.error.code).toBe('INSUFFICIENT_SCOPE'); expect((await only(id)).winner_key).toBeNull();
  });
  it('records what the numbers said, even when the person chose against them', async () => {
    const { id, test } = await measured('practice-early-a', 'practice-early-b'); expect((await change(id, test, { winner_key: 'nope' })).status).toBe(422);
    expect((await change(id, test, { winner_key: 'b' })).body.data).toMatchObject({ status: 'completed', winner_key: 'b' });
    expect((await trail(id, 'ab_test.winner_chosen'))[0]!.data).toMatchObject({ winnerKey: 'b', evidence: { verdict: 'collecting', best: null, needed: 13_914, versions: [{ key: 'a', sent: 900 }, { key: 'b', sent: 910 }] } });
    expect((await pull(id, test, {})).body.error.code).toBe('INVALID_STATE');
  });
  it('the winning words go into the email as a normal save, and AI’s words keep their label', async () => {
    const e = await draft(), ideas = (await marketer('POST', `/v1/emails/${e.id}/ai/ab-variants`, { focus: 'subject', count: 2 })).body.data.variants as Json[], idea = ideas.find((x) => x.target === 'subject' && x.after !== A.subject)!;
    const made = await create(e.id, { variants: [A, { key: 'b', label: 'Idea', subject: idea.after }] }); expect(made.status, JSON.stringify(made.body)).toBe(201); expect(made.body.data.variants[1].ai).toMatchObject({ provider: 'mock' }); expect(made.body.data.variants[0].ai).toBeUndefined();
    const test = made.body.data.id, use = (body: Json = {}) => marketer('POST', `/v1/emails/${e.id}/ab-tests/${test}/use`, body); expect((await use()).body.error.message).toMatch(/Choose the winning version/);
    await pull(e.id, test, klaviyo('practice-a', 'practice-b')); await change(e.id, test, { winner_key: 'b' }); expect((await use({ save_version: 999 })).body.error.code).toBe('VERSION_CONFLICT');
    const r = await use({ save_version: e.save_version }); expect(r.status, JSON.stringify(r.body)).toBe(200); const now = (await marketer('GET', `/v1/emails/${e.id}`)).body.data; expect(now.doc.settings.subject).toBe(idea.after); expect(now.save_version).toBe(e.save_version + 1);
    expect((await trail(e.id, 'email.edited'))[0]!.data).toMatchObject({ reason: 'A/B test: Subject test', ai: { kind: 'ab_test', provider: 'mock' } }); expect((await use()).body.error.message).toMatch(/already says/);
  });
  it('stays inside its library', async () => { const { id, test } = await measured('practice-a', 'practice-b'); for (const r of [await retail('GET', `/v1/emails/${id}/ab-tests`), await pull(id, test, {}, retail), await change(id, test, { winner_key: 'b' }, retail)]) expect(r.status).toBe(404); });
});

it('a tested body change is applied where it was tested', async () => {
  const e = await draft(), ops = [{ op: 'update_element', moduleId: 2, elementId: 3, patch: { content: [p('Bring one question. We will bring the numbers.')] } }];
  const test = (await create(e.id, { focus: 'mixed', variants: [{ key: 'a', label: 'Control' }, { key: 'b', label: 'Shorter', ops }] })).body.data; expect(test.variants[1].ops).toEqual(ops);
  await pull(e.id, test.id, klaviyo('practice-a', 'practice-b')); await change(e.id, test.id, { winner_key: 'b' }); expect((await marketer('POST', `/v1/emails/${e.id}/ab-tests/${test.id}/use`, {})).status).toBe(200);
  expect(JSON.stringify((await marketer('GET', `/v1/emails/${e.id}`)).body.data.doc)).toContain('We will bring the numbers');
});
