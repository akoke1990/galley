import { describe, expect, it } from 'vitest';
import * as cheerio from 'cheerio';
import { runQa } from '@galley/governance';
import { type BrandBook, type Doc, type Element } from '@galley/ast';
import { brand as baseBrand, library, makeDoc } from '../../governance/test/fixtures.js';
import {
  compileFor,
  compilePage,
  compileVariants,
  pictureUrl,
  renderEmail,
  renderEmailText,
  renderLanding,
} from '../src/index.js';

const customBrand: BrandBook = {
  ...baseBrand,
  emailWidth: 680,
  logos: [
    { name: 'Primary', src: 'asset:logo-light', darkSrc: 'asset:logo-dark', width: 180, height: 48 },
    { name: 'Mono', src: 'asset:logo-mono', width: 120, height: 32 },
  ],
  darkMode: {
    pageBackground: '#090D12',
    surface: '#141B24',
    text: '#E6EDF3',
    mutedText: '#8B949E',
    accent: '#58A6FF',
    accentText: '#090D12',
  },
};

const resolveAsset = (src: string) => src.replace(/^asset:/, 'https://cdn.acme.example/');
const opt = { brand: customBrand, library, resolveAsset };

function makeRichEmailDoc(): Doc {
  const doc = makeDoc();
  const col = doc.modules[0]!.rows[0]!.columns[0]!;
  col.elements = [
    {
      id: 1, type: 'image', name: 'Brand Logo', visible: true, guardrails: {},
      src: 'asset:logo-light', alt: 'Acme Bank', width: 180, height: 48,
      url: 'https://www.acme.example/', style: { align: 'left' },
    },
    {
      id: 2, type: 'spacer', name: 'Gap', visible: true, guardrails: {}, height: 24,
    },
    {
      id: 3, type: 'text', name: 'Headline', visible: true, guardrails: {},
      content: [
        { type: 'heading', level: 1, runs: [{ text: 'Q4 Portfolio Brief for {{first_name|Investor}}' }] },
        { type: 'paragraph', runs: [{ text: 'Review your allocation across fixed income and equity holdings with our quarterly strategy summary and interactive tools.' }] },
        { type: 'list', ordered: false, items: [[{ text: 'Tax-loss harvesting review' }], [{ text: 'Updated 2027 income projections' }]] },
      ],
      style: { color: '#0B2545', fontSize: 16 },
    },
    {
      id: 4, type: 'callout', name: 'Key Metric', visible: true, guardrails: {},
      eyebrow: 'Annualized Yield',
      metric: '5.15% APY',
      body: 'Available on qualifying treasury cash accounts through December 31.',
      style: { background: '#F4F6F9', accentColor: '#1D4ED8', radius: 10 },
    },
    {
      id: 5, type: 'video', name: 'Market Outlook Video', visible: true, guardrails: {},
      thumbnailSrc: 'asset:outlook-thumb.png',
      videoUrl: 'https://www.acme.example/videos/q4-outlook',
      alt: 'Chief Economist presenting Q4 market outlook',
      playLabel: 'Watch 3-minute briefing',
      width: 640,
      height: 360,
      style: { align: 'center', radius: 8, buttonColor: '#0B2545' },
    },
    {
      id: 6, type: 'button', name: 'CTA', visible: true, guardrails: {},
      label: 'Schedule a portfolio review',
      url: 'https://www.acme.example/review',
      tracking: { utm_content: 'primary_cta' },
      style: { background: '#0B2545', color: '#FFFFFF', radius: 6 },
    },
    {
      id: 7, type: 'divider', name: 'Rule', visible: true, guardrails: {},
      style: { color: '#D9DEE5', thickness: 1 },
    },
    {
      id: 8, type: 'social', name: 'Follow us', visible: true, guardrails: {},
      links: [
        { network: 'linkedin', url: 'https://www.linkedin.com/company/acme' },
        { network: 'x', url: 'https://x.com/acmebank', label: 'X / Twitter' },
        { network: 'youtube', url: 'https://www.youtube.com/@acmebank', trackingDisabled: true },
      ],
      style: { align: 'center', color: '#0B2545', iconSize: 24 },
    },
    {
      id: 9, type: 'table', name: 'Rates', visible: true, guardrails: {},
      caption: 'Current Yields',
      headers: ['Product', 'APY'],
      rows: [['Treasury Cash', '5.15%'], ['6-Month CD', '4.85%']],
      style: {},
    },
  ];
  return doc;
}

describe('brand dark mode, custom width & automatic dark logo swap', () => {
  it('applies brand.emailWidth to outer MSO wrapper, inner container, media query, and image clamps', () => {
    const doc = makeRichEmailDoc();
    const { html } = renderEmail(doc, opt);
    expect(html).toContain('width="680" align="center"');
    expect(html).toContain('max-width:680px;margin:0 auto');
    expect(html).toContain('max-width:679px');
    // Video thumbnail width 640 clamped to inner width 680 - 64 = 616
    expect(html).toContain('width="616"');
  });

  it('emits custom brand.darkMode colors in both DARK_CSS and OUTLOOK_DARK', () => {
    const { html } = renderEmail(makeRichEmailDoc(), opt);
    expect(html).toContain('.g-page{background-color:#090D12!important}');
    expect(html).toContain('.g-bg{background-color:#141B24!important}');
    expect(html).toContain('.g-tx,.g-tx a,.g-tx span{color:#E6EDF3!important}');
    expect(html).toContain('.g-muted{color:#8B949E!important}');
    expect(html).toContain('.g-btn{background-color:#58A6FF!important;color:#090D12!important;}');
    expect(html).toContain('[data-ogsc] .g-tx,[data-ogsc] .g-tx a{color:#E6EDF3!important}');
    expect(html).toContain('[data-ogsb] .g-bg{background-color:#141B24!important}');
    expect(html).toContain('[data-ogsb] .g-page{background-color:#090D12!important}');
    expect(html).toContain('[data-ogsb] .g-btn{background-color:#58A6FF!important}');
    expect(html).toContain('[data-ogsc] .g-btn{color:#090D12!important}');
  });

  it('falls back gracefully to default dark palette when brand.darkMode is omitted', () => {
    const { html } = renderEmail(makeDoc(), { brand: baseBrand, library, resolveAsset });
    expect(html).toContain('.g-page{background-color:#0B0F14!important}');
    expect(html).toContain('.g-bg{background-color:#161B22!important}');
    expect(html).toContain('.g-tx,.g-tx a,.g-tx span{color:#F0F3F6!important}');
    expect(html).not.toContain('.g-btn{');
  });

  it('automatically swaps brand logos with darkSrc using g-logo-light and MSO-hidden g-logo-dark', () => {
    const { html } = renderEmail(makeRichEmailDoc(), opt);
    const $ = cheerio.load(html);
    const light = $('img.g-logo-light');
    expect(light).toHaveLength(1);
    expect(light.attr('src')).toBe('https://cdn.acme.example/logo-light');
    expect(html).toContain('<!--[if !mso]><!--><img src="https://cdn.acme.example/logo-dark"');
    expect(html).toContain('class="g-img g-logo-dark"');
    expect(html).toContain('display:none;max-height:0;overflow:hidden;mso-hide:all');
    expect(html).toContain('.g-logo-light{display:none!important;max-height:0!important;overflow:hidden!important}');
    expect(html).toContain('.g-logo-dark{display:block!important;max-height:none!important;overflow:visible!important}');
    expect(html).toContain('[data-ogsc] .g-logo-light,[data-ogsb] .g-logo-light{display:none!important');
  });
});

describe('4 new native email elements & module backgroundImage/borders', () => {
  it('renders spacer, social, callout, and video cleanly with annotations when enabled', () => {
    const { html } = renderEmail(makeRichEmailDoc(), { ...opt, annotate: true });
    const $ = cheerio.load(html);

    // Every layout table (except data tables) has role="presentation"
    $('table').each((_, t) => {
      if ($(t).attr('data-g-table') !== 'data') expect($(t).attr('role')).toBe('presentation');
    });

    // Spacer
    expect(html).toContain('data-g-el="1:2"');
    expect($('td[height="24"]').attr('style')).toContain('height:24px;font-size:1px;line-height:1px');

    // Callout
    expect(html).toContain('class="g-callout"');
    expect(html).toContain('border-left:4px solid #1D4ED8');
    expect(html).toContain('Annualized Yield');
    expect(html).toContain('5.15% APY');

    // Video
    expect(html).toContain('https://www.acme.example/videos/q4-outlook?utm_campaign=spring');
    expect(html).toContain('▶ Watch 3-minute briefing');
    expect(html).toContain('background-color:#0B2545');
    expect(html).toContain('Chief Economist presenting Q4 market outlook');

    // Social
    expect(html).toContain('https://www.linkedin.com/company/acme?utm_campaign=spring');
    expect(html).toContain('X / Twitter');
    // trackingDisabled on YouTube link
    expect(html).toContain('href="https://www.youtube.com/@acmebank"');
    expect(html).not.toContain('youtube.com/@acmebank?utm_campaign');
  });

  it('renders module backgroundImage with CSS and classic Outlook VML fallback, plus borderColor and borderRadius', () => {
    const doc = makeDoc();
    doc.modules[0]!.style = {
      background: '#0B2545',
      paddingY: 32,
      paddingX: 24,
      backgroundImage: 'asset:hero-bg.jpg',
      backgroundSize: 'cover',
      borderColor: '#C9A227',
      borderRadius: 12,
    };
    const { html } = renderEmail(doc, opt);
    expect(html).toContain('background-image:url(https://cdn.acme.example/hero-bg.jpg);background-size:cover;background-position:center;');
    expect(html).toContain('<!--[if gte mso 9]><v:rect xmlns:v="urn:schemas-microsoft-com:vml" fill="true" stroke="false" style="width:680px;"><v:fill type="frame" src="https://cdn.acme.example/hero-bg.jpg" color="#0B2545" /><v:textbox style="mso-fit-shape-to-text:true" inset="0,0,0,0"><![endif]-->');
    expect(html).toContain('<!--[if gte mso 9]></v:textbox></v:rect><![endif]-->');
    expect(html).toContain('border:1px solid #C9A227;');
    expect(html).toContain('border-radius:12px;');
  });

  it('writes a picture address so it can neither end its value nor run on a platform', () => {
    expect(pictureUrl('https://cdn.acme.example/a b.png?w=1&h=2')).toBe('https://cdn.acme.example/a%20b.png?w=1&amp;h=2');
    expect(pictureUrl(`https://x.example/'"()\\;<>\n\t`)).toBe('https://x.example/%27%22%28%29%5C%3B%3C%3E%0A%09');
    for (const script of ['%%[Set @a=1]%%', '{{custom}}', '{% if %}', '${x}', '#set(1)']) {
      const doc = makeDoc();
      doc.modules[0]!.style = { ...doc.modules[0]!.style, backgroundImage: `https://cdn.acme.example/${script}.png` };
      const { html } = renderEmail(doc, opt);
      expect(html, script).not.toContain(script);
      expect(html.match(/(?:background="|url\(|v:fill type="frame" src=")https:\/\/cdn\.acme\.example\/[^"()]*\.png/g), script).toHaveLength(3);
    }
  });

  it('injects safe Gmail Promotions Tab JSON-LD annotations and escapes </script>', () => {
    const doc = makeDoc();
    doc.settings.gmailAnnotation = {
      dealBadge: '20% off </script><script>alert(1)</script>',
      promoCode: 'SPRING20',
      expiresAt: '2026-12-31T23:59:59Z',
      logoUrl: 'asset:logo-light',
    };
    const { html } = renderEmail(doc, opt);
    expect(html).toContain('<script type="application/ld+json">');
    expect(html).not.toContain('</script><script>');
    expect(html).toContain('\\u003c/script>');
    const match = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html);
    expect(match).not.toBeNull();
    const parsed = JSON.parse(match![1]!) as Record<string, string>[];
    expect(parsed).toEqual([
      { '@context': 'http://schema.org/', '@type': 'Organization', name: 'Test', logo: 'https://cdn.acme.example/logo-light' },
      { '@context': 'http://schema.org/', '@type': 'DiscountOffer', description: '20% off </script><script>alert(1)</script>', discountCode: 'SPRING20', availabilityEnds: '2026-12-31T23:59:59Z' },
    ]);
  });

  it('omits Gmail annotation script when gmailAnnotation is empty or unset', () => {
    const doc = makeDoc();
    doc.settings.gmailAnnotation = {};
    expect(renderEmail(doc, opt).html).not.toContain('application/ld+json');
  });
});

describe('the plain-text part', () => {
  it('deterministically converts every visible element into readable, wrapped plain text', () => {
    const doc = makeRichEmailDoc();
    const text = renderEmailText(doc, opt);
    expect(renderEmailText(doc, opt)).toBe(text);
    expect(text).toContain('Q4 Portfolio Brief for Investor');
    expect(text).toContain('- Tax-loss harvesting review');
    expect(text).toContain('Annualized Yield\n5.15% APY');
    expect(text).toContain('Watch 3-minute briefing: https://www.acme.example/videos/q4-outlook?utm_campaign=spring');
    expect(text).toContain('Schedule a portfolio review: https://www.acme.example/review?utm_campaign=spring&utm_content=primary_cta');
    expect(text).toContain('[Acme Bank]: https://www.acme.example/?utm_campaign=spring');
    expect(text).toContain('LinkedIn: https://www.linkedin.com/company/acme?utm_campaign=spring');
    expect(text).toContain('X / Twitter: https://x.com/acmebank?utm_campaign=spring');
    expect(text).toContain('YouTube: https://www.youtube.com/@acmebank');
    expect(text).toContain('Current Yields\nProduct | APY\nTreasury Cash | 5.15%\n6-Month CD | 4.85%');
    expect(text).toContain('---');
    // Long paragraph lines wrapped cleanly at <= 76 chars (excluding URLs)
    for (const line of text.split('\n')) {
      if (!line.includes('https://')) expect(line.length).toBeLessThanOrEqual(76);
    }
  });

  it.each(['{% if x %}', '%%=Lookup()=%%', '%%[SET @a=1]%%', '${lead.Email}', '#set($x=1)', '{{#each}}', '{%= x %}', "{{ 'a' | upcase }}", '<#assign x=1>', '<%= x %>', '%recipient.city%'])('writes %s so no platform runs it, in copy or a hand-written version', (code) => {
    const written = makeDoc(), copied = makeDoc();
    written.settings.plainTextOverride = `Hello ${code} there`;
    copied.modules[0]!.rows[0]!.columns[0]!.elements = [{ id: 1, type: 'text', visible: true, guardrails: {}, style: {}, content: [{ type: 'paragraph', runs: [{ text: `Hello ${code} there` }] }] }];
    for (const doc of [written, copied]) for (const target of ['sfmc', 'braze', 'marketo', 'mailgun'] as const) {
      const { text } = compileFor(doc, target, opt);
      expect(text).not.toContain(code);
      expect(text).not.toMatch(/\{[{%$#]|%%(?!unsub)|\$\{|<[#%]|%recipient/);
      expect(text.replaceAll('\u200B', '')).toContain(`Hello ${code} there`);
    }
  });
  it('runs no platform code from a picture address, and still loads the same picture', () => {
    const src = 'https://cdn.acme.example/a.png?x=%%=Now()=%%&y={{ 1 }}&z=${q}', doc = makeDoc(), col = doc.modules[0]!.rows[0]!.columns[0]!;
    col.elements = [
      { id: 1, type: 'image', visible: true, guardrails: {}, src, alt: 'A', width: 100, height: 50, style: {} },
      { id: 2, type: 'video', visible: true, guardrails: {}, thumbnailSrc: src, videoUrl: 'https://www.acme.example/v', alt: 'B', width: 100, height: 50, style: {} },
    ] as Element[];
    const pages = [...(['sfmc', 'braze', 'marketo'] as const).map((target) => compileFor(doc, target, opt).html), renderLanding({ ...doc, channel: 'landing_page' }, opt).html];
    for (const html of pages) {
      expect(html).not.toMatch(/%%=Now|\{\{ 1|\$\{q/);
      expect(cheerio.load(html)('img').toArray().map((e) => e.attribs.src)).toEqual([src, src]);
    }
  });
  it('lets a font name be nothing but a font name', () => {
    const fonts = (body: string) => ({ ...opt, brand: { ...customBrand, fonts: { heading: body, body } } }), landing = (o: typeof opt) => renderLanding({ ...makeDoc(), channel: 'landing_page' }, o).html;
    for (const bad of ['Arial</style><script>alert(1)</script>', 'Arial;}body{display:none', 'Arial" onload="x', '%%=Now()=%%', '{{ x }}']) for (const html of [compileFor(makeDoc(), 'sfmc', fonts(bad)).html, landing(fonts(bad))]) {
      expect(html).not.toMatch(/<script>alert|display:none(?=[^;}"]*(?:sans|<\/style>))|onload="x|%%=Now|\{\{ x/);
      expect(html).not.toContain(bad);
    }
    const good = fonts('Georgia, "Times New Roman", serif'); expect(compileFor(makeDoc(), 'sfmc', good).html).toContain("font-family:Georgia, 'Times New Roman', serif"); expect(landing(good)).toContain("font:17px/1.6 Georgia, 'Times New Roman', serif;");
  });
  it('keeps a table readable in dark mode', () => {
    const table = (background: string) => { const doc = makeDoc(), m = doc.modules[0]!; m.style = { ...m.style, background }; m.rows[0]!.columns[0]!.elements = [{ id: 1, type: 'table', visible: true, guardrails: {}, caption: 'Rates', headers: ['Term', 'Rate'], rows: [['1 year', '4.1%']], style: {} }] as Element[]; const $ = cheerio.load(renderEmail(doc, opt).html); return $('table[data-g-table], table').find('caption, th, td').toArray().filter((e) => /^(?:Rates|Term|Rate|1 year|4\.1%)$/.test($(e).text())).map((e) => $(e).hasClass('g-tx')); };
    expect(table('#FFFFFF')).toEqual([true, true, true, true, true]); expect(new Set(table('#0B2545'))).toEqual(new Set([false]));
  });
  it('keeps addresses whole while doing so', () => {
    const doc = makeDoc();
    doc.settings.plainTextOverride = 'See https://www.acme.example/a?$filter=x&p=%%25#end now';
    expect(compileFor(doc, 'braze', opt).text).toBe('See https://www.acme.example/a?%24filter=x&p=%25%2525#end now');
  });
  it('writes a Gmail annotation that no platform runs', () => {
    const doc = makeDoc();
    doc.settings.gmailAnnotation = { dealBadge: '%%[SET @a=1]%% {{x}} {% y %} ${z}' };
    const { html } = compileFor(doc, 'sfmc', opt), json = /<script type="application\/ld\+json">(.*?)<\/script>/.exec(html)![1]!;
    expect(json).not.toMatch(/%%|\{\{|\{%|\$\{/);
    expect(JSON.parse(json)[1].description).toBe('%%[SET @a=1]%% {{x}} {% y %} ${z}');
  });
  it('returns plainTextOverride directly when set', () => {
    const doc = makeRichEmailDoc();
    doc.settings.plainTextOverride = '  Custom plain-text version.\nLine two.  ';
    expect(renderEmailText(doc, opt)).toBe('Custom plain-text version.\nLine two.');
    expect(compileFor(doc, 'braze', opt).text).toBe('Custom plain-text version.\nLine two.');
  });

  it('includes plain text on compileVariants for email documents', () => {
    const [variant] = compileVariants(makeRichEmailDoc(), opt);
    expect(variant!.text).toContain('5.15% APY');
  });
});

describe('landing page rendering of new elements', () => {
  it('renders spacer, social, callout, and video cleanly as semantic HTML and scopes CSS in compilePage', () => {
    const doc = makeRichEmailDoc();
    doc.channel = 'landing_page';
    const { html } = renderLanding(doc, opt);
    const $ = cheerio.load(html);
    expect($('.spacer').attr('style')).toContain('height:24px');
    expect($('nav.social a.social-link')).toHaveLength(3);
    expect($('aside.callout .callout-metric').text()).toBe('5.15% APY');
    expect($('figure.video .video-play').text()).toContain('Watch 3-minute briefing');

    const page = compilePage(doc, opt);
    const css = cheerio.load(page.html, null, false)('style').text();
    const rules = css.replace(/@media[^{]*\{((?:[^{}]*\{[^{}]*\})*)\}/g, '$1').match(/[^{}]+(?=\{)/g)!;
    for (const r of rules) for (const sel of r.split(',')) expect(sel).toMatch(/^\.galley-page( |$)/);
  });

  it('throws on email channel for landing-only elements', () => {
    const doc = makeDoc();
    doc.modules[0]!.rows[0]!.columns[0]!.elements.push({ id: 99, type: 'accordion', visible: true, guardrails: {}, items: [{ title: 'A', body: 'B' }], style: {} } as Element);
    expect(() => renderEmail(doc, opt)).toThrow(/landing pages only/);
  });

  it('does not take a view-in-browser link for an unsubscribe link', () => {
    const missing = (url: string, text: string) => { const doc = makeDoc(); doc.modules[1]!.rows[0]!.columns[0]!.elements.push({ id: 2, type: 'text', visible: true, guardrails: {}, style: {}, content: [{ type: 'paragraph', runs: [{ text, link: { url } }] }] }); return runQa(compileVariants(doc, { ...opt, annotate: true }), { brand: customBrand, library, modules: [] }).issues.some((i) => i.rule === 'unsubscribe-missing'); };
    expect(missing('{{system.view_in_browser}}', 'View in your browser')).toBe(true);
    expect(missing('{{system.unsubscribe}}', 'Stop these emails')).toBe(false);
    expect(missing('https://www.acme.example/preferences', 'Unsubscribe or change what we send')).toBe(false);
  });

  it('passes governance QA for emails using dark logo swap, spacer, social, callout, video, backgroundImage, and gmailAnnotation', () => {
    const doc = makeRichEmailDoc();
    doc.modules[0]!.style = { background: '#FFFFFF', backgroundImage: 'asset:bg.png', borderColor: '#CBD5E1', borderRadius: 8 };
    doc.settings.gmailAnnotation = { dealBadge: 'Save 15%', promoCode: 'ACME15', logoUrl: 'asset:logo-light' };
    // Add an unsubscribe link in footer so deliverability QA passes too
    doc.modules[1]!.rows[0]!.columns[0]!.elements.push({
      id: 2, type: 'text', visible: true, guardrails: {}, style: { color: '#0B2545', fontSize: 12 },
      content: [{ type: 'paragraph', runs: [{ text: 'Unsubscribe from these updates', link: { url: '{{system.unsubscribe}}' } }] }],
    });
    const variants = compileVariants(doc, { ...opt, annotate: true });
    const report = runQa(variants, {
      brand: customBrand,
      library: { ...library, qa: { 'module-removed': 'off', guardrail: 'off' } },
      modules: [],
    });
    expect(report.issues.filter((i) => i.severity === 'block')).toEqual([]);
    expect(report.passed).toBe(true);
  });
});
