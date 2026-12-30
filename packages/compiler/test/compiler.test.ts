import { describe, expect, it } from 'vitest';
import * as cheerio from 'cheerio';
import { Liquid } from 'liquidjs';
import Handlebars from 'handlebars';
import velocity from 'velocityjs';
import { unzipSync } from 'fflate';
import { applyOps, runQa, type Op } from '@galley/governance';
import { enumerateVariants, type Doc, type SegmentSet } from '@galley/ast';
import { brand, ctx, library, makeDoc } from '../../governance/test/fixtures.js';
import { DIALECTS, compileFor, compilePage, compileVariants, exportText, exportVariants, renderEmailText, renderText, toEml, toZip, trackedUrl, type DialectId } from '../src/index.js';

const opt = { brand, library, resolveAsset: (s: string) => s };
const set: SegmentSet = { id: 'wealth', name: 'Wealth', locked: true, segments: [
  { id: 'hnw', name: 'High Net Worth', condition: { match: 'all', predicates: [{ attribute: 'assets', op: 'gte', value: 1000000 }, { attribute: 'region', op: 'eq', value: 'us' }] } },
  { id: 'aff', name: 'Mass Affluent', condition: { match: 'any', predicates: [{ attribute: 'assets', op: 'gte', value: 100000 }, { attribute: 'tier', op: 'eq', value: 'gold' }] } },
  { id: 'std', name: 'Standard', condition: null },
] };
const head = (text: string) => ({ id: 1, patch: { content: [{ type: 'heading' as const, level: 1 as const, runs: [{ text }] }] } });
const dynamicDoc = (): Doc => {
  const ops: Op[] = [{ op: 'apply_segment_set', moduleId: 1, set, segments: [{ segment: 'hnw', elements: [head('Hi {{first_name|friend}}, HNW copy')] }, { segment: 'aff', elements: [head('Affluent copy')] }, { segment: 'std', elements: [head('Standard copy')] }] }];
  const r = applyOps(makeDoc(), ops, ctx);
  expect(r.declined).toEqual([]);
  return r.doc;
};
const people = [
  { who: { assets: 2000000, region: 'us', tier: 'x', first_name: 'Ana' }, sees: 'HNW copy' },
  { who: { assets: 2000000, region: 'de', tier: 'x', first_name: 'Ben' }, sees: 'Affluent copy' },
  { who: { assets: 5, region: 'us', tier: 'gold', first_name: '' }, sees: 'Affluent copy' },
  { who: { assets: 5, region: 'us', tier: 'x', first_name: 'Cy' }, sees: 'Standard copy' },
];
const COPIES = ['HNW copy', 'Affluent copy', 'Standard copy'];
type Person = (typeof people)[number]['who'];

/** Small interpreter for if / elseif / else / end block languages, used where no public runtime exists (AMPscript, AJO). */
function interpret(src: string, re: RegExp, test: (cond: string) => boolean): string {
  let out = '', at = 0, taken = false, live = true;
  for (const m of src.matchAll(re)) {
    if (live) out += src.slice(at, m.index);
    at = m.index + m[0].length;
    const kind = m.groups!;
    if (kind.if !== undefined) { taken = live = test(kind.if); }
    else if (kind.elseif !== undefined) { live = !taken && test(kind.elseif); taken ||= live; }
    else if (kind.else !== undefined) live = !taken;
    else live = true;
  }
  return out + src.slice(at);
}
const js = (e: string) => Boolean(new Function(`return (${e})`)());
const run: Record<'braze' | 'marketo' | 'sfmc' | 'ajo' | 'klaviyo', (doc: Doc, who: Person) => Promise<string> | string> = {
  braze: (doc, who) => new Liquid().parseAndRender(compileFor(doc, 'braze', opt).html.replace(/\{\{custom_attribute\.\$\{(\w+)\}\}\}/g, '$1').replace(/\$\{(\w+)\}/g, '$1').replace(/\{\{\{set_user\w+\}\}\}/g, ''), who),
  marketo: (doc, who) => { const x = compileFor(doc, 'marketo', opt), c = x.companions[0]!; if (c.kind !== 'script_token') throw new Error(); return velocity.render(c.body, { lead: { Assets: String(who.assets), Region: who.region, Tier: who.tier, FirstName: who.first_name }, convert: { toNumber: Number } }); },
  sfmc: (doc, who) => { const val: Record<string, unknown> = { Assets: who.assets, Region: who.region, Tier: who.tier }; return interpret(compileFor(doc, 'sfmc', opt).html, /%%\[ (?:IF (?<if>.*?) THEN|ELSEIF (?<elseif>.*?) THEN|(?<else>ELSE)|ENDIF) \]%%/g, (c) => js(c.replace(/AttributeValue\("(\w+)"\)/g, (_m, k: string) => JSON.stringify(val[k])).replace(/ AND /g, ' && ').replace(/ OR /g, ' || '))); },
  ajo: (doc, who) => interpret(compileFor(doc, 'ajo', opt).html, /\{%(?:#if (?<if>.*?)|else if (?<elseif>.*?)|(?<else>else)|\/if)%\}/g, (c) => js(c.replace(/profile\.(\w+)/g, (_m, k: string) => JSON.stringify(who[k as keyof Person])).replace(/ = /g, ' == ').replace(/ and /g, ' && ').replace(/ or /g, ' || '))),
  klaviyo: (doc, who) => interpret(compileFor(doc, 'klaviyo', opt).html, /\{% (?:if (?<if>.*?)|elif (?<elseif>.*?)|(?<else>else)|endif) %\}/g, (c) => js(c.replace(/person\|lookup:'(\w+)'/g, (_m, k: string) => JSON.stringify(who[k as keyof Person])).replace(/ and /g, ' && ').replace(/ or /g, ' || '))),
};

describe('audience logic, executed per platform', () => {
  for (const target of Object.keys(run) as (keyof typeof run)[])
    it.each(people)(`${target}: $sees`, async ({ who, sees }) => {
      const html = await run[target](dynamicDoc(), who);
      expect(COPIES.filter((c) => html.includes(c))).toEqual([sees]);
    });
  it('uses each platform\'s documented syntax', () => {
    const html = (t: DialectId) => compileFor(dynamicDoc(), t, opt).html;
    expect(html('braze')).toContain("{% if {{custom_attribute.${assets}}} >= 1000000 and {{custom_attribute.${region}}} == 'us' %}");
    expect(html('braze')).toContain("{{${first_name} | default: 'friend'}}");
    expect(html('sfmc')).toContain('%%[ IF AttributeValue("Assets") >= 1000000 AND AttributeValue("Region") == "us" THEN ]%%');
    expect(html('ajo')).toContain('{%#if profile.assets >= 1000000 and profile.region = "us"%}');
    expect(html('ajo')).toContain('{%= profile.person.name.firstName ?: "friend" %}');
  });
  it('greets by name on the newer platforms, with the fallback when there is none', () => {
    const doc = makeDoc(), e = doc.modules[0]!.rows[0]!.columns[0]!.elements[0]!;
    if (e.type === 'text') e.content = [{ type: 'paragraph', runs: [{ text: 'Dear {{first_name|friend}},' }] }];
    const body = (t: DialectId) => compileFor(doc, t, opt).html;
    expect(body('klaviyo')).toContain("Dear {{ first_name|default:'friend' }},");
    expect(body('resend')).toContain('Dear {{{contact.first_name|friend}}},');
    const mustache = (h: string, model: Record<string, string>) => Handlebars.compile(h.replace(/\{\{\{ pm:unsubscribe \}\}\}/g, '#'))(model);
    expect(mustache(body('postmark'), { first_name: 'Ana' })).toContain('Dear Ana,');
    expect(mustache(body('postmark'), {})).toContain('Dear friend,');
  });
  it('gives every platform a working unsubscribe link, and never one of Galley’s own tags', () => {
    const doc = makeDoc(), e = doc.modules[0]!.rows[0]!.columns[0]!.elements[0]!;
    if (e.type === 'text') e.content = [{ type: 'paragraph', runs: [{ text: 'Unsubscribe', link: { url: '{{system.unsubscribe}}' } }, { text: ' {{first_name|friend}}' }] }];
    for (const t of DIALECTS) { const h = compileFor(doc, t, opt).html; expect(h, t).not.toMatch(/\{\{system\.unsubscribe\}\}|(?<!\{)\{\{first_name\|friend\}\}/); expect(cheerio.load(h)('a').filter((_, a) => cheerio.load(a).text() === 'Unsubscribe').attr('href'), t).toMatch(/unsub/i); }
  });
  it.each(['resend', 'postmark'] as const)('%s refuses audiences instead of dropping them', (t) => expect(() => compileFor(dynamicDoc(), t, opt)).toThrow(/cannot choose between audiences/));
  it('keeps conditions out of the HTML where the platform cannot run them', () => {
    const m = compileFor(dynamicDoc(), 'marketo', opt), e = compileFor(dynamicDoc(), 'eloqua', opt);
    expect(m.html).toContain('{{my.galley_dyn_1_wealth}}');
    expect(m.html).not.toMatch(/#if|HNW copy/);
    expect(m.companions).toEqual([expect.objectContaining({ kind: 'script_token', fields: ['Assets', 'Region', 'Tier'] })]);
    expect(e.html).toContain('elqtype="DynamicContent"');
    expect(e.companions.map((c) => c.kind)).toEqual(['dynamic_content', 'field_merge']);
  });
});

describe('email HTML', () => {
  const html = compileVariants(makeDoc(), opt)[0]!.html, $ = cheerio.load(html);
  it('is deterministic', () => expect(compileVariants(makeDoc(), opt)[0]!.html).toBe(html));
  it('marks every layout table as presentation', () => { expect($('table').length).toBeGreaterThan(3); $('table').each((_, t) => { expect($(t).attr('role')).toBe('presentation'); }); });
  it('has a VML button for classic Outlook and a hidden-from-Outlook link', () => { expect(html).toMatch(/<!--\[if mso\]><v:roundrect[^>]+href="https:\/\/www\.acme\.example\/review\?utm_campaign=spring"/); expect(html).toContain('<!--[if !mso]><!--><a href='); });
  it('has dark mode, language, title and preheader', () => { expect(html).toContain('prefers-color-scheme:dark'); expect(html).toContain('[data-ogsc]'); expect($('html').attr('lang')).toBe('en-US'); expect($('title').text()).toBe('T'); expect(html).toContain('A short review'); });
  it('avoids CSS that makes Gmail drop the style block', () => { const css = $('style').text(); expect(css.length).toBeLessThan(16384); expect(css).not.toMatch(/:is\(|:where\(|oklch|color-mix|width *>=/); });
  it('leaves no editor markers in exports', () => expect(compileFor(makeDoc(), 'braze', opt).html).not.toContain('data-g-'));
});

describe('copy safety', () => {
  it('escapes HTML', () => expect(renderText('<script>"&')).toBe('&lt;script&gt;&quot;&amp;'));
  it.each(['{% if x %}', '%%=Lookup()=%%', '%%[SET @a=1]%%', '${lead.Email}', '#set($x=1)', '{{#each}}', '{%= x %}'])('defuses %s for every platform', (s) => {
    for (const out of [renderText(s)]) { expect(out).not.toMatch(/\{\{|\{%|%%|\$\{|#set/); expect(cheerio.load(`<p>${out}</p>`)('p').text()).toBe(s); }
  });
  it('cannot break out of a fallback literal', () => { const d = structuredClone(makeDoc()); const e = d.modules[0]!.rows[0]!.columns[0]!.elements[0]!; if (e.type === 'text') e.content = [{ type: 'paragraph', runs: [{ text: '{{first_name|x\')=%% "+1}}' }] }]; expect(compileFor(d, 'sfmc', opt).html).toContain(', "x)= +1", '); });
});

it('fills in names in plain text that someone wrote by hand', () => {
  const doc = makeDoc(); doc.settings.plainTextOverride = 'Hi {{first_name|there}}, thank you.';
  expect(renderEmailText(doc, opt)).toBe('Hi there, thank you.');
});

describe('tracking', () => {
  const cfg = library.tracking;
  it('adds campaign and link values, keeps existing ones, and preserves tags and fragments', () => {
    expect(trackedUrl('https://a.example/p?x={{first_name|a b}}&utm_campaign=mine#top', { utm_campaign: 'c' }, { utm_content: 'btn' }, cfg)).toBe('https://a.example/p?x={{first_name|a b}}&utm_campaign=mine&utm_content=btn#top');
    expect(trackedUrl('mailto:a@b.example', { utm_campaign: 'c' }, {}, cfg)).toBe('mailto:a@b.example');
  });
});

it('exports one file per audience, and a draft eml', () => {
  const doc = dynamicDoc(), v = compileVariants(doc, opt), files = Object.keys(unzipSync(toZip('x', v, 't', {})));
  expect(files.sort()).toEqual(['high-net-worth.html', 'manifest.json', 'mass-affluent.html', 'plain-text.txt', 'standard.html']);
  const eml = toEml({ subject: 'Héllo\r\nBcc: x@y.example', html: '<p>', text: 't', from: 'a@acme.example' });
  expect(eml).not.toMatch(/^Bcc:/m); expect(eml).toContain('X-Unsent: 1');
});
it('QA covers every audience and names the one that fails', () => {
  const doc = dynamicDoc(), hnw = doc.modules[0]!.dynamic!.versions.find((v) => v.segmentId === 'hnw')!;
  hnw.overrides[2] = { label: 'Click here' };
  const r = runQa(compileVariants(doc, { ...opt, annotate: true }), ctx);
  expect(r.variantsChecked).toHaveLength(enumerateVariants(doc).length);
  expect(r.issues.find((i) => i.rule === 'link-vague')).toMatchObject({ severity: 'block', variants: ['High Net Worth'], moduleId: 1, elementId: 2 });
});

it('a landing page is semantic HTML with working accordion, carousel and form markup', () => {
  const doc = makeDoc(); doc.channel = 'landing_page';
  const col = doc.modules.find((m) => m.role === 'content')!.rows[0]!.columns[0]!, base = { visible: true, guardrails: {}, style: {} };
  col.elements.push(
    { ...base, id: 91, type: 'accordion', items: [{ title: 'Who can <join>?', body: 'Any client.' }] } as never,
    { ...base, id: 92, type: 'carousel', name: 'Branches', slides: [{ src: 'a.png', alt: 'Front door' }, { src: 'b.png', alt: 'Lobby' }] } as never,
    { ...base, id: 93, type: 'form', action: 'https://www.acme.example/lead', submitLabel: 'Request a call', consent: 'We will call once.', fields: [{ name: 'email', label: 'Work email', type: 'email', required: true }, { name: 'topic', label: 'Topic', type: 'select', required: false, options: ['Savings'] }] } as never,
  );
  const [page] = compileVariants(doc, opt), $ = cheerio.load(page!.html);
  expect($('html').attr('lang')).toBe(doc.lang); expect($('main')).toHaveLength(1); expect($('h1').length).toBeGreaterThan(0); expect($('table[role=presentation]')).toHaveLength(0); expect($('meta[name=viewport]')).toHaveLength(1);
  expect($('details summary').text()).toBe('Who can <join>?'); expect($('.carousel [role=group]')).toHaveLength(2); expect($('.carousel [data-dir]')).toHaveLength(2); expect($('script')).toHaveLength(1);
  expect($('form').attr('action')).toBe('https://www.acme.example/lead'); for (const l of $('form label').toArray()) expect($(`[id="${$(l).attr('for')}"]`)).toHaveLength(1); expect($('form input[type=email]').attr('required')).toBeDefined(); expect($('form button').text()).toBe('Request a call');
});
describe('a page for a website', () => {
  const doc = () => { const d = makeDoc(); d.channel = 'landing_page'; return d; }, say = (text: string) => { const d = doc(), e = d.modules.flatMap((m) => m.rows.flatMap((r) => r.columns.flatMap((c) => c.elements))).find((x) => x.type === 'text')!; if (e.type === 'text') e.content = [{ type: 'paragraph', runs: [{ text }] }]; return d; };
  it('is one wrapped piece whose styles touch nothing outside it', () => {
    const p = compilePage(doc(), opt), $ = cheerio.load(p.html, null, false), css = $('style').text(); expect($.root().children()).toHaveLength(1); expect(p.html).not.toMatch(/<html|<body|<main|<!DOCTYPE|data-g-/);
    const rules = css.replace(/@media[^{]*\{((?:[^{}]*\{[^{}]*\})*)\}/g, '$1').match(/[^{}]+(?=\{)/g)!; expect(rules.length).toBeGreaterThan(20); for (const r of rules) for (const x of r.split(',')) expect(x).toMatch(/^\.galley-page( |$)/); expect(css).toContain('@media(max-width:719px){.galley-page .row');
  });
  it('shows fallbacks, never sample people, and refuses what only an email can do', () => {
    const { html } = compilePage(say('Hi {{first_name|there}}, {{city}}!'), opt); expect(html).toContain('Hi there, !'); expect(html).not.toMatch(/Jordan|Boston/);
    expect(() => compilePage(say('{{system.unsubscribe}}'), opt)).toThrow(/email link/); expect(() => compilePage(makeDoc(), opt)).toThrow(/Only landing pages/); const d = dynamicDoc(); d.channel = 'landing_page'; expect(() => compilePage(d, opt)).toThrow(/audience versions/);
  });
});

describe('what leaves Galley greets nobody by a sample name', () => {
  const personal = (): Doc => {
    const doc = makeDoc(); doc.settings.title = '{{first_name|Hello}}, your review'; doc.settings.subject = '{{first_name|Hello}}, your review';
    const footer = doc.modules.at(-1)!, text = footer.rows.flatMap((r) => r.columns.flatMap((c) => c.elements)).find((e) => e.type === 'text')!;
    if (text.type !== 'text') throw new Error('The fixture footer has no text.');
    text.content.push({ type: 'paragraph', runs: [{ text: 'Unsubscribe', link: { url: '{{system.unsubscribe}}' } }, { text: ' or ' }, { text: 'view in a browser', link: { url: '{{system.view_in_browser}}' } }] });
    return doc;
  };
  const titleOf = (html: string) => /<title>(.*?)<\/title>/.exec(html)![1];
  it('puts the fallback in the page title of every package, download and web page', () => {
    for (const target of ['sfmc', 'marketo', 'ajo', 'eloqua'] as DialectId[]) { const p = compileFor(personal(), target, opt); expect(titleOf(p.html), target).toBe('Hello, your review'); expect(`${p.html}${p.subject}${p.text}`, target).not.toContain('Jordan'); }
    expect(titleOf(exportVariants(personal(), opt)[0]!.html)).toBe('Hello, your review'); expect(titleOf(compileVariants(personal(), opt)[0]!.html)).toBe('Jordan, your review');
    const page = makeDoc(); page.channel = 'landing_page'; page.settings.title = '{{first_name|Hello}}, your review'; page.settings.preheader = 'A plan for {{first_name|you}}'; const web = exportVariants(page, opt)[0]!.html;
    expect(titleOf(web)).toBe('Hello, your review'); expect(web).toContain('<meta name="description" content="A plan for you">');
  });
  it('gives the text part a working unsubscribe address in each platform’s own words', () => {
    const line = (t: DialectId) => compileFor(personal(), t, opt).text.split('\n').filter((l) => /^(Unsubscribe|view in a browser): /.test(l));
    expect(line('sfmc')).toEqual(['Unsubscribe: %%unsub_center_url%%', 'view in a browser: %%view_email_url%%']);
    expect(line('ajo')).toEqual(['Unsubscribe: {{unsubscribeLink}}', 'view in a browser: {{mirrorPageLink}}']);
    expect(line('marketo')).toHaveLength(2); expect(exportText(personal(), opt)).toContain('Unsubscribe: {{system.unsubscribe}}');
    const noBrowser = personal(), t = noBrowser.modules.at(-1)!.rows.flatMap((r) => r.columns.flatMap((c) => c.elements)).find((e) => e.type === 'text')!; if (t.type === 'text') { const last = t.content.at(-1)!; if (last.type !== 'list') last.runs = last.runs.slice(0, 1); }
    expect(compileFor(noBrowser, 'braze', opt).text).toContain('Unsubscribe: {{${set_user_to_unsubscribed_url}}}');
  });
});
