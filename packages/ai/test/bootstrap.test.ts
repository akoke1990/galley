import { BrandBook, ModuleDef, elementsOf, instantiate } from '@galley/ast';
import { auditElement, contrast, type PolicyContext } from '@galley/governance';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { library } from '../../governance/test/fixtures.js';
import {
  analyzeBrandSources,
  bootstrapBrand,
  buildStarterModules,
  deriveDarkModePalette,
  type LlmConfig,
} from '../src/index.js';
import { fail, provider, say } from './providers.js';

const mockCfg: LlmConfig = { provider: 'mock', model: 'sample' };

const websiteHtml = `<!doctype html>
<html lang="en">
<head>
  <title>Northstar Wealth | Private Advisory</title>
  <meta property="og:site_name" content="Northstar Wealth">
  <link href="https://fonts.googleapis.com/css2?family=Playfair+Display:wght@600&family=Inter:wght@400;600&display=swap" rel="stylesheet">
  <style>
    :root {
      --brand-navy: #0B2545;
      --brand-gold: #C9A227;
      --surface-warm: #F7F5F0;
      --ink-muted: #4A5568;
      --transparent-skip: rgba(0, 0, 0, 0);
    }
    body { font-family: "Inter", Arial, sans-serif; color: #0B2545; background-color: #FFFFFF; }
    h1, h2 { font-family: "Playfair Display", Georgia, serif; color: #0B2545; }
    .btn { background-color: #C9A227; color: #0B2545; border: 1px solid #C9A227; }
    .card { background: #F7F5F0; color: rgb(74, 85, 104); }
  </style>
</head>
<body>
  <header>
    <a href="https://www.northstarwealth.example/home">
      <img class="brand-logo" src="https://cdn.northstarwealth.example/logo-light.png" alt="Northstar Wealth Logo" width="180" height="44" />
      <img class="brand-logo-dark" src="https://cdn.northstarwealth.example/logo-white.png" alt="Northstar Wealth Dark Logo" width="180" height="44" />
    </a>
    <a href="#top">Jump to top</a>
    <img src="https://cdn.northstarwealth.example/pixel.gif" width="1" height="1" alt="tracking" />
  </header>
  <main>
    <h1>Thoughtful wealth planning for every milestone.</h1>
    <p>Our advisors meet with clients twice a year to review goals, liquidity, and tax priorities.</p>
    <a href="https://portal.northstarwealth.example/review">Schedule a review</a>
    <a href="https://www.linkedin.com/company/northstar">LinkedIn</a>
  </main>
</body>
</html>`;

const pastEmailHtml = `<html>
<body bgcolor="#F7F5F0" style="font-family: Inter, sans-serif; color: #0B2545;">
  <table bgcolor="#FFFFFF">
    <tr><td style="background-color: #0B2545; color: #FFFFFF;">Quarterly Briefing</td></tr>
    <tr><td style="color: #0B2545;">Meet with your advisor to review your portfolio allocation before year-end.</td></tr>
    <tr><td class="legal-footer" style="color: #4A5568; font-size: 11px;">
      Investing involves risk, including possible loss of principal. Northstar Wealth Advisors LLC is a registered investment adviser.
    </td></tr>
  </table>
</body>
</html>`;

const guidelineText = `
Voice: Calm, measured, and clear.
No exclamation marks.
Sentences run to 20 words at most.
Say "clients" instead of "customers".
Never say "guaranteed returns"; say "potential outcomes" instead.
`;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('10-Minute Brand Book & Module Bootstrapper', () => {
  it('deterministically extracts colors, fonts, logos, domains, disclaimers, WCAG darkMode, and 5 governed starter modules', async () => {
    const res = await bootstrapBrand(mockCfg, {
      websiteUrl: 'https://www.northstarwealth.example',
      websiteHtml,
      pastEmails: [{ name: 'Q4 Briefing', html: pastEmailHtml }],
      guidelineText,
    });

    // Strict Zod schema validation
    expect(() => BrandBook.parse(res.brand)).not.toThrow();
    expect(res.brand.name).toBe('Northstar Wealth');
    expect(res.writer).toMatchObject({ provider: 'mock', sample: true });

    // Palette includes extracted brand navy, gold, white, warm surface
    const hexes = res.brand.palette.map((c) => c.hex);
    expect(hexes).toContain('#0B2545');
    expect(hexes).toContain('#C9A227');
    expect(hexes).toContain('#FFFFFF');
    expect(hexes).toContain('#F7F5F0');
    expect(res.brand.palette.find((c) => c.hex === '#0B2545')?.name).toBe('Navy');
    expect(res.brand.palette.find((c) => c.hex === '#C9A227')?.name).toBe('Gold');

    // WCAG-compliant dark-mode palette pair
    const dm = res.brand.darkMode!;
    expect(dm).toBeDefined();
    expect(contrast(dm.text!, dm.surface!)!).toBeGreaterThanOrEqual(7);
    expect(contrast(dm.mutedText!, dm.surface!)!).toBeGreaterThanOrEqual(4.5);
    expect(contrast(dm.accent!, dm.surface!)!).toBeGreaterThanOrEqual(4.5);
    expect(contrast(dm.accentText!, dm.accent!)!).toBeGreaterThanOrEqual(4.5);

    // Heading & body fonts extracted cleanly
    expect(res.brand.fonts.heading).toContain('Playfair Display');
    expect(res.brand.fonts.body).toContain('Inter');

    // Logos extracted with dimensions & dark variant (1x1 tracking pixel excluded)
    expect(res.brand.logos).toHaveLength(1);
    expect(res.brand.logos[0]).toMatchObject({
      src: 'https://cdn.northstarwealth.example/logo-light.png',
      darkSrc: 'https://cdn.northstarwealth.example/logo-white.png',
      width: 180,
      height: 44,
    });

    // Allowed domains derived & normalized, third-party social/fonts excluded
    expect(res.brand.allowedDomains).toContain('northstarwealth.example');
    expect(res.brand.allowedDomains).toContain('cdn.northstarwealth.example');
    expect(res.brand.allowedDomains).toContain('portal.northstarwealth.example');
    expect(res.brand.allowedDomains).not.toContain('linkedin.com');
    expect(res.brand.allowedDomains).not.toContain('fonts.googleapis.com');

    // Voice, preferred, prohibited & disclaimer extracted
    expect(res.brand.voice.description).toBe('Calm, measured, and clear.');
    expect(res.brand.voice.maxExclamations).toBe(0);
    expect(res.brand.voice.maxSentenceWords).toBe(20);
    expect(res.brand.voice.preferred).toContainEqual({ avoid: 'customers', use: 'clients' });
    expect(res.brand.prohibited).toContainEqual(expect.objectContaining({ term: 'guaranteed returns', suggestion: 'potential outcomes' }));
    expect(res.brand.disclaimers.some((d) => d.text.includes('Investing involves risk'))).toBe(true);

    // 5 starter governed ModuleDefs tailored to the extracted brand
    expect(res.modules.map((m) => m.key)).toEqual(['header', 'hero', 'body_letter', 'callout_cta', 'legal_footer']);
    for (const def of res.modules) {
      expect(() => ModuleDef.parse(def)).not.toThrow();
    }

    // Every single element in all 5 starter modules passes Galley governance audit cleanly
    const bootstrappedCtx: PolicyContext = { brand: res.brand, library, modules: res.modules, channel: 'email' };
    for (const [idx, def] of res.modules.entries()) {
      const inst = instantiate(def, idx + 1);
      for (const el of elementsOf(inst)) {
        const issues = auditElement(el, `modules.${inst.id}.elements.${el.id}`, bootstrappedCtx);
        expect(issues, `Module ${def.key} element ${el.name} should pass governance audit`).toEqual([]);
      }
    }
  });

  it('handles empty input and derives WCAG dark-mode pairs even for very dark accents', async () => {
    const res = await bootstrapBrand(mockCfg, {});
    expect(() => BrandBook.parse(res.brand)).not.toThrow();
    expect(res.modules).toHaveLength(5);
    expect(res.brand.allowedDomains.length).toBeGreaterThan(0);

    const dm = deriveDarkModePalette({ ink: '#0A0A0A', surface: '#FFFFFF', accent: '#121858' });
    expect(contrast(dm.accent!, dm.surface!)!).toBeGreaterThanOrEqual(4.5);
    expect(contrast(dm.accentText!, dm.accent!)!).toBeGreaterThanOrEqual(4.5);
    expect(contrast(dm.text!, dm.surface!)!).toBeGreaterThanOrEqual(7);
  });

  it('refines extracted signals with a live LLM while rejecting invalid hexes and bad domains', async () => {
    let capturedBody = '';
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      capturedBody = String(init?.body ?? '');
      const modelPayload = {
        brandName: 'Northstar Private Wealth',
        palette: [
          { name: 'Midnight Navy', hex: '#0B2545' },
          { name: 'Heritage Gold', hex: '#C9A227' },
          { name: 'Bad Color', hex: 'not-a-hex' },
        ],
        voice: {
          description: 'Composed, transparent, and fiduciary-grade.',
          maxExclamations: 0,
          maxSentenceWords: 18,
          avoidAllCaps: true,
          preferred: [{ avoid: 'buy', use: 'invest in' }],
        },
        prohibited: [{ term: 'risk-free', reason: 'Misleading investment claim', suggestion: 'lower-volatility' }],
        additionalDomains: ['insights.northstarwealth.example', 'https://bad/path', 'javascript:alert(1)'],
        disclaimers: [{ key: 'fiduciary', text: 'Advisory services are offered through Northstar Private Wealth LLC.' }],
        moduleRationales: {
          header: 'Official Northstar masthead with locked wordmark.',
          hero: 'Opening statement for quarterly client letters.',
          body_letter: 'Detailed market commentary section.',
          callout_cta: 'Spotlight key date or tax deadline.',
          legal_footer: 'Mandatory SEC/FINRA disclosure block.',
        },
      };
      return new Response(
        JSON.stringify({ choices: [{ message: { role: 'assistant', content: JSON.stringify(modelPayload) } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const liveCfg: LlmConfig = { provider: 'openai', model: 'gpt-4.1', apiKey: 'sk-test' };
    const res = await bootstrapBrand(liveCfg, {
      websiteUrl: 'https://www.northstarwealth.example',
      websiteHtml,
    });

    expect(capturedBody).toContain('#0B2545');
    expect(capturedBody).toContain('Playfair Display');
    expect(res.writer).toMatchObject({ provider: 'openai', sample: false });
    expect(res.brand.name).toBe('Northstar Private Wealth');
    expect(res.brand.palette.some((c) => c.name === 'Midnight Navy' && c.hex === '#0B2545')).toBe(true);
    expect(res.brand.palette.some((c) => c.name === 'Bad Color')).toBe(false);
    expect(res.brand.allowedDomains).toContain('insights.northstarwealth.example');
    expect(res.brand.allowedDomains.some((d) => d.includes('javascript') || d.includes('/'))).toBe(false);
    expect(res.brand.prohibited).toContainEqual({ term: 'risk-free', reason: 'Misleading investment claim', suggestion: 'lower-volatility' });
    expect(res.modules.find((m) => m.key === 'hero')?.rationale).toBe('Opening statement for quarterly client letters.');

    // Sanity check analyzeBrandSources & buildStarterModules exports
    const signals = analyzeBrandSources({ websiteUrl: 'https://www.northstarwealth.example', websiteHtml });
    expect(signals.colors[0]?.hex).toBeDefined();
    expect(buildStarterModules(res.brand)).toHaveLength(5);
  });
});

describe('where each proposed value came from', () => {
  const site = { websiteUrl: 'https://www.northstarwealth.example', websiteHtml };
  const origin = (res: Awaited<ReturnType<typeof bootstrapBrand>>, hex: string) => res.origins.palette[res.brand.palette.findIndex((c) => c.hex === hex)];

  it('names the source and the place in it, and says what was only worked out or a default', async () => {
    const res = await bootstrapBrand(mockCfg, { ...site, pastEmails: [{ name: 'Q4 Briefing', html: pastEmailHtml }], guidelineText });
    expect(origin(res, '#0B2545')).toEqual({ kind: 'read', where: 'Website (--brand-navy), Q4 Briefing (color)' });
    expect(res.origins.fonts.heading).toEqual({ kind: 'read', where: 'Website (a Google Fonts link)' });
    expect(res.origins.name).toEqual({ kind: 'read', where: 'Website (og:site_name)' });
    expect(res.origins.logos).toEqual([{ kind: 'read', where: 'Website (a picture)' }]);
    expect(Object.fromEntries(res.brand.allowedDomains.map((d, i) => [d, res.origins.allowedDomains[i]]))).toMatchObject({ 'northstarwealth.example': { kind: 'typed' }, 'portal.northstarwealth.example': { kind: 'read', where: 'Website (a link)' } });
    expect(res.origins.voice.maxExclamations).toEqual({ kind: 'read', where: 'Guideline notes (“No exclamation marks.”)' });
    expect(res.origins.voice.avoidAllCaps).toEqual({ kind: 'default' });
    expect(res.origins.disclaimers[0]).toEqual({ kind: 'read', where: 'Q4 Briefing (the small print)' });
    expect(res.origins.legalLine).toEqual(res.origins.disclaimers[0]);
    expect([res.origins.darkMode.kind, res.origins.spacing.kind, res.origins.emailWidth.kind]).toEqual(['worked_out', 'default', 'default']);
    expect(res.sources.map((x) => [x.name, x.state])).toEqual([['Website', 'read'], ['Q4 Briefing', 'read'], ['Guideline notes', 'read']]);
    // The origins stay outside the part that is saved.
    expect(JSON.stringify(res.brand)).not.toContain('origin');
  });

  it('says a site was not read, and marks everything that stands in for it as a default', async () => {
    const res = await bootstrapBrand(mockCfg, { websiteUrl: 'https://www.northstarwealth.example', websiteProblem: 'The site answered with an error (403).' });
    expect(res.sources).toEqual([{ name: 'Website', state: 'not_read', found: [], note: 'The site answered with an error (403).' }]);
    expect(new Set(res.origins.palette.map((o) => o.kind))).toEqual(new Set(['default']));
    expect([res.origins.fonts.heading, res.origins.fonts.body, res.origins.voice.description, res.origins.voice.maxSentenceWords].map((o) => o.kind)).toEqual(['default', 'default', 'default', 'default']);
    expect(res.origins.name).toEqual({ kind: 'worked_out', where: 'from the web address' });
    expect(res.origins.legalLine).toEqual({ kind: 'default' });
    expect(res.notes.join(' ')).toContain('the locked footer holds sample text');
  });

  it('tells a page with no styles of its own from one that was never read', async () => {
    const page = '<html><head><title>Acme</title><link rel="stylesheet" href="/main.css"></head><body><img src="/logo.png" alt="Acme logo"><a href="/plans">Plans</a><p>Plain words.</p></body></html>';
    const res = await bootstrapBrand(mockCfg, { websiteUrl: 'https://acme.example', pageUrl: 'https://www.acme-bank.example/en', websiteHtml: page });
    expect(res.sources).toEqual([{ name: 'Website', state: 'read', found: ['1 logo', '1 web address'], note: 'The page itself has no colors or fonts. Galley does not read the style files a page links to.' }]);
    expect(res.origins.palette.every((o) => o.kind === 'default')).toBe(true);
    // Relative addresses belong to the page the address led to.
    expect(res.brand.logos[0]!.src).toBe('https://www.acme-bank.example/logo.png');
    expect(res.origins.allowedDomains).toEqual([{ kind: 'typed' }, { kind: 'read', where: 'Website (where the address leads)' }]);
    expect(res.notes).toContain('The page does not give the logo\'s size, so 160 × 40 is a guess. Check it.');
    expect((await bootstrapBrand(mockCfg, { websiteUrl: 'https://acme.example', websiteHtml: '<p>Hi</p>' })).sources[0]).toMatchObject({ state: 'nothing_found', found: [] });
  });

  const answer = (more: object = {}) => ({
    brandName: 'Northstar', palette: [], voice: { description: 'Warm.', maxExclamations: 4, maxSentenceWords: 40, avoidAllCaps: false, preferred: [] },
    prohibited: [], additionalDomains: [], disclaimers: [], moduleRationales: { header: '', hero: '', body_letter: '', callout_cta: '', legal_footer: '' }, ...more,
  });
  it('a model never overrides what a person typed or a guideline states', async () => {
    const { cfg } = await provider('compatible', [say.compatible(JSON.stringify(answer()))]);
    const res = await bootstrapBrand(cfg, { name: 'Northstar Wealth Management', guidelineText });
    expect(res.brand.name).toBe('Northstar Wealth Management'); expect(res.origins.name).toEqual({ kind: 'typed' });
    expect(res.brand.voice).toMatchObject({ description: 'Calm, measured, and clear.', maxExclamations: 0, maxSentenceWords: 20 });
    // The guidelines say nothing about capitals, so that one is the model's and says so.
    expect(res.brand.voice.avoidAllCaps).toBe(false); expect(res.origins.voice.avoidAllCaps).toEqual({ kind: 'model' });
  });
  it('a model that fails takes nothing away: the sources still count, and a note says why it did not help', async () => {
    const { cfg } = await provider('google', [fail.google(400, 'INVALID_ARGUMENT', 'API_KEY_INVALID')]), res = await bootstrapBrand(cfg, { ...site, guidelineText }), plain = await bootstrapBrand(mockCfg, { ...site, guidelineText });
    expect(res.brand).toEqual(plain.brand); expect(res.origins).toEqual(plain.origins); expect(res.notes).toEqual(['The AI model did not help with names, voice or words. The provider rejected the API key.', ...plain.notes]);
  });
  it('a color keeps the name the guidelines give it, as written, and no other color can take that name', async () => {
    const { cfg } = await provider('compatible', [say.compatible(JSON.stringify({ ...answer(), palette: [{ name: 'Evergreen', hex: '#FFB000' }, { name: 'Forest', hex: '#00442C' }] }))]), notes = 'Evergreen: #00442C\nNSW Amber: #FFB000\nPrimary: #7A1FA2';
    const named = async (c: LlmConfig) => Object.fromEntries((await bootstrapBrand(c, { name: 'Northstar', guidelineText: notes })).brand.palette.map((x) => [x.hex, x.name]));
    expect(await named(cfg)).toMatchObject({ '#00442C': 'Evergreen', '#FFB000': 'NSW Amber' });
    // "Primary" says what a color is for, not what it is called.
    expect(await named(mockCfg)).toMatchObject({ '#00442C': 'Evergreen', '#FFB000': 'NSW Amber', '#7A1FA2': expect.not.stringMatching(/primary/i) });
  });
  it('a model can\'t add a color, a legal line or a web address that no source contains', async () => {
    const legal = 'Investing involves risk, including possible loss of principal.';
    const { cfg, seen } = await provider('compatible', [say.compatible(JSON.stringify(answer({
      palette: [{ name: 'Harbor', hex: '#0B2545' }, { name: 'Invented', hex: '#AB12CD' }],
      disclaimers: [{ key: 'fdic', text: 'Deposits are insured by the FDIC up to $250,000.' }, { key: 'risk', text: legal }],
      additionalDomains: ['help.northstarwealth.example', 'northstar-offers.example', 'partners.example'],
      prohibited: [{ term: 'customers', reason: 'Too distant', suggestion: 'clients' }, { term: 'risk-free', reason: 'Misleading', suggestion: '' }],
    })))]);
    const res = await bootstrapBrand(cfg, { ...site, guidelineText: `${guidelineText}\nLinks may also go to partners.example.\n${legal}` });
    expect(seen).toHaveLength(1);
    expect(res.brand.palette.find((c) => c.hex === '#0B2545')?.name).toBe('Harbor'); expect(res.brand.palette.some((c) => c.hex === '#AB12CD')).toBe(false);
    expect(res.brand.disclaimers.map((d) => d.text)).toEqual([legal]); expect(res.origins.disclaimers).toEqual([{ kind: 'read', where: 'Guideline notes' }]);
    const hosts = Object.fromEntries(res.brand.allowedDomains.map((d, i) => [d, res.origins.allowedDomains[i]]));
    expect(hosts).toMatchObject({ 'help.northstarwealth.example': { kind: 'model' }, 'partners.example': { kind: 'read', where: 'Guideline notes' } }); expect(hosts).not.toHaveProperty(['northstar-offers.example']);
    expect(res.brand.prohibited.map((x, i) => [x.term, res.origins.prohibited[i]!.kind, res.origins.prohibited[i]!.where])).toEqual([['guaranteed returns', 'read', expect.stringContaining('Never say')], ['customers', 'model', 'your guideline notes mention it'], ['risk-free', 'model', undefined]]);
    expect(res.notes).toContain('The model also suggested 1 color, 1 legal line and 1 web address that your sources do not contain. Galley left them out.');
  });
});
