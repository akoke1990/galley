import { createHash, randomUUID } from 'node:crypto';
import { load } from 'cheerio';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { contentHash, elementText, elementsOf, p, type BrandBook, type Doc, type ModuleInstance } from '@galley/ast';
import { encrypt } from '../src/crypto.js';
import { t } from '../src/db/index.js';
import { sealChatAddresses } from '../src/services/release.js';
import { probe, world, type Call, type World } from './helpers.js';

/** Rules that must hold however a change arrives: typed, upgraded, imported or already stored. */
let w: World, admin: Call, brand: Call, marketer: Call;

beforeAll(async () => {
  w = await world({ campaigns: true });
  [admin, brand, marketer] = await Promise.all(['admin', 'brand', 'marketer'].map((u) => w.as(u))) as [Call, Call, Call];
}, 60_000);
afterAll(async () => { await w?.close(); });

/** A new draft from a template, with its first section that has the given key. */
async function draft(template = 'Client invitation'): Promise<{ id: string; save_version: number; doc: Doc; module(key: string): ModuleInstance }> {
  const r = await marketer('POST', '/v1/emails', { name: `Rules ${Math.random().toString(36).slice(2, 8)}`, template_id: w.seeded.templates[template], settings: { title: 'Autumn', subject: 'Autumn invitation', preheader: 'Book a time' }, tracking: { utm_campaign: 'autumn-invite' } });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const { id, save_version, doc } = r.body.data.email;
  return { id, save_version, doc, module: (key) => (doc as Doc).modules.find((m) => m.key === key)! };
}
const edit = (id: string, ...ops: object[]) => marketer('PATCH', `/v1/emails/${id}/content`, { ops });
/** Writes a document past every check, as an older version or a restored backup would have left it. */
async function store(id: string, change: (doc: Doc) => void): Promise<void> {
  const [row] = await w.d.db.select().from(t.emails).where(eq(t.emails.id, id)), doc = structuredClone(row!.doc);
  change(doc);
  await w.d.db.update(t.emails).set({ doc, contentHash: contentHash(doc) }).where(eq(t.emails.id, id));
}
const issues = async (id: string) => ((await marketer('POST', `/v1/emails/${id}/qa`)).body.data.issues as { rule: string; severity: string; message: string; moduleId?: number }[]);
/** Every email and page that ships with the sample data. */
const seededEmails = async () => (await w.d.db.select({ id: t.emails.id, name: t.emails.name, channel: t.emails.channel }).from(t.emails)).filter((e) => e.channel !== 'signature' && !e.name.startsWith('Rules ')).map((e) => e.id);
async function approve(id: string): Promise<void> {
  const asked = await askReview(id); expect(asked.status, JSON.stringify(asked.body)).toBe(200);
  const hash = (await marketer('GET', `/v1/emails/${id}`)).body.data.content_hash;
  for (const who of ['lead', 'reviewer', 'legal']) expect((await (await w.as(who))('POST', `/v1/emails/${id}/review/decision`, { decision: 'approved', content_hash: hash })).status).toBe(200);
}
const askReview = async (id: string) => marketer('POST', `/v1/emails/${id}/review`, { save_version: (await marketer('GET', `/v1/emails/${id}`)).body.data.save_version });

/** An assistant connected by the marketer, with only these scopes. */
async function agent(scopes: string[]): Promise<Call> {
  const id = randomUUID(), token = `gat_${id}`;
  await w.d.db.insert(t.oauthClients).values({ id, name: 'Rules', kind: 'agent', scopes });
  await w.d.db.insert(t.oauthTokens).values({ tokenHash: createHash('sha256').update(token).digest('hex'), kind: 'access', familyId: id, clientId: id, userId: w.seeded.actors.marketer!.userId, scopes, expiresAt: new Date(Date.now() + 6e5), resource: w.d.env.API_URL });
  return w.token(token);
}

const took = async <T>(work: () => Promise<T>): Promise<[T, number]> => { const at = performance.now(), r = await work(); return [r, performance.now() - at]; };

describe('Importing HTML', () => {
  const send = (who: Call, html: string, more: object = {}) => who('POST', '/v1/modules/import', { html, key: 'pasted', name: 'Pasted', ...more });

  it('answers quickly whatever is pasted', async () => {
    const hostile: Record<string, string> = {
      'a tag that never ends': `<a${' '.repeat(5_000)}`,
      'comments that never end': '<!--'.repeat(120_000),
      'scripts that never end': '<script>'.repeat(60_000),
      'line breaks between words': `<p>a${'<br>'.repeat(4_000)}b</p>`,
    };
    for (const [what, html] of Object.entries(hostile)) {
      const [r, ms] = await took(() => send(brand, html));
      expect([200, 422], what).toContain(r.status);
      // Each takes a few milliseconds. Before, they took from four seconds to over ten.
      expect(ms, what).toBeLessThan(3_000);
    }
  });

  it('refuses markup that is too deep or too long, and says why', async () => {
    const deep = await send(brand, '<div>'.repeat(20_000));
    expect(deep.status).toBe(422);
    expect(deep.body.error.message).toMatch(/nested/i);
    const many = await send(brand, '<p>x</p>'.repeat(60_000));
    expect(many.status).toBe(422);
    expect(many.body.error.message).toMatch(/too much|too many/i);
  });

  it('says what saving would replace, before anyone saves', async () => {
    const says = async (key: string) => ((await send(brand, '<p>Hello</p>', { key })).body.data.warnings as string[]).filter((x) => x.startsWith('Saving ')), of = async (key: string) => (await brand('GET', '/v1/modules')).body.data.find((m: { key: string }) => m.key === key), live = await of('hero_image');
    expect(await says('nobody_has_this')).toEqual([]);
    expect(await says('hero_image')).toEqual([`Saving adds version ${live.published.version + 1} of ${live.published.name}, which is already published. Use another key for a separate module.`]);
    expect((await send(brand, '<p>Mine</p>', { key: 'started', name: 'Started', save: true })).status).toBe(201);
    expect(await says('started')).toEqual(['Saving replaces the unpublished draft of Started. Use another key to keep it.']);
    // Looking changed nothing.
    expect((await of('started')).draft.name).toBe('Started');
  });

  it('previews only for people who manage modules', async () => {
    expect((await send(marketer, '<p>Hello</p>')).status).toBe(403);
    expect((await send(brand, '<p>Hello</p>')).status).toBe(200);
  });

  it('names everything it leaves out', async () => {
    const r = await send(brand, `
      <h1>Autumn outlook</h1>
      <table><tr>
        <td><p>Left <img src="https://cdn.acme.example/inline.png" alt="Inline"> column</p></td>
        <td><p>Right column</p><iframe src="https://www.acme.example/player"></iframe></td>
      </tr></table>
      <p>Read the <a href="https://www.acme.example/terms">terms</a>.</p>`);
    expect(r.status).toBe(200);
    const said = r.body.data.warnings.join('\n');
    for (const lost of ['Autumn outlook', 'https://cdn.acme.example/inline.png', 'iframe', 'https://www.acme.example/terms']) expect(said).toContain(lost);
    expect(said).not.toContain('Right column');
  });

  it('never reuses the number of a part that emails already contain', async () => {
    const first = await send(brand, '<h1>Title</h1><p>Body</p>', { key: 'renumbered', save: true });
    expect(first.status).toBe(201);
    expect((await brand('POST', '/v1/modules/renumbered/publish', { update_policy: 'optional' })).status).toBe(200);
    const next = await send(brand, '<p>Legal line</p><h1>Title</h1><p>Body</p>', { key: 'renumbered', save: true });
    const ids = (r: typeof first) => r.body.data.def.rows.flatMap((x: any) => x.columns.flatMap((c: any) => c.elements.map((e: any) => e.id))) as number[];
    expect(ids(next).filter((i) => ids(first).includes(i))).toEqual([]);
  });
});

describe('Slack and Teams addresses', () => {
  const secret = 'aaaa-bbbb-aaaa', address = () => `${w.sandbox}/slack/webhook?key=${secret}`;
  const rowOf = async (id: string) => (await w.d.db.select().from(t.connections).where(eq(t.connections.id, id)))[0]!;
  const posted = async () => ((await (await fetch(`${w.sandbox}/_state/slack`)).json()) as { messages?: unknown[] }).messages?.length ?? 0;

  it('are kept like passwords: encrypted, never sent back, and erased on disconnect', async () => {
    const made = await admin('POST', '/v1/connections', { provider: 'slack', name: 'Launch channel', base_url: address(), credentials: { webhookUrl: 'http://127.0.0.1:1/elsewhere' } });
    expect(made.status).toBe(201);
    expect(made.body.data.base_url).toBe(new URL(w.sandbox).origin);
    const id = made.body.data.id as string;
    for (const who of [admin, brand, marketer]) expect((await who('GET', '/v1/connections')).raw.toString()).not.toContain(secret);
    expect((await admin('PATCH', `/v1/connections/${id}`, { name: 'Launches' })).raw.toString()).not.toContain(secret);
    expect(JSON.stringify(await rowOf(id))).not.toContain(secret);

    // It still works, and posts to the address that was checked, not to one slipped in beside it.
    const before = await posted();
    expect((await admin('POST', '/v1/notifications/test', { connection_id: id })).body.data).toEqual({ sent: 1, failed: 0 });
    expect(await posted()).toBe(before + 1);
    // Only posting shows that a webhook works, so Verify says so, posts nothing and repeats no address.
    const asked = await admin('POST', `/v1/connections/${id}/verify`);
    expect(asked.body.data).toMatchObject({ ok: false, state: 'not_checked' });
    expect(asked.raw.toString()).not.toContain(secret);
    expect(await posted()).toBe(before + 1);

    expect((await admin('DELETE', `/v1/connections/${id}`)).status).toBe(200);
    expect(await rowOf(id)).toMatchObject({ credentials: '', baseUrl: new URL(w.sandbox).origin });
    expect(JSON.stringify((await admin('GET', `/v1/audit?target_id=${id}`)).body)).not.toContain(secret);
  });

  it('stored the old way are moved when the server starts, even beside one that can no longer be read', async () => {
    const old = { tenantId: w.seeded.tenantId, provider: 'teams' as const, baseUrl: `${w.sandbox}/teams/webhook?key=${secret}`, sandbox: true, settings: {}, libraryIds: [] };
    const [broken, gone, live] = await w.d.db.insert(t.connections).values([
      { ...old, name: 'Broken', credentials: 'not.a.box' },
      { ...old, name: 'Gone', credentials: '', disconnectedAt: new Date() },
      { ...old, name: 'Live', credentials: encrypt('{}', w.d.env.SECRET_KEY) },
    ]).returning();
    const trouble: string[] = [], start = () => sealChatAddresses(w.d.db, w.d.env.SECRET_KEY, (m) => trouble.push(m));
    await start();
    expect(trouble).toEqual([expect.stringContaining(broken!.id)]);
    expect(trouble.join()).not.toContain(secret);
    for (const x of [gone!, live!]) expect(JSON.stringify(await rowOf(x.id))).not.toContain(secret);
    expect((await admin('POST', '/v1/notifications/test', { connection_id: live!.id })).body.data).toEqual({ sent: 1, failed: 0 });
    const after = await rowOf(live!.id);
    await start();
    expect(await rowOf(live!.id)).toEqual(after);
    await w.d.db.delete(t.connections).where(eq(t.connections.id, broken!.id));
  });

  it('and every other setting are for admins; people see only what they can use', async () => {
    const all = (await admin('GET', '/v1/connections')).body.data as Record<string, unknown>[], mine = (await marketer('GET', '/v1/connections')).body.data as Record<string, unknown>[];
    expect(all.every((c) => 'base_url' in c && 'settings' in c)).toBe(true);
    expect(mine.some((c) => 'base_url' in c || 'settings' in c)).toBe(false);
    expect(mine.length).toBe(all.length);
    const wealth = w.seeded.libraries.wealth_management!, only = await admin('POST', '/v1/connections', { provider: 'resend', name: 'Wealth only', base_url: `${w.sandbox}/resend`, credentials: { apiKey: 'k' }, settings: { from: 'news@acme.example' }, library_ids: [wealth] });
    expect(only.status).toBe(201);
    const names = async (who: Call) => ((await who('GET', '/v1/connections')).body.data as { name: string }[]).map((c) => c.name);
    expect(await names(marketer)).toContain('Wealth only');
    expect(await names(await w.as('retail'))).not.toContain('Wealth only');
    expect((await admin('DELETE', `/v1/connections/${only.body.data.id}`)).status).toBe(200);
  });
});

describe('Section styling', () => {
  const names = (style: string) => style.split(';').map((x) => x.slice(0, x.indexOf(':')).trim()).filter(Boolean);
  const nasty = [");position:fixed;x:url(b", "');position:fixed;x:url('b", '\\29;position:fixed', '\n;position:fixed', '" onload="x', '&quot;);position:fixed', '<b>'];

  it('keeps a picture address from ending the CSS or Outlook code around it', async () => {
    for (const template of ['Client invitation', 'Request page']) {
      const d = await draft(template), hero = d.module('hero_image').id;
      for (const x of nasty) {
        const r = await edit(d.id, { op: 'update_module_style', moduleId: hero, backgroundImage: `https://www.acme.example/a.png?q=${x}`, borderRadius: 8 });
        expect(r.status, x).toBe(200);
        const html = (await marketer('GET', `/v1/emails/${d.id}/html?annotate=1`)).raw.toString(), $ = load(html), box = $(`[data-g-mod="${hero}"]`), painted = box.find('[style*="background-image"]').add(box.filter('[style*="background-image"]'));
        expect(painted, x).toHaveLength(1);
        expect(names(painted.attr('style')!), x).not.toContain('position');
        expect(names(painted.attr('style')!), x).toEqual(expect.arrayContaining(['background-image', 'background-size', 'border-radius']));
        expect(Object.keys(painted.attr()!), x).not.toContain('onload');
        const address = /url\(([^)]*)\)/.exec(painted.attr('style')!)![1]!;
        expect(address, x).toMatch(/^https:\/\/www\.acme\.example\/a\.png\?q=[^'"()\\;<>\s]*$/);
        expect(decodeURIComponent(address.split('q=')[1]!), x).toBe(x);
        if (template === 'Client invitation') { expect(painted.attr('background'), x).toBe(address); expect(load(/<v:fill[^>]*>/.exec(html)![0], { xml: true })('*').attr('src'), x).toBe(address); }
      }
    }
  });

  it('a locked background locks the picture, border and corners too, on emails and pages', async () => {
    for (const [template, key] of [['Client invitation', 'header_brand'], ['Request page', 'signup_form']] as const) {
      const d = await draft(template), moduleId = d.module(key).id;
      for (const change of [{ background: '#FFFFFF' }, { backgroundImage: 'https://www.acme.example/a.png' }, { backgroundSize: 'contain' }, { borderColor: '#1B1F3B' }, { borderRadius: 12 }]) {
        const r = await edit(d.id, { op: 'update_module_style', moduleId, ...change });
        expect(r.status, `${key} ${JSON.stringify(change)}`).toBe(403);
        expect(r.body.error.code).toBe('LOCKED_CONTENT');
      }
    }
  });

  it('is checked again before review, however it got there', async () => {
    const cases: [string, ModuleInstance['style'], RegExp][] = [
      ['header_brand', { backgroundImage: 'https://www.acme.example/a.png' }, /locked/],
      ['header_brand', { borderColor: '#1B1F3B' }, /locked/],
      ['header_brand', { borderRadius: 20 }, /locked/],
      ['header_brand', { background: '#FF00FF' }, /locked/],
      ['hero_image', { background: '#FF00FF' }, /#FF00FF is outside/],
      ['hero_image', { borderColor: '#FF00FF' }, /#FF00FF is outside/],
      ['hero_image', { backgroundImage: 'https://tracker.example/a.png' }, /approved domain/],
      ['hero_image', { backgroundImage: 'http://www.acme.example/a.png' }, /approved domain/],
    ];
    const d = await draft(), clean = await issues(d.id), original = structuredClone(d.doc);
    expect(clean.filter((i) => i.rule === 'guardrail')).toEqual([]);
    for (const [key, style, says] of cases) {
      await store(d.id, (doc) => { doc.modules = structuredClone(original.modules); Object.assign(doc.modules.find((m) => m.key === key)!.style, style); });
      expect(await issues(d.id), `${key} ${JSON.stringify(style)}`).toContainEqual(expect.objectContaining({ rule: 'guardrail', severity: 'block', moduleId: d.module(key).id, message: expect.stringMatching(says) }));
      expect((await askReview(d.id)).status).toBe(409);
    }
  });

  it('is checked again at release, when the Brand Book has changed since approval', async () => {
    const d = await draft();
    expect((await edit(d.id, { op: 'update_module_style', moduleId: d.module('hero_image').id, borderColor: '#DCE6FF' })).status).toBe(200);
    await approve(d.id);
    const file = () => marketer('GET', `/v1/emails/${d.id}/export?format=html`);
    expect((await file()).status).toBe(200);
    const [book] = await w.d.db.select({ id: t.brandBooks.id, data: t.brandBooks.data }).from(t.brandBooks).innerJoin(t.libraries, eq(t.libraries.brandBookId, t.brandBooks.id)).where(eq(t.libraries.key, 'wealth_management'));
    const change = (data: BrandBook) => w.d.db.update(t.brandBooks).set({ data }).where(eq(t.brandBooks.id, book!.id));
    await change({ ...book!.data, palette: book!.data.palette.filter((c) => c.hex !== '#DCE6FF') });
    try {
      const r = await file();
      expect(r.status).toBe(409);
      // It names the check, so nobody has to go looking for what stopped the release.
      const [issue] = r.body.error.details.issues; expect(r.body.error.message).toContain(`A check blocks this: ${issue.message}`);
      expect(r.body.error.details.issues).toContainEqual(expect.objectContaining({ rule: 'guardrail', message: expect.stringMatching(/#DCE6FF is outside the approved Brand Book palette/) }));
    } finally { await change(book!.data); }
  });

  it('that the Brand Book and modules already allow raises nothing', async () => {
    for (const id of await seededEmails()) expect((await issues(id)).filter((i) => i.rule === 'guardrail')).toEqual([]);
    const d = await draft(), hero = d.module('hero_image').id;
    expect((await edit(d.id, { op: 'update_module_style', moduleId: hero, background: '#DCE6FF', backgroundImage: 'https://www.acme.example/a.png', borderColor: '#1B1F3B', borderRadius: 12 })).status).toBe(200);
    expect((await issues(d.id)).filter((i) => i.rule === 'guardrail')).toEqual([]);
  });
});

describe('Text version and Gmail annotation', () => {
  const textOf = async (id: string) => (await marketer('GET', `/v1/emails/${id}/plain-text`)).body.data as { text: string; override: string | null };
  const save = (id: string, text: string | null) => marketer('PATCH', `/v1/emails/${id}/plain-text`, { plain_text: text });
  const annotate = (id: string, gmailAnnotation: object) => edit(id, { op: 'update_settings', gmailAnnotation });
  const refused = (r: { body: { error?: { details?: { declined?: { rule: string }[] } } } }) => (r.body.error?.details?.declined ?? []).map((d) => d.rule);

  it('offers the text Galley writes, links included, and takes it back unchanged for every sample email', async () => {
    let seen = 0;
    for (const source of await seededEmails()) {
      const made = (await marketer('POST', '/v1/emails', { name: `Rules copy ${source}`, copy_of: source })).body.data.email;
      if (made.doc.channel !== 'email') continue;
      const before = await issues(made.id), { text, override } = await textOf(made.id);
      expect(override).toBeNull();
      expect(text).toContain('{{system.unsubscribe}}');
      const r = await save(made.id, text);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body.data).toMatchObject({ text, override: text });
      expect((await issues(made.id)).map((i) => i.message)).toEqual(before.map((i) => i.message));
      seen++;
    }
    expect(seen).toBeGreaterThan(2);
  });

  it('holds a custom text version to the rules of the email', async () => {
    const { id } = await draft(), { text } = await textOf(id), risk = /Investing\s+involves\s+risk[^.]*\.\s+Past\s+performance[^.]*\./;
    expect(text).toMatch(risk);
    const bad: [string, string][] = [
      [`${text}\nMore: https://evil.example/plan`, 'link-domain'], [`${text}\n<https://evil.example/plan>`, 'link-domain'], [`${text}\nhttps://www.acme.example/,https://evil.example/`, 'link-domain'],
      [`${text}\nhttp://www.acme.example/plan`, 'url-insecure'], [`${text}\nwww.evil.example`, 'url-insecure'], [`${text}\nevil.example/login`, 'url-insecure'], [`${text}\njavascript:alert(1)`, 'url-insecure'], [`${text}\nftp://www.acme.example/a`, 'url-insecure'],
      [`${text}\nhttps://www.acme.example@evil.example/`, 'url-host-token'], [`${text}\nhttps://{{ city | x }}.evil.example/`, 'url-host-token'],
      [`${text}\nWe promise guaranteed returns.`, 'prohibited-term'],
      ...['<b>Hello</b>', '<script>x</script>', '<img src=x>', '<br/>', '<!-- note -->'].map((x): [string, string] => [`${text}\n${x}`, 'markup']),
      ...['%%[Set @a=1]%%', '{% if x %}', '${lead.name}', '{{#each}}', "{{ 'a' | upcase }}", '<%= x %>', '#set($a=1)'].map((x): [string, string] => [`${text}\n${x}`, 'platform-code']),
      [text.replace(risk, ''), 'disclaimer-missing'],
      [text.replaceAll('{{system.unsubscribe}}', 'https://www.acme.example/unsubscribe'), 'unsubscribe-missing'],
    ];
    for (const [value, rule] of bad) {
      const r = await save(id, value), what = value.replace(text, '…').slice(-80);
      expect(r.status, what).toBe(403);
      expect(refused(r), what).toContain(rule);
    }
    expect((await textOf(id)).override).toBeNull();
    const fine = `Hi {{first_name|there}},\n\n${text}\n\nPlan: https://www.acme.example/plan. (<https://www.acme.example/a?x=1&y=2>)\nFees < 5% and/or a.m./p.m.\nQuestions? help@acme.example`;
    const ok = await save(id, fine);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.data.text).toContain('Hi there,');
    expect((await issues(id)).filter((i) => i.severity === 'block')).toEqual([]);
  });

  it('answers quickly whatever is typed', async () => {
    const { id } = await draft(), n = 90_000, long: Record<string, string> = {
      'a tag that never ends': `{{a|${' '.repeat(n)}`, 'a tag of many words': `{{a|${'w '.repeat(n / 2)}`, 'open braces': '{'.repeat(n), 'a domain without end': 'a.'.repeat(n / 2), 'dashes': 'a-'.repeat(n / 2),
      'punctuation after a link': `https://www.acme.example/${'.'.repeat(n)}x`, 'commas after a link': `https://www.acme.example/${','.repeat(n)}`, 'open tags': '<a'.repeat(n / 2), 'open brackets': '[insert'.repeat(n / 7), 'percent signs': '%'.repeat(n),
    };
    for (const [what, text] of Object.entries(long)) {
      const [r, ms] = await took(() => save(id, text));
      expect([r.status, ms < 1_500], `${what} took ${Math.round(ms)} ms`).toEqual([403, true]);
      await store(id, (doc) => { doc.settings.plainTextOverride = text; });
      const [, seen] = await took(async () => { await issues(id); await textOf(id); });
      expect(seen < 1_500, `${what} took ${Math.round(seen)} ms to check and show`).toBe(true);
    }
    // Ordinary copy goes through the same pattern.
    await store(id, (doc) => { delete doc.settings.plainTextOverride; const text = elementsOf(doc.modules.find((m) => m.key === 'letter')!).find((e) => e.type === 'text')!; if (text.type === 'text') text.content = [{ type: 'paragraph', runs: [{ text: `{{a|${' '.repeat(n)}` }] }]; });
    const [, ms] = await took(() => issues(id));
    expect(ms).toBeLessThan(1_500);
  });

  it('holds the Gmail annotation to them too', async () => {
    const { id } = await draft();
    const bad: [object, string][] = [
      [{ dealBadge: 'guaranteed returns' }, 'prohibited-term'], [{ promoCode: 'risk-free' }, 'prohibited-term'],
      ...['{{first_name|x}}', '%%x%%', '{% x %}', '<b>20%</b>', 'https://evil.example', 'www.evil.example', 'evil.example/x'].flatMap((x): [object, string][] => [[{ dealBadge: x }, 'plain-only'], [{ promoCode: x }, 'plain-only']]),
      [{ dealBadge: 'Offer', expiresAt: 'soon' }, 'date-invalid'], [{ dealBadge: 'Offer', expiresAt: '2026-13-40' }, 'date-invalid'],
      [{ logoUrl: 'https://evil.example/logo.png' }, 'image-source'], [{ logoUrl: 'https://www.acme.example/{{city|x}}.png' }, 'image-source'],
    ];
    for (const [value, rule] of bad) {
      const r = await annotate(id, value);
      expect(r.status, JSON.stringify(value)).toBe(403);
      expect(refused(r), JSON.stringify(value)).toContain(rule);
    }
    expect((await annotate(id, { logoUrl: 'asset:someone_elses' })).status).toBe(404);
    for (const expiresAt of ['2027-01-31', '2027-01-31T23:59:59Z', '2027-01-31T23:59+02:00']) expect((await annotate(id, { dealBadge: '20% off fees', promoCode: 'SAVE-20', expiresAt })).status, expiresAt).toBe(200);
  });

  it('checks both again before review, however they got there', async () => {
    const d = await draft(), { text } = await textOf(d.id);
    const cases: [Partial<Doc['settings']>, string, RegExp][] = [
      [{ plainTextOverride: `${text}\nhttps://evil.example/` }, 'guardrail', /evil\.example/],
      [{ plainTextOverride: `${text}\nact now` }, 'guardrail', /act now/],
      [{ plainTextOverride: `${text}\n%%[x]%%` }, 'guardrail', /template code/],
      [{ plainTextOverride: 'Short and wrong.' }, 'disclaimer-missing', /text version/],
      [{ plainTextOverride: 'Short and wrong.' }, 'unsubscribe-missing', /text version/],
      [{ gmailAnnotation: { dealBadge: '{{first_name}}' } }, 'guardrail', /deal badge/],
      [{ gmailAnnotation: { logoUrl: 'https://evil.example/x.png' } }, 'guardrail', /approved domain/],
    ];
    for (const [settings, rule, says] of cases) {
      await store(d.id, (doc) => { doc.settings = { ...d.doc.settings, ...settings }; });
      expect(await issues(d.id), JSON.stringify(settings).slice(-60)).toContainEqual(expect.objectContaining({ rule, severity: 'block', message: expect.stringMatching(says) }));
      expect((await askReview(d.id)).status).toBe(409);
    }
  });

  it('shows both to approvers, inside the company and out', async () => {
    const d = await draft(), { text } = await textOf(d.id), mine = `A note from us.\n\n${text}`;
    expect((await save(d.id, mine)).status).toBe(200);
    expect((await annotate(d.id, { dealBadge: '20% off fees', promoCode: 'SAVE20' })).status).toBe(200);
    expect((await askReview(d.id)).status).toBe(200);
    for (const who of ['lead', 'reviewer', 'legal', 'viewer']) expect((await (await w.as(who))('GET', `/v1/emails/${d.id}/plain-text`)).body.data).toMatchObject({ text: mine, custom: true, gmail_annotation: { dealBadge: '20% off fees', promoCode: 'SAVE20' } });
    const invited = await marketer('POST', `/v1/emails/${d.id}/external-review`, { reviewer_name: 'Elena Rostova', reviewer_email: 'elena@counsel.example', can_approve: false });
    expect(invited.status, JSON.stringify(invited.body)).toBeLessThan(300);
    const seen = await w.anon('GET', `/v1/ext-review/${invited.body.data.token}`);
    expect(seen.body.data.email).toMatchObject({ text_version: { text: mine, custom: true }, gmail_annotation: { dealBadge: '20% off fees', promoCode: 'SAVE20' } });
  });

  it('shows approvers the text that is sent, not copy that most people never get', async () => {
    const d = await draft(), card = d.module('advisor_card'), copy = 'Your advisory team';
    expect((await textOf(d.id)).text).toContain(copy);
    const [set] = (await marketer('GET', `/v1/segment-sets?library_id=${w.seeded.libraries.wealth_management}`)).body.data as { id: string; segments: { id: string }[] }[];
    // Only the last segment is everyone else, and a platform has one text version, which is theirs.
    const r = await edit(d.id, { op: 'apply_segment_set', moduleId: card.id, segmentSetId: set!.id, segments: [{ segment: set!.segments.at(-1)!.id, hidden: true }] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await textOf(d.id)).text).not.toContain(copy);
  });

  it('does not carry one language’s text version into a translation', async () => {
    const d = await draft(), { text } = await textOf(d.id);
    expect((await save(d.id, `English only.\n\n${text}`)).status).toBe(200);
    const [de] = (await marketer('POST', `/v1/emails/${d.id}/localize`, { languages: ['de-DE'] })).body.data as { id: string }[];
    expect((await textOf(de!.id)).override).toBeNull();
    const same = (await marketer('POST', '/v1/emails', { name: 'Rules same language', copy_of: d.id })).body.data.email;
    expect((await textOf(same.id)).override).toContain('English only.');
  });
});

describe('Updating a section to its module’s new version', () => {
  const { text, button, def } = probe, publish = (d: object) => probe.publish(brand, w, d);
  const start = async (key: string): Promise<{ id: string; moduleId: number }> => {
    const r = await marketer('POST', '/v1/emails', { name: `Rules ${key}`, library_id: w.seeded.libraries.wealth_management, modules: [key], tracking: { utm_campaign: 'probe' } });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return { id: r.body.data.email.id, moduleId: (r.body.data.email.doc as Doc).modules.find((m) => m.key === key)!.id };
  };
  const upgrade = (id: string, moduleId: number, body: object = {}, who = marketer) => who('POST', `/v1/emails/${id}/modules/${moduleId}/upgrade`, body);
  const copy = (m: ModuleInstance) => Object.fromEntries(elementsOf(m).map((e) => [e.name, e.type === 'button' ? `${e.label} > ${e.url}` : elementText(e)]));
  const site = 'https://www.acme.example';

  it('keeps copy the new version allows, and lists what it does not', async () => {
    await publish(def('probe_rules', [text(1, 'Headline', 'First headline'), text(2, 'Body', 'First body'), button(3, 'Action', 'Book a call', `${site}/call`), button(4, 'Second', 'Read the guide', `${site}/guide`), text(5, 'Small print', 'First small print')]));
    const { id, moduleId } = await start('probe_rules');
    expect((await edit(id,
      { op: 'update_element', moduleId, elementId: 1, patch: { content: [p('A headline that is much too long for the next version')] } },
      { op: 'update_element', moduleId, elementId: 2, patch: { content: [p('My own body.')] } },
      { op: 'update_element', moduleId, elementId: 3, patch: { label: 'Book my call', url: `${site}/mine` } },
      { op: 'update_element', moduleId, elementId: 4, patch: { label: 'Get the guide', url: `${site}/my-guide` } },
      { op: 'update_element', moduleId, elementId: 5, patch: { content: [p('My small print.')] } })).status).toBe(200);
    await publish(def('probe_rules', [text(1, 'Headline', 'Second headline', { maxChars: 20 }), text(2, 'Body', 'Second body'), button(3, 'Action', 'Book now', `https://secure.acme.example/call`, { allowedDomains: ['secure.acme.example'] }), button(4, 'Second', 'The guide', `${site}/guide`), text(5, 'Small print', 'Approved small print', { locked: true })]));
    const want = { Headline: 'Second headline', Body: 'My own body.', Action: 'Book now > https://secure.acme.example/call', Second: `Get the guide > ${site}/my-guide`, 'Small print': 'Approved small print' };

    const seen = await upgrade(id, moduleId);
    expect(seen.status).toBe(200);
    expect(copy(seen.body.data.upgraded)).toEqual(want);
    expect(seen.body.data.declined.map((d: { rule: string }) => d.rule)).toEqual(['max-chars', 'link-domain', 'locked']);
    expect(seen.body.data.declined.map((d: { message: string }) => d.message)).toEqual([expect.stringMatching(/^Headline: .*limit is 20/), expect.stringMatching(/^Action: .*www\.acme\.example/), expect.stringMatching(/^Small print is locked in v2/)]);

    const done = await upgrade(id, moduleId, { apply: true });
    expect(done.status).toBe(200);
    expect(done.body.data).toMatchObject({ applied: true, declined: seen.body.data.declined, diff: seen.body.data.diff });
    expect(copy((done.body.data.email.doc as Doc).modules.find((m) => m.id === moduleId)!)).toEqual(want);
    expect((await issues(id)).filter((i) => i.moduleId === moduleId)).toEqual([]);
    expect((await admin('GET', `/v1/audit?target_id=${id}&action=guardrail.declined`)).body.data.length).toBe(1);
  });

  it('updates a section of a signature the same way, preview first', async () => {
    const card = (guardrails: object = {}) => def('probe_sig', [text(1, 'Name', '{{person.name}}'), text(2, 'Line', 'Ask me anything.', guardrails)], { channels: ['signature'] });
    await publish(card());
    const made = await brand('POST', '/v1/emails', { name: 'Rules signature', library_id: w.seeded.libraries.wealth_management, modules: ['probe_sig'], channel: 'signature' });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const { id, doc } = made.body.data.email as { id: string; doc: Doc }, moduleId = doc.modules.find((m) => m.key === 'probe_sig')!.id;
    expect((await brand('PATCH', `/v1/emails/${id}/content`, { ops: [{ op: 'update_element', moduleId, elementId: 2, patch: { content: [p('Here to help.')] } }] })).body.data.declined).toEqual([]);
    await publish(card({ locked: true }));

    const seen = await upgrade(id, moduleId, {}, brand);
    expect(seen.status, JSON.stringify(seen.body)).toBe(200);
    expect(seen.body.data.declined).toMatchObject([{ rule: 'locked', attempted: 'Here to help.' }]);
    const done = await brand('PATCH', `/v1/emails/${id}/content`, { ops: [{ op: 'update_module_version', moduleId }] });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.data.declined).toEqual(seen.body.data.declined);
    expect((done.body.data.email.doc as Doc).modules.find((m) => m.id === moduleId)).toEqual(seen.body.data.upgraded);
  });

  it('never puts copy in another slot', async () => {
    await publish(def('probe_slots', [text(1, 'Headline', 'H1'), text(2, 'Body', 'B1'), text(3, 'Note', 'N1'), button(4, 'Action', 'Go to plan', `${site}/a`)]));
    const { id, moduleId } = await start('probe_slots');
    await edit(id, { op: 'update_element', moduleId, elementId: 1, patch: { content: [p('My headline')] } }, { op: 'update_element', moduleId, elementId: 2, patch: { content: [p('My body')] } }, { op: 'update_element', moduleId, elementId: 3, patch: { content: [p('My note')] } }, { op: 'update_element', moduleId, elementId: 4, patch: { label: 'My action' } });
    // Body is gone and its number was used again for a new slot. Note was renumbered. The button was replaced by another one.
    await publish(def('probe_slots', [text(2, 'Eyebrow', 'E2'), text(1, 'Headline', 'H2'), text(9, 'Note', 'N2'), button(4, 'Read the terms', 'Terms of this offer', `${site}/terms`)]));
    const r = await upgrade(id, moduleId, { apply: true });
    expect(copy((r.body.data.email.doc as Doc).modules.find((m) => m.id === moduleId)!)).toEqual({ Eyebrow: 'E2', Headline: 'My headline', Note: 'My note', 'Read the terms': `Terms of this offer > ${site}/terms` });
    expect(r.body.data.diff).toMatchObject({ preserved: ['Headline', 'Note'], added: ['Eyebrow', 'Read the terms'], removed: ['Body', 'Action'] });
    // The editor numbers new slots after every version, not only the latest one.
    await publish(def('probe_slots', [text(1, 'Headline', 'H3')]));
    expect(((await brand('GET', '/v1/modules')).body.data as { key: string; last_element_id: number }[]).find((m) => m.key === 'probe_slots')!.last_element_id).toBe(9);
  });

  it('checks each audience’s copy as well, and moves it with its slot', async () => {
    await publish(def('probe_people', [text(1, 'Headline', 'H1'), text(2, 'Body', 'B1'), text(3, 'Note', 'N1')]));
    const { id, moduleId } = await start('probe_people');
    const [set] = (await marketer('GET', `/v1/segment-sets?library_id=${w.seeded.libraries.wealth_management}`)).body.data as { id: string; segments: { id: string }[] }[], who = set!.segments[0]!.id;
    expect((await edit(id, { op: 'apply_segment_set', moduleId, segmentSetId: set!.id, segments: [{ segment: who, elements: [{ id: 1, patch: { content: [p('A headline that is far too long for them')] } }, { id: 2, patch: { content: [p('Their body')] } }, { id: 3, patch: { content: [p('Their note')] } }] }] })).status).toBe(200);
    await publish(def('probe_people', [text(1, 'Headline', 'H2', { maxChars: 20 }), text(7, 'Body', 'B2'), text(2, 'Eyebrow', 'E2')]));
    const r = await upgrade(id, moduleId, { apply: true }), m = (r.body.data.email.doc as Doc).modules.find((x) => x.id === moduleId)!;
    expect(m.dynamic!.versions.find((v) => v.segmentId === who)!.overrides).toEqual({ 7: { content: [p('Their body')] } });
    expect(r.body.data.declined).toContainEqual(expect.objectContaining({ rule: 'max-chars', path: `modules.${moduleId}.segments.${who}.elements.1.content` }));
    expect(r.body.data.diff.warnings.join(' ')).toMatch(/Note/);
  });

  it('drops a style the new version no longer has, and leaves a current section alone', async () => {
    await publish(def('probe_style', [text(1, 'Headline', 'H1')]));
    const { id, moduleId } = await start('probe_style');
    expect((await edit(id, { op: 'apply_variation', moduleId, variation: 'sky' }, { op: 'update_module_style', moduleId, background: '#F3F5FA' })).status).toBe(200);
    const current = await upgrade(id, moduleId, { apply: true });
    expect(current.status).toBe(422);
    expect(current.body.error.message).toMatch(/already/);
    expect((await marketer('GET', `/v1/emails/${id}`)).body.data.doc.modules.find((m: ModuleInstance) => m.id === moduleId)).toMatchObject({ variation: 'sky', style: { background: '#F3F5FA' } });
    await publish(def('probe_style', [text(1, 'Headline', 'H1')], { variations: [] }));
    const r = await upgrade(id, moduleId, { apply: true });
    expect((r.body.data.email.doc as Doc).modules.find((m) => m.id === moduleId)!.variation).toBeUndefined();
    expect(r.body.data.declined).toContainEqual(expect.objectContaining({ rule: 'variation' }));
  });

  it('needs the right to read, the current version, and a module this library still has', async () => {
    await publish(def('probe_access', [text(1, 'Headline', 'H1')]));
    const { id, moduleId } = await start('probe_access');
    await publish(def('probe_access', [text(1, 'Headline', 'H2')]));
    const blind = await upgrade(id, moduleId, {}, await agent(['emails:write']));
    expect(blind.status).toBe(403);
    expect((await upgrade(id, moduleId, {}, await agent(['emails:write', 'emails:read']))).status).toBe(200);
    expect((await upgrade(id, moduleId, { apply: true, save_version: 99 })).body.error.code).toBe('VERSION_CONFLICT');
    expect((await brand('DELETE', `/v1/libraries/${w.seeded.libraries.wealth_management}/modules/probe_access`)).status).toBe(200);
    for (const apply of [false, true]) expect((await upgrade(id, moduleId, { apply })).body.error.message).toMatch(/removed from the library/);
  });
});

describe('Test emails', () => {
  const send = async (more: object, who = marketer) => who('POST', `/v1/emails/${w.seeded.emails.review}/send-test`, { connection_id: w.seeded.connections.resend, ...more });
  /** What the practice provider was asked to send, newest last. */
  const outbox = async (provider = 'resend') => ((await (await fetch(`${w.sandbox}/_state/${provider}`)).json() as { sent?: Record<string, unknown>[] }).sent ?? []);
  const log = async (action: string) => (await admin('GET', `/v1/audit?target_id=${w.seeded.emails.review}&action=${action}`)).body.data as { data: Record<string, unknown> }[];
  const limit = (provider: string, libraryIds: string[]) => w.d.db.update(t.connections).set({ libraryIds }).where(eq(t.connections.id, w.seeded.connections[provider]!));

  it('go only to people here and to the company’s own domains', async () => {
    const before = (await outbox()).length, tenantId = w.seeded.tenantId, other = randomUUID();
    await w.d.db.insert(t.tenants).values({ id: other, name: 'Another company', slug: 'another-company' });
    await w.d.db.insert(t.users).values([
      { tenantId, email: 'partner@agency.example', name: 'Agency partner', role: 'marketer' },
      { tenantId, email: 'left@agency.example', name: 'Someone who left', role: 'marketer', disabled: true },
      { tenantId: other, email: 'person@elsewhere.example', name: 'Someone else', role: 'marketer' },
    ]);
    for (const to of ['stranger@gmail.com', 'left@agency.example', 'person@elsewhere.example', 'a@sub.acme.example', 'a@notacme.example', 'a@acme.example.evil.example']) {
      const r = await send({ to: ['viewer@acme.example', to] });
      expect(r.status, to).toBe(422);
      expect(r.body.error.message, to).toContain(to);
    }
    expect((await outbox()).length).toBe(before);
    // Someone with an account, a shared mailbox at the company's domain, and the same address typed twice.
    const r = await send({ to: ['Partner@Agency.example', 'qa@acme.example', 'QA@ACME.example'] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data.accepted).toEqual(['partner@agency.example', 'qa@acme.example']);
    expect((await outbox()).at(-1)!.to).toEqual(['partner@agency.example', 'qa@acme.example']);
    // Without a domain on record, only people with an account are left.
    await w.d.db.delete(t.ssoDomains).where(eq(t.ssoDomains.tenantId, tenantId));
    try {
      expect((await send({ to: ['qa@acme.example'] })).status).toBe(422);
      expect((await send({ to: ['viewer@acme.example'] })).status).toBe(200);
    } finally { await w.d.db.insert(t.ssoDomains).values({ domain: 'acme.example', tenantId }); }
  });

  it('come from the connected address, never one that is typed in', async () => {
    const before = (await outbox()).length;
    for (const more of [{ from: 'The CEO <ceo@acme.example>' }, { reply_to: 'someone@evil.example' }]) expect((await send({ to: ['qa@acme.example'], ...more })).status).toBe(422);
    expect((await outbox()).length).toBe(before);
    expect((await send({ to: ['qa@acme.example'] })).status).toBe(200);
    expect((await outbox()).at(-1)).toMatchObject({ from: 'Acme Global Financial <news@acme.example>', subject: expect.stringMatching(/^\[Test\] /) });
    // A provider without one says so, and is not tried.
    const conn = w.seeded.connections.postmark!, [was] = await w.d.db.select().from(t.connections).where(eq(t.connections.id, conn));
    await w.d.db.update(t.connections).set({ settings: {} }).where(eq(t.connections.id, conn));
    const none = await send({ to: ['qa@acme.example'], connection_id: conn });
    expect(none.status).toBe(409);
    expect(none.body.error.message).toMatch(/From address/);
    await w.d.db.update(t.connections).set({ settings: was!.settings }).where(eq(t.connections.id, conn));
  });

  it('go through a provider this library may use, chosen or not', async () => {
    const retail = w.seeded.libraries.retail_banking!;
    await limit('resend', [retail]);
    try {
      const chosen = await send({ to: ['qa@acme.example'] });
      expect(chosen.status).toBe(422);
      expect(chosen.body.error.message).toMatch(/not connected to this library/);
      const auto = await send({ to: ['qa@acme.example'], connection_id: undefined });
      expect(auto.status, JSON.stringify(auto.body)).toBe(200);
      expect(auto.body.data.provider).toBe('postmark');
    } finally { await limit('resend', []); }
    // Someone who works only in another library is not told that the connection exists.
    await limit('resend', [w.seeded.libraries.wealth_management!]);
    try {
      const r = await (await w.as('retail'))('POST', `/v1/emails/${w.seeded.emails.deposit}/send-test`, { to: ['qa@acme.example'], connection_id: w.seeded.connections.resend });
      expect(r.status).toBe(404);
    } finally { await limit('resend', []); }
  });

  it('leave every address in the audit log, and claim no more than the provider said', async () => {
    const r = await send({ to: ['qa@acme.example', 'lead@acme.example'] });
    expect(r.body.data).toMatchObject({ accepted: ['qa@acme.example', 'lead@acme.example'], provider: 'resend', connection: 'Resend sandbox', practice: true });
    expect((await log('email.test_sent'))[0]!.data).toMatchObject({ recipients: ['qa@acme.example', 'lead@acme.example'], accepted: ['qa@acme.example', 'lead@acme.example'], practice: true });
    // The provider refused, or never answered. It may still have gone out, so it is on record too.
    const conn = w.seeded.connections.resend!, [was] = await w.d.db.select().from(t.connections).where(eq(t.connections.id, conn));
    await w.d.db.update(t.connections).set({ credentials: encrypt(JSON.stringify({ apiKey: 'wrong' }), w.d.env.SECRET_KEY) }).where(eq(t.connections.id, conn));
    const refused = await send({ to: ['legal@acme.example'] });
    await w.d.db.update(t.connections).set({ credentials: was!.credentials }).where(eq(t.connections.id, conn));
    expect(refused.status).toBe(502);
    expect((await log('email.test_failed'))[0]!.data).toMatchObject({ recipients: ['legal@acme.example'], provider: 'resend' });
  });

  it('need someone who can edit, signed in', async () => {
    expect((await send({ to: ['qa@acme.example'] }, await w.as('viewer'))).status).toBe(403);
    expect((await send({ to: ['qa@acme.example'] }, await agent(['emails:read', 'emails:write']))).status).toBe(403);
  });
});
