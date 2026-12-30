import { describe, expect, it } from 'vitest';
import * as cheerio from 'cheerio';
import { strFromU8, unzipSync } from 'fflate';
import {
  p,
  sha256,
  type Doc,
  type EventBadge,
  type ModuleInstance,
  type SignaturePerson,
} from '@galley/ast';
import { runQa } from '@galley/governance';
import { brand, ctx, library } from '../../governance/test/fixtures.js';
import {
  activeEventBadge,
  buildEvidenceZip,
  compileVariants,
  renderApprovalRecordHtml,
  renderSignature,
  renderSignatureForContext,
  signatureSamples,
  type EvidenceRecord,
} from '../src/index.js';

const opt = {
  brand,
  library,
  resolveAsset: (s: string) => s.replace(/^asset:/, 'https://cdn.acme.example/a/'),
};

describe('Approved employee event badges in signatures', () => {
  const summitBadge: EventBadge = {
    key: 'summit_2026',
    label: 'Annual Summit 2026',
    text: 'Meet us at the Annual Summit in Boston — Booth 412',
    url: 'https://www.acme.example/events/summit-2026',
    from: '2026-06-01',
    to: '2026-06-30',
  };
  const openBadge: EventBadge = {
    key: 'client_forum',
    label: 'Client Forum',
    text: 'Now registering for our autumn Client Forum',
  };

  const baseModules: ModuleInstance[] = [
    {
      id: 1,
      key: 'sig_identity',
      version: 1,
      name: 'Identity card',
      role: 'content',
      style: {},
      rows: [
        {
          columns: [
            {
              width: 100,
              elements: [
                {
                  id: 1,
                  type: 'text',
                  visible: true,
                  guardrails: {},
                  style: { color: '#0B2545' },
                  content: [p('{{person.name}} — {{person.title}}')],
                },
              ],
            },
          ],
        },
      ],
    },
    {
      id: 2,
      key: 'sig_legal_disclaimer',
      version: 1,
      name: 'Legal disclaimer',
      role: 'footer',
      style: {},
      rows: [
        {
          columns: [
            {
              width: 100,
              elements: [
                {
                  id: 1,
                  type: 'text',
                  visible: true,
                  guardrails: {},
                  style: { color: '#0B2545', fontSize: 11 },
                  content: [p('Confidential legal notice.')],
                },
              ],
            },
          ],
        },
      ],
    },
  ];

  const makeSigDoc = (overrides: Partial<Doc['signatureMeta']> = {}): Doc => ({
    channel: 'signature',
    lang: 'en-US',
    settings: { title: 'Corporate Signature', subject: '', preheader: '' },
    tracking: {},
    modules: baseModules,
    signatureMeta: {
      eventBadges: [summitBadge, openBadge],
      internalRules: { hideBanners: true, hideDisclaimers: false, internalDomains: ['acme.example'] },
      compactModules: [
        {
          id: 10,
          key: 'sig_compact',
          version: 1,
          name: 'Compact reply',
          role: 'content',
          style: {},
          rows: [
            {
              columns: [
                {
                  width: 100,
                  elements: [
                    {
                      id: 1,
                      type: 'text',
                      visible: true,
                      guardrails: {},
                      style: { color: '#0B2545' },
                      content: [p('{{person.name}} | {{person.email}}')],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
      ...overrides,
    },
  });

  const person: SignaturePerson = {
    name: 'Amara Osei',
    title: 'Senior Wealth Advisor',
    email: 'amara.osei@acme.example',
    phone: '+1 617 555 0199',
    eventBadge: 'summit_2026',
  };

  it('resolves activeEventBadge respecting inclusive from/to date bounds and unknown keys', () => {
    const doc = makeSigDoc();
    expect(activeEventBadge(doc, person, '2026-05-31')).toBeNull();
    expect(activeEventBadge(doc, person, '2026-06-01')).toEqual(summitBadge);
    expect(activeEventBadge(doc, person, '2026-06-15')).toEqual(summitBadge);
    expect(activeEventBadge(doc, person, '2026-06-30')).toEqual(summitBadge);
    expect(activeEventBadge(doc, person, '2026-07-01')).toBeNull();

    expect(activeEventBadge(doc, { ...person, eventBadge: 'client_forum' }, '2027-01-01')).toEqual(openBadge);
    expect(activeEventBadge(doc, { ...person, eventBadge: 'unapproved_badge' }, '2026-06-15')).toBeNull();
    expect(activeEventBadge(doc, { name: 'Amara Osei' }, '2026-06-15')).toBeNull();
    expect(activeEventBadge({ ...doc, signatureMeta: undefined }, person, '2026-06-15')).toBeNull();
  });

  it('renders Outlook-safe badge pill above legal disclaimers and clean plain text when active', () => {
    const doc = makeSigDoc();
    const sig = renderSignature(doc, person, '2026-06-15', opt);

    expect(sig.html).toMatch(/^<table role="presentation"/);
    expect(sig.html).not.toMatch(/<(?:!doctype|html|head|body|style|script|meta|link|h[1-6])\b|<!--|class=|data-g-|\sid=/i);
    expect(sig.html).toContain(summitBadge.text);
    expect(sig.html).toContain(`href="${summitBadge.url}"`);
    expect(sig.html).toContain('border-left:3px solid #C9A227');
    expect(sig.html).toContain('bgcolor=');

    // Placed after identity card and above legal disclaimer
    expect(sig.html.indexOf(summitBadge.text)).toBeGreaterThan(sig.html.indexOf('Amara Osei'));
    expect(sig.html.indexOf(summitBadge.text)).toBeLessThan(sig.html.indexOf('Confidential legal notice.'));

    // Plain-text output contains clean badge line with URL
    expect(sig.text).toContain(`${summitBadge.text}: ${summitBadge.url}`);

    // Expired or unknown badge renders nothing extra
    const expired = renderSignature(doc, person, '2026-07-02', opt);
    expect(expired.html).not.toContain(summitBadge.text);
    expect(expired.text).not.toContain(summitBadge.text);

    const unknown = renderSignature(doc, { ...person, eventBadge: 'does_not_exist' }, '2026-06-15', opt);
    expect(unknown.html).not.toContain('Booth 412');

    // Badge without disclaimer renders after modules; badge without URL renders no link
    const noDisclaimerDoc: Doc = { ...doc, modules: [baseModules[0]!] };
    const unlinked = renderSignature(noDisclaimerDoc, { ...person, eventBadge: 'client_forum' }, '2026-06-15', opt);
    expect(unlinked.html).toContain(openBadge.text);
    expect(unlinked.html).not.toContain('<a ');
    expect(unlinked.text).toContain(openBadge.text);
    expect(unlinked.text).not.toContain('https://');
  });

  it('escapes badge text and strips unsafe non-https badge URLs', () => {
    const doc = makeSigDoc({
      eventBadges: [
        {
          key: 'xss_test',
          label: 'XSS',
          text: 'Visit <script>alert(1)</script> & "Booth 1"',
          url: 'javascript:alert(1)',
        },
      ],
    });
    const sig = renderSignature(doc, { ...person, eventBadge: 'xss_test' }, '2026-06-15', opt);
    const $ = cheerio.load(sig.html);
    expect($('script').length).toBe(0);
    expect($('a').length).toBe(0);
    expect(sig.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('leaves event badges out of a reply layout and of quiet internal mail, and keeps them everywhere else', () => {
    const doc = makeSigDoc();

    const externalFull = renderSignatureForContext(doc, person, '2026-06-15', { ...opt, mode: 'full', internal: false });
    expect(externalFull.html).toContain(summitBadge.text);
    expect(externalFull.text).toContain(summitBadge.text);

    // Internal with hideBanners=true suppresses the event badge
    const internalSuppressed = renderSignatureForContext(doc, person, '2026-06-15', { ...opt, mode: 'full', internal: true });
    expect(internalSuppressed.html).not.toContain(summitBadge.text);
    expect(internalSuppressed.text).not.toContain(summitBadge.text);

    // Internal with hideBanners=false keeps the event badge
    const docKeepInternal = makeSigDoc({ internalRules: { hideBanners: false, hideDisclaimers: false } });
    const internalKept = renderSignatureForContext(docKeepInternal, person, '2026-06-15', { ...opt, mode: 'full', internal: true });
    expect(internalKept.html).toContain(summitBadge.text);

    const reply = renderSignatureForContext(doc, person, '2026-06-15', { ...opt, mode: 'compact', internal: false });
    expect(reply.html).not.toContain(summitBadge.text);
    expect(reply.text).toContain('Amara Osei');

    // Without a reply layout a reply is the same signature, badge included.
    const same = makeSigDoc({ compactModules: undefined });
    expect(renderSignatureForContext(same, person, '2026-06-15', { ...opt, mode: 'compact' })).toEqual(renderSignature(same, person, '2026-06-15', opt));
  });

  it('includes event badge preview sample(s) in signatureSamples and passes QA cleanly', () => {
    const withoutBadges = makeSigDoc({ eventBadges: [] });
    expect(signatureSamples(withoutBadges).map((s) => s.key)).toEqual(['full', 'bare', 'reply', 'reply-bare']);
    expect(signatureSamples(makeSigDoc({ eventBadges: [], compactModules: undefined })).map((s) => s.key)).toEqual(['full', 'bare']);

    const withBadges = makeSigDoc();
    const samples = signatureSamples(withBadges);
    expect(samples.map((s) => s.key)).toEqual(['full', 'bare', 'badge-summit_2026', 'badge-client_forum', 'reply', 'reply-bare']);
    expect(samples[2]!.person.eventBadge).toBe('summit_2026');
    expect(samples[2]!.rules[0]).toContain('from 2026-06-01 until 2026-06-30');

    const compiled = compileVariants(withBadges, { ...opt, annotate: true });
    const summitVariant = compiled.find((v) => v.key === 'badge-summit_2026')!;
    expect(summitVariant.html).toContain(summitBadge.text);
    expect(summitVariant.html).toContain(summitBadge.url!);
    expect(summitVariant.text).toContain(summitBadge.text);

    const qa = runQa(compiled, {
      ...ctx,
      modules: withBadges.modules.map((m) => ({
        ...m,
        category: 'sig',
        rationale: 'sig',
        channels: ['signature'],
        updatePolicy: 'optional',
        variations: [],
      })),
    });
    expect(qa.passed).toBe(true);
    // The reply layout in this fixture has no legal text, and the check says so.
    expect(qa.issues.map((i) => i.rule)).toEqual(['signature-reply-legal']);
  });
});

describe('approval records', () => {
  const record = (more: Partial<EvidenceRecord> = {}): EvidenceRecord => ({
    schemaVersion: 'galley.evidence.v2', issuedAt: '2026-12-29T17:30:00.000Z', workspace: { id: 'ws', name: 'Acme Global Financial' },
    document: { id: 'doc_q4', name: 'Q4 Portfolio Review', channel: 'email', lang: 'en-US', version: 3, contentHash: sha256('content'), outputHash: sha256('output') },
    approval: { reviewId: 'rev_42', requestedBy: 'Sam Whitlock', requestedAt: '2026-12-28T09:00:00.000Z', stages: [
      { stage: 'Brand', name: 'Mina Farouk', invitedBy: null, at: '2026-12-29T17:22:00.000Z', note: 'Colors are right.' },
      { stage: 'Legal & Compliance', name: 'Elena Rostova', invitedBy: 'Jordan Pryce', at: '2026-12-29T17:25:00.000Z', note: null },
    ] },
    checks: { checkedAt: '2026-12-29T17:30:00.000Z', versions: ['Default', 'High net worth'], rules: [
      { rule: 'contrast', looksFor: 'Text stands out', wcag: '1.4.3', blocks: true, findings: [] },
      { rule: 'heading-order', looksFor: 'Headings don’t skip a level', wcag: '1.3.1', blocks: false, findings: [{ message: 'Heading level jumps from 1 to 3.', where: 'Hero (module 2)', versions: ['Default'] }] },
    ] },
    auditLog: { entries: 42, head: sha256('head') },
    deployments: [{ platform: 'Klaviyo sandbox', sandbox: true, externalId: 'tpl_1', at: '2026-12-29T17:28:00.000Z', readBack: false }],
    files: [], ...more,
  });
  const read = (r: EvidenceRecord) => cheerio.load(renderApprovalRecordHtml(r))('main').text().replace(/\s+/g, ' ');

  it('tells people who approved what, what was looked for and what was found', () => {
    const says = read(record());
    for (const x of ['Q4 Portfolio Review', 'Acme Global Financial on 2026-12-29 17:30 UTC', sha256('content'), sha256('output'), 'Sam Whitlock asked for review on 2026-12-28 09:00 UTC', 'Mina Farouk', '2026-12-29 17:22 UTC', 'Colors are right.', 'Galley ran 2 checks on 2 versions (Default, High net worth)', 'None of them blocked release, and 1 check left something to look at', 'Heading level jumps from 1 to 3.', '42 entries', sha256('head')]) expect(says).toContain(x);
    expect(says).toMatch(/Elena Rostova\s*Guest, invited by Jordan Pryce/); expect(says).toContain('Galley didn’t check it');
    expect(says).toMatch(/Klaviyo sandbox\s*Practice stand-in, not the real service/); expect(says).toContain('Not confirmed');
  });

  it('doesn’t call itself proof of anything it isn’t', () => {
    const says = read(record());
    expect(says).not.toMatch(/certificate|complian(t|ce evidence)|WCAG criteria passed|tamper/i);
    expect(says).toContain('doesn’t show that the email meets WCAG'); expect(says).toContain('readable copy');
  });

  it('escapes what people typed', () => {
    const html = renderApprovalRecordHtml(record({ document: { ...record().document, name: 'Q4 <script>alert(1)</script>' } }));
    expect(html).toMatch(/^<!DOCTYPE html>/); expect(html).not.toContain('<script>'); expect(html).toContain('Q4 &lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('packs the sealed record with exactly the files it was given', () => {
    const sealed = { ...record(), seal: 'a'.repeat(64) }, files = [{ name: 'as-reviewed/1-default.html', body: '<p>Hello</p>' }, { name: 'approval-record.pdf', body: new Uint8Array([0x25, 0x50, 0x44, 0x46]) }], one = buildEvidenceZip(sealed, files), all = unzipSync(one);
    expect(Buffer.from(one).equals(Buffer.from(buildEvidenceZip(sealed, files)))).toBe(true);
    expect(Object.keys(all).sort()).toEqual(['approval-record.pdf', 'as-reviewed/1-default.html', 'evidence.json']);
    expect(JSON.parse(strFromU8(all['evidence.json']!))).toEqual(sealed); expect(strFromU8(all['as-reviewed/1-default.html']!)).toBe('<p>Hello</p>');
  });
});
