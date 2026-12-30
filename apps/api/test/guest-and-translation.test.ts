import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { p } from '@galley/ast';
import { probe, world, type Call, type World } from './helpers.js';

/** Two places where writing or reading in the wrong place is hard to notice: AI translation, and what someone outside the company can see. */
let w: World, marketer: Call, lead: Call, reviewer: Call, legal: Call, viewer: Call, brand: Call;
beforeAll(async () => {
  w = await world({ campaigns: true });
  [marketer, lead, reviewer, legal, viewer, brand] = await Promise.all(['marketer', 'lead', 'reviewer', 'legal', 'viewer', 'brand'].map((u) => w.as(u))) as [Call, Call, Call, Call, Call, Call];
}, 60_000);
afterAll(async () => { await w?.close(); });

let n = 0;
/** A clean campaign. With `review`, it waits for its sign-offs, `upTo` of them already given. */
async function campaign(opt: { review?: boolean; upTo?: number; note?: string } = {}) {
  const made = (await marketer('POST', '/v1/emails', { name: `Words ${++n}`, template_id: w.seeded.templates['Client invitation'], settings: { title: 'Year end', subject: 'Plan ahead this winter', preheader: 'A short review with your advisor.' }, tracking: { utm_campaign: `words-${n}` } })).body.data.email;
  if (opt.review) expect((await marketer('POST', `/v1/emails/${made.id}/review`, { save_version: made.save_version })).status).toBe(200);
  for (const who of [lead, reviewer, legal].slice(0, opt.upTo ?? 0)) expect((await who('POST', `/v1/emails/${made.id}/review/decision`, { decision: 'approved', content_hash: made.content_hash, ...(opt.note ? { note: opt.note } : {}) })).status).toBe(200);
  return { id: made.id as string, version: made.save_version as number, hash: made.content_hash as string };
}
const read = async (id: string) => (await marketer('GET', `/v1/emails/${id}`)).body.data;
const localize = (who: Call, id: string, target_lang: string, save_version?: number) => who('POST', `/v1/emails/${id}/ai/localize`, { target_lang, ...(save_version ? { save_version } : {}) });

describe('AI translation writes only into the translation it is for', () => {
  it('refuses to write another language into the original, and says what to do instead', async () => {
    const src = await campaign(), before = await read(src.id);
    const no = await localize(marketer, src.id, 'de-DE', src.version);
    expect(no.status).toBe(422);
    expect(no.body.error).toMatchObject({ code: 'VALIDATION', message: 'This version is in en-US, so AI can\'t write de-DE into it. Create a linked de-DE translation first.' });
    // The original's own language is no way in either.
    const own = await localize(marketer, src.id, 'en-US', src.version);
    expect([own.status, own.body.error.message]).toEqual([422, 'This is the original. Create a linked translation, and AI writes into that.']);
    // Nor is the older route, which fills in a whole translation at once.
    const older = await marketer('POST', `/v1/emails/${src.id}/ai/translate`, { save_version: src.version });
    expect([older.status, older.body.error.code]).toEqual([422, 'VALIDATION']);
    expect(await read(src.id)).toMatchObject({ content_hash: before.content_hash, save_version: before.save_version, lang: 'en-US' });
  });

  it('points to the translation when there is one, and refuses a third language there', async () => {
    const src = await campaign(), [german] = (await marketer('POST', `/v1/emails/${src.id}/localize`, { languages: ['de-DE'] })).body.data;
    const no = await localize(marketer, src.id, 'de-DE');
    expect([no.status, no.body.error.details.emailId]).toEqual([422, german.id]);
    expect(no.body.error.message).toContain('Open the linked de-DE version.');
    const third = await localize(marketer, german.id, 'fr-FR');
    expect(third.status).toBe(422);
    expect(third.body.error.message).toBe('This version is in de-DE, so AI can\'t write fr-FR into it. Create a linked fr-FR translation first.');
  });

  it('translates from the original’s language, and leaves the original exactly as it was', async () => {
    const src = await campaign(), before = await read(src.id), [german] = (await marketer('POST', `/v1/emails/${src.id}/localize`, { languages: ['de-DE'] })).body.data;
    const r = await localize(marketer, german.id, 'de-DE', german.save_version);
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ source_lang: 'en-US', target_lang: 'de-DE', disclaimer_review: { required: true } });
    expect(r.body.data.changes.length).toBeGreaterThan(5);
    const saved = await marketer('PATCH', `/v1/emails/${german.id}/content`, { save_version: german.save_version, proposal: r.body.data.proposal, ops: r.body.data.changes.map((c: { op: unknown }) => c.op) });
    expect([saved.status, saved.body.data.declined]).toEqual([200, []]);
    expect((await read(german.id)).content_hash).not.toBe(german.content_hash);
    expect(await read(src.id)).toMatchObject({ content_hash: before.content_hash, save_version: before.save_version });
  });

  /** One saved change, or several, to a campaign as it is now. */
  const edit = async (id: string, ...ops: object[]) => { const r = await marketer('PATCH', `/v1/emails/${id}/content`, { save_version: (await read(id)).save_version, ops }); expect([r.status, r.body.data?.declined]).toEqual([200, []]); return r.body.data.email; };
  const heading = (text: string) => ({ content: [{ type: 'heading', level: 1, runs: [{ text }] }] }), HERO = 2, HEADLINE = 2, BUTTON = 4;
  const drift = async (id: string) => (await marketer('GET', `/v1/emails/${id}/drift`)).body.data;

  it('says which suggestions would replace somebody’s work', async () => {
    const src = await campaign(), [german] = (await marketer('POST', `/v1/emails/${src.id}/localize`, { languages: ['de-DE'] })).body.data;
    await edit(german.id, { op: 'update_element', moduleId: HERO, elementId: HEADLINE, patch: heading('Ein Plan für das neue Jahr') }, { op: 'update_settings', subject: 'Planen Sie voraus' });
    const { changes, untranslated } = (await localize(marketer, german.id, 'de-DE')).body.data, labels = (list: { id: string; target: { label: string } }[]) => list.map((c) => c.target.label);
    expect(labels(changes.filter((c: { id: string }) => !untranslated.includes(c.id)))).toEqual(['Subject line', 'Hero with image / Headline']);
    expect(labels(changes.filter((c: { id: string }) => untranslated.includes(c.id)))).toEqual(expect.arrayContaining(['Preheader', 'Title', 'Hero with image / Button']));
  });

  it('lists everything still to translate: settings, pictures and each audience’s own words', async () => {
    const src = await campaign(), set = (await marketer('GET', `/v1/segment-sets?library_id=${(await read(src.id)).library_id}`)).body.data.find((x: { name: string }) => x.name === 'Wealth Tiers');
    const withSet = await edit(src.id, { op: 'apply_segment_set', moduleId: HERO, segmentSetId: set.id }), dynamicId = withSet.doc.modules.find((m: { id: number }) => m.id === HERO).dynamic.id;
    await edit(src.id, { op: 'update_segment', dynamicId, segment: { segment: 'High Net Worth', elements: [{ id: HEADLINE, patch: heading('A private review of your plan') }] } });
    const [german] = (await marketer('POST', `/v1/emails/${src.id}/localize`, { languages: ['de-DE'] })).body.data, names = async () => (await drift(german.id)).untranslated.map((x: { name: string }) => x.name);
    expect(await names()).toEqual(expect.arrayContaining(['Subject line', 'Preheader', 'Title', 'Hero with image / Image', 'Hero with image / Headline', 'Hero with image / Headline for High Net Worth']));
    await edit(german.id, { op: 'update_segment', dynamicId, segment: { segment: 'High Net Worth', elements: [{ id: HEADLINE, patch: heading('Ein persönliches Gespräch über Ihren Plan') }] } });
    expect(await names()).not.toContain('Hero with image / Headline for High Net Worth');
    expect(await names()).toContain('Hero with image / Headline');
  });

  it('matching the original keeps every translated word, and brings the rest up to date', async () => {
    const src = await campaign(), [german] = (await marketer('POST', `/v1/emails/${src.id}/localize`, { languages: ['de-DE'] })).body.data;
    await edit(german.id, { op: 'update_element', moduleId: HERO, elementId: BUTTON, patch: { label: 'Termin vereinbaren' } }, { op: 'update_settings', subject: 'Planen Sie voraus' });
    await edit(src.id, { op: 'update_element', moduleId: HERO, elementId: BUTTON, patch: { label: 'Book a call', url: 'https://www.acme.example/call' } }, { op: 'update_element', moduleId: HERO, elementId: HEADLINE, patch: heading('Look ahead with us') }, { op: 'update_settings', preheader: 'It takes an hour.' });
    const before = await drift(german.id);
    expect([before.inSync, before.outdated.map((x: { name: string }) => x.name)]).toEqual([false, ['Hero with image / Button']]);
    const r = await marketer('POST', `/v1/emails/${german.id}/sync`, { save_version: (await read(german.id)).save_version }); expect(r.status).toBe(200);
    const { doc, lang } = await read(german.id), hero = doc.modules.find((m: { id: number }) => m.id === HERO).rows.flatMap((x: any) => x.columns.flatMap((c: any) => c.elements)), at = (id: number) => hero.find((e: { id: number }) => e.id === id);
    expect(lang).toBe('de-DE');
    expect(at(BUTTON)).toMatchObject({ label: 'Termin vereinbaren', url: 'https://www.acme.example/call' });
    expect(at(HEADLINE).content[0].runs[0].text).toBe('Look ahead with us');
    expect(doc.settings).toMatchObject({ subject: 'Planen Sie voraus', preheader: 'It takes an hour.' });
    const after = await drift(german.id);
    expect(after).toMatchObject({ inSync: true, outdated: [] });
    expect(after.untranslated.map((x: { name: string }) => x.name)).toEqual(expect.arrayContaining(['Hero with image / Headline', 'Preheader']));
  });

  describe('when a section has a newer version', () => {
    const { text, button, def } = probe, site = 'https://www.acme.example', LONG = 'Ein Plan, der das ganze Jahr zu Ihnen passt';
    const words = async (id: string): Promise<Record<string, unknown>> => { const m = (await read(id)).doc.modules.find((x: { name: string }) => x.name === 'Probe'); return { version: m.version, ...Object.fromEntries(m.rows.flatMap((r: any) => r.columns.flatMap((c: any) => c.elements)).map((e: any) => [e.name, e.label ?? e.content[0].runs[0].text])) }; };
    const say = (id: string, moduleId: number, elementId: number, copy: string) => edit(id, { op: 'update_element', moduleId, elementId, patch: elementId === 3 ? { label: copy } : { content: [p(copy)] } });
    const update = async (id: string, moduleId: number) => expect((await marketer('POST', `/v1/emails/${id}/modules/${moduleId}/upgrade`, { apply: true })).status).toBe(200);
    const match = async (id: string) => { const r = await marketer('POST', `/v1/emails/${id}/sync`, { save_version: (await read(id)).save_version }); expect(r.status, JSON.stringify(r.body)).toBe(200); return r.body.data.declined as { message: string; attempted: string }[]; };
    /** An original and its translation on version 1, then version 2 published: a shorter headline, and a note that was not there. */
    const pair = async (key: string) => {
      await probe.publish(brand, w, def(key, [text(1, 'Headline', 'First headline'), text(2, 'Body', 'First body'), button(3, 'Action', 'Book a call', `${site}/call`)]));
      const made = await marketer('POST', '/v1/emails', { name: `Words ${key}`, library_id: w.seeded.libraries.wealth_management, modules: [key], tracking: { utm_campaign: key.replace('_', '-') } }); expect(made.status).toBe(201);
      const src = made.body.data.email.id as string, moduleId = made.body.data.email.doc.modules.find((m: { key: string }) => m.key === key).id as number, [german] = (await marketer('POST', `/v1/emails/${src}/localize`, { languages: ['de-DE'] })).body.data;
      await say(german.id, moduleId, 2, 'Mein Text.');
      return { src, moduleId, german: german.id as string, next: () => probe.publish(brand, w, def(key, [text(1, 'Headline', 'Second headline', { maxChars: 20 }), text(2, 'Body', 'Second body'), button(3, 'Action', 'Book now', `${site}/now`), text(4, 'Note', 'A new note')])) };
    };

    it('keeps translated words when the original moves on, and lists the ones that no longer fit', async () => {
      const { src, german, moduleId, next } = await pair('probe_moved');
      await say(german, moduleId, 1, LONG); await say(german, moduleId, 3, 'Termin vereinbaren');
      await next(); await update(src, moduleId); await say(src, moduleId, 1, 'Plan ahead');
      const no = await match(german);
      expect(await words(german)).toEqual({ version: 2, Headline: 'Plan ahead', Body: 'Mein Text.', Action: 'Termin vereinbaren', Note: 'A new note' });
      expect(no).toEqual([expect.objectContaining({ message: expect.stringMatching(/^Headline: .*limit is 20/), attempted: LONG })]);
      const after = await drift(german); expect(after.inSync).toBe(true);
      expect(after.untranslated.map((x: { name: string }) => x.name).filter((x: string) => x.startsWith('Probe'))).toEqual(['Probe / Headline', 'Probe / Note']);
    });

    it('keeps them when each was updated by itself', async () => {
      const { src, german, moduleId, next } = await pair('probe_both');
      await next(); await update(src, moduleId); await update(german, moduleId); await say(src, moduleId, 3, 'Call us');
      expect(await match(german)).toEqual([]);
      expect(await words(german)).toEqual({ version: 2, Headline: 'First headline', Body: 'Mein Text.', Action: 'Call us', Note: 'A new note' });
    });

    it('does not take the translation back to an older version', async () => {
      const { src, german, moduleId, next } = await pair('probe_ahead');
      await next(); await update(german, moduleId); await say(src, moduleId, 3, 'Call us');
      expect(await match(german)).toEqual([]);
      expect(await words(german)).toEqual({ version: 2, Headline: 'First headline', Body: 'Mein Text.', Action: 'Call us', Note: 'A new note' });
    });

    it('says nothing about words nobody translated', async () => {
      const { src, german, moduleId, next } = await pair('probe_plain');
      await say(src, moduleId, 1, 'An original headline that is long'); await match(german);
      await next(); await update(src, moduleId); await say(src, moduleId, 1, 'Plan ahead');
      expect(await match(german)).toEqual([]);
      expect((await words(german)).Headline).toBe('Plan ahead');
    });

    it('carries each audience’s own words too', async () => {
      const { src, german, moduleId, next } = await pair('probe_groups'), set = (await marketer('GET', `/v1/segment-sets?library_id=${(await read(src)).library_id}`)).body.data.find((x: { name: string }) => x.name === 'Wealth Tiers');
      const withSet = await edit(src, { op: 'apply_segment_set', moduleId, segmentSetId: set.id }), dynamicId = withSet.doc.modules.find((m: { id: number }) => m.id === moduleId).dynamic.id, own = (id: string, segment: string, ...copy: [number, string][]) => edit(id, { op: 'update_segment', dynamicId, segment: { segment, elements: copy.map(([e, c]) => ({ id: e, patch: { content: [p(c)] } })) } });
      await own(src, 'High Net Worth', [1, 'For you'], [2, 'A private review.']); await match(german);
      await own(german, 'High Net Worth', [1, LONG], [2, 'Ein persönliches Gespräch.']);
      await next(); await update(src, moduleId);
      const no = await match(german); expect(no.map((d) => d.attempted)).toEqual([LONG]);
      const { dynamic } = (await read(german)).doc.modules.find((m: { id: number }) => m.id === moduleId), hnw = dynamic.versions.find((v: { segmentId: string }) => v.segmentId === dynamic.set.segments.find((x: { name: string }) => x.name === 'High Net Worth').id).overrides;
      expect([hnw[1].content[0].runs[0].text, hnw[2].content[0].runs[0].text]).toEqual(['For you', 'Ein persönliches Gespräch.']);
    });
  });

  it('gives nobody a new way in', async () => {
    const src = await campaign(), [german] = (await marketer('POST', `/v1/emails/${src.id}/localize`, { languages: ['de-DE'] })).body.data;
    expect((await localize(viewer, german.id, 'de-DE')).status).toBe(403);
    expect((await localize(marketer, german.id, 'de-DE', 99)).status).toBe(409);
  });
});

describe('a guest sees their own conversation and nothing else', () => {
  const link = async (id: string, name: string, who: Call = marketer, more: object = {}) => {
    const r = await who('POST', `/v1/emails/${id}/external-review`, { reviewer_name: name, reviewer_email: `${name.split(' ')[0]!.toLowerCase()}@outside.example`, ...more });
    expect(r.status).toBe(201);
    return { id: r.body.data.id as string, token: r.body.data.token as string };
  };
  const view = async (token: string) => (await w.anon('GET', `/v1/ext-review/${token}`)).body.data;
  const say = (token: string, body: string, parent_id?: string) => w.anon('POST', `/v1/ext-review/${token}/comments`, { body, ...(parent_id ? { parent_id } : {}) });

  it('never shows what the team wrote to each other', async () => {
    const c = await campaign({ review: true, upTo: 1, note: 'INTERNAL approver note' });
    const team = (await marketer('POST', `/v1/emails/${c.id}/comments`, { body: 'INTERNAL thread' })).body.data;
    expect((await lead('POST', `/v1/emails/${c.id}/comments`, { body: 'INTERNAL reply', parentId: team.id })).status).toBe(201);
    const priya = await link(c.id, 'Priya Shah'), omar = await link(c.id, 'Omar Diaz');
    const first = (await say(priya.token, 'Please check the second paragraph.')).body.data;
    expect((await say(omar.token, 'Omar only')).status).toBe(201);
    expect((await marketer('POST', `/v1/emails/${c.id}/comments`, { body: 'Done, thank you.', parentId: first.id })).status).toBe(201);

    const seen = await view(priya.token), raw = JSON.stringify(seen);
    expect(seen.comments.map((x: { body: string; mine: boolean }) => [x.body, x.mine])).toEqual([['Please check the second paragraph.', true], ['Done, thank you.', false]]);
    expect(raw).not.toContain('INTERNAL');
    expect(raw).not.toContain('Omar');
    // They still see who has signed, just not what those people said.
    expect(seen.review.stages[0]).toMatchObject({ decision: 'approved', note: null });
    expect(seen.review.stages[0].decided_by).toBeTruthy();
    // The team sees everything.
    expect((await marketer('GET', `/v1/emails/${c.id}/comments`)).body.data).toHaveLength(5);
  });

  it('is told who sent the link, and can pin a note to any part by name', async () => {
    const c = await campaign({ review: true }), priya = await link(c.id, 'Priya Shah', reviewer), seen = await view(priya.token), hero = seen.sections.find((m: { name: string }) => m.name === 'Hero with image');
    const host = (await reviewer('GET', '/v1/me')).body.data;
    expect(seen.from).toEqual({ name: host.name, company: host.tenant.name });
    expect(hero.parts.map((x: { name: string }) => x.name)).toEqual(['Image', 'Headline', 'Introduction', 'Button']);
    // Without these markers in the page, nothing on it can be selected.
    expect(seen.variants[0].html).toContain(`data-g-el="${hero.id}:${hero.parts[1].id}"`);
    expect(seen.variants[0].who).toEqual([]);
    expect(JSON.stringify({ ...seen, variants: [] })).not.toContain('@acme.example');
    expect((await w.anon('POST', `/v1/ext-review/${priya.token}/comments`, { body: 'Too bold.', module_id: hero.id, element_id: hero.parts[1].id })).status).toBe(201);
    expect((await view(priya.token)).comments[0]).toMatchObject({ module_id: hero.id, element_id: hero.parts[1].id, mine: true });
  });

  it('can answer only in a thread they started', async () => {
    const c = await campaign({ review: true }), team = (await marketer('POST', `/v1/emails/${c.id}/comments`, { body: 'INTERNAL thread' })).body.data;
    const priya = await link(c.id, 'Priya Shah'), omar = await link(c.id, 'Omar Diaz'), theirs = (await say(omar.token, 'From Omar')).body.data, mine = (await say(priya.token, 'From Priya')).body.data;
    for (const other of [team.id, theirs.id]) expect((await say(priya.token, 'Let me in', other)).status).toBe(404);
    expect((await say(priya.token, 'One more thing.', mine.id)).status).toBe(201);
    expect((await view(priya.token)).comments).toHaveLength(2);
  });

  it('gets back the note they signed with, and the team sees where each link stands', async () => {
    const c = await campaign({ review: true, upTo: 1, note: 'INTERNAL approver note' }), standing = async () => Object.fromEntries((await reviewer('GET', `/v1/emails/${c.id}/external-review?type=links`)).body.data.map((l: { reviewer_name: string; standing: string; signs_for: string | null }) => [l.reviewer_name, [l.standing, l.signs_for]]));
    const priya = await link(c.id, 'Priya Shah', reviewer, { stage_key: 'brand', can_approve: true }), sofia = await link(c.id, 'Sofia Lund', legal, { stage_key: 'legal', can_approve: true });
    await link(c.id, 'Omar Diaz');
    const host = (await view(priya.token)).reviewer.signs_for;
    expect(await standing()).toMatchObject({ 'Priya Shah': ['ready', host], 'Sofia Lund': ['not_yet', expect.any(String)], 'Omar Diaz': ['comment_only', null] });
    expect((await w.anon('POST', `/v1/ext-review/${priya.token}/approve`, { decision: 'approved', content_hash: c.hash, note: 'Fine by me.' })).status).toBe(200);
    const after = await view(priya.token);
    expect(after.reviewer).toMatchObject({ standing: 'signed', can_approve: false });
    expect(after.review.stages.map((s: { note: string | null; mine: boolean }) => [s.note, s.mine])).toEqual([[null, false], ['Fine by me.', true], [null, false]]);
    expect((await view(sofia.token)).review.stages.map((s: { note: string | null }) => s.note)).toEqual([null, null, null]);
    // A change to the campaign ends the last link's right to sign, and the list says so.
    const now = await read(c.id);
    expect((await marketer('PATCH', `/v1/emails/${c.id}/content`, { save_version: now.save_version, ops: [{ op: 'update_element', moduleId: 2, elementId: 3, patch: { content: [p('New words.')] } }] })).status).toBe(200);
    expect(await standing()).toMatchObject({ 'Priya Shah': ['signed', host], 'Sofia Lund': ['outdated', expect.any(String)] });
  });
});
