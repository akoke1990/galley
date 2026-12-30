import { afterAll, describe, expect, it } from 'vitest';
import * as cheerio from 'cheerio';
import { type BrandBook } from '@galley/ast';
import { brand as baseBrand, library, makeDoc } from '../../governance/test/fixtures.js';
import { renderEmail, renderSignature, renderSignatureForContext } from '../../compiler/src/index.js';
import {
  analyzeVisualMetrics,
  applyProfile,
  captureVisualMetrics,
  closeRenderer,
  renderSignatureThreadHtml,
  renderSignatureThreadShot,
  withContext,
  type AssetResolver,
} from '../src/index.js';

afterAll(closeRenderer);

const darkBrand: BrandBook = {
  ...baseBrand,
  logos: [{ name: 'Logo', src: 'https://cdn.acme.example/logo-light.svg', darkSrc: 'https://cdn.acme.example/logo-dark.svg', width: 160, height: 40 }],
  darkMode: {
    pageBackground: '#10141C',
    surface: '#1C2331',
    text: '#E8EEF7',
    mutedText: '#94A3B8',
    accent: '#60A5FA',
    accentText: '#0F172A',
  },
};

const lightSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="40"><rect width="160" height="40" fill="#0B2545"/></svg>';
const darkSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="40"><rect width="160" height="40" fill="#E8EEF7"/></svg>';
const bannerSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="300"><rect width="600" height="300" fill="#0B2545"/></svg>';

const resolver: AssetResolver = (url) => {
  if (url === 'https://cdn.acme.example/logo-light.svg') return { body: Buffer.from(lightSvg), contentType: 'image/svg+xml' };
  if (url === 'https://cdn.acme.example/logo-dark.svg') return { body: Buffer.from(darkSvg), contentType: 'image/svg+xml' };
  if (url === 'https://cdn.acme.example/a.png' || url === 'https://cdn.acme.example/bg.jpg') return { body: Buffer.from(bannerSvg), contentType: 'image/svg+xml' };
  return null;
};

describe('brand dark mode, dark logo swap & VML background in apply.ts + Chromium', () => {
  it('applies Brand Book dark-mode colors and swaps g-logo-light / g-logo-dark in Apple Mail dark simulation', async () => {
    const doc = makeDoc();
    doc.modules[0]!.rows[0]!.columns[0]!.elements.unshift({
      id: 99, type: 'image', name: 'Logo', visible: true, guardrails: {},
      src: 'https://cdn.acme.example/logo-light.svg', alt: 'Acme Logo', width: 160, height: 40, style: { align: 'left' },
    });
    const { html } = renderEmail(doc, { brand: darkBrand, library, resolveAsset: (s) => s });

    const lightSim = applyProfile(html, 'apple-mail-mac').html;
    const darkSim = applyProfile(html, 'apple-mail-mac-dark').html;
    expect(darkSim).toContain('#1C2331');
    expect(darkSim).toContain('g-logo-dark');

    // Verify real computed styles in Chromium light vs dark mode
    const lightState = await withContext({ width: 800, height: 900, dark: false, assetResolver: resolver }, async (ctx) => {
      const page = await ctx.newPage();
      await page.setContent(lightSim, { waitUntil: 'load' });
      return page.evaluate<{ lightDisp: string; darkDisp: string; bg: string }>(
        `(() => ({ lightDisp: getComputedStyle(document.querySelector('.g-logo-light')).display, darkDisp: getComputedStyle(document.querySelector('.g-logo-dark')).display, bg: getComputedStyle(document.querySelector('.g-bg')).backgroundColor }))()`,
      );
    });
    expect(lightState.lightDisp).toBe('block');
    expect(lightState.darkDisp).toBe('none');
    expect(lightState.bg).toBe('rgb(255, 255, 255)');

    const darkState = await withContext({ width: 800, height: 900, dark: true, assetResolver: resolver }, async (ctx) => {
      const page = await ctx.newPage();
      await page.setContent(darkSim, { waitUntil: 'load' });
      const metrics = await analyzeVisualMetrics(page);
      const computed = await page.evaluate<{ lightDisp: string; darkDisp: string; bg: string; tx: string }>(
        `(() => ({ lightDisp: getComputedStyle(document.querySelector('.g-logo-light')).display, darkDisp: getComputedStyle(document.querySelector('.g-logo-dark')).display, bg: getComputedStyle(document.querySelector('.g-bg')).backgroundColor, tx: getComputedStyle(document.querySelector('.g-tx')).color }))()`,
      );
      return { computed, metrics };
    });
    expect(darkState.computed.lightDisp).toBe('none');
    expect(darkState.computed.darkDisp).toBe('block');
    expect(darkState.computed.bg).toBe('rgb(28, 35, 49)'); // #1C2331
    expect(darkState.computed.tx).toBe('rgb(232, 238, 247)'); // #E8EEF7
    // Swapped-out g-logo-light must not be reported as a broken image, and dark contrast passes
    expect(darkState.metrics.brokenImages).toEqual([]);
    expect(darkState.metrics.contrastIssues).toEqual([]);
  }, 30_000);

  it('draws VML backgroundImage rectangles cleanly in outlook-classic simulation', () => {
    const doc = makeDoc();
    doc.modules[0]!.style = { background: '#0B2545', backgroundImage: 'https://cdn.acme.example/bg.jpg', backgroundSize: 'cover' };
    const { html } = renderEmail(doc, { brand: darkBrand, library, resolveAsset: (s) => s });
    const out = applyProfile(html, 'outlook-classic');
    expect(out.html).not.toContain('v:rect');
    expect(out.html).toContain('background-image:url(https://cdn.acme.example/bg.jpg)');
    expect(out.removed).toContainEqual({ feature: 'VML background drawn as HTML', count: 1 });
  });
});

describe('renderSignatureThreadHtml & renderSignatureThreadShot', () => {
  it('renders both full and compact signatures inside a realistic thread frame', async () => {
    const sigDoc = {
      channel: 'signature' as const,
      lang: 'en-US',
      settings: { title: 'Sig', subject: '', preheader: '' },
      tracking: {},
      modules: [{
        id: 1, key: 'card', version: 1, name: 'Card', role: 'content' as const, style: {},
        rows: [{ columns: [{ width: 100, elements: [{ id: 1, type: 'text' as const, visible: true, guardrails: {}, style: { color: '#0B2545' }, content: [{ type: 'paragraph' as const, runs: [{ text: '{{person.name}}', bold: true }, { text: ' — {{person.title}}' }] }] }] }] }],
      }],
    };
    const person = { name: 'Ana Ruiz', title: 'Director', email: 'ana@acme.example', phone: '+1 617 555 0142' };
    const full = renderSignature(sigDoc, person, '2026-06-15', { brand: baseBrand, library, resolveAsset: (s) => s });
    const reply = structuredClone(sigDoc.modules); reply[0]!.rows[0]!.columns[0]!.elements[0]!.content = [{ type: 'paragraph', runs: [{ text: '{{person.name}} | {{person.email}}', bold: false }] }];
    const compact = renderSignatureForContext({ ...sigDoc, signatureMeta: { compactModules: reply } }, person, '2026-06-15', { brand: baseBrand, library, resolveAsset: (s) => s, mode: 'compact' });

    const threadHtml = renderSignatureThreadHtml(full.html, compact.html, {
      fromName: 'Ana Ruiz',
      fromEmail: 'ana@acme.example',
      subject: 'Project <Update>',
    });
    const $ = cheerio.load(threadHtml);
    expect($('[data-sig-role="full"]').text()).toContain('Ana Ruiz — Director');
    expect($('[data-sig-role="compact"]').text()).toContain('ana@acme.example');
    expect($('h1.subject').text()).toBe('Project <Update>');

    const shot = await renderSignatureThreadShot(full.html, compact.html, { width: 760 });
    expect(shot.png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(shot.width).toBe(760);
    expect(shot.metrics.hasHorizontalOverflow).toBe(false);
    expect(shot.metrics.contrastIssues).toEqual([]);
  }, 30_000);
});

describe('analyzeVisualMetrics & captureVisualMetrics', () => {
  it('detects horizontal overflow, wrapped CTA buttons, broken/0x0 images, and low contrast', async () => {
    const brokenHtml = `<!DOCTYPE html><html><body style="margin:0;background-color:#FFFFFF">
      <div style="width:900px;height:20px;background-color:#FFFFFF;color:#111111">Wide block</div>
      <div data-g-el="1:2" style="width:90px"><a class="g-btn" href="https://acme.example" style="display:inline-block;background-color:#0B2545;color:#FFFFFF;padding:8px 12px;font-size:16px">Book an extraordinarily long portfolio review session</a></div>
      <img data-g-el="1:3" src="https://cdn.acme.example/missing.png" alt="Missing" width="120" height="60">
      <img data-g-el="1:4" src="data:image/svg+xml,${encodeURIComponent(lightSvg)}" alt="Collapsed" style="width:0px;height:0px">
      <p data-g-el="1:5" style="color:#CCCCCC;background-color:#FFFFFF;font-size:14px">Hard to read light gray copy</p>
    </body></html>`;

    const metrics = await captureVisualMetrics(brokenHtml, { width: 390, height: 844 });
    expect(metrics.hasHorizontalOverflow).toBe(true);
    expect(metrics.horizontalOverflowPx).toBeGreaterThan(400);
    expect(metrics.buttonIssues.length).toBeGreaterThanOrEqual(1);
    expect(metrics.buttonIssues[0]!.lines).toBeGreaterThan(1);
    expect(metrics.buttonIssues[0]!.elMarker).toBe('1:2');
    expect(metrics.brokenImages.some((i) => i.reason === 'not-loaded' && i.elMarker === '1:3')).toBe(true);
    expect(metrics.brokenImages.some((i) => i.reason === 'zero-size' && i.elMarker === '1:4')).toBe(true);
    expect(metrics.contrastIssues.some((c) => c.elMarker === '1:5' && c.ratio < 4.5)).toBe(true);
    expect(metrics.summary.passed).toBe(false);
    expect(metrics.summary.issueCount).toBeGreaterThanOrEqual(4);
  }, 30_000);

  it('passes cleanly on a well-formed compiled email in both light and dark profiles', async () => {
    const { html } = renderEmail(makeDoc(), { brand: darkBrand, library, resolveAsset: (s) => s });
    const light = await captureVisualMetrics(html, { profileId: 'apple-mail-mac', assetResolver: resolver });
    const dark = await captureVisualMetrics(html, { profileId: 'apple-mail-mac-dark', assetResolver: resolver });
    expect(light.summary.passed).toBe(true);
    expect(dark.summary.passed).toBe(true);
  }, 30_000);
});
