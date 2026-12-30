import { createServer } from 'node:http';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { h, p } from '@galley/ast';
import { SANDBOX_ECOSYSTEM, sandboxConfig } from '@galley/connectors';
import { RISK } from '../src/db/demo.js';
import { addSignatureSamples } from '../src/db/demo-signatures.js';
import { t } from '../src/db/index.js';
import { world, type Call, type World } from './helpers.js';

let w: World, admin: Call, brand: Call, marketer: Call, lead: Call, reviewer: Call, legal: Call, viewer: Call;
let lib: string;

const box = async (path: string, body?: unknown) => {
  const r = await fetch(`${w.sandbox}${path}`, body === undefined ? {} : {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return r.json() as Promise<any>;
};

beforeAll(async () => {
  w = await world({ campaigns: true });
  const added = await addSignatureSamples(w.d);
  expect(added).toMatchObject({ added: true, approved: true });
  [admin, brand, marketer, lead, reviewer, legal, viewer] = await Promise.all(
    ['admin', 'brand', 'marketer', 'lead', 'reviewer', 'legal', 'viewer'].map((u) => w.as(u)),
  ) as [Call, Call, Call, Call, Call, Call, Call];
  lib = w.seeded.libraries.wealth_management!;
}, 60_000);

afterAll(async () => {
  await w?.close();
});

describe('OpenAPI 3.1 schema and seeded demo counts', () => {
  it('generates valid OpenAPI 3.1 JSON including all v2 endpoints', async () => {
    const r = await w.anon('GET', '/docs/json');
    expect(r.status).toBe(200);
    expect(r.body.openapi).toMatch(/^3\.1/);
    for (const path of [
      '/v1/signatures/banners',
      '/v1/signatures/sync-schedule',
      '/v1/people/{id}/vcard',
      '/v1/people/{id}/qr',
      '/v1/emails/{id}/plain-text',
      '/v1/emails/{id}/inbox-preview',
      '/v1/emails/{id}/send-test',
      '/v1/emails/{id}/check-links',
      '/v1/emails/{id}/modules/{moduleId}/upgrade',
      '/v1/emails/{id}/ab-tests',
      '/v1/emails/{id}/ai/localize',
      '/v1/emails/{id}/ai/ab-variants',
      '/v1/emails/{id}/ai/vision-qa',
      '/v1/brand-books/bootstrap',
      '/v1/modules/import',
      '/v1/deliverability/domain',
      '/v1/governance/blast-radius',
      '/v1/ext-review/{token}',
      '/v1/connections/{id}/verify',
      '/v1/settings/llm/verify',
      '/v1/notifications/channels',
    ]) {
      expect(r.body.paths[path], `missing OpenAPI path ${path}`).toBeDefined();
    }
  });

  it('preserves exact demo counts (7 campaigns, 8 users, 7 employees) and seeds 1 active banner', async () => {
    const emails = (await admin('GET', '/v1/emails?page_size=50')).body.data;
    const users = (await admin('GET', '/v1/users')).body.data;
    const people = (await brand('GET', '/v1/people?page_size=50')).body.data;
    const banners = (await brand('GET', '/v1/signatures/banners')).body.data;
    expect(emails).toHaveLength(7);
    expect(users).toHaveLength(8);
    expect(people).toHaveLength(7);
    expect(banners).toHaveLength(1);
    expect(banners[0]).toMatchObject({ status: 'active', running: true, live: { same: true } });
  });
});

describe('Signature settings, vCard, QR, new person fields, Outlook context & sync schedule', () => {
  it('applies v2 ops to a signature', async () => {
    const created = await brand('POST', '/v1/emails', { name: 'Advisory signature', template_id: w.seeded.templates['Signature with photo'] ?? (await brand('GET', `/v1/libraries/${lib}`)).body.data.templates.find((x: any) => x.channel === 'signature').id });
    expect(created.status).toBe(201);
    const sigDoc = created.body.data.email;

    // Update signature meta (internal rules) and extended module style (borderColor & borderRadius)
    const edited = await brand('PATCH', `/v1/emails/${sigDoc.id}/content`, {
      save_version: sigDoc.save_version,
      ops: [
        { op: 'set_signature_meta', internalRules: { hideBanners: true, hideDisclaimers: true, internalDomains: ['acme.example'] } },
        { op: 'update_module_style', moduleId: sigDoc.doc.modules[0].id, borderColor: '#2B4ACB', borderRadius: 8 },
      ],
    });
    expect(edited.status).toBe(200);
    expect(edited.body.data.email.doc.signatureMeta.internalRules).toMatchObject({ hideBanners: true, hideDisclaimers: true });
    expect(edited.body.data.email.doc.modules[0].style).toMatchObject({ borderColor: '#2B4ACB', borderRadius: 8 });

    // Off-palette borderColor is declined
    const badBorder = await brand('PATCH', `/v1/emails/${sigDoc.id}/content`, {
      save_version: edited.body.data.email.save_version,
      ops: [{ op: 'update_module_style', moduleId: sigDoc.doc.modules[0].id, borderColor: '#123456' }],
    });
    expect(badBorder.status).toBe(403);
    expect(badBorder.body.error.code).toBe('GUARDRAIL_VIOLATION');
  });

  it('serves vCard (.vcf), QR SVG, and supports new person fields on admin and personal pages', async () => {
    const people = (await brand('GET', '/v1/people?page_size=50')).body.data as any[];
    const amara = people.find((x) => x.email === 'amara.osei@acme.example');

    // Allow new fields in self_fields and update admin edits
    expect((await brand('PATCH', '/v1/people/settings', {
      self_fields: ['pronouns', 'mobile', 'booking', 'linkedin', 'photo', 'credentials', 'license', 'calendarLabel', 'website', 'twitter', 'github'],
    })).status).toBe(200);

    const updated = await brand('PATCH', `/v1/people/${amara.id}`, {
      edits: {
        credentials: 'CFA, CFP',
        license: 'NMLS #449102',
        calendarLabel: 'Book a review',
        website: 'https://www.acme.example/amara',
        github: 'https://github.com/amara-acme',
      },
    });
    expect(updated.status).toBe(200);
    expect(updated.body.data.facts).toMatchObject({
      credentials: 'CFA, CFP',
      license: 'NMLS #449102',
      calendarLabel: 'Book a review',
      website: 'https://www.acme.example/amara',
      github: 'https://github.com/amara-acme',
    });

    const vcard = await brand('GET', `/v1/people/${amara.id}/vcard`);
    expect(vcard.status).toBe(200);
    expect(vcard.headers['content-type']).toContain('text/vcard');
    const vcf = vcard.raw.toString('utf8');
    expect(vcf).toContain('BEGIN:VCARD');
    expect(vcf).toContain('FN:Amara Osei');
    expect(vcf).toContain('ORG:Acme Global Financial;Advisory');
    expect(vcf).toContain('Credentials: CFA\\, CFP');
    expect(vcf).toContain('END:VCARD');

    const qr = await brand('GET', `/v1/people/${amara.id}/qr?size=180`);
    expect(qr.status).toBe(200);
    expect(qr.headers['content-type']).toContain('image/svg+xml');
    expect(qr.raw.toString('utf8')).toMatch(/^<svg[^>]*width="180"[^>]*>.*<\/svg>$/);

    // Personal page token vCard & QR
    const [link] = (await brand('POST', '/v1/people/links', { ids: [amara.id] })).body.data;
    const token = link.url.split('#')[1] as string;
    const ownVcard = await w.anon('POST', '/v1/my-signature/vcard', { token });
    expect(ownVcard.status).toBe(200);
    expect(ownVcard.raw.toString('utf8')).toContain('FN:Amara Osei');
    const ownQr = await w.anon('POST', '/v1/my-signature/qr', { token, size: 140 });
    expect(ownQr.status).toBe(200);
    expect(ownQr.raw.toString('utf8')).toContain('<svg');
    expect((await w.anon('POST', '/v1/my-signature/qr', { token: 'sig_'.padEnd(40, 'z') })).status).toBe(404);
  });

  it('compares the people systems with Galley on request, and changes no one', async () => {
    const bamboo = ((await admin('GET', '/v1/connections')).body.data as any[]).find((c) => c.provider === 'bamboohr').id, people = () => brand('GET', '/v1/people?page_size=50').then((r) => r.body.data);
    const saved = await brand('PUT', '/v1/signatures/sync-schedule', { enabled: true, interval_minutes: 120, auto_rollout: false, connection_ids: [bamboo] });
    expect(saved.body.data).toMatchObject({ enabled: true, interval_minutes: 120, connection_ids: [bamboo] });
    const before = await people(), preview = (await brand('POST', '/v1/people/imports/connection', { connection_id: bamboo })).body.data, ran = await brand('POST', '/v1/signatures/sync-schedule/run');
    expect(ran.status, JSON.stringify(ran.body)).toBe(200); expect(ran.body.data.last_summary).toMatchObject({ scheduled: false, checked_connections: 1, auto_rollout: { started: false } }); expect(ran.body.data.last_summary.total_changes).toBeGreaterThan(0);
    // The import someone is still reading can be applied afterwards.
    expect(await people()).toEqual(before); expect((await brand('POST', `/v1/people/imports/${preview.id}/apply`)).status).toBe(200);
    await brand('PUT', '/v1/signatures/sync-schedule', { enabled: false });
  });
});

describe('Plain text, inbox preview, test send, live link check, module upgrade & A/B tests', () => {
  it('compiles plain text, enforces guardrails on override, resets to auto, and returns inbox preview', async () => {
    const id = w.seeded.emails.review!;
    const got = await marketer('GET', `/v1/emails/${id}/plain-text`);
    expect(got.status).toBe(200);
    expect(got.body.data.override).toBeNull();
    expect(got.body.data.text).toContain('Review your plan');
    expect(got.body.data.inbox_preview.clients).toHaveLength(4);

    // Prohibited term in plain-text override is refused
    const bad = await marketer('PATCH', `/v1/emails/${id}/plain-text`, { plain_text: 'We promise guaranteed returns for you.' });
    expect(bad.status).toBe(403);
    expect(bad.body.error.code).toBe('GUARDRAIL_VIOLATION');

    // Valid override
    const mine = `A shorter summary for clients.\n\n${RISK}\n\nUnsubscribe: {{system.unsubscribe}}`;
    const set = await marketer('PATCH', `/v1/emails/${id}/plain-text`, { plain_text: mine });
    expect(set.status).toBe(200);
    expect(set.body.data).toMatchObject({ override: mine, text: mine, custom: true });

    // Reset override
    const reset = await marketer('PATCH', `/v1/emails/${id}/plain-text`, { plain_text: null });
    expect(reset.status).toBe(200);
    expect(reset.body.data.override).toBeNull();
    expect(reset.body.data.text).toContain('Review your plan');

    // Inbox preview endpoint
    const preview = await marketer('GET', `/v1/emails/${id}/inbox-preview?sender_name=Acme%20Advisors`);
    expect(preview.status).toBe(200);
    expect(preview.body.data.senderName).toBe('Acme Advisors');
    expect(preview.body.data.clients.map((c: any) => c.key)).toEqual(['gmail_desktop', 'apple_mail_ios', 'outlook_desktop', 'outlook_mobile']);
  });

  it('sends compiled test emails via sandbox ESP and logs audit entry', async () => {
    const id = w.seeded.emails.review!;
    const resendId = w.seeded.connections.resend!;
    const r = await marketer('POST', `/v1/emails/${id}/send-test`, {
      to: ['qa@acme.example'],
      connection_id: resendId,
    });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ provider: 'resend', accepted: ['qa@acme.example'] });
    expect(r.body.data.message_id).toBeTruthy();

    const resendState = await box('/_state/resend');
    expect(JSON.stringify(resendState)).toContain('qa@acme.example');

    const logs = (await admin('GET', `/v1/audit?target_id=${id}&action=email.test_sent`)).body.data;
    expect(logs.length).toBeGreaterThanOrEqual(1);
  });

  it('checks live links & images including redirects and broken URLs', async () => {
    // Spin up a tiny local HTTP server for live link testing
    const srv = createServer((req, res) => {
      if (req.url?.startsWith('/ok')) { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<title>Landing</title>'); return; }
      if (req.url?.startsWith('/redir')) { res.writeHead(302, { location: '/ok' }); res.end(); return; }
      res.writeHead(404); res.end('Not found');
    });
    await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
    const port = (srv.address() as { port: number }).port;
    try {
      // Create a draft whose brand allows 127.0.0.1 or test links pointing to local server
      const draft = (await marketer('POST', '/v1/emails', {
        name: 'Link Check Test',
        template_id: w.seeded.templates['Client invitation'],
        tracking: { utm_campaign: 'link-check' },
      })).body.data.email;

      // Inject 127.0.0.1 links directly on doc for local probe test
      const docCopy = structuredClone(draft.doc);
      const heroBtn = docCopy.modules[1].rows[0].columns[0].elements.find((e: any) => e.type === 'button');
      heroBtn.url = `http://127.0.0.1:${port}/redir`;
      const ctaBtn = docCopy.modules[5].rows[0].columns[0].elements.find((e: any) => e.type === 'button');
      ctaBtn.url = `http://127.0.0.1:${port}/missing`;
      await w.d.db.update(t.emails).set({ doc: docCopy }).where(eq(t.emails.id, draft.id));

      w.d.net = { allow: [`http://127.0.0.1:${port}`] };
      const res = await marketer('POST', `/v1/emails/${draft.id}/check-links`, {});
      expect(res.status).toBe(200);
      expect(res.body.data.summary.redirected).toBe(1);
      expect(res.body.data.links.find((l: any) => l.url.includes('/missing'))).toMatchObject({ status: 404, state: 'broken' });
      expect(res.body.data.links.find((l: any) => l.url.includes('/redir'))).toMatchObject({ status: 200, state: 'works', redirectCount: 1 });
    } finally {
      delete w.d.net;
      await new Promise<void>((ok) => srv.close(() => ok()));
    }
  });

  it('previews and applies 1-click safe module upgrades while preserving marketer edits', async () => {
    // Create email on hero_image v1 with custom headline
    const made = (await marketer('POST', '/v1/emails', {
      name: 'Upgrade Test Campaign',
      template_id: w.seeded.templates['Client invitation'],
      tracking: { utm_campaign: 'upgrade-test' },
    })).body.data.email;
    const heroId = made.doc.modules.find((m: any) => m.key === 'hero_image').id;
    const edited = (await marketer('PATCH', `/v1/emails/${made.id}/content`, {
      save_version: made.save_version,
      ops: [{ op: 'update_element', moduleId: heroId, elementId: 2, patch: { content: [h(1, 'Custom preserved headline')] } }],
    })).body.data.email;

    // Publish v2 of hero_image adding a divider element
    const mods = (await brand('GET', '/v1/modules')).body.data as any[];
    const heroV1 = structuredClone(mods.find((m) => m.key === 'hero_image').published);
    heroV1.rows[0].columns[0].elements.push({ id: 99, type: 'divider', name: 'New divider', visible: true, style: { color: '#DCE6FF', thickness: 2 }, guardrails: {} });
    expect((await brand('POST', '/v1/modules', heroV1)).status).toBe(200);
    expect((await brand('POST', '/v1/modules/hero_image/publish', { update_policy: 'optional' })).status).toBe(200);

    // Preview upgrade
    const preview = await marketer('POST', `/v1/emails/${made.id}/modules/${heroId}/upgrade`, { apply: false });
    expect(preview.status).toBe(200);
    expect(preview.body.data.applied).toBe(false);
    expect(preview.body.data.diff).toMatchObject({ fromVersion: 1, toVersion: 2 });
    expect(preview.body.data.diff.added.length).toBeGreaterThanOrEqual(1);

    // Apply upgrade
    const applied = await marketer('POST', `/v1/emails/${made.id}/modules/${heroId}/upgrade`, {
      apply: true,
      save_version: edited.save_version,
    });
    expect(applied.status).toBe(200);
    expect(applied.body.data.applied).toBe(true);
    expect(applied.body.data.email.save_version).toBe(edited.save_version + 1);
    const upgradedHero = applied.body.data.email.doc.modules.find((m: any) => m.id === heroId);
    expect(upgradedHero.version).toBe(2);
    expect(JSON.stringify(upgradedHero)).toContain('Custom preserved headline');
  });
});

describe('AI Localize, AI A/B Variants, AI Vision QA, Brand Bootstrapper & Module Import', () => {
  it('runs AI Localize with glossary and expansion flags and accepts the sealed proposal', async () => {
    const made = (await marketer('POST', '/v1/emails', {
      name: 'Localize Candidate',
      template_id: w.seeded.templates['Client invitation'],
      settings: { title: 'Spring review', subject: 'Plan ahead this spring', preheader: 'A short review with your advisor.' },
      tracking: { utm_campaign: 'spring-loc' },
    })).body.data.email;

    // AI writes into a linked translation, never into the original.
    const [german] = (await marketer('POST', `/v1/emails/${made.id}/localize`, { languages: ['de-DE'] })).body.data;
    const loc = await marketer('POST', `/v1/emails/${german.id}/ai/localize`, {
      target_lang: 'de-DE',
      save_version: german.save_version,
      glossary: [{ source: 'advisor', target: 'Vermögensberater' }],
    });
    expect(loc.status).toBe(200);
    expect(loc.body.data.proposal).toBeTruthy();
    expect(loc.body.data.changes.length).toBeGreaterThan(0);
    expect(Array.isArray(loc.body.data.expansion_flags)).toBe(true);
    expect(Array.isArray(loc.body.data.glossary_checks)).toBe(true);
    expect(loc.body.data.disclaimer_review.required).toBe(true);

    // Accepting the sealed proposal writes cleanly through governance
    const accept = await marketer('PATCH', `/v1/emails/${german.id}/content`, {
      save_version: german.save_version,
      proposal: loc.body.data.proposal,
      ops: [loc.body.data.changes[0].op],
    });
    expect(accept.status).toBe(200);
  });

  it('generates A/B ideas, and measures real renders for advisory visual QA', async () => {
    const id = w.seeded.emails.review!;
    const ab = await marketer('POST', `/v1/emails/${id}/ai/ab-variants`, { focus: 'subject', count: 3 });
    expect(ab.status).toBe(200);
    expect(ab.body.data.variants.length).toBe(3);
    expect(Array.isArray(ab.body.data.refused)).toBe(true);

    // Real Chromium Vision QA across desktop & dark mode
    const vqaReal = await marketer('POST', `/v1/emails/${id}/ai/vision-qa`, { profiles: ['gmail-web', 'apple-mail-ios-dark'] });
    expect(vqaReal.status).toBe(200);
    expect(vqaReal.body.data).toMatchObject({ advisory: true, summary: expect.stringContaining('No model looked at the pictures.'), findings: expect.any(Array) });
    expect(vqaReal.body.data.score).toBeGreaterThanOrEqual(0);
    expect(vqaReal.body.data.score).toBeLessThanOrEqual(100);
  }, 45_000);

  it('bootstraps a Brand Book and starter modules (preview for marketer, apply for brand admin only)', async () => {
    const html = `<!doctype html><html><head><title>Northstar Capital</title><style>:root{--brand-navy:#0B1D3A;--brand-gold:#C89B3C}h1{font-family:Georgia,serif}body{font-family:Inter,sans-serif;color:#0B1D3A;background:#FFFFFF}</style></head><body><img src="https://northstar.example/logo.png" alt="Northstar Capital Logo" width="180" height="40"/><h1>Steady stewardship</h1><p>Investing involves risk, including possible loss of principal.</p></body></html>`;

    const preview = await marketer('POST', '/v1/brand-books/bootstrap', { name: 'Northstar Capital', website_url: 'https://northstar.example', website_html: html, apply: false });
    expect(preview.status).toBe(200);
    expect(preview.body.data.brand.name).toBe('Northstar Capital');
    expect(preview.body.data.modules).toHaveLength(5);
    expect(preview.body.data.applied).toBeUndefined();

    // Marketer cannot persist
    expect((await marketer('POST', '/v1/brand-books/bootstrap', { name: 'Northstar Capital', website_html: html, apply: true })).status).toBe(403);

    // Brand admin applies and persists Brand Book + 5 draft modules
    const applied = await brand('POST', '/v1/brand-books/bootstrap', { name: 'Northstar Capital', website_url: 'https://northstar.example', website_html: html, apply: true, module_prefix: 'ns' });
    expect(applied.status).toBe(201);
    expect(applied.body.data.applied.brand_book_id).toBeTruthy();
    expect(applied.body.data.applied.module_keys).toHaveLength(5);
    const books = (await brand('GET', '/v1/brand-books')).body.data as any[];
    expect(books.some((b) => b.id === applied.body.data.applied.brand_book_id)).toBe(true);
  });

  it('imports raw HTML and MJML into governed modules (preview & save)', async () => {
    const mjml = `<mjml><mj-body><mj-section background-color="#F3F5FA"><mj-column><mj-text font-size="24px" color="#1B1F3B"><h2>Quarterly Update</h2></mj-text><mj-button href="https://www.acme.example/q4" background-color="#2B4ACB" color="#FFFFFF">Read now</mj-button></mj-column></mj-section></mjml>`;

    const preview = await brand('POST', '/v1/modules/import', { html: mjml, key: 'imported_mjml_card', name: 'Imported MJML Card', save: false });
    expect(preview.status).toBe(200);
    expect(preview.body.data.saved).toBe(false);
    expect(preview.body.data.def.key).toBe('imported_mjml_card');
    expect(preview.body.data.def.rows[0].columns[0].elements.length).toBe(2);

    // Marketer can neither preview nor save
    for (const save of [false, true]) expect((await marketer('POST', '/v1/modules/import', { html: mjml, key: 'imported_mjml_card', name: 'Imported MJML Card', save })).status).toBe(403);

    // Brand admin saves draft
    const saved = await brand('POST', '/v1/modules/import', { html: mjml, key: 'imported_mjml_card', name: 'Imported MJML Card', save: true });
    expect(saved.status).toBe(201);
    expect(saved.body.data.saved).toBe(true);
    const mods = (await brand('GET', '/v1/modules')).body.data as any[];
    expect(mods.find((m) => m.key === 'imported_mjml_card')?.draft).toBeTruthy();
  });
});

describe('Blast Radius, Zero-Login External Review, Verifier & Notifications', () => {
  it('scans governance blast radius', async () => {
    // Blast radius should report outdated campaigns after we published hero_image v2 earlier
    const blast = await brand('GET', '/v1/governance/blast-radius');
    expect(blast.status).toBe(200);
    expect(blast.body.data.outdated_campaigns.length).toBeGreaterThan(0);
    expect(blast.body.data.total_affected).toBeGreaterThanOrEqual(blast.body.data.outdated_campaigns.length);
  });

  it('supports zero-login external review links (view, comment, attested approve, revoke) with intact audit chain', async () => {
    // Create an email and request review so it has open stages (lead -> brand -> legal)
    const made = (await marketer('POST', '/v1/emails', {
      name: 'External Guest Review Email',
      template_id: w.seeded.templates['Client invitation'],
      settings: { title: 'External review test', subject: 'Quarterly advisor summary', preheader: 'Review the latest portfolio guidance.' },
      tracking: { utm_campaign: 'ext-guest-review' },
    })).body.data.email;
    const edited = (await marketer('PATCH', `/v1/emails/${made.id}/content`, {
      save_version: made.save_version,
      ops: [{ op: 'update_element', moduleId: 2, elementId: 3, patch: { content: [p('Updated summary ready for outside counsel review.')] } }],
    })).body.data.email;
    const reqRev = await marketer('POST', `/v1/emails/${made.id}/review`, { save_version: edited.save_version });
    expect(reqRev.status).toBe(200);

    // Approve first two stages internally so legal stage is next
    for (const who of [lead, reviewer]) {
      expect((await who('POST', `/v1/emails/${made.id}/review/decision`, { decision: 'approved', content_hash: edited.content_hash })).status).toBe(200);
    }

    // Viewer cannot create external link
    expect((await viewer('POST', `/v1/emails/${made.id}/external-review`, { reviewer_name: 'Outside Counsel', reviewer_email: 'counsel@law.example' })).status).toBe(403);

    // Legal creates a guest review link scoped to the legal stage with comment + approve permissions
    const created = await legal('POST', `/v1/emails/${made.id}/external-review`, {
      reviewer_name: 'Elena Rostova, Esq.',
      reviewer_email: 'elena@counsel.example',
      stage_key: 'legal',
      can_comment: true,
      can_approve: true,
      expires_in_days: 7,
    });
    expect(created.status).toBe(201);
    const { id: linkId, token, review_url } = created.body.data;
    expect(review_url).toBe(`http://localhost:4700/review-guest/${token}`);

    // Listed on email without leaking tokenHash
    const listed = await legal('GET', `/v1/emails/${made.id}/external-review?type=links`);
    expect(listed.status).toBe(200);
    expect(listed.body.data).toHaveLength(1);
    expect(listed.body.data[0].tokenHash).toBeUndefined();

    // Public view without auth
    const view = await w.anon('GET', `/v1/ext-review/${token}`);
    expect(view.status).toBe(200);
    expect(view.body.data.email.name).toBe('External Guest Review Email');
    expect(view.body.data.variants.length).toBeGreaterThan(0);
    expect(view.body.data.reviewer).toMatchObject({ name: 'Elena Rostova, Esq.', can_comment: true, can_approve: true });
    expect(JSON.stringify(view.body)).not.toContain(w.seeded.tenantId);

    // Public comment
    const comment = await w.anon('POST', `/v1/ext-review/${token}/comments`, { body: 'Disclosure language verified against FINRA guidance.' });
    expect(comment.status).toBe(201);
    expect(comment.body.data.author).toBe('Elena Rostova, Esq. (External)');

    // Approval with stale content_hash is refused
    expect((await w.anon('POST', `/v1/ext-review/${token}/approve`, { decision: 'approved', content_hash: 'wrong-hash' })).status).toBe(409);

    // Attested approval with exact content_hash completes final review stage
    const approved = await w.anon('POST', `/v1/ext-review/${token}/approve`, {
      decision: 'approved',
      content_hash: edited.content_hash,
      note: 'Approved by outside counsel.',
    });
    expect(approved.status).toBe(200);
    expect(approved.body.data).toMatchObject({ decision: 'approved', review_status: 'approved', email_status: 'approved' });

    const emailAfter = (await marketer('GET', `/v1/emails/${made.id}`)).body.data;
    expect(emailAfter.status).toBe('approved');
    expect(emailAfter.review.stages.at(-1).decidedByName).toBe('Elena Rostova, Esq. (External)');

    // Revoke link -> subsequent guest access returns 404
    expect((await legal('DELETE', `/v1/emails/${made.id}/external-review/${linkId}`)).status).toBe(200);
    expect((await w.anon('GET', `/v1/ext-review/${token}`)).status).toBe(404);

    // Tamper-evident hash chain remains 100% valid
    expect((await admin('GET', '/v1/audit/verify')).body.data.valid).toBe(true);
  });

  it('creates and verifies all new ecosystem connectors, verifies LLM, and dispatches Slack & Teams notifications', async () => {
    const newProviders = ['klaviyo', 'resend', 'smtp', 'jira', 'linear', 'slack', 'teams', 'litmus', 'eoa'] as const;
    for (const prov of newProviders) {
      const cfg = sandboxConfig(prov, w.sandbox);
      const made = await admin('POST', '/v1/connections', {
        provider: prov,
        name: `Fresh ${prov} sandbox`,
        base_url: cfg.baseUrl,
        ...(cfg.authUrl ? { auth_url: cfg.authUrl } : {}),
        credentials: cfg.credentials,
        settings: cfg.settings,
      });
      expect(made.status, `create ${prov}: ${JSON.stringify(made.body)}`).toBe(201);
      const verified = await admin('POST', `/v1/connections/${made.body.data.id}/verify`);
      expect(verified.status, `verify ${prov}`).toBe(200);
      // Webhooks, relays and Litmus can't be tried without posting, sending or paying.
      expect(verified.body.data, prov).toMatchObject({ provider: prov, state: ['smtp', 'slack', 'teams', 'litmus'].includes(prov) ? 'not_checked' : 'ok' });
    }

    // Verify default mock LLM
    const llm = await admin('POST', '/v1/settings/llm/verify', {});
    expect(llm.status).toBe(200);
    expect(llm.body.data).toMatchObject({ ok: true, provider: 'mock' });

    // Create Slack & Teams channels, test notification endpoint, and verify automatic review notification
    const slackConn = w.seeded.connections.slack!;
    const teamsConn = w.seeded.connections.teams!;
    const chSlack = await admin('POST', '/v1/notifications/channels', { connection_id: slackConn, events: ['review_requested', 'review_approved', 'changes_requested'] });
    const chTeams = await admin('POST', '/v1/notifications/channels', { connection_id: teamsConn, events: ['review_requested', 'review_approved'] });
    expect([chSlack.status, chTeams.status]).toEqual([201, 201]);

    const list = await admin('GET', '/v1/notifications/channels');
    expect(list.status).toBe(200);
    expect(list.body.data.length).toBeGreaterThanOrEqual(2);

    const testNotif = await admin('POST', '/v1/notifications/test', { kind: 'review_requested' });
    expect(testNotif.status).toBe(200);
    expect(testNotif.body.data.sent).toBeGreaterThanOrEqual(2);

    const teamsState = await box('/_state/teams');
    expect(teamsState.messages.length).toBeGreaterThan(0);

    // A channel that stopped taking alerts says so, until one arrives again.
    const told = async () => (await admin('GET', '/v1/notifications/channels')).body.data.find((c: any) => c.id === chSlack.body.data.id), gone = { status: 404, body: 'channel_is_archived' };
    expect(await told()).toMatchObject({ last_error: null, last_sent_at: expect.any(String) });
    await box('/_fault/slack', [gone]); expect((await admin('POST', '/v1/notifications/test', {})).body.data).toMatchObject({ failed: 1 }); expect((await told()).last_error).toContain('channel_is_archived');
    await box('/_fault/slack', [gone]); expect((await admin('POST', '/v1/notifications/test', { channel_id: chSlack.body.data.id })).status).toBe(502);
    expect((await admin('POST', '/v1/notifications/test', { channel_id: chSlack.body.data.id })).body.data).toEqual({ sent: 1, failed: 0 }); expect((await told()).last_error).toBeNull();

    // Ensure non-blocking Slack/Teams dispatch fires when a review is requested
    const slackBefore = ((await box('/_state/slack')).messages ?? []).length;
    const draft = (await marketer('POST', '/v1/emails', {
      name: 'Notification Trigger Email',
      template_id: w.seeded.templates['Client invitation'],
      settings: { title: 'Notify test', subject: 'Portfolio check-in', preheader: 'Review your goals.' },
      tracking: { utm_campaign: 'notify-test' },
    })).body.data.email;
    await marketer('POST', `/v1/emails/${draft.id}/review`, { save_version: draft.save_version });
    await new Promise((r) => setTimeout(r, 150));
    const slackAfter = ((await box('/_state/slack')).messages ?? []).length;
    expect(slackAfter).toBeGreaterThan(slackBefore);

    // Clean up channels
    expect((await admin('DELETE', `/v1/notifications/channels/${chSlack.body.data.id}`)).status).toBe(200);
    expect((await admin('DELETE', `/v1/notifications/channels/${chTeams.body.data.id}`)).status).toBe(200);
    void SANDBOX_ECOSYSTEM;
  });
});
