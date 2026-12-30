import { describe, expect, it } from 'vitest';
import { findElement, instantiate, p, plainSignature, type Doc, type ModuleDef, type ModuleInstance } from '@galley/ast';
import { applyOps, auditElement, checkTextVersion, runQa, type Op, type PolicyContext } from '../src/index.js';
import { brand, ctx, library, modules } from './fixtures.js';

const v2Module: ModuleDef = {
  key: 'v2_showcase',
  name: 'V2 Showcase',
  category: 'content',
  rationale: 'Tests spacer, social, callout and video guardrails',
  role: 'content',
  channels: ['email', 'signature'],
  version: 1,
  updatePolicy: 'optional',
  style: { background: '#FFFFFF' },
  variations: [],
  rows: [{
    columns: [{
      width: 100,
      elements: [
        { id: 10, type: 'spacer', name: 'Gap', height: 16, visible: true, guardrails: { hideable: true } },
        {
          id: 11,
          type: 'social',
          name: 'Social',
          links: [{ network: 'linkedin', url: 'https://www.linkedin.com/company/acme', label: 'LinkedIn' }],
          style: { align: 'center', color: '#0B2545', iconSize: 24 },
          visible: true,
          guardrails: { maxChars: 30 },
        },
        {
          id: 12,
          type: 'callout',
          name: 'Stat',
          eyebrow: 'Quarterly result',
          metric: '99.9%',
          body: 'Uptime across global regions.',
          style: { color: '#0B2545', background: '#FFFFFF', accentColor: '#C9A227', radius: 8 },
          visible: true,
          guardrails: { minChars: 3, maxChars: 40 },
        },
        {
          id: 13,
          type: 'video',
          name: 'Demo video',
          thumbnailSrc: 'https://cdn.acme.example/thumb.jpg',
          videoUrl: 'https://www.acme.example/videos/demo',
          alt: 'Product demo walkthrough',
          playLabel: 'Watch demo',
          width: 600,
          height: 338,
          style: { align: 'center', radius: 8, buttonColor: '#0B2545' },
          visible: true,
          guardrails: { requireAlt: true, maxChars: 30 },
        },
      ],
    }],
  }],
};

const v2Ctx: PolicyContext = { ...ctx, modules: [...modules, v2Module] };

const makeV2Doc = (channel: 'email' | 'signature' = 'email'): Doc => ({
  channel,
  lang: 'en-US',
  settings: { title: 'V2', subject: 'Quarterly update', preheader: 'Key highlights inside' },
  tracking: { utm_campaign: 'spring' },
  modules: [{
    id: 1,
    key: v2Module.key,
    version: 1,
    name: v2Module.name,
    role: v2Module.role,
    style: structuredClone(v2Module.style),
    rows: structuredClone(v2Module.rows),
  }],
});

const rules = (r: ReturnType<typeof applyOps>) => r.declined.map((d) => `${d.code}/${d.rule}`);

describe('v2 element guardrails', () => {
  it('enforces brand.spacing scale on spacer height and lists allowed values', () => {
    const ok = applyOps(makeV2Doc(), [{ op: 'update_element', moduleId: 1, elementId: 10, patch: { height: 8 } }], v2Ctx);
    expect(ok.declined).toEqual([]);
    expect(findElement(ok.doc.modules[0]!, 10)).toMatchObject({ height: 8 });

    const bad = applyOps(makeV2Doc(), [{ op: 'update_element', moduleId: 1, elementId: 10, patch: { height: 24 } }], v2Ctx);
    expect(rules(bad)).toEqual(['GUARDRAIL_VIOLATION/spacing']);
    expect(bad.declined[0]?.allowed).toEqual([8, 16]);
    expect(bad.declined[0]?.message).toContain('8, 16');

    // Empty brand.spacing allows any valid 4..160 spacer height.
    const freeCtx: PolicyContext = { ...v2Ctx, brand: { ...brand, spacing: [] } };
    const freeOk = applyOps(makeV2Doc(), [{ op: 'update_element', moduleId: 1, elementId: 10, patch: { height: 36 } }], freeCtx);
    expect(freeOk.declined).toEqual([]);
    expect(findElement(freeOk.doc.modules[0]!, 10)).toMatchObject({ height: 36 });
  });

  it('enforces HTTPS, matching social hosts, allowed domains, and palette on social elements', () => {
    const goodLinks = [
      { network: 'linkedin' as const, url: 'https://www.linkedin.com/company/acme', label: 'LinkedIn' },
      { network: 'x' as const, url: 'https://x.com/acme', label: 'X' },
      { network: 'x' as const, url: 'https://twitter.com/acme' },
      { network: 'github' as const, url: 'https://github.com/acme' },
      { network: 'youtube' as const, url: 'https://www.youtube.com/@acme' },
      { network: 'instagram' as const, url: 'https://instagram.com/acme' },
      { network: 'facebook' as const, url: 'https://www.facebook.com/acme' },
      { network: 'website' as const, url: 'https://www.acme.example/about', label: 'Acme' },
    ];
    const ok = applyOps(makeV2Doc(), [{ op: 'update_element', moduleId: 1, elementId: 11, patch: { links: goodLinks, style: { color: '#C9A227', iconSize: 28 } } }], v2Ctx);
    expect(ok.declined).toEqual([]);
    expect(findElement(ok.doc.modules[0]!, 11)).toMatchObject({ style: { color: '#C9A227', iconSize: 28 } });

    // Mismatched network host (github.com on linkedin) fails link-domain.
    const wrongNet = applyOps(makeV2Doc(), [{ op: 'update_element', moduleId: 1, elementId: 11, patch: { links: [{ network: 'linkedin', url: 'https://github.com/acme' }] } }], v2Ctx);
    expect(rules(wrongNet)).toEqual(['GUARDRAIL_VIOLATION/link-domain']);

    // Insecure HTTP fails url-insecure.
    const insecure = applyOps(makeV2Doc(), [{ op: 'update_element', moduleId: 1, elementId: 11, patch: { links: [{ network: 'linkedin', url: 'http://linkedin.com/company/acme' }] } }], v2Ctx);
    expect(rules(insecure)).toEqual(['GUARDRAIL_VIOLATION/url-insecure']);

    // Disallowed website domain fails link-domain.
    const badWebsite = applyOps(makeV2Doc(), [{ op: 'update_element', moduleId: 1, elementId: 11, patch: { links: [{ network: 'website', url: 'https://evil.example/acme' }] } }], v2Ctx);
    expect(rules(badWebsite)).toEqual(['GUARDRAIL_VIOLATION/link-domain']);

    // Off-palette social icon color fails off-palette.
    const badColor = applyOps(makeV2Doc(), [{ op: 'update_element', moduleId: 1, elementId: 11, patch: { style: { color: '#FF00AA' } } }], v2Ctx);
    expect(rules(badColor)).toEqual(['GUARDRAIL_VIOLATION/off-palette']);

    // PERSON_URL allowed in signatures only.
    const sigOk = applyOps(makeV2Doc('signature'), [{ op: 'update_element', moduleId: 1, elementId: 11, patch: { links: [{ network: 'github', url: '{{person.github}}' }, { network: 'x', url: '{{person.twitter}}' }] } }], v2Ctx);
    expect(sigOk.declined).toEqual([]);
    const emailFail = applyOps(makeV2Doc('email'), [{ op: 'update_element', moduleId: 1, elementId: 11, patch: { links: [{ network: 'github', url: '{{person.github}}' }] } }], v2Ctx);
    expect(rules(emailFail)).toEqual(['GUARDRAIL_VIOLATION/url-invalid']);
  });

  it('enforces prohibited terms, min/max chars, and palette on callout elements', () => {
    const ok = applyOps(makeV2Doc(), [{
      op: 'update_element',
      moduleId: 1,
      elementId: 12,
      patch: { eyebrow: 'FY26', metric: '99.95%', body: 'Reliable delivery worldwide.', style: { color: '#FFFFFF', background: '#0B2545', accentColor: '#C9A227' } },
    }], v2Ctx);
    expect(ok.declined).toEqual([]);

    const badProhibited = applyOps(makeV2Doc(), [{ op: 'update_element', moduleId: 1, elementId: 12, patch: { body: 'Enjoy guaranteed returns now.' } }], v2Ctx);
    expect(rules(badProhibited)).toEqual(['GUARDRAIL_VIOLATION/prohibited-term']);

    const badMin = applyOps(makeV2Doc(), [{ op: 'update_element', moduleId: 1, elementId: 12, patch: { metric: '1%' } }], v2Ctx);
    expect(rules(badMin)).toEqual(['GUARDRAIL_VIOLATION/min-chars']);

    const badMax = applyOps(makeV2Doc(), [{ op: 'update_element', moduleId: 1, elementId: 12, patch: { eyebrow: 'x'.repeat(45) } }], v2Ctx);
    expect(rules(badMax)).toEqual(['GUARDRAIL_VIOLATION/max-chars']);

    const badAccent = applyOps(makeV2Doc(), [{ op: 'update_element', moduleId: 1, elementId: 12, patch: { style: { accentColor: '#123456' } } }], v2Ctx);
    expect(rules(badAccent)).toEqual(['GUARDRAIL_VIOLATION/off-palette']);
  });

  it('enforces alt text, thumbnailSrc, HTTPS videoUrl + allowed domains, and buttonColor on video elements', () => {
    const ok = applyOps(makeV2Doc(), [{
      op: 'update_element',
      moduleId: 1,
      elementId: 13,
      patch: {
        thumbnailSrc: 'asset:thumb_123',
        videoUrl: 'https://videos.acme.example/launch',
        alt: 'Launch keynote recording',
        playLabel: 'Play keynote',
        style: { buttonColor: '#C9A227' },
      },
    }], v2Ctx);
    expect(ok.declined).toEqual([]);

    const missingAlt = applyOps(makeV2Doc(), [{ op: 'update_element', moduleId: 1, elementId: 13, patch: { alt: '   ' } }], v2Ctx);
    expect(rules(missingAlt)).toEqual(['GUARDRAIL_VIOLATION/alt-required']);

    const badThumb = applyOps(makeV2Doc(), [{ op: 'update_element', moduleId: 1, elementId: 13, patch: { thumbnailSrc: 'https://evil.example/a.jpg' } }], v2Ctx);
    expect(rules(badThumb)).toEqual(['GUARDRAIL_VIOLATION/image-source']);

    const httpVideo = applyOps(makeV2Doc(), [{ op: 'update_element', moduleId: 1, elementId: 13, patch: { videoUrl: 'http://www.acme.example/v' } }], v2Ctx);
    expect(rules(httpVideo)).toEqual(['GUARDRAIL_VIOLATION/url-insecure']);

    const badDomainVideo = applyOps(makeV2Doc(), [{ op: 'update_element', moduleId: 1, elementId: 13, patch: { videoUrl: 'https://evil.example/v' } }], v2Ctx);
    expect(rules(badDomainVideo)).toEqual(['GUARDRAIL_VIOLATION/link-domain']);

    const emptyVideo = applyOps(makeV2Doc(), [{ op: 'update_element', moduleId: 1, elementId: 13, patch: { videoUrl: '' } }], v2Ctx);
    expect(rules(emptyVideo)).toEqual(['GUARDRAIL_VIOLATION/url-invalid']);

    const badBtnColor = applyOps(makeV2Doc(), [{ op: 'update_element', moduleId: 1, elementId: 13, patch: { style: { buttonColor: '#FF0000' } } }], v2Ctx);
    expect(rules(badBtnColor)).toEqual(['GUARDRAIL_VIOLATION/off-palette']);
  });

  it('audits seeded/existing v2 elements via auditElement', () => {
    const brokenSpacer = { id: 99, type: 'spacer' as const, height: 22, visible: true, guardrails: {} };
    expect(auditElement(brokenSpacer, 'test', v2Ctx).map((d) => d.rule)).toEqual(['spacing']);
  });
});

describe('set_signature_meta and extended settings ops', () => {
  it('supports plainTextOverride and gmailAnnotation in update_settings and set_settings', () => {
    const text = 'Quarterly update. Investing involves risk.\nUnsubscribe: {{system.unsubscribe}}';
    const ops: Op[] = [
      {
        op: 'set_settings',
        plainTextOverride: text,
        gmailAnnotation: {
          dealBadge: '15% off advisory fee',
          promoCode: 'SPRING15',
          expiresAt: '2026-06-30T23:59:59Z',
          logoUrl: 'https://cdn.acme.example/logo.png',
        },
      },
    ];
    const r = applyOps(makeV2Doc(), ops, v2Ctx);
    expect(r.declined).toEqual([]);
    expect(r.doc.settings.plainTextOverride).toBe(text);
    expect(r.doc.settings.gmailAnnotation?.promoCode).toBe('SPRING15');

    // Prohibited term and disallowed logoUrl are declined.
    const bad = applyOps(makeV2Doc(), [{
      op: 'update_settings',
      plainTextOverride: `We promise guaranteed returns! ${text}`,
      gmailAnnotation: { dealBadge: 'Save', logoUrl: 'https://evil.example/logo.png' },
    }], v2Ctx);
    expect(rules(bad)).toEqual(['GUARDRAIL_VIOLATION/prohibited-term', 'GUARDRAIL_VIOLATION/image-source']);

    // Clearing via null removes the optional fields cleanly.
    const cleared = applyOps(r.doc, [{ op: 'update_settings', plainTextOverride: null, gmailAnnotation: null }], v2Ctx);
    expect(cleared.doc.settings.plainTextOverride).toBeUndefined();
    expect(cleared.doc.settings.gmailAnnotation).toBeUndefined();
  });

  describe('a hand-written text version', () => {
    const base = 'Investing involves risk.\nUnsubscribe: {{system.unsubscribe}}', doc = makeV2Doc();
    const found = (text: string, more: Partial<typeof v2Ctx> = {}, modules = doc.modules) => checkTextVersion(text, modules, { ...v2Ctx, ...more }).map((d) => d.rule);

    it('may link wherever the email’s own sections may', () => {
      expect(found(`${base}\nhttps://help.partner.example/a`)).toEqual(['link-domain']);
      const wider = structuredClone(doc.modules); wider[0]!.rows[0]!.columns[0]!.elements[0]!.guardrails.allowedDomains = ['partner.example'];
      expect(found(`${base}\nhttps://help.partner.example/a`, {}, wider)).toEqual([]);
      wider[0]!.rows[0]!.columns[0]!.elements.push({ id: 70, type: 'social', visible: true, guardrails: {}, style: {}, links: [{ network: 'linkedin', url: 'https://www.linkedin.com/company/acme' }] });
      expect(found(`${base}\nhttps://www.linkedin.com/company/acme`, {}, wider)).toEqual([]);
      expect(found(`${base}\nhttps://github.com/acme`, {}, wider)).toEqual(['link-domain']);
    });
    it('may repeat locked wording once, even where writers could not use those words', () => {
      const legal = structuredClone(doc.modules); legal[0]!.rows[0]!.columns[0]!.elements.push({ id: 71, type: 'text', visible: true, guardrails: { locked: true }, style: {}, content: [{ type: 'paragraph', runs: [{ text: 'There are no guaranteed returns, {{first_name|reader}}.' }] }] });
      expect(found(`${base}\nThere are no guaranteed\nreturns, reader.`, {}, legal)).toEqual([]);
      expect(found(`${base}\nThere are no guaranteed returns, reader. Ask about guaranteed returns.`, {}, legal)).toEqual(['prohibited-term']);
      expect(found(`${base}\nThere are no guaranteed returns, reader.`)).toEqual(['prohibited-term']);
    });
    it('follows a library that has lowered a rule: reported in checks, not refused', () => {
      const library = { ...v2Ctx.library, qa: { 'unsubscribe-missing': 'warn' as const, 'disclaimer-missing': 'off' as const } }, op: Op = { op: 'update_settings', plainTextOverride: 'Your receipt is ready.' };
      expect(rules(applyOps(doc, [op], v2Ctx))).toEqual(['GUARDRAIL_VIOLATION/disclaimer-missing', 'GUARDRAIL_VIOLATION/unsubscribe-missing']);
      const r = applyOps(doc, [op], { ...v2Ctx, library });
      expect(r.declined).toEqual([]);
      const report = runQa([{ key: 'a', label: 'A', html: '<p></p>', doc: r.doc }, { key: 'b', label: 'B', html: '<p></p>', doc: r.doc }], { ...v2Ctx, library }).issues.filter((i) => i.location === 'the text version');
      expect(report).toEqual([expect.objectContaining({ rule: 'unsubscribe-missing', severity: 'warn', variants: ['A', 'B'] })]);
    });
    it('belongs to emails only', () => expect(() => applyOps({ ...doc, channel: 'landing_page' }, [{ op: 'update_settings', plainTextOverride: base }], v2Ctx)).toThrow(/Only emails/));
  });

  it('governs set_signature_meta on signature docs and audits compactModules', () => {
    // Rejected on email docs.
    expect(() => applyOps(makeV2Doc('email'), [{ op: 'set_signature_meta', bannerCampaignKey: 'q4' }], v2Ctx)).toThrow(/signatures only/i);

    const compact: ModuleInstance[] = [{
      id: 50,
      key: 'sig_compact',
      version: 1,
      name: 'Compact',
      role: 'content',
      style: { background: '#FFFFFF' },
      rows: [{
        columns: [{
          width: 100,
          elements: [{
            id: 1,
            type: 'text',
            name: 'Line',
            content: [p('{{person.name}} — {{person.email}}')],
            style: { color: '#0B2545' },
            guardrails: {},
            visible: true,
          }],
        }],
      }],
    }];

    const sigDoc = makeV2Doc('signature');
    const r = applyOps(sigDoc, [{
      op: 'set_signature_meta',
      compactModules: compact,
      internalRules: { hideBanners: true, hideDisclaimers: false, internalDomains: ['acme.example'] },
      bannerCampaignKey: 'q4-outlook',
    }], v2Ctx);
    expect(r.declined).toEqual([]);
    expect(r.doc.signatureMeta).toMatchObject({
      bannerCampaignKey: 'q4-outlook',
      internalRules: { hideBanners: true, hideDisclaimers: false, internalDomains: ['acme.example'] },
    });
    expect(r.doc.signatureMeta?.compactModules).toHaveLength(1);

    // Compact module with prohibited term is declined!
    const badCompact: ModuleInstance[] = [{
      ...compact[0]!,
      rows: [{
        columns: [{
          width: 100,
          elements: [{
            id: 1,
            type: 'text',
            name: 'Line',
            content: [p('{{person.name}} — guaranteed returns')],
            style: { color: '#0B2545' },
            guardrails: {},
            visible: true,
          }],
        }],
      }],
    }];
    const badRes = applyOps(sigDoc, [{ op: 'set_signature_meta', compactModules: badCompact }], v2Ctx);
    expect(rules(badRes)).toEqual(['GUARDRAIL_VIOLATION/prohibited-term']);
    expect(badRes.doc.signatureMeta).toBeUndefined();

    // Invalid internal domain throws validation error.
    expect(() => applyOps(sigDoc, [{ op: 'set_signature_meta', internalRules: { internalDomains: ['not a domain!'] } }], v2Ctx)).toThrow(/valid domain/);

    // Anyone can have an address at a public mail service, so it is never "inside" the company.
    expect(() => applyOps(sigDoc, [{ op: 'set_signature_meta', internalRules: { internalDomains: ['acme.example', 'Gmail.com '] } }], v2Ctx)).toThrow(/Anyone can have an address at gmail.com/);
    // Leaving something out for colleagues needs the design to say who they are.
    for (const rule of [{ hideDisclaimers: true }, { hideBanners: true, internalDomains: [' '] }]) expect(() => applyOps(sigDoc, [{ op: 'set_signature_meta', internalRules: rule }], v2Ctx)).toThrow(/Name the domains/);
    expect(applyOps(sigDoc, [{ op: 'set_signature_meta', internalRules: { hideBanners: true, internalDomains: [' ACME.example', 'acme.example'] } }], v2Ctx).doc.signatureMeta?.internalRules).toEqual({ hideBanners: true, internalDomains: ['acme.example'] });

    // Clearing via signatureMeta: null removes metadata cleanly.
    const cleared = applyOps(r.doc, [{ op: 'set_signature_meta', signatureMeta: null }], v2Ctx);
    expect(cleared.doc.signatureMeta).toBeUndefined();

    // The layout arrives whole from whoever edits it, so limits it claims for itself count for nothing.
    const claims = structuredClone(compact); claims[0]!.role = 'footer'; claims[0]!.backgrounds = ['#FF00AA']; claims[0]!.dynamic = { variants: [] } as never;
    const line = claims[0]!.rows[0]!.columns[0]!.elements[0]!; line.guardrails = { allowedColors: ['#FF00AA'], allowedDomains: ['evil.example'], locked: true } as never; (line as { style: { color?: string } }).style.color = '#FF00AA';
    expect(rules(applyOps(sigDoc, [{ op: 'set_signature_meta', compactModules: claims }], v2Ctx))).toEqual(['GUARDRAIL_VIOLATION/off-palette']);
    (line as { style: { color?: string } }).style.color = '#0B2545';
    const saved = applyOps(sigDoc, [{ op: 'set_signature_meta', compactModules: claims }], v2Ctx).doc.signatureMeta!.compactModules![0]!;
    expect([saved.role, saved.backgrounds, saved.dynamic, saved.rows[0]!.columns[0]!.elements[0]!.guardrails]).toEqual(['content', undefined, undefined, {}]);
    // Colors around the parts are held to the palette too, and pictures behind them are not part of a signature.
    const painted = structuredClone(compact); painted[0]!.style = { background: '#FF00AA', borderColor: '#FF00AB', backgroundImage: 'https://evil.example/x.png' };
    expect(rules(applyOps(sigDoc, [{ op: 'set_signature_meta', compactModules: painted }], v2Ctx))).toEqual(['GUARDRAIL_VIOLATION/off-palette', 'GUARDRAIL_VIOLATION/off-palette']);
    // The renderer cannot draw these, so they must not be saved.
    const video = structuredClone(compact); video[0]!.rows[0]!.columns[0]!.elements = [{ id: 1, type: 'video', visible: true, guardrails: {} } as never];
    expect(rules(applyOps(sigDoc, [{ op: 'set_signature_meta', compactModules: video }], v2Ctx))).toEqual(['GUARDRAIL_VIOLATION/signature-part']);
  });

  it('QA validates compactModules person fields and settings placeholders', () => {
    const sigDoc: Doc = {
      channel: 'signature',
      lang: 'en-US',
      settings: { title: 'Sig', subject: '', preheader: '' },
      tracking: {},
      modules: [instantiate(plainSignature('signature_details', brand), 1)],
      signatureMeta: {
        compactModules: [{
          id: 99,
          key: 'bad_compact',
          version: 1,
          name: 'Bad Compact',
          role: 'content',
          style: {},
          rows: [{ columns: [{ width: 100, elements: [{ id: 1, type: 'text', content: [p('{{person.name}} {{person.salary}}')], style: {}, guardrails: {}, visible: true }] }] }],
        }],
      },
    };
    const report = runQa([{ key: 'full', label: 'Full', html: '<html><body><p>Jane</p></body></html>', doc: sigDoc }], { ...v2Ctx, library: { ...library, qa: {} } });
    expect(report.issues.some((i) => i.rule === 'signature-person' && i.message.includes('salary'))).toBe(true);
  });
});
