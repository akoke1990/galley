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
it('a retail marketer cannot see wealth work', async () => { expect((await retail('GET', `/v1/emails/${w.seeded.emails.review}`)).status).toBe(404); });
