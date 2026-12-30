import { describe, expect, it } from 'vitest';
import {
  BrandBook,
  Doc,
  DocSettings,
  Element,
  ElementPatch,
  ModuleStyle,
  contentHash,
  elementText,
  mergePatch,
  p,
} from '../src/index.js';

describe('v2 schema extensions & backward compatibility', () => {
  it('validates the 4 new governed element schemas and extracts text', () => {
    const spacer = Element.parse({ id: 1, type: 'spacer', height: 24 });
    const social = Element.parse({
      id: 2,
      type: 'social',
      links: [
        { network: 'linkedin', url: 'https://www.linkedin.com/company/acme', label: 'LinkedIn' },
        { network: 'x', url: 'https://x.com/acme' },
      ],
      style: { align: 'center', color: '#0B2545', iconSize: 24 },
    });
    const callout = Element.parse({
      id: 3,
      type: 'callout',
      eyebrow: 'Q4 Highlight',
      metric: '99.98%',
      body: 'Platform availability across all regions.',
      style: { background: '#F1F5F9', accentColor: '#1D4ED8', radius: 8 },
    });
    const video = Element.parse({
      id: 4,
      type: 'video',
      thumbnailSrc: 'https://cdn.acme.example/thumb.jpg',
      videoUrl: 'https://www.acme.example/watch/q4',
      alt: 'Watch Q4 product walkthrough',
      playLabel: 'Play 2 min video',
      width: 600,
      height: 338,
      style: { align: 'center', radius: 8, buttonColor: '#1D4ED8' },
    });

    expect(elementText(spacer)).toBe('');
    expect(elementText(social)).toBe('LinkedIn');
    expect(elementText(callout)).toBe('Q4 Highlight\n99.98%\nPlatform availability across all regions.');
    expect(elementText(video)).toBe('Watch Q4 product walkthrough\nPlay 2 min video');

    expect(mergePatch(spacer, { height: 32 })).toEqual({ ...spacer, height: 32 });
    expect('style' in mergePatch(spacer, { height: 32 })).toBe(false);
    expect(mergePatch(callout, { metric: '99.99%', style: { accentColor: '#0B2545' } })).toMatchObject({
      metric: '99.99%',
      style: { background: '#F1F5F9', accentColor: '#0B2545', radius: 8 },
    });
  });

  it('rejects out-of-range values for new elements', () => {
    expect(() => Element.parse({ id: 1, type: 'spacer', height: 2 })).toThrow();
    expect(() => Element.parse({ id: 1, type: 'spacer', height: 200 })).toThrow();
    expect(() => Element.parse({ id: 2, type: 'social', links: [] })).toThrow();
    expect(() => Element.parse({ id: 2, type: 'social', links: [{ network: 'tiktok', url: 'https://tiktok.com' }] })).toThrow();
    expect(() => Element.parse({ id: 2, type: 'social', links: [{ network: 'x', url: 'https://x.com/a' }], style: { iconSize: 12 } })).toThrow();
    expect(() => Element.parse({ id: 3, type: 'callout', metric: '10x', body: 'Fast', style: { accentColor: 'blue' } })).toThrow();
    expect(() => Element.parse({ id: 4, type: 'video', thumbnailSrc: 'a', videoUrl: 'b', alt: 'c', width: 0, height: 100 })).toThrow();
  });

  it('accepts all new ElementPatch fields while remaining strict', () => {
    const parsed = ElementPatch.parse({
      height: 24,
      links: [{ network: 'github', url: 'https://github.com/acme', label: 'GitHub' }],
      eyebrow: 'New',
      metric: '4.9/5',
      body: 'Customer score',
      thumbnailSrc: 'https://cdn.acme.example/t.png',
      videoUrl: 'https://www.acme.example/v',
      playLabel: 'Watch now',
      style: { iconSize: 28, accentColor: '#1D4ED8', buttonColor: '#0B2545' },
    });
    expect(parsed.metric).toBe('4.9/5');
    expect(parsed.style?.iconSize).toBe(28);
    expect(() => ElementPatch.parse({ unknownKey: true })).toThrow();
    expect(() => ElementPatch.parse({ style: { bogus: '#FFFFFF' } })).toThrow();
  });

  it('extends BrandBook, ModuleStyle, and DocSettings with full backward compatibility', () => {
    const legacyBrand = BrandBook.parse({
      name: 'Legacy',
      palette: [{ name: 'Navy', hex: '#0B2545' }],
      fonts: { heading: 'Georgia, serif', body: 'Arial, sans-serif' },
      spacing: [8, 16],
      logos: [{ name: 'Primary', src: 'https://cdn.acme.example/logo.png', width: 120, height: 32 }],
      disclaimers: [],
      prohibited: [],
      allowedDomains: ['acme.example'],
      voice: { description: 'Calm', maxExclamations: 1, maxSentenceWords: 25, avoidAllCaps: true, preferred: [] },
      variations: [],
    });
    expect(legacyBrand.darkMode).toBeUndefined();
    expect(legacyBrand.emailWidth).toBeUndefined();
    expect(legacyBrand.tokens).toBeUndefined();

    const v2Brand = BrandBook.parse({
      ...legacyBrand,
      logos: [{ name: 'Primary', src: 'https://cdn.acme.example/logo.png', darkSrc: 'https://cdn.acme.example/logo-dark.png', width: 120, height: 32 }],
      darkMode: { pageBackground: '#0B0F14', surface: '#161B22', text: '#F0F3F6', mutedText: '#94A3B8', accent: '#60A5FA', accentText: '#0F172A' },
      emailWidth: 640,
      tokens: { radiusCard: '12px', brandTagline: 'Built to last' },
    });
    expect(v2Brand.emailWidth).toBe(640);
    expect(v2Brand.logos[0]?.darkSrc).toBe('https://cdn.acme.example/logo-dark.png');
    expect(() => BrandBook.parse({ ...legacyBrand, emailWidth: 400 })).toThrow();
    expect(() => BrandBook.parse({ ...legacyBrand, emailWidth: 800 })).toThrow();

    expect(ModuleStyle.parse({ background: '#FFFFFF', backgroundImage: 'https://cdn.acme.example/bg.jpg', backgroundSize: 'cover', borderColor: '#CBD5E1', borderRadius: 12 })).toMatchObject({
      backgroundSize: 'cover',
      borderRadius: 12,
    });
    expect(() => ModuleStyle.parse({ borderRadius: 60 })).toThrow();

    const legacySettings = DocSettings.parse({ title: 'T', subject: 'S', preheader: 'P' });
    expect(legacySettings.plainTextOverride).toBeUndefined();
    expect(legacySettings.gmailAnnotation).toBeUndefined();

    const v2Settings = DocSettings.parse({
      title: 'T',
      subject: 'S',
      preheader: 'P',
      plainTextOverride: 'Plain text copy',
      gmailAnnotation: { dealBadge: '20% off', promoCode: 'SAVE20', expiresAt: '2026-12-31T23:59:59Z', logoUrl: 'https://cdn.acme.example/logo.png' },
    });
    expect(v2Settings.gmailAnnotation?.promoCode).toBe('SAVE20');
  });

  it('validates Doc.signatureMeta and binds it into contentHash', () => {
    const baseDoc = Doc.parse({
      channel: 'signature',
      lang: 'en-US',
      settings: { title: 'Corp signature' },
      modules: [{
        id: 1,
        key: 'sig_main',
        version: 1,
        name: 'Main',
        role: 'content',
        rows: [{ columns: [{ width: 100, elements: [{ id: 1, type: 'text', content: [p('{{person.name}}')] }] }] }],
      }],
    });
    const h1 = contentHash(baseDoc);

    const withMeta = Doc.parse({
      ...baseDoc,
      signatureMeta: {
        compactModules: [{
          id: 10,
          key: 'sig_compact',
          version: 1,
          name: 'Compact',
          role: 'content',
          rows: [{ columns: [{ width: 100, elements: [{ id: 1, type: 'text', content: [p('{{person.name}}')] }] }] }],
        }],
        internalRules: { hideBanners: true, hideDisclaimers: true, internalDomains: ['acme.example'] },
        bannerCampaignKey: 'q4-launch',
      },
    });
    const h2 = contentHash(withMeta);
    const withChangedKey = Doc.parse({
      ...withMeta,
      signatureMeta: { ...withMeta.signatureMeta, bannerCampaignKey: 'q1-launch' },
    });
    const h3 = contentHash(withChangedKey);

    expect(h1).not.toBe(h2);
    expect(h2).not.toBe(h3);
  });
});
