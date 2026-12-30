import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { p } from '@galley/ast';
import { hashToken } from '../src/crypto.js';
import { t } from '../src/db/index.js';
import { world, type Call, type World } from './helpers.js';

/**
 * The promise the product rests on: nothing is released until every stage has been signed by a person with that stage's role
 * who is not the person asking. These tests take the shortcuts someone in a hurry would try.
 */
let w: World, admin: Call, brand: Call, marketer: Call, lead: Call, reviewer: Call, legal: Call, viewer: Call;
beforeAll(async () => {
  w = await world({ campaigns: true });
  [admin, brand, marketer, lead, reviewer, legal, viewer] = await Promise.all(['admin', 'brand', 'marketer', 'lead', 'reviewer', 'legal', 'viewer'].map((u) => w.as(u))) as [Call, Call, Call, Call, Call, Call, Call];
}, 60_000);
afterAll(async () => { await w?.close(); });

let n = 0;
/** A clean campaign. `upTo` is how many of the three stages colleagues have already signed. */
async function campaign(who: Call = marketer, opt: { review?: boolean; upTo?: number } = {}) {
  const made = (await who('POST', '/v1/emails', { name: `Gate ${++n}`, template_id: w.seeded.templates['Client invitation'], settings: { title: 'Gate', subject: 'Quarterly advisor summary', preheader: 'Review the latest portfolio guidance.' }, tracking: { utm_campaign: `gate-${n}` } })).body.data.email;
  const e = (await who('PATCH', `/v1/emails/${made.id}/content`, { save_version: made.save_version, ops: [{ op: 'update_element', moduleId: 2, elementId: 3, patch: { content: [p(`Summary number ${n}, ready to check.`)] } }] })).body.data.email;
  if (opt.review !== false) expect((await who('POST', `/v1/emails/${e.id}/review`, { save_version: e.save_version })).status).toBe(200);
  for (const x of [lead, reviewer, legal].slice(0, opt.upTo ?? 0)) expect((await x('POST', `/v1/emails/${e.id}/review/decision`, { decision: 'approved', content_hash: e.content_hash })).status).toBe(200);
  return { id: e.id as string, hash: e.content_hash as string, version: e.save_version as number };
}
const guest = { reviewer_name: 'Elena Rostova', reviewer_email: 'elena@counsel.example' };
const invite = (who: Call, id: string, more: Record<string, unknown> = {}) => who('POST', `/v1/emails/${id}/external-review`, { ...guest, can_approve: true, ...more });
const sign = (token: string, hash: string, more: Record<string, unknown> = {}) => w.anon('POST', `/v1/ext-review/${token}/approve`, { decision: 'approved', content_hash: hash, ...more });
const status = async (id: string) => (await marketer('GET', `/v1/emails/${id}`)).body.data.status as string;

describe('a guest link can’t be used to sign your own work', () => {
  it('refuses a marketer who tries to hand out a signature they don’t have', async () => {
    const c = await campaign();
    for (const stage_key of [undefined, 'lead', 'brand', 'legal']) {
      const r = await invite(marketer, c.id, stage_key ? { stage_key } : {});
      expect(r.status, `stage ${stage_key}`).toBe(403);
    }
    expect(await status(c.id)).toBe('in_review');
  });

  it('lets reviewers hand over only their own stage', async () => {
    const c = await campaign(marketer, { upTo: 2 });
    expect((await invite(reviewer, c.id, { stage_key: 'legal' })).status).toBe(403);
    expect((await invite(admin, c.id, { stage_key: 'legal' })).status, 'an admin can’t sign for Legal, so can’t hand it over').toBe(403);
    expect((await invite(legal, c.id)).status, 'the stage must be named').toBe(422);
    expect((await invite(legal, c.id, { stage_key: 'nope' })).status).toBe(422);
    expect((await invite(legal, c.id, { stage_key: 'legal' })).status).toBe(201);
  });

  it('refuses the person who asked for the review, whatever their role', async () => {
    const own = await campaign(lead);
    expect((await invite(lead, own.id, { stage_key: 'lead' })).status).toBe(403);
  });

  it('needs an open review, so a link can’t be made first and used later', async () => {
    const c = await campaign(lead, { review: false });
    expect((await invite(lead, c.id, { stage_key: 'lead' })).status).toBe(409);
  });

  it('is for people outside: a colleague signs in instead', async () => {
    const c = await campaign(marketer, { upTo: 2 }), r = await invite(legal, c.id, { stage_key: 'legal', reviewer_email: 'Marketer@acme.example' });
    expect(r.status).toBe(422); expect(r.body.error.message).toContain('sign in');
  });

  it('signs once, then stops working', async () => {
    const c = await campaign(marketer, { upTo: 2 }), { token } = (await invite(legal, c.id, { stage_key: 'legal' })).body.data;
    const both = await Promise.all([sign(token, c.hash), sign(token, c.hash)]);
    expect(both.map((x) => x.status).sort()).toEqual([200, 409]);
    expect(await status(c.id)).toBe('approved');
    // The same link must not count towards a later review of the same campaign either.
    const e = (await marketer('PATCH', `/v1/emails/${c.id}/content`, { save_version: c.version, ops: [{ op: 'update_element', moduleId: 2, elementId: 3, patch: { content: [p('Changed after approval.')] } }] })).body.data.email;
    expect((await marketer('POST', `/v1/emails/${c.id}/review`, { save_version: e.save_version })).status).toBe(200);
    for (const x of [lead, reviewer]) await x('POST', `/v1/emails/${c.id}/review/decision`, { decision: 'approved', content_hash: e.content_hash });
    expect((await sign(token, e.content_hash)).status).toBe(409);
    expect(await status(c.id)).toBe('in_review');
  });

  it('covers only the version it was made for', async () => {
    const c = await campaign(marketer, { upTo: 2 }), { token } = (await invite(legal, c.id, { stage_key: 'legal' })).body.data;
    const e = (await marketer('PATCH', `/v1/emails/${c.id}/content`, { save_version: c.version, ops: [{ op: 'update_element', moduleId: 2, elementId: 3, patch: { content: [p('Swapped after the link went out.')] } }] })).body.data.email;
    await marketer('POST', `/v1/emails/${c.id}/review`, { save_version: e.save_version });
    for (const x of [lead, reviewer]) await x('POST', `/v1/emails/${c.id}/review/decision`, { decision: 'approved', content_hash: e.content_hash });
    expect((await sign(token, e.content_hash)).status).toBe(409);
    expect(await status(c.id)).toBe('in_review');
  });

  it('waits for its turn', async () => {
    const c = await campaign(), { token } = (await invite(legal, c.id, { stage_key: 'legal' })).body.data;
    expect((await sign(token, c.hash)).status).toBe(409);
  });

  it('stops counting when the person who gave it can no longer sign', async () => {
    const c = await campaign(marketer, { upTo: 2 }), { token } = (await invite(legal, c.id, { stage_key: 'legal' })).body.data, who = eq(t.users.email, 'legal@acme.example');
    await w.d.db.update(t.users).set({ role: 'viewer' }).where(who);
    try { expect((await sign(token, c.hash)).status).toBe(403); } finally { await w.d.db.update(t.users).set({ role: 'legal_reviewer' }).where(who); }
    await w.d.db.update(t.users).set({ disabled: true }).where(who);
    try { expect((await sign(token, c.hash)).status).toBe(403); } finally { await w.d.db.update(t.users).set({ disabled: false }).where(who); }
    expect((await sign(token, c.hash)).status).toBe(200);
  });

  it('never honors a link from before links were tied to one review', async () => {
    const c = await campaign(), token = `xrv_${'a'.repeat(43)}`, [u] = await w.d.db.select().from(t.users).where(eq(t.users.email, 'marketer@acme.example'));
    await w.d.db.insert(t.externalReviewLinks).values({ tenantId: u!.tenantId, emailId: c.id, tokenHash: hashToken(token), reviewerName: 'Old link', reviewerEmail: 'old@counsel.example', canApprove: true, expiresAt: new Date(Date.now() + 864e5), createdBy: u!.id });
    expect((await w.anon('GET', `/v1/ext-review/${token}`)).body.data.reviewer.can_approve).toBe(false);
    expect((await sign(token, c.hash)).status).toBe(403);
  });

  it('records who gave the signature away', async () => {
    const c = await campaign(marketer, { upTo: 2 }), { token } = (await invite(legal, c.id, { stage_key: 'legal' })).body.data;
    expect((await sign(token, c.hash)).status).toBe(200);
    const [log] = await w.d.db.select().from(t.auditLog).where(and(eq(t.auditLog.action, 'review.approved'), eq(t.auditLog.targetId, c.id))).then((x) => x.filter((r) => (r.data as { externalReviewer?: boolean }).externalReviewer));
    expect(log!.data).toMatchObject({ stage: 'Legal and compliance', onBehalfOf: 'Jordan Pryce', reviewerEmail: 'elena@counsel.example' });
    expect((await admin('GET', '/v1/audit/verify')).body.data.valid).toBe(true);
  });

  it('still lets a marketer share a proof for comments', async () => {
    const c = await campaign(), r = await invite(marketer, c.id, { can_approve: false });
    expect(r.status).toBe(201);
    expect((await w.anon('POST', `/v1/ext-review/${r.body.data.token}/comments`, { body: 'Looks right to me.' })).status).toBe(201);
    expect((await sign(r.body.data.token, c.hash)).status).toBe(403);
    expect((await invite(viewer, c.id, { can_approve: false })).status).toBe(403);
  });
});

export { brand };

describe('what the platform holds is what was approved', () => {
  const rig = (p: string, replies: unknown[]) => fetch(`${w.sandbox}/_fault/${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(replies) });
  const held = async (p: string) => ((await (await fetch(`${w.sandbox}/_state/${p}`)).json()) as { items: Record<string, any>[] }).items.at(-1)!;
  const deploy = (p: string) => marketer('POST', `/v1/emails/${w.seeded.emails.deposit}/deploy`, { connection_id: w.seeded.connections[p] });

  it.each([
    ['klaviyo', (x: Record<string, any>) => x.attributes.html, '{% unsubscribe_link %}'],
    ['resend', (x: Record<string, any>) => x.html, '{{{RESEND_UNSUBSCRIBE_URL}}}'],
    ['postmark', (x: Record<string, any>) => x.HtmlBody, '{{{ pm:unsubscribe }}}'],
  ] as const)('%s gets its own unsubscribe link and none of Galley’s tags', async (p, html, link) => {
    const r = await deploy(p); expect(r.body.data, JSON.stringify(r.body)).toMatchObject({ status: 'done', detail: { status: 'created', checked: true } });
    const kept = html(await held(p)); expect(kept).toContain(link); expect(kept).not.toMatch(/\{\{\s*system\.|preview\.galley/);
  });

  it('refuses a platform that can’t do something the email needs, and leaves nothing there', async () => {
    const there = async () => ((await (await fetch(`${w.sandbox}/_state/resend`)).json()) as { items: unknown[] }).items.length, before = await there(), r = await marketer('POST', `/v1/emails/${w.seeded.emails.workshop}/deploy`, { connection_id: w.seeded.connections.resend });
    expect(r.body.error).toMatchObject({ code: 'RELEASE_BLOCKED', message: expect.stringContaining('no view-in-browser link') });
    expect(await there()).toBe(before);
  });

  it('a platform that says “created” but kept nothing is a failure, and the next try mends the same draft', async () => {
    const first = (await deploy('klaviyo')).body.data.externalId as string, empty = { data: { id: first, attributes: { name: 'x', html: '<html><body></body></html>' } } };
    await rig('klaviyo', [{ status: 200, body: empty }, { status: 200, body: empty }]);
    const bad = await deploy('klaviyo'); expect(bad.status).toBe(502); expect(bad.body.error).toMatchObject({ message: expect.stringContaining('without the approved content') });
    const [last] = (await marketer('GET', `/v1/emails/${w.seeded.emails.deposit}/deployments`)).body.data; expect(last).toMatchObject({ status: 'failed', externalId: first, detail: { code: 'CONTENT_LOST' } });
    expect((await deploy('klaviyo')).body.data).toMatchObject({ status: 'done', externalId: first, detail: { status: 'updated', checked: true } });
  });

  it('says so when some words are gone, or when it can’t look', async () => {
    const kept = (await held('klaviyo')) as { id: string; attributes: { name: string; html: string } }, ok = { status: 200, body: { data: kept } };
    expect(kept.attributes.html).toMatch(/deposit/i);
    await rig('klaviyo', [ok, { status: 200, body: { data: { ...kept, attributes: { ...kept.attributes, html: kept.attributes.html.replace(/deposits?/gi, '') } } } }]);
    const some = (await deploy('klaviyo')).body.data; expect(some.detail.checked).toBe(false); expect(some.detail.notes[0]).toMatch(/left out some approved words.*“deposit/);
    await rig('klaviyo', [ok, { status: 404, body: {} }]);
    const blind = (await deploy('klaviyo')).body.data; expect(blind).toMatchObject({ status: 'done', detail: { checked: false } }); expect(blind.detail.notes[0]).toContain('couldn’t read this back');
  });
});
