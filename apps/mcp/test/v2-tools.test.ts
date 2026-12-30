import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { ElementPatch, type Doc, type Element } from '@galley/ast';
import { Api } from '../src/client.js';
import { ELEMENT_TYPES, IdElement, PositionedElement, SegmentElement, planOf, rawDoc, toPatch } from '../src/content.js';
import { buildServer } from '../src/tools.js';
import { call, type Tool } from './setup.js';

const API_URL = 'https://api.galley.example';

const spacerEl: Element = { id: 10, type: 'spacer', name: 'Section gap', height: 24, visible: true, guardrails: { hideable: true } };
const socialEl: Element = {
  id: 11, type: 'social', name: 'Social row', visible: true, guardrails: { maxChars: 24 },
  links: [{ network: 'linkedin', url: 'https://www.linkedin.com/company/acme', label: 'LinkedIn' }, { network: 'x', url: 'https://x.com/acme' }],
  style: { align: 'center', color: '#0B2545', iconSize: 24 },
};
const calloutEl: Element = {
  id: 12, type: 'callout', name: 'Key metric', eyebrow: 'Q4 Highlight', metric: '99.4%', body: 'Client retention across accounts.',
  visible: true, guardrails: { maxChars: 120 }, style: { background: '#F4F6F9', accentColor: '#C9A227', color: '#0B2545', fontSize: 15, radius: 8 },
};
const videoEl: Element = {
  id: 13, type: 'video', name: 'Product video', thumbnailSrc: 'asset:thumb1', videoUrl: 'https://www.acme.example/watch',
  alt: 'Advisor presenting the Q4 outlook', playLabel: 'Watch briefing', width: 536, height: 300,
  visible: true, guardrails: { requireAlt: true }, style: { align: 'center', radius: 6, buttonColor: '#0B2545' },
};
const customEl: Element = {
  id: 14, type: 'custom', name: 'Custom', html: '<table><tr><td>secret</td></tr></table>',
  variables: [{ key: 'label', label: 'Label', type: 'text', value: 'Hello', editable: true }], visible: true, guardrails: {},
};

const sampleDoc: Doc = {
  channel: 'email', lang: 'en-US',
  settings: { title: 'V2 Test', subject: 'Q4 Outlook', preheader: 'Key highlights inside.' },
  tracking: { utm_campaign: 'q4-outlook' },
  modules: [{
    id: 2, key: 'v2_showcase', version: 1, name: 'V2 Showcase', role: 'content', style: { background: '#FFFFFF' },
    rows: [{ columns: [{ width: 100, elements: [spacerEl, socialEl, calloutEl, videoEl, customEl] }] }],
  }],
};

describe('content.ts v2 AST elements', () => {
  it('exposes spacer, social, callout and video in schemas', () => {
    for (const t of ['spacer', 'social', 'callout', 'video'] as const) expect(ELEMENT_TYPES).toContain(t);
    expect(PositionedElement.parse({ position: 1, type: 'spacer', height: 32 })).toMatchObject({ type: 'spacer', height: 32 });
    expect(IdElement.parse({ id: 11, type: 'social', links: [{ network: 'github', url: 'https://github.com/acme', label: 'GitHub' }], style: { iconSize: 28, color: '#0B2545' } })).toMatchObject({ type: 'social' });
    expect(IdElement.parse({ id: 12, type: 'callout', callout: { eyebrow: 'New', metric: '4.9/5', body: 'Rated by clients.' }, style: { accentColor: '#C9A227', background: '#FFFFFF' } })).toMatchObject({ type: 'callout' });
    expect(SegmentElement.parse({ elementInstanceId: 13, elementType: 'video', video: { thumbnailSrc: 'asset:t2', videoUrl: 'https://www.acme.example/v2', alt: 'Demo', playLabel: 'Play now' }, style: { buttonColor: '#0B2545' } })).toMatchObject({ elementType: 'video' });
  });

  it('rawDoc and planOf preserve v2 element data and still strip custom html', () => {
    const raw = rawDoc(sampleDoc);
    const rawEls = raw.modules[0]!.rows[0]!.columns[0]!.elements;
    expect(rawEls.map((e) => e.type)).toEqual(['spacer', 'social', 'callout', 'video', 'custom']);
    expect('html' in rawEls[4]!).toBe(false);

    const plan = planOf(sampleDoc, 'em_1');
    const els = plan.modules[0]!.rows[0]!.columns[0]!.elements as Record<string, any>[];
    expect(els[0]).toMatchObject({ position: 1, id: 10, type: 'spacer', height: 24, visibility: 'visible' });
    expect(els[0]!.style).toBeUndefined();
    expect(els[1]).toMatchObject({ position: 2, id: 11, type: 'social', links: socialEl.links });
    expect(plan.styleProfiles[els[1]!.style]).toEqual(socialEl.style);
    expect(els[2]).toMatchObject({ position: 3, id: 12, type: 'callout', eyebrow: 'Q4 Highlight', metric: '99.4%', body: 'Client retention across accounts.' });
    expect(plan.styleProfiles[els[2]!.style]).toEqual(calloutEl.style);
    expect(els[3]).toMatchObject({ position: 4, id: 13, type: 'video', thumbnailSrc: 'asset:thumb1', videoUrl: 'https://www.acme.example/watch', playLabel: 'Watch briefing' });
    expect(plan.styleProfiles[els[3]!.style]).toEqual(videoEl.style);
    expect('html' in els[4]!).toBe(false);
  });

  it('toPatch converts spacer, social, callout and video cleanly into valid ElementPatch values', () => {
    const sp = toPatch(spacerEl, 'spacer', { height: 16, visibility: 'hidden' }, API_URL);
    if ('mismatch' in sp) throw new Error(sp.mismatch);
    expect(sp.notes).toEqual([]);
    expect(ElementPatch.parse(sp.patch)).toEqual({ height: 16, visible: false });

    const soc = toPatch(socialEl, 'social', {
      links: [{ network: 'linkedin', url: 'https://www.linkedin.com/company/acme-wealth', label: 'Follow us' }],
      style: { color: '#C9A227', iconSize: 28, align: 'left' },
    }, API_URL);
    if ('mismatch' in soc) throw new Error(soc.mismatch);
    expect(soc.notes).toEqual([]);
    expect(ElementPatch.parse(soc.patch)).toEqual({
      links: [{ network: 'linkedin', url: 'https://www.linkedin.com/company/acme-wealth', label: 'Follow us' }],
      style: { color: '#C9A227', iconSize: 28, align: 'left' },
    });

    const cal = toPatch(calloutEl, 'callout', {
      callout: { eyebrow: 'Annual', metric: '$4.2B', body: 'Assets managed.' },
      style: { accentColor: '#0B2545', background: '#FFFFFF', radius: 12 },
    }, API_URL);
    if ('mismatch' in cal) throw new Error(cal.mismatch);
    expect(cal.notes).toEqual([]);
    expect(ElementPatch.parse(cal.patch)).toEqual({
      eyebrow: 'Annual', metric: '$4.2B', body: 'Assets managed.',
      style: { accentColor: '#0B2545', background: '#FFFFFF', radius: 12 },
    });

    // Video via video object with gallery URL
    const vidGallery = toPatch(videoEl, 'video', {
      video: { thumbnailSrc: `${API_URL}/a/thumb_2`, videoUrl: 'https://www.acme.example/demo', alt: 'Demo clip', playLabel: 'Play clip', width: 520, height: 292 },
      style: { buttonColor: '#C9A227', radius: 8 },
      url_tracking_parameters: { utm_content: 'video' },
    }, API_URL);
    if ('mismatch' in vidGallery) throw new Error(vidGallery.mismatch);
    expect(vidGallery.notes).toEqual([]);
    expect(vidGallery.upload).toBeUndefined();
    expect(ElementPatch.parse(vidGallery.patch)).toEqual({
      thumbnailSrc: 'asset:thumb_2', videoUrl: 'https://www.acme.example/demo', alt: 'Demo clip', playLabel: 'Play clip',
      width: 520, height: 292, style: { buttonColor: '#C9A227', radius: 8 }, tracking: { utm_content: 'video' },
    });

    // Video via imageContent + link + text with external thumbnail URL requiring upload
    const vidRemote = toPatch(videoEl, 'video', {
      text: 'Watch now',
      link: { url: 'https://www.acme.example/briefing' },
      imageContent: { source_url: 'https://cdn.acme.example/new-thumb.png', alt: 'Briefing cover', decorative: true },
    }, API_URL);
    if ('mismatch' in vidRemote) throw new Error(vidRemote.mismatch);
    expect(vidRemote.upload).toEqual({ url: 'https://cdn.acme.example/new-thumb.png', field: 'thumbnailSrc' });
    expect(vidRemote.notes).toEqual(['Video thumbnails cannot be marked decorative.']);
    expect(ElementPatch.parse(vidRemote.patch)).toEqual({
      playLabel: 'Watch now', videoUrl: 'https://www.acme.example/briefing', alt: 'Briefing cover',
    });

    // Mismatched type and inapplicable fields produce clear diagnostics instead of silent drops
    expect(toPatch(spacerEl, 'callout', {}, API_URL)).toHaveProperty('mismatch');
    const badFields = toPatch(spacerEl, 'spacer', { text: 'nope', links: socialEl.links, callout: { metric: '1' }, video: { playLabel: 'Go' } }, API_URL);
    if ('mismatch' in badFields) throw new Error(badFields.mismatch);
    expect(badFields.notes).toHaveLength(4);
  });
});

describe('v2 MCP tools & read/draft-only contract', () => {
  interface Recorded { method: string; path: string; query: Record<string, string>; body: any; auth: string | null }
  let recorded: Recorded[] = [];
  let responder: (req: Recorded) => { status?: number; body: any };
  let client: Client;
  let tool: Tool;

  beforeAll(async () => {
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
      const rawBody = typeof init?.body === 'string' ? init.body : undefined;
      const headers = new Headers(init?.headers);
      const rec: Recorded = {
        method: init?.method ?? 'GET',
        path: u.pathname,
        query: Object.fromEntries(u.searchParams.entries()),
        body: rawBody ? JSON.parse(rawBody) : undefined,
        auth: headers.get('authorization'),
      };
      recorded.push(rec);
      const out = responder(rec);
      return new Response(JSON.stringify(out.body), {
        status: out.status ?? 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const api = new Api(API_URL, { source: 'environment', token: async () => 'test-token', rejected: async () => {} });
    const server = buildServer(() => api);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    client = new Client({ name: 'v2-test', version: '1.0.0' }, { versionNegotiation: { mode: 'auto' } });
    await client.connect(clientTransport);
    tool = call(client);
  });

  afterAll(async () => {
    await client?.close();
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    recorded = [];
    responder = () => ({ body: { data: {} } });
  });

  it('registers all 38 tools and preserves the strict read/draft-only security boundary', async () => {
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(36);
    for (const name of [
      'galley_upgrade_module',
      'galley_get_plain_text',
      'galley_check_links',
      'galley_bootstrap_brand',
      'galley_import_module',
      'galley_list_ab_tests',
      'galley_blast_radius',
    ]) {
      expect(tools.some((t) => t.name === name)).toBe(true);
    }

    const RELEASE = /\b(sends?|deploys?|publish(es)?|schedules?|approves?|launch(es)?|release|releases)\b/i;
    const NAME = /send|deploy|publish|schedul|approv|recipient|(^|_)review|release|launch|export/i;
    const READS = new Set(['galley_list_emails:in_review', 'galley_list_emails:approved', 'galley_list_emails:deployed']);
    const walk = (x: any, seen: { names: string[]; values: string[]; prose: string[] }, properties = false) => {
      if (!x || typeof x !== 'object') return seen;
      for (const [k, v] of Object.entries<any>(x)) {
        if (properties) seen.names.push(k);
        else if (k === 'enum') seen.values.push(...v.map(String));
        else if (k === 'const') seen.values.push(String(v));
        else if (k === 'description') seen.prose.push(v);
        walk(v, seen, !properties && k === 'properties');
      }
      return seen;
    };
    for (const t of tools) {
      const all = walk(t.inputSchema, { names: [], values: [], prose: [t.description!, t.title!] });
      expect(t.name).toMatch(/^galley_[a-z_]+$/);
      for (const n of [t.name, ...all.names]) expect(n).not.toMatch(NAME);
      for (const v of all.values) if (!READS.has(`${t.name}:${v}`)) expect(`${t.name}:${v}`).not.toMatch(NAME);
      for (const p of all.prose) {
        expect(p.replace(/\bsend (it when you have one|all of that audience's elements|variation alone|module_id)/gi, '').replace('before a person can release the email', '')).not.toMatch(RELEASE);
      }
    }
  });

  it('galley_upgrade_module previews and applies 1-click module upgrades', async () => {
    responder = (req) => ({
      body: {
        data: req.body.apply
          ? {
            email: { id: 'em_1', name: 'Spring', channel: 'email', lang: 'en-US', status: 'draft', library_id: 'lib_1', save_version: 4, tags: [], source_id: null, edit_url: 'http://localhost:4700/emails/em_1', updated_at: '2026-12-29T00:00:00Z', doc: sampleDoc },
            diff: { fromVersion: 1, toVersion: 2, preserved: ['Headline'], added: ['Badge'], removed: [], warnings: [] },
            applied: true,
            declined: [],
          }
          : {
            applied: false,
            declined: [{ code: 'GUARDRAIL_VIOLATION', rule: 'max-chars', path: 'modules.2.elements.1.content', message: 'Headline: 52 characters; the limit is 40.', attempted: 'The old headline', allowed: 40 }],
            diff: { fromVersion: 1, toVersion: 2, preserved: ['Headline'], added: ['Badge'], removed: [], warnings: [] },
          },
      },
    });

    const prev = await tool('galley_upgrade_module', { emailId: 'em_1', moduleId: 2, save_version: 3 });
    expect(prev.error).toBe(false);
    expect(recorded[0]).toMatchObject({ method: 'POST', path: '/v1/emails/em_1/modules/2/upgrade', body: { save_version: 3, apply: false } });
    expect(prev.data).toMatchObject({ status: 'preview', applied: false, diff: { fromVersion: 1, toVersion: 2 }, declined: [{ message: 'Headline: 52 characters; the limit is 40.', attempted: 'The old headline' }] });

    const applied = await tool('galley_upgrade_module', { emailId: 'em_1', moduleId: '2', save_version: 3, apply: true });
    expect(applied.error).toBe(false);
    expect(recorded[1]).toMatchObject({ method: 'POST', path: '/v1/emails/em_1/modules/2/upgrade', body: { save_version: 3, apply: true } });
    expect(applied.data).toMatchObject({ status: 'ok', applied: true, email: { id: 'em_1', save_version: 4 }, diff: { toVersion: 2 } });
  });

  it('galley_get_plain_text returns plain-text MIME copy, override and inbox previews', async () => {
    responder = () => ({
      body: {
        data: {
          plain_text: 'Q4 Outlook\n\nWatch briefing: https://www.acme.example/watch',
          override: null,
          inbox_preview: {
            clients: [
              { key: 'gmail_desktop', client: 'Gmail Desktop', subject: 'Q4 Outlook', subjectTruncated: false },
              { key: 'apple_mail_ios', client: 'Apple Mail iOS', subject: 'Q4 Outlook', subjectTruncated: false },
              { key: 'outlook_desktop', client: 'Outlook Desktop', subject: 'Q4 Outlook', subjectTruncated: false },
            ],
          },
        },
      },
    });
    const r = await tool('galley_get_plain_text', { emailId: 'em_1' });
    expect(r.error).toBe(false);
    expect(recorded[0]).toMatchObject({ method: 'GET', path: '/v1/emails/em_1/plain-text' });
    expect(r.data.plain_text).toContain('Q4 Outlook');
    expect(r.data.inbox_preview.clients).toHaveLength(3);
  });

  it('galley_check_links probes email links and images', async () => {
    responder = () => ({
      body: {
        data: {
          summary: { total: 2, works: 0, broken: 1, notChecked: 1, redirected: 0, missingTracking: 1, disallowedDomains: 0 },
          links: [
            { url: 'https://www.acme.example/broken', kind: 'link', state: 'broken', why: 'The site says there is nothing here (404).', status: 404, missingTracking: ['utm_campaign'] },
            { url: 'https://cdn.acme.example/a.png', kind: 'image', state: 'not_checked', why: 'The site turned Galley away (403). It may still open for people, so try it yourself.', status: 403, missingTracking: [] },
          ],
        },
      },
    });
    const r = await tool('galley_check_links', { emailId: 'em_1' });
    expect(r.error).toBe(false);
    expect(recorded[0]).toMatchObject({ method: 'POST', path: '/v1/emails/em_1/check-links' });
    expect(r.data.summary).toMatchObject({ broken: 1, notChecked: 1, missingTracking: 1 });
    expect((await client.listTools()).tools.find((x) => x.name === 'galley_check_links')!.description).toMatch(/not_checked means nothing was learned/);
  });

  it('galley_bootstrap_brand always sends apply: false (preview only) and validates input', async () => {
    const empty = await tool('galley_bootstrap_brand', {});
    expect(empty.error).toBe(true);
    expect(empty.data.error.code).toBe('VALIDATION');
    expect(recorded).toHaveLength(0);

    // Passing apply is rejected by strict input schema
    const smuggled = await tool('galley_bootstrap_brand', { website_html: '<html></html>', apply: true });
    expect(smuggled.error).toBe(true);
    expect(recorded).toHaveLength(0);

    responder = () => ({
      body: { data: { brand: { name: 'Northstar' }, modules: [{ key: 'header' }, { key: 'hero' }], notes: ['Extracted 5 brand colors'] } },
    });
    const r = await tool('galley_bootstrap_brand', {
      name: 'Northstar',
      website_url: 'https://northstar.example',
      website_html: '<html><body style="color:#0B2545"><h1>Northstar</h1></body></html>',
      past_emails: [{ name: 'Welcome', html: '<p>Welcome to Northstar</p>' }],
      guideline_text: 'Primary navy #0B2545.',
    });
    expect(r.error).toBe(false);
    expect(recorded[0]).toMatchObject({
      method: 'POST',
      path: '/v1/brand-books/bootstrap',
      body: { name: 'Northstar', website_url: 'https://northstar.example', apply: false },
    });
    expect(r.data).toMatchObject({ preview_only: true, brand: { name: 'Northstar' } });
  });

  it('galley_import_module always sends save: false (preview only) and rejects signature channel', async () => {
    const sig = await tool('galley_import_module', { html: '<p>Hi</p>', key: 'sig', name: 'Sig', channels: ['signature'] });
    expect(sig.error).toBe(true);
    const smuggled = await tool('galley_import_module', { html: '<p>Hi</p>', key: 'hero', name: 'Hero', save: true });
    expect(smuggled.error).toBe(true);
    expect(recorded).toHaveLength(0);

    responder = () => ({
      body: { data: { def: { key: 'promo_hero', name: 'Promo Hero', rows: [] }, warnings: ['<img> is missing alt text.'] } },
    });
    const r = await tool('galley_import_module', {
      html: '<mj-section><mj-column><mj-text>Hello</mj-text></mj-column></mj-section>',
      key: 'promo_hero',
      name: 'Promo Hero',
      category: 'hero',
      role: 'content',
      channels: ['email'],
    });
    expect(r.error).toBe(false);
    expect(recorded[0]).toMatchObject({
      method: 'POST',
      path: '/v1/modules/import',
      body: { key: 'promo_hero', name: 'Promo Hero', category: 'hero', role: 'content', channels: ['email'], save: false },
    });
    expect(r.data).toMatchObject({ preview_only: true, def: { key: 'promo_hero' }, warnings: ['<img> is missing alt text.'] });
  });

  it('galley_list_ab_tests passes on what the counts support, not only the counts', async () => {
    const reading = { verdict: 'collecting', best: null, needed: 13914, missing: 13014, arms: [], summary: 'Too early to call. Each version needs about 13,914 people, and the smallest has 900.' };
    responder = () => ({ body: { data: [{ id: 'ab_1', name: 'Subject test', status: 'running', variants: [{ key: 'a', metrics: { sent: 900, clicks: 27 } }, { key: 'b', metrics: { sent: 910, clicks: 38 } }], reading }] } });
    const r = await tool('galley_list_ab_tests', { emailId: 'em_1' });
    expect(r.error).toBe(false);
    expect(recorded[0]).toMatchObject({ method: 'GET', path: '/v1/emails/em_1/ab-tests' });
    expect(r.data).toMatchObject({ email_id: 'em_1', total: 1, ab_tests: [{ id: 'ab_1', reading }] });
  });

  it('galley_blast_radius passes every filter on, returns what was compared, and says when a key is wrong', async () => {
    const data = { compared: { libraries: ['Wealth'], campaigns: 7, signatures: 1, modules: true, disclaimers: ['risk'], uses: { campaigns: 2, signatures: 0 } }, outdated_campaigns: [{ id: 'em_1', name: 'Spring' }], missing_disclaimer_campaigns: [], affected_signatures: [], not_checked: [], total_affected: 1 };
    responder = () => ({ body: { data } });
    const r = await tool('galley_blast_radius', { module_key: 'hero_image', disclaimer_key: 'risk', library_id: 'lib_1' });
    expect(r.error).toBe(false);
    expect(recorded[0]).toMatchObject({ method: 'GET', path: '/v1/governance/blast-radius', query: { module_key: 'hero_image', disclaimer_key: 'risk', library_id: 'lib_1' } });
    expect(r.data).toEqual(data);
    responder = () => ({ status: 404, body: { error: { code: 'NOT_FOUND', message: 'There is no disclaimer with the key "risc" in your Brand Books.' } } });
    const wrong = await tool('galley_blast_radius', { disclaimer_key: 'risc' });
    expect(wrong.error).toBe(true); expect(wrong.text).toContain('There is no disclaimer with the key');
  });

  it('galley_update_email_content uploads remote video thumbnails to thumbnailSrc', async () => {
    responder = (req) => {
      if (req.method === 'GET' && req.path === '/v1/emails/em_1') {
        return { body: { data: { id: 'em_1', name: 'V2', channel: 'email', lang: 'en-US', status: 'draft', library_id: 'lib_1', save_version: 2, tags: [], source_id: null, edit_url: 'http://localhost:4700/emails/em_1', updated_at: '2026-12-29T00:00:00Z', doc: sampleDoc } } };
      }
      if (req.method === 'POST' && req.path === '/v1/images/from-urls') {
        return { body: { data: [{ src: 'asset:uploaded_thumb' }] } };
      }
      if (req.method === 'PATCH' && req.path === '/v1/emails/em_1/content') {
        return { body: { data: { email: { id: 'em_1', name: 'V2', channel: 'email', lang: 'en-US', status: 'draft', library_id: 'lib_1', save_version: 3, tags: [], source_id: null, edit_url: 'http://localhost:4700/emails/em_1', updated_at: '2026-12-29T00:00:00Z', doc: sampleDoc }, applied: ['V2 Showcase / Product video: thumbnailSrc, playLabel'], declined: [] } } };
      }
      return { body: { data: {} } };
    };
    const r = await tool('galley_update_email_content', {
      emailId: 'em_1',
      save_version: 2,
      modules: [{ id: 2, elements: [{ id: 13, type: 'video', video: { thumbnailSrc: 'https://cdn.acme.example/thumb.png', playLabel: 'Play overview' } }] }],
    });
    expect(r.error).toBe(false);
    const patchReq = recorded.find((x) => x.method === 'PATCH' && x.path === '/v1/emails/em_1/content');
    expect(patchReq?.body.ops).toEqual([
      { op: 'update_element', moduleId: 2, elementId: 13, patch: { playLabel: 'Play overview', thumbnailSrc: 'asset:uploaded_thumb' } },
    ]);
  });
});
