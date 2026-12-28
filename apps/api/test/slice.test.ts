import { afterAll, beforeAll, expect, it } from 'vitest';
import { h } from '@galley/ast';
import { world, type Call, type World } from './helpers.js';
let w: World, marketer: Call, retail: Call, lead: Call, reviewer: Call, legal: Call;
beforeAll(async () => { w = await world({ campaigns: true }); [marketer, retail, lead, reviewer, legal] = await Promise.all(['marketer', 'retail', 'lead', 'reviewer', 'legal'].map(w.as)) as [Call, Call, Call, Call, Call]; }, 60_000);
afterAll(() => w?.close());

it('seeded campaigns cover every workflow stage', async () => {
  const r = await marketer('GET', '/v1/emails?page_size=50'), of = (n: string) => r.body.data.find((e: { name: string }) => e.name === n)?.status;
  expect([of('Year-end planning review'), of('Quarterly market commentary'), of('Retirement income workshop'), of('Mobile deposit limits')]).toEqual(['draft', 'in_review', 'approved', 'deployed']);
  for (const e of r.body.data) { const qa = await marketer('POST', `/v1/emails/${e.id}/qa`); if (!e.name.includes('(es')) expect({ name: e.name, issues: qa.body.data.issues }).toEqual({ name: e.name, issues: [] }); }
});
it('create, edit, decline, check, approve, deploy, audit', async () => {
  const made = await marketer('POST', '/v1/emails', { name: 'Slice', template_id: w.seeded.templates['Client invitation'], settings: { title: 'Slice', subject: 'Plan ahead with us', preheader: 'Choose a time to meet.' }, tracking: { utm_campaign: 'slice-test' } });
  expect(made.status).toBe(201);
  const id = made.body.data.email.id;
  const bad = await marketer('PATCH', `/v1/emails/${id}/content`, { ops: [{ op: 'update_element', moduleId: 2, elementId: 2, patch: { style: { color: '#FF0000' } } }] });
  expect([bad.status, bad.body.error.code]).toEqual([403, 'GUARDRAIL_VIOLATION']);
  const locked = await marketer('PATCH', `/v1/emails/${id}/content`, { ops: [{ op: 'update_element', moduleId: 7, elementId: 1, patch: { content: [h(1, 'x')] } }] });
  expect([locked.status, locked.body.error.code]).toEqual([403, 'LOCKED_CONTENT']);
  const ok = await marketer('PATCH', `/v1/emails/${id}/content`, { save_version: made.body.data.email.save_version, ops: [{ op: 'update_element', moduleId: 2, elementId: 2, patch: { content: [h(1, 'Meet before spring')] } }] });
  expect(ok.status).toBe(200);
  const conn = (await marketer('GET', '/v1/connections')).body.data.find((c: { provider: string }) => c.provider === 'sfmc').id;
  expect((await marketer('POST', `/v1/emails/${id}/deploy`, { connection_id: conn })).body.error.code).toBe('RELEASE_BLOCKED');
  const rv = await marketer('POST', `/v1/emails/${id}/review`, { save_version: ok.body.data.email.save_version });
  expect(rv.status).toBe(200);
  const hash = ok.body.data.email.content_hash;
  expect((await legal('POST', `/v1/emails/${id}/review/decision`, { decision: 'approved', content_hash: hash })).status).toBe(403);
  for (const who of [lead, reviewer, legal]) expect((await who('POST', `/v1/emails/${id}/review/decision`, { decision: 'approved', content_hash: hash })).status).toBe(200);
  const dep = await marketer('POST', `/v1/emails/${id}/deploy`, { connection_id: conn });
  expect(dep.status).toBe(200);
  const state = await (await fetch(`${w.sandbox}/_state/sfmc`)).json();
  expect(JSON.stringify(state)).toContain('Meet before spring');
  expect((await marketer('PATCH', `/v1/emails/${id}/content`, { ops: [{ op: 'reorder', order: [1, 3, 2, 4, 5, 6, 7] }] })).body.error.code).toBe('INVALID_STATE');
  const trail = (await marketer('GET', `/v1/audit?target_id=${id}`)).body.data.map((a: { action: string }) => a.action);
  expect(trail).toEqual(['email.deployed', 'review.approved', 'review.approved', 'review.approved', 'review.requested', 'email.edited', 'guardrail.declined', 'guardrail.declined', 'email.edited', 'email.created']);
  expect((await legal('GET', '/v1/audit/verify')).body.data.valid).toBe(true);
});
it('mailgun: stores approved work with what a person still has to do, and refuses what its templates cannot do', async () => {
  const conn = w.seeded.connections.mailgun!, list = (await marketer('GET', '/v1/emails?page_size=50')).body.data as { id: string; name: string }[], of = (n: string) => list.find((e) => e.name === n)!.id, limits = of('Mobile deposit limits');
  expect((await marketer('POST', `/v1/emails/${limits}/preflight`, { connection_id: conn })).body.data).toMatchObject({ missing: [], notes: [expect.stringMatching(/active in Mailgun/), expect.stringMatching(/plain-text/)] });
  const r = await marketer('POST', `/v1/emails/${limits}/deploy`, { connection_id: conn }); expect(r.body.data).toMatchObject({ status: 'done', externalId: expect.stringMatching(/^mobile-deposit-limits-/), detail: { status: 'created', notes: [expect.stringMatching(/active in Mailgun at once/), expect.any(String)] } });
  const held = (await (await fetch(`${w.sandbox}/_state/mailgun`)).json()) as { items: { versions: { template: string }[] }[] }, kept = held.items[0]!.versions[0]!.template; expect(kept).toContain('%unsubscribe_url%'); expect(kept).not.toMatch(/system\.|preview\.galley/);
  const no = await marketer('POST', `/v1/emails/${of('Year-end planning review')}/preflight`, { connection_id: conn }); expect(no.body.error).toMatchObject({ code: 'RELEASE_BLOCKED', message: expect.stringMatching(/no view-in-browser/) });
});
it('a landing page goes to a website as a draft, only once approved, and only there', async () => {
  const site = w.seeded.connections.wordpress!, list = (await marketer('GET', '/v1/emails?page_size=50')).body.data as { id: string; channel: string }[], id = list.find((e) => e.channel === 'landing_page')!.id, held = async () => ((await (await fetch(`${w.sandbox}/_state/wordpress`)).json()) as { items: { status: string; content: string }[] }).items, send = () => marketer('POST', `/v1/emails/${id}/deploy`, { connection_id: site });
  expect((await marketer('POST', `/v1/emails/${id}/preflight`, { connection_id: w.seeded.connections.braze })).status).toBe(422); expect((await marketer('POST', `/v1/emails/${w.seeded.emails.review}/preflight`, { connection_id: site })).body.error.message).toMatch(/takes landing pages/);
  expect((await marketer('POST', `/v1/emails/${id}/preflight`, { connection_id: site })).body.data).toMatchObject({ missing: [], notes: expect.any(Array) }); expect((await send()).body.error.code).toBe('RELEASE_BLOCKED'); expect(await held()).toEqual([]);
  const now = (await marketer('GET', `/v1/emails/${id}`)).body.data; await marketer('POST', `/v1/emails/${id}/review`, { save_version: now.save_version }); for (const who of [lead, reviewer]) await who('POST', `/v1/emails/${id}/review/decision`, { decision: 'approved', content_hash: now.content_hash });
  expect((await send()).body.error.code).toBe('RELEASE_BLOCKED'); await legal('POST', `/v1/emails/${id}/review/decision`, { decision: 'approved', content_hash: now.content_hash });
  // A page that came back damaged is a failure, and the next try mends that page instead of adding one.
  const first = await send(); expect(first.body.data).toMatchObject({ status: 'done', contentHash: now.content_hash, detail: { status: 'created', url: expect.stringContaining('wp-admin') } }); await w.pool.query("update deployments set status = 'failed' where id = $1", [first.body.data.id]);
  expect((await send()).body.data).toMatchObject({ externalId: first.body.data.externalId, detail: { status: 'updated' } }); const pages = await held(); expect(pages.map((p) => p.status)).toEqual(['draft']); expect(pages[0]!.content).not.toMatch(/Jordan|preview\.galley/);
  expect((await marketer('GET', `/v1/emails/${id}/deployments`)).body.data).toHaveLength(2);
});
it('a retail marketer cannot see wealth work', async () => { expect((await retail('GET', `/v1/emails/${w.seeded.emails.review}`)).status).toBe(404); });
