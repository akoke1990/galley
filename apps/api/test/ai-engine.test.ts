import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { elementsOf, elementText, type Doc } from '@galley/ast';
import { fail, provider, say, standIn, type Live, type Reply, type Sent } from '../../../packages/ai/test/providers.js';
import { encrypt } from '../src/crypto.js';
import { t } from '../src/db/index.js';
import { fetchPublicUrl } from '../src/services/assets.js';
import { verifyChain } from '../src/services/audit.js';
import { readSite } from '../src/services/website.js';
import { world, type Call, type World } from './helpers.js';

type Json = Record<string, any>;
let w: World, marketer: Call, admin: Call, lead: Call;
beforeAll(async () => { w = await world({ campaigns: true }); [marketer, admin, lead] = await Promise.all(['marketer', 'admin', 'lead'].map(w.as)) as [Call, Call, Call]; }, 60_000);
afterEach(async () => { await w.d.db.delete(t.llmConfigs); });
afterAll(async () => { await w?.close(); }, 30_000);

/** Points the workspace at a stand-in for one test, with its key stored the way the settings page stores it. */
async function use(id: Live, replies: (Reply | ((sent: Sent) => Reply))[], model?: string) {
  const { cfg, seen } = await provider(id, replies, model);
  await w.d.db.delete(t.llmConfigs);
  await w.d.db.insert(t.llmConfigs).values({ tenantId: w.seeded.tenantId, provider: id, model: cfg.model, baseUrl: cfg.baseUrl, apiKey: encrypt('tenant-key', w.d.env.SECRET_KEY) });
  return seen;
}
const trail = async (id: string, action: string) => ((await lead('GET', `/v1/audit?target_id=${id}`)).body.data as { action: string; data: Json }[]).find((x) => x.action === action)!.data;
/** What a drafting request offered to write. */
const offered = (sent: Sent) => JSON.parse(/<slots>\n([\s\S]+)\n<\/slots>/.exec(JSON.stringify(sent.body.messages.at(-1).content).startsWith('"') ? sent.body.messages.at(-1).content : '')![1]!) as { slots: { ref: string; kind: string; current: string; problem?: string }[] };
const everything = (doc: Doc) => [doc.settings.subject, doc.settings.preheader, ...doc.modules.flatMap((m) => elementsOf(m).map(elementText))].join('\n');

describe('a draft from a brief', () => {
  const brief = 'Our advisors review your plan with you each spring. A meeting takes 45 minutes, in person or by video.';
  const start = (more: Json = {}) => marketer('POST', '/v1/ai/drafts', { name: 'Spring', template_id: w.seeded.templates['Client invitation'], brief, ...more });
  /** Copy that says nothing new, except where a test replaces it. */
  const plain = (sent: Sent, swap: (ref: string, kind: string) => string | undefined = () => undefined) => JSON.stringify({ subject: 'Your spring review', preheader: 'Meet your advisor', copy: offered(sent).slots.map((s) => ({ ref: s.ref, text: swap(s.ref, s.kind) ?? (s.kind === 'button' ? 'Book a review' : /^#/.test(s.current) ? '# Your spring review' : 'Meet your advisor each spring.') })) });

  it('from the sample writer: its one mistake is caught, repaired and leaves nothing to check', async () => {
    const wf = (await marketer('GET', '/v1/connections')).body.data.find((c: Json) => c.provider === 'workfront').id, text = (await marketer('GET', `/v1/briefs/${wf}/WF-1001`)).body.data.text as string;
    const r = await start({ brief: text }), d = r.body.data; expect(r.status).toBe(201);
    expect(d.rounds[0].declined.map((x: Json) => x.rule)).toContain('prohibited-term'); expect(d.rounds[0].declined[0].path).toMatch(/^modules\.\d+\.elements\.\d+/);
    expect([d.declined, d.flagged, d.stopped]).toEqual([[], [], undefined]); expect(d.applied.length).toBeGreaterThan(3);
  });
  it('from a model: an invented figure is never saved, and the place that kept its copy is named', async () => {
    let first = ''; const seen = await use('compatible', [(sent) => { first ||= offered(sent).slots.find((s) => /^#/.test(s.current))!.ref; return say.compatible(plain(sent, (ref) => (ref === first ? '# Clients save 32% a year' : undefined))); }]);
    const r = await start(), d = r.body.data, [m, el] = first.split('.'); expect(r.status).toBe(201); expect(seen).toHaveLength(3);
    expect(offered(seen[1]!).slots).toMatchObject([{ ref: first, problem: '"32%" is not in the brief or the template.' }]);
    expect(d.declined).toEqual([{ code: 'GUARDRAIL_VIOLATION', rule: 'new-fact', path: `modules.${m}.elements.${el}`, message: '"32%" is not in the brief or the template.', attempted: '32%' }]);
    const saved = (await marketer('GET', `/v1/emails/${d.email.id}`)).body.data.doc as Doc; expect(everything(saved)).not.toContain('32%'); expect(saved.settings.subject).toBe('Your spring review');
    expect(await trail(d.email.id, 'ai.generated')).toMatchObject({ provider: 'compatible', unresolved: 1, flagged: 0, rounds: [{ declined: [{ rule: 'new-fact' }] }, {}, {}] });
  });
  it('from a model that never answers: no blank campaign is left behind, and the next try makes one', async () => {
    const made = async () => (await w.d.db.select({ id: t.emails.id }).from(t.emails)).length, before = await made();
    await use('google', [fail.google(400, 'INVALID_ARGUMENT', 'API_KEY_INVALID')]); const r = await start(); expect([r.status, r.body.error.details.problem]).toEqual([502, 'key']); expect(await made()).toBe(before);
    await w.d.db.delete(t.llmConfigs); expect((await start()).status).toBe(201); expect(await made()).toBe(before + 1); expect(await verifyChain(w.d.db, w.seeded.tenantId)).toMatchObject({ valid: true });
  });
  it('from a model that fails part-way: what passed is saved, with the reason it stopped', async () => {
    let first = ''; await use('compatible', [(sent) => { first = offered(sent).slots[0]!.ref; return say.compatible(plain(sent, (ref) => (ref === first ? `# ${'Spring '.repeat(12)}` : undefined))); }, fail.openai(503, 'server_error')]);
    const d = (await start()).body.data; expect(d.stopped).toBe('The provider is overloaded right now. Try again shortly.'); expect(d.declined).toMatchObject([{ rule: 'max-chars' }]); expect(d.applied.length).toBeGreaterThan(3);
    expect(await trail(d.email.id, 'ai.generated')).toMatchObject({ stopped: d.stopped });
  });
  it('from Anthropic: asks for the right effort, and records the model that really wrote it', async () => {
    const seen = await use('anthropic', [(sent) => standIn(plain(sent), 'claude-opus-5-6', 'claude-opus-4-8')], 'claude-opus-5-6'), d = (await start()).body.data;
    expect(seen).toHaveLength(1); expect(seen[0]!.headers.authorization).toBe('Bearer tenant-key'); expect(seen[0]!.body).toMatchObject({ model: 'claude-opus-5-6', fallbacks: 'default', output_config: { effort: 'medium', format: { type: 'json_schema' } } });
    expect(await trail(d.email.id, 'ai.generated')).toMatchObject({ provider: 'anthropic', model: 'claude-opus-4-8' });
  });
  it('a translation says which figure to check', async () => {
    const source = (await start()).body.data.email, set = await marketer('PATCH', `/v1/emails/${source.id}/content`, { save_version: source.save_version, ops: [{ op: 'update_settings', subject: 'Meet for 45 minutes' }] }); expect(set.status).toBe(200);
    const german = (await marketer('POST', `/v1/emails/${source.id}/localize`, { languages: ['de-DE'] })).body.data[0];
    const seen = await use('compatible', [(sent) => { const { slots } = offered(sent); return say.compatible(JSON.stringify({ subject: 'Ein kurzes Gespräch', preheader: 'Ein Gespräch', copy: slots.map((s) => ({ ref: s.ref, text: s.current })) })); }]);
    const r = await marketer('POST', `/v1/emails/${german.id}/ai/translate`, { save_version: german.save_version }); expect(r.status).toBe(200); expect(seen).toHaveLength(2);
    expect(r.body.data.flagged).toEqual([{ code: 'GUARDRAIL_VIOLATION', rule: 'dropped-fact', path: 'settings.subject', message: '"45" is missing from the translation.', attempted: '45' }]); expect(r.body.data.email.doc.settings.subject).toBe('Ein kurzes Gespräch');
  });
});

describe('when the model can\'t answer', () => {
  const ask = async () => { const id = w.seeded.emails.review!, x = (await marketer('GET', `/v1/emails/${id}`)).body.data; return marketer('POST', `/v1/emails/${id}/ai/propose`, { instruction: 'Shorten the subject', save_version: x.save_version }); };
  it.each<[string, Live, Reply, string, string]>([
    ['declines', 'anthropic', say.anthropic('', 'refused'), 'refused', 'The model declined this request. Change the wording and try again.'],
    ['runs out of room', 'openai', say.openai('{"edits":[', 'cut_off'), 'cut_off', 'The model ran out of room before it finished. Try one section at a time.'],
    ['answers with something else', 'compatible', say.compatible('Sure!'), 'not_json', 'The model did not return valid JSON. Try again.'],
    ['answers in the wrong shape', 'google', say.google('{"edits":"none"}'), 'wrong_shape', 'The model returned an unexpected shape. Try again.'],
    ['has a rejected key', 'google', fail.google(400, 'INVALID_ARGUMENT', 'API_KEY_INVALID'), 'key', 'The provider rejected the API key.'],
    ['has no credit left', 'openai', fail.openai(429, 'insufficient_quota', 'credit_balance_exhausted'), 'no_credit', 'The provider account has reached its credit or spending limit. Someone who manages that account must raise it.'],
  ])('because it %s, the person reads why', async (_what, id, reply, problem, message) => {
    await use(id, [reply]); const r = await ask();
    expect([r.status, r.body.error.code, r.body.error.message, r.body.error.details]).toEqual([502, 'UPSTREAM', message, { provider: id, problem }]);
    expect(r.raw.toString()).not.toContain('SECRET'); expect(r.raw.toString()).not.toContain('tenant-key');
  });
  it('the settings test shows the same reason', async () => {
    await use('anthropic', [fail.anthropic(404, 'not_found_error')], 'claude-opus-99'); expect((await admin('POST', '/v1/settings/llm/test')).body.data).toEqual({ ok: false, message: 'The provider does not recognize the model "claude-opus-99".' });
    await w.d.db.delete(t.llmConfigs).where(eq(t.llmConfigs.tenantId, w.seeded.tenantId)); await use('anthropic', [say.anthropic('{"ok":true}')], 'claude-opus-5-6'); expect((await admin('POST', '/v1/settings/llm/test')).body.data).toEqual({ ok: true, message: 'claude-opus-5-6 answered.' });
  });
});

describe('visual QA', () => {
  const look = (body: Json = {}) => marketer('POST', `/v1/emails/${w.seeded.emails.review}/ai/vision-qa`, { profiles: ['gmail-web'], ...body });
  it('sends the pictures at high effort, and names the model that answered', async () => {
    const seen = await use('anthropic', [standIn('{"findings":[{"profileId":"gmail-web","severity":"low","category":"typography","title":"One word alone on a line","detail":"The headline ends with one word on its own line.","suggestion":"Shorten it."}]}', 'claude-opus-5-6', 'claude-opus-4-8')], 'claude-opus-5-6');
    const r = await look(), d = r.body.data; expect(r.status).toBe(200); expect(seen).toHaveLength(1);
    expect(seen[0]!.body.output_config.effort).toBe('high'); expect(seen[0]!.body.messages[0].content.map((x: Json) => x.type)).toEqual(['text', 'image', 'text']);
    expect(d.findings).toContainEqual(expect.objectContaining({ source: 'vision_model', title: 'One word alone on a line' })); expect(d.writer.model).toBe('claude-opus-4-8'); expect(d).not.toHaveProperty('unreviewed');
    expect(await trail(w.seeded.emails.review!, 'ai.vision_qa')).toMatchObject({ model: 'claude-opus-4-8' });
  }, 45_000);
  it('keeps the measurements when the model fails, and says nobody looked', async () => {
    await use('openai', [fail.openai(429, 'insufficient_quota', 'credit_balance_exhausted')]); const r = await look(), d = r.body.data; expect(r.status).toBe(200);
    expect(d.unreviewed).toContain('reached its credit or spending limit'); expect(d.summary).toContain('No model looked at the pictures.'); expect(d.findings.every((f: Json) => f.source === 'metric')).toBe(true);
    expect(await trail(w.seeded.emails.review!, 'ai.vision_qa')).toMatchObject({ unreviewed: d.unreviewed });
  }, 45_000);
});

describe('advice before review', () => {
  it('keeps what the word list found when the model fails, and says the model read nothing', async () => {
    const id = (await marketer('POST', '/v1/emails', { name: 'Promise', template_id: w.seeded.templates['Client invitation'], settings: { title: 'P', subject: 'Plan ahead', preheader: 'Choose a time.' } })).body.data.email.id;
    expect((await marketer('PATCH', `/v1/emails/${id}/content`, { ops: [{ op: 'update_element', moduleId: 2, elementId: 2, patch: { content: [{ type: 'heading', level: 1, runs: [{ text: 'Your savings will grow' }] }] } }] })).status).toBe(200);
    await use('google', [fail.google(400, 'INVALID_ARGUMENT', 'API_KEY_INVALID')]); const r = await marketer('POST', `/v1/emails/${id}/ai/review`, {}), d = r.body.data; expect(r.status).toBe(200);
    expect(d.unreviewed).toBe('The provider rejected the API key.'); expect(d.findings).toContainEqual(expect.objectContaining({ quote: 'will grow', source: 'rule' })); expect(await trail(id, 'ai.reviewed')).toMatchObject({ unreviewed: d.unreviewed });
  });
});

describe('setting up a brand', () => {
  const boot = (as: Call, body: Json) => as('POST', '/v1/brand-books/bootstrap', body), html = '<html><head><title>Harbor Bank</title><style>:root{--harbor:#0B4F6C}body{font-family:Inter,sans-serif;color:#0B4F6C}</style></head><body><p>Welcome aboard.</p></body></html>';
  it('says a page was not read, and that its colors are only starting values', async () => {
    const r = await boot(marketer, { website_url: 'https://127.0.0.1/' }), d = r.body.data; expect(r.status).toBe(200);
    expect(d.sources).toEqual([{ name: 'Website', state: 'not_read', found: [], note: 'Galley found no public https website at that address.' }]); expect(d.origins.palette.map((o: Json) => o.kind)).toEqual(d.brand.palette.map(() => 'default'));
  });
  it('says where in the page a value was read', async () => {
    const d = (await boot(marketer, { website_url: 'https://harbor.example', website_html: html })).body.data;
    expect(d.sources[0]).toMatchObject({ state: 'read', found: ['1 color', '1 font'] }); expect(d.origins.palette[d.brand.palette.findIndex((c: Json) => c.hex === '#0B4F6C')]).toEqual({ kind: 'read', where: 'Website (--harbor)' });
  });
  it('creates exactly what was checked, without asking the model again', async () => {
    const answer = (name: string) => say.compatible(JSON.stringify({ brandName: name, palette: [], voice: { description: `${name} speaks plainly.`, maxExclamations: 0, maxSentenceWords: 20, avoidAllCaps: true, preferred: [] }, prohibited: [], additionalDomains: [], disclaimers: [], moduleRationales: { header: 'Top.', hero: `Opens ${name}.`, body_letter: '', callout_cta: '', legal_footer: '' } }));
    const seen = await use('compatible', [answer('First Harbor'), answer('Second Harbor')]), brand = await w.as('brand'), seenFirst = (await boot(brand, { website_html: html })).body.data;
    expect(seenFirst.brand.name).toBe('First Harbor');
    const made = await boot(brand, { apply: true, module_prefix: 'hb', reviewed: { brand: seenFirst.brand, rationales: Object.fromEntries(seenFirst.modules.map((m: Json) => [m.key, m.rationale])) } }); expect(made.status).toBe(201); expect(seen).toHaveLength(1);
    const saved = (await brand('GET', '/v1/brand-books')).body.data.find((b: Json) => b.id === made.body.data.applied.brand_book_id); expect(saved.data).toEqual(seenFirst.brand);
    const drafts = await w.d.db.select().from(t.modules).where(eq(t.modules.tenantId, w.seeded.tenantId));
    for (const m of seenFirst.modules as Json[]) expect(drafts.find((x) => x.key === `hb_${m.key}`)?.def).toEqual({ ...m, key: `hb_${m.key}`, version: 1 });
    // A second brand gets modules of its own, and never replaces the first brand's or a draft someone is working on.
    const before = await w.d.db.select().from(t.modules).where(eq(t.modules.tenantId, w.seeded.tenantId)), reviewed = { brand: seenFirst.brand };
    expect((await boot(brand, { apply: true, module_prefix: 'hb', reviewed })).body.error.message).toBe('There is already a module called "hb_header". Choose another prefix.');
    const again = [await boot(brand, { apply: true, reviewed }), await boot(brand, { apply: true, reviewed }), await boot(brand, { apply: true, reviewed })].map((r) => r.body.data.applied.module_keys[0]);
    expect(again).toEqual(['header', 'first_harbor_header', 'first_harbor_2_header']);
    const after = await w.d.db.select().from(t.modules).where(eq(t.modules.tenantId, w.seeded.tenantId)); expect(after).toEqual(expect.arrayContaining(before)); expect(after).toHaveLength(before.length + 15);
    // Only a brand, never a module: that part can't be used to bring in a layout of one's own.
    expect((await boot(brand, { apply: true, reviewed: { brand: seenFirst.brand, modules: seenFirst.modules } })).status).toBe(422); expect((await boot(marketer, { apply: true, reviewed: { brand: seenFirst.brand } })).status).toBe(403);
  });
});

describe('reading a web page', () => {
  const page = (body: string, status = 200, headers: Record<string, string> = { 'content-type': 'text/html; charset=utf-8' }) => new Response(status === 301 ? null : body, { status, headers });
  const go = (steps: Record<string, Response | Error>) => { const asked: string[] = []; return { asked, get: (async (url: string) => { asked.push(url); const x = steps[url]; if (!x || x instanceof Error) throw x ?? new Error('ENOTFOUND'); return x; }) as typeof fetchPublicUrl }; };
  it('follows a site to its real address, over https at every step', async () => {
    const { asked, get } = go({ 'https://acme.example': page('', 301, { location: 'http://www.acme.example/' }), 'https://www.acme.example/': page('', 301, { location: '/en' }), 'https://www.acme.example/en': page('<p>Hi</p>') });
    expect(await readSite('http://acme.example', undefined, get)).toEqual({ html: '<p>Hi</p>', url: 'https://www.acme.example/en' }); expect(asked).toHaveLength(3);
  });
  it('checks each step again, so a site can\'t lead into a private network', async () => {
    const get = ((url: string, init: object) => (url === 'https://acme.example' ? Promise.resolve(page('', 301, { location: 'https://127.0.0.1/admin' })) : fetchPublicUrl(url, init))) as typeof fetchPublicUrl;
    expect(await readSite('https://acme.example', undefined, get)).toEqual({ problem: 'Galley found no public https website at that address.' });
  });
  it.each<[string, Response | Error, string]>([
    ['refuses', page('no', 403), 'The site answered with an error (403).'], ['sends a file', page('%PDF', 200, { 'content-type': 'application/pdf' }), 'That address is a file, not a web page.'], ['sends nothing', page('  '), 'The page came back empty.'],
    ['sends too much', new Error('The answer is too large.'), 'The page is larger than 1 MB.'], ['is slow', new Error('The address did not answer in time.'), 'The site took too long to answer.'], ['is down', new Error('ECONNREFUSED 203.0.113.9'), 'The site could not be reached.'],
  ])('says why when a site %s', async (_what, reply, problem) => { expect(await readSite('https://acme.example', undefined, go({ 'https://acme.example': reply }).get)).toEqual({ problem }); });
  it('stops a site that never settles', async () => { const { asked, get } = go({}); expect(await readSite('https://acme.example', undefined, (async (u: string, i: object) => { await get(u, i).catch(() => undefined); return page('', 301, { location: '/again' }); }) as typeof fetchPublicUrl)).toEqual({ problem: 'The site kept redirecting.' }); expect(asked).toHaveLength(5); });
});
