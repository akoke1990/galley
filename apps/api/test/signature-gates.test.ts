import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { p, type ModuleInstance } from '@galley/ast';
import { addSignatureSamples } from '../src/db/demo-signatures.js';
import { t } from '../src/db/index.js';
import { OutlookService } from '../src/services/outlook.js';
import { TRANSPARENT_PNG } from '../src/services/signatures.js';
import { world, type Call, type World } from './helpers.js';

/** A signature goes out under someone's name thousands of times a day. Everything in it has to be something its approvers saw. */
let w: World, admin: Call, brand: Call, marketer: Call, lead: Call, reviewer: Call, legal: Call, viewer: Call, sig = '', library = '', picture = '';
const box = async (path: string, body?: object) => (await fetch(`${w.sandbox}${path}`, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json() as Promise<any>;
const settled = async (id: string) => { for (let i = 0; i < 400; i++) { const r = (await brand('GET', `/v1/signatures/rollouts/${id}`)).body.data; if (r.status === 'done') return r; await new Promise((ok) => setTimeout(ok, 25)); } throw new Error('The rollout did not finish.'); };
const roll = async (audience: 'pilot' | 'everyone') => { const r = await brand('POST', '/v1/signatures/rollouts', { audience }); expect(r.status, JSON.stringify(r.body)).toBe(202); return settled(r.body.data.id); };
const undo = async (system: string, people: string[] | 'everyone') => { const r = await brand('POST', '/v1/signatures/restore', { system, people }); expect(r.status, JSON.stringify(r.body)).toBe(202); return settled(r.body.data.id); };
const FELIX = '5a4db0c5-0000-4000-9000-000000000102', person = async (name: string) => ((await brand('GET', '/v1/people?page_size=200')).body.data as any[]).find((x) => x.email === `${name}@acme.example`);
/** What Outlook is handed when Felix, in the pilot group and in Munich, starts writing. */
const outlook = async (q = '') => { const { token } = await box('/entra/_user-token', { oid: FELIX, claims: { preferred_username: 'felix.brandt@acme.example' } }); return w.anon('GET', `/outlook/${w.s.outlook.keyOf(w.seeded.tenantId)}/signature?with=Outlook%2FPC${q}`, undefined, { authorization: `Bearer ${token}` }); };
const get = async () => (await brand('GET', `/v1/emails/${sig}`)).body.data;
/** Changes the design and takes the new version through every approval and the pilot rollout. */
const redesign = async (ops: object[]) => {
  const now = await get(), e = await marketer('PATCH', `/v1/emails/${sig}/content`, { save_version: now.save_version, ops }); expect(e.body.data?.declined, JSON.stringify(e.body)).toEqual([]);
  const { save_version, content_hash } = e.body.data.email; expect((await marketer('POST', `/v1/emails/${sig}/review`, { save_version })).status).toBe(200);
  for (const x of [lead, reviewer, legal]) { const d = await x('POST', `/v1/emails/${sig}/review/decision`, { decision: 'approved', content_hash }); expect(d.status, JSON.stringify(d.body)).toBe(200); }
  await roll('pilot');
};
const meta = (x: object) => [{ op: 'set_signature_meta', ...x }];
beforeAll(async () => {
  w = await world(); const r = await addSignatureSamples(w.d); expect(r).toMatchObject({ added: true, approved: true }); sig = r.signatureId!;
  [admin, brand, marketer, lead, reviewer, legal, viewer] = await Promise.all(['admin', 'brand', 'marketer', 'lead', 'reviewer', 'legal', 'viewer'].map((u) => w.as(u))) as [Call, Call, Call, Call, Call, Call, Call];
  library = (await get()).library.id; picture = (await w.d.db.select().from(t.assets).where(eq(t.assets.name, 'Path to the horizon')))[0]!.id; await roll('pilot');
}, 60_000);
afterAll(async () => { await w?.close(); });

describe('replies and mail inside the company', () => {
  const short: ModuleInstance[] = [{ id: 1, key: 'sig_reply', version: 1, name: 'Reply', role: 'content', style: {}, rows: [{ columns: [{ width: 100, elements: [{ id: 1, type: 'text', visible: true, guardrails: {}, style: { color: '#1B1F3B' }, content: [p('{{person.name}}, short')] }] }] }] }];
  it('keep the legal text unless the approved design says otherwise', async () => {
    const full = (await outlook()).body, reply = (await outlook('&mode=compact')).body;
    expect(full.text).toContain('Geldanlagen sind mit Risiken verbunden'); expect(reply.text).toContain('Geldanlagen sind mit Risiken verbunden'); expect(reply.text).toContain('Felix Brandt');
    // Claiming to write to colleagues changes nothing when the design makes no difference between them and everyone else.
    expect(full.internal).toBeUndefined(); expect((await outlook('&internal=1')).body.text).toBe(full.text);
  });
  it('use the shorter layouts people approved, with the domains they apply to', async () => {
    await redesign(meta({ compactModules: short, internalRules: { hideBanners: true, hideDisclaimers: true, internalDomains: ['acme.example'] } }));
    const full = (await outlook()).body, reply = (await outlook('&mode=compact')).body;
    expect(reply.text).toBe('Felix Brandt, short'); expect(full.text).toContain('Geldanlagen'); expect(full.internal.domains).toEqual(['acme.example']); expect(full.internal.text).toContain('Felix Brandt'); expect(full.internal.text).not.toContain('Geldanlagen');
    // Approvers signed each of these, and a warning told them what replies leave out.
    const qa = (await marketer('POST', `/v1/emails/${sig}/qa`)).body.data; expect(qa.issues.map((i: any) => i.rule)).toContain('signature-reply-legal'); expect(qa.variantsChecked).toEqual(expect.arrayContaining(['Reply or forward', 'Inside the company', 'With a banner running']));
  });
  it('end with the legal text of each person’s region once the design asks for it', async () => {
    const drawn = async (version: string) => ((await marketer('GET', `/v1/signatures/${sig}/people?q=Felix&version=${version}`)).body.data.people as any[])[0].text as string;
    await redesign(meta({ replyLegal: true })); expect((await get()).doc.signatureMeta).toMatchObject({ replyLegal: true, internalRules: { hideDisclaimers: true } });
    const reply = (await outlook('&mode=compact')).body; expect(reply.text).toMatch(/^Felix Brandt, short\n[\s\S]*Geldanlagen sind mit Risiken verbunden/); expect(reply.text).not.toContain('Investing involves risk');
    // The editor shows the same drawing Outlook gets.
    expect(await drawn('reply')).toBe(reply.text); expect(await drawn('inside')).toBe((await outlook()).body.internal.text); expect(await drawn('reply_inside')).toBe(reply.internal.text); expect(await drawn('full')).toContain('Geldanlagen');
    expect((await marketer('GET', `/v1/signatures/${sig}/people?version=other`)).status).toBe(422);
    const qa = (await marketer('POST', `/v1/emails/${sig}/qa`)).body.data; expect(qa.issues.map((i: any) => i.rule)).not.toContain('signature-reply-legal');
  });
  it('are never told apart in the script anyone can download', async () => { const js = (await w.anon('GET', `/outlook/${w.s.outlook.keyOf(w.seeded.tenantId)}/run.js`)).raw.toString(); expect(js).toContain('getComposeTypeAsync'); expect(js).not.toContain('acme.example'); });
  it('show a shared mailbox’s address, but no address outside the company', async () => {
    expect((await outlook('&from=wealth-desk%40acme.example')).body.text).toContain('wealth-desk@acme.example');
    for (const from of ['x%40evil.example', 'x%40acme.example%40evil.example', '%3Cb%3E%40acme.example']) expect((await outlook(`&from=${from}`)).body.text, from).toContain('felix.brandt@acme.example');
  });
});

describe('a banner reaches people only after every approval', () => {
  const banner = (id: string, who: Call = brand) => who('GET', '/v1/signatures/banners').then((r) => (r.body.data as any[]).find((b) => b.id === id));
  const make = async (more: object = {}, who: Call = brand) => { const r = await who('POST', '/v1/signatures/banners', { name: 'Spring forum', library_id: library, image_asset_id: picture, alt_text: 'Join us at the spring forum.', target_url: 'https://www.acme.example/forum', ...more }); return r; };
  const act = (id: string, what: string, body: object = {}, who: Call = brand) => who('POST', `/v1/signatures/banners/${id}/${what}`, body), sign = (who: Call, id: string, hash: string, more: object = {}) => act(id, 'review/decision', { decision: 'approved', hash, ...more }, who);
  const approve = async (id: string) => { await act(id, 'review'); const { hash } = await banner(id); for (const x of [lead, reviewer, legal]) { const r = await sign(x, id, hash); expect(r.status, JSON.stringify(r.body)).toBe(200); } };
  const shown = async () => [...((await outlook()).body.html as string).matchAll(/<img [^>]*alt="([^"]*)"/g)].map((m) => m[1]);

  it('whoever made it cannot switch it on, sign it, or have it signed out of turn', async () => {
    const made = await make(); expect(made.status, JSON.stringify(made.body)).toBe(201); const { id, hash } = made.body.data; expect(made.body.data).toMatchObject({ status: 'draft', running: false, live: null });
    expect((await act(id, 'status', { status: 'active' })).status).toBe(409); expect((await brand('PATCH', `/v1/signatures/banners/${id}`, { status: 'active' })).status).toBe(422);
    expect((await sign(lead, id, hash)).status, 'nobody has asked yet').toBe(409); expect((await act(id, 'review')).status).toBe(200); expect((await act(id, 'review')).status).toBe(409);
    for (const [who, why] of [[brand, 'its author'], [admin, 'an admin'], [marketer, 'a marketer'], [viewer, 'a viewer'], [legal, 'Legal, before the others']] as const) expect((await sign(who, id, hash)).status, why).toBe(403);
    expect((await banner(id, lead)).yours).toBe(true); expect((await banner(id, legal)).yours).toBe(false);
    // Whoever signs also learns where it will show, and finds it on the list of things that wait.
    expect((await banner(id, lead)).shown_in).toEqual([{ id: sig, name: 'Acme signature', approved: true }]);
    const waiting = async () => ((await lead('GET', '/v1/signatures/banners?waiting=1')).body.data as any[]).map((b) => b.id); expect(await waiting()).toEqual([id]);
    for (const x of [lead, reviewer]) { expect((await sign(x, id, hash)).status).toBe(200); expect(await shown()).not.toContain('Join us at the spring forum.'); }
    expect((await sign(legal, id, 'something else')).status).toBe(409); expect((await w.anon('GET', `/b/${id}/image`)).raw.equals(TRANSPARENT_PNG)).toBe(true); expect((await w.anon('GET', `/b/${id}/click`)).status).toBe(404);
    expect((await sign(legal, id, hash)).body.data).toMatchObject({ status: 'active', running: true, live: { same: true, signed: [{ stage: 'Marketing lead' }, { stage: 'Brand' }, { stage: 'Legal and compliance' }] } });
    expect(await shown()).toContain('Join us at the spring forum.'); expect(await waiting()).toEqual([]); expect((await w.anon('GET', `/b/${id}/click`)).headers.location).toBe('https://www.acme.example/forum');
    const log = (await w.d.db.select().from(t.auditLog).where(and(eq(t.auditLog.targetId, id), eq(t.auditLog.action, 'signature_banner.approved'))).orderBy(t.auditLog.seq)).map((x) => (x.data as { stage: string }).stage); expect(log).toEqual(['Marketing lead', 'Brand', 'Legal and compliance']);
  });
  it('an edit waits for its own approvals while the approved version keeps running', async () => {
    const { id } = (await make({ alt_text: 'First version.' })).body.data; await approve(id); expect(await shown()).toContain('First version.');
    const edited = (await brand('PATCH', `/v1/signatures/banners/${id}`, { alt_text: 'Second version.', target_url: 'https://www.acme.example/second' })).body.data; expect(edited).toMatchObject({ status: 'active', running: true, live: { same: false, alt: 'First version.' }, review: null });
    expect(await shown()).toContain('First version.'); expect((await w.anon('GET', `/b/${id}/click`)).headers.location).toBe('https://www.acme.example/forum');
    // A change made while people are signing takes back the signatures so far.
    await act(id, 'review'); expect((await sign(lead, id, edited.hash)).status).toBe(200); await brand('PATCH', `/v1/signatures/banners/${id}`, { alt_text: 'Third version.' }); expect((await sign(reviewer, id, edited.hash)).status).toBe(409);
    await approve(id); expect(await shown()).toContain('Third version.');
    // The name is only for the people here.
    await brand('PATCH', `/v1/signatures/banners/${id}`, { name: 'Renamed' }); expect((await banner(id)).live.same).toBe(true); await act(id, 'status', { status: 'archived' });
  });
  it('can be sent back, with a reason', async () => {
    const { id, hash } = (await make({ alt_text: 'Needs work.' })).body.data; await act(id, 'review'); expect((await sign(lead, id, hash, { decision: 'changes_requested' })).status).toBe(422);
    expect((await sign(lead, id, hash, { decision: 'changes_requested', note: 'Say which city.' })).body.data.review.sent_back).toMatchObject({ stage: 'Marketing lead', note: 'Say which city.' }); expect((await sign(lead, id, hash)).status).toBe(409); expect((await act(id, 'review')).status).toBe(200);
  });
  it('follows the Brand Book, with pictures from the gallery only', async () => {
    const bad = async (more: object) => { const r = await make(more); return [r.status, r.body.error?.details?.declined?.[0]?.rule ?? r.body.error?.code]; };
    expect(await bad({ alt_text: 'Guaranteed returns for you.' })).toEqual([403, 'prohibited-term']); expect(await bad({ target_url: 'https://evil.example/x' })).toEqual([403, 'link-domain']); expect(await bad({ target_url: 'http://www.acme.example/x' })).toEqual([403, 'url-insecure']); expect(await bad({ target_url: 'mailto:x@acme.example' })).toEqual([403, 'url-insecure']);
    expect(await bad({ image_url: 'https://cdn.evil.example/x.png' })).toEqual([422, 'VALIDATION']); expect(await bad({ image_asset_id: 'nope' })).toEqual([404, 'NOT_FOUND']); expect(await bad({ from_date: '2027-02-01', to_date: '2027-01-01' })).toEqual([422, 'VALIDATION']);
    const { id } = (await make({ alt_text: '', target_url: '' })).body.data, r = await act(id, 'review'); expect(r.status).toBe(422); expect(r.body.error.details.missing).toEqual(['a description of the picture', 'a link']);
  });
  it('appears only in designs whose approvers were told about banners', async () => {
    const one = (await make({ alt_text: 'Only me.' })).body.data.id, other = (await make({ alt_text: 'Newer.' })).body.data.id; await approve(one); await approve(other); expect(await shown()).toContain('Newer.');
    await redesign(meta({ bannerCampaignKey: one })); expect(await shown()).toContain('Only me.'); await act(one, 'status', { status: 'paused' }); expect(await shown()).not.toContain('Newer.');
    await redesign(meta({ bannerCampaignKey: null })); expect(await shown()).not.toContain('Newer.'); await redesign(meta({ bannerCampaignKey: 'any' })); expect(await shown()).toContain('Newer.');
    const [elsewhere] = await w.d.db.select().from(t.libraries).where(eq(t.libraries.key, 'retail_banking')); if (elsewhere) { await w.d.db.update(t.signatureBanners).set({ libraryId: elsewhere.id }).where(eq(t.signatureBanners.id, other)); expect(await shown()).not.toContain('Newer.'); }
  });
  it('stops when paused, and an ended one still takes readers of old mail where it said', async () => {
    const { id } = (await make({ alt_text: 'Ending.', from_date: '2026-01-01', to_date: '2026-01-31', utm_campaign: 'spring' })).body.data; await approve(id); expect(await banner(id)).toMatchObject({ status: 'active', running: false });
    expect((await w.anon('GET', `/b/${id}/image`)).raw.equals(TRANSPARENT_PNG)).toBe(true); expect((await w.anon('GET', `/b/${id}/click`)).headers.location).toBe('https://www.acme.example/forum?utm_campaign=spring');
    await act(id, 'status', { status: 'paused' }); const off = await w.anon('GET', `/b/${id}/click`); expect(off.status).toBe(404); expect(off.raw.toString()).toContain('no longer available');
  });
  it('counts loads and clicks by version, and a department only when Galley wrote it into the link', async () => {
    const [other] = await w.d.db.select().from(t.assets).where(eq(t.assets.name, 'A walk together')), { id } = (await make({ alt_text: 'Counted.', variant_b_asset_id: other?.id ?? picture, variant_b_alt_text: 'Counted, second version.', utm_campaign: 'spring' })).body.data; await approve(id);
    // Hosted links need an address other people can open, which the test server does not have.
    const online = new OutlookService({ ...w.d, env: { ...w.d.env, API_URL: 'https://galley.example' } }, w.s.signatures), token = (await box('/entra/_user-token', { oid: FELIX, claims: {} })).token as string, html = (await online.signatureFor(online.keyOf(w.seeded.tenantId), token))!.html;
    const links = [...html.matchAll(/https:\/\/galley\.example(\/b\/[^"]+)/g)].map((m) => m[1]!.replace(/&amp;/g, '&')), image = links.find((x) => x.includes('/image?'))!, click = links.find((x) => x.includes('/click?'))!, v = new URL(click, 'http://x').searchParams.get('v') as 'a' | 'b';
    expect(html).toContain(v === 'a' ? 'alt="Counted."' : 'alt="Counted, second version."'); expect((await w.anon('GET', image)).raw.length).toBeGreaterThan(TRANSPARENT_PNG.length); expect((await w.anon('GET', click)).headers.location).toBe('https://www.acme.example/forum?utm_campaign=spring');
    for (const d of ['Made up', 'Also made up']) await w.anon('GET', `/b/${id}/click?v=a&d=${encodeURIComponent(d)}&s=0000000000000000`); await w.anon('GET', click.replace('d=Advisory', 'd=Board'));
    const got = (await brand('GET', `/v1/signatures/banners/${id}/analytics`)).body.data; expect(got).toMatchObject({ totals: { loads: 1, clicks: 4 }, by_department: [{ key: 'Advisory', loads: 1, clicks: 1 }], by_country: [{ key: 'DE', loads: 1, clicks: 1 }] }); expect(got.by_variant[v].loads).toBe(1);
  });
  it('is out of reach for people without that job, and for connected assistants', async () => { expect((await make({}, marketer)).status).toBe(403); expect((await viewer('GET', '/v1/signatures/banners')).status).toBe(403); await expect(w.s.banners.ask({ ...w.seeded.actors.brand!, via: 'agent', scopes: ['emails:write'] }, 'x')).rejects.toThrow(); });
});

describe('a mail relay gets what a rollout gave', () => {
  const relay = (email: string) => admin('GET', `/v1/relay/signature?email=${email}@acme.example`);
  it('and nothing before it, or after it was undone', async () => {
    // It gets what Outlook gets, down to the version for colleagues.
    const answer = (await admin('GET', '/v1/relay/signature?email=felix.brandt@acme.example&mode=compact')).body.data, { from: _, ...same } = (await outlook('&mode=compact')).body; expect(answer).toEqual({ ...same, marker: 'data-galley-sig' }); expect(answer.internal.domains).toEqual(['acme.example']);
    expect((await relay('leo.tan')).status, 'approved and assigned, but never rolled out to him').toBe(404); const before = await relay('amara.osei'); expect(before.status).toBe(200);
    // A newer approved design waits for a rollout here as it does everywhere else.
    const now = await get(), legalPart = now.doc.modules.find((m: any) => m.when?.others), e = await marketer('PATCH', `/v1/emails/${sig}/content`, { save_version: now.save_version, ops: [{ op: 'update_element', moduleId: legalPart.id, elementId: 1, patch: { content: [p('A newer legal text that is approved but not out.')] } }] }), { save_version, content_hash } = e.body.data.email;
    await marketer('POST', `/v1/emails/${sig}/review`, { save_version }); for (const x of [lead, reviewer, legal]) await x('POST', `/v1/emails/${sig}/review/decision`, { decision: 'approved', content_hash });
    expect((await relay('amara.osei')).body.data.text).not.toContain('A newer legal text'); await roll('pilot'); expect((await relay('amara.osei')).body.data.text).toContain('A newer legal text');
    await undo('google', [(await person('amara.osei')).id]); expect((await relay('amara.osei')).status).toBe(404); expect(await box('/_state/gmail')).toBeTruthy();
  });
});

describe('a rollout nobody is watching', () => {
  const AMARA = 'amara.osei@acme.example', DESK = `alias.${AMARA}`, mailbox = async (address = AMARA) => { const s = await box('/_state/gmail'); return address === AMARA ? s.items.find((x: any) => x.sendAsEmail === AMARA)?.signature as string : (await box('/gmail/_read', { email: AMARA, address })).signature as string; };
  const schedule = (who: Call = brand, more: object = {}) => who('PUT', '/v1/signatures/sync-schedule', { enabled: true, interval_minutes: 60, auto_rollout: true, ...more });
  const tick = async () => { await w.d.db.update(t.signatureSyncSchedules).set({ lastRunAt: null }); const { results: [x] } = await w.s.scheduler.runScheduledSignatureSyncs(); if (x!.auto_rollout.rollout_id) await settled(x!.auto_rollout.rollout_id); else { const [r] = (await brand('GET', '/v1/signatures/rollouts')).body.data; if (r?.status === 'running') await settled(r.id); } return x!; };
  const retitle = async (name: string, title: string) => brand('PATCH', `/v1/people/${(await person(name)).id}`, { edits: { title } });

  it('brings people up to date, in the name of whoever switched it on', async () => {
    // Outlook counts as tried once someone in the pilot group has started a message there.
    await roll('pilot'); await outlook(); await roll('everyone'); expect((await schedule()).status).toBe(200); expect((await tick()).auto_rollout).toMatchObject({ started: false, reason: 'Everyone is up to date.' });
    await retitle('amara.osei', 'Head of Advice'); expect((await tick()).auto_rollout.started).toBe(true); expect(await mailbox()).toContain('Head of Advice');
    const [run] = (await brand('GET', '/v1/signatures/rollouts')).body.data; expect(run).toMatchObject({ audience: 'scheduled', count: { done: 1 } });
    const log = await w.d.db.select().from(t.auditLog).where(and(eq(t.auditLog.targetId, run.id), eq(t.auditLog.action, 'signature.rollout_started'))); expect(log[0]!.via).toBe('service: signature schedule');
  });
  it('never replaces what someone wrote themselves, even if they did it a moment ago', async () => {
    await box('/gmail/_edit', { email: AMARA, signature: '<p>My own words</p>' }); await retitle('amara.osei', 'Head of Wealth'); await tick(); expect(await mailbox()).toBe('<p>My own words</p>');
    await tick(); expect(await mailbox()).toBe('<p>My own words</p>');
  });
  it('never undoes an undo', async () => {
    await roll('everyone'); expect(await mailbox()).toContain('Head of Wealth'); await undo('google', [(await person('amara.osei')).id]); expect(await mailbox()).toContain('<p>My own words</p>'); await undo('microsoft', [(await person('felix.brandt')).id]); expect((await outlook()).status).toBe(204);
    await retitle('amara.osei', 'Partner'); await retitle('felix.brandt', 'Partner'); await tick(); expect(await mailbox()).toContain('<p>My own words</p>'); expect((await outlook()).status).toBe(204);
    await roll('everyone'); expect(await mailbox()).toContain('Partner'); expect((await outlook()).body.text).toContain('Partner');
  });
  it('stops when the person who switched it on may no longer do that', async () => {
    expect((await schedule(marketer)).status).toBe(403); const mine = eq(t.users.id, w.seeded.actors.brand!.userId); await retitle('amara.osei', 'Someone new');
    await w.d.db.update(t.users).set({ role: 'marketer' }).where(mine); await w.d.db.update(t.signatureSyncSchedules).set({ lastRunAt: null }); const { results: [x] } = await w.s.scheduler.runScheduledSignatureSyncs(); await w.d.db.update(t.users).set({ role: 'brand_admin' }).where(mine);
    expect(x).toMatchObject({ auto_rollout: { started: false }, error: expect.stringContaining('no longer manages signatures') }); expect(await mailbox()).not.toContain('Someone new');
    await w.d.db.update(t.signatureSyncSchedules).set({ updatedBy: null }); expect((await tick()).error).toContain('Save it again'); await schedule(); expect((await tick()).auto_rollout.started).toBe(true); expect(await mailbox()).toContain('Someone new');
  });
  it('tells people once, not at every run', async () => {
    const slack = ((await admin('GET', '/v1/connections')).body.data as any[]).find((c) => c.provider === 'slack')?.id, bamboo = ((await admin('GET', '/v1/connections')).body.data as any[]).find((c) => c.provider === 'bamboohr').id; if (!slack) return;
    await admin('POST', '/v1/notifications/channels', { connection_id: slack, events: ['signature_drift'] }); await schedule(brand, { connection_ids: [bamboo] }); const said = async () => ((await box('/_state/slack')).messages ?? []).length, before = await said();
    await tick(); await tick(); await tick(); expect(await said()).toBe(before + 1);
  });
  it('keeps and puts back the signature of every address someone sends from', async () => {
    await box('/gmail/_edit', { email: AMARA, address: DESK, signature: '<p>The desk</p>' }); const go = async (more: object) => settled((await brand('POST', '/v1/signatures/rollouts', { audience: 'pilot', ...more })).body.data.id);
    await go({}); expect(await mailbox(DESK), 'not asked for').toBe('<p>The desk</p>'); const r = await go({ include_aliases: true }); expect(r.results.find((x: any) => x.system === 'google').message).toBe('Also set on 1 other address they send from.'); expect(await mailbox(DESK)).toContain('Amara Osei');
    // From then on it stays the same as the main one, without asking each time.
    await retitle('amara.osei', 'Chair'); await tick(); expect(await mailbox(DESK)).toContain('Chair');
    const saved = await w.d.db.select().from(t.signatureMailboxes); expect(JSON.stringify(saved.map((x) => x.aliases))).not.toContain('The desk');
    await undo('google', [(await person('amara.osei')).id]); expect(await mailbox(DESK)).toContain('<p>The desk</p>');
    // Changed by hand after that: undoing leaves it alone.
    await go({ include_aliases: true }); await box('/gmail/_edit', { email: AMARA, address: DESK, signature: '<p>New desk</p>' }); const back = await undo('google', [(await person('amara.osei')).id]); expect(back.results[0].message).toContain('left alone'); expect(await mailbox(DESK)).toBe('<p>New desk</p>');
    expect((await brand('GET', `/v1/people/${(await person('amara.osei')).id}/aliases`)).body.data.aliases[0]).not.toHaveProperty('html');
  });
});
