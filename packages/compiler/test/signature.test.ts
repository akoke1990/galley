import { describe, expect, it } from 'vitest';
import * as cheerio from 'cheerio';
import { contentHash, p, type Doc, type Element, type ModuleInstance, type Run, type SignaturePerson } from '@galley/ast';
import { applyOps, runQa, vetPatch } from '@galley/governance';
import { brand, ctx, library, makeDoc } from '../../governance/test/fixtures.js';
import { compileFor, compileVariants, dialable, fillLine, renderSignature, safeLink, signatureBody } from '../src/index.js';

const opt = { brand, library, resolveAsset: (s: string) => s.replace(/^asset:/, 'https://cdn.acme.example/a/') };
const link = (text: string, url: string): Run => ({ text, link: { url } });
const text = (id: number, ...blocks: ReturnType<typeof p>[]): Element => ({ id, type: 'text', visible: true, guardrails: {}, style: { color: '#0B2545' }, content: blocks });
const line = (...runs: Run[]) => ({ type: 'paragraph' as const, runs });
const mod = (id: number, key: string, columns: Element[][], when?: ModuleInstance['when']): ModuleInstance => ({ id, key, version: 1, name: key, role: 'content', style: {}, rows: [{ columns: columns.map((elements) => ({ width: 100 / columns.length, elements })) }], ...(when ? { when } : {}) });
const photo: Element = { id: 1, type: 'image', visible: true, guardrails: {}, src: '{{person.photo}}', alt: 'Photo of {{person.name}}', width: 80, height: 80, style: {} };
const bar: Element = { id: 2, type: 'divider', visible: true, guardrails: {}, style: { color: '#C9A227', thickness: 2 } };
const doc = (...extra: ModuleInstance[]): Doc => ({ channel: 'signature', lang: 'en-US', settings: { title: '', subject: '', preheader: '' }, tracking: {}, modules: [mod(1, 'card', [[photo], [bar], [text(3,
  line({ text: '{{person.name}}', bold: true }, { text: ' ({{person.pronouns}})' }),
  line({ text: '{{person.title}}, {{person.department}}' }),
  line({ text: 'T ' }, link('{{person.phone}}', 'tel:{{person.phone}}'), { text: '  |  M ' }, link('{{person.mobile}}', 'tel:{{person.mobile}}')),
  line({ text: '{{person.address}}' }),
  line(link('Book a time with me', '{{person.booking}}')))]]), ...extra] });
const ana: SignaturePerson = { name: 'Ana Ruiz', pronouns: 'she/her', title: 'Analyst', department: 'Risk', phone: '+1 (617) 555-0142 ext 12', mobile: '617 555 0100', address: '1 Main St, Boston', booking: 'https://book.example/ana', photo: 'asset:p1' };
const draw = (who: SignaturePerson, d = doc(), day = '2026-03-10') => renderSignature(d, who, day, opt);
const lines = (html: string) => cheerio.load(html)('div').map((_, n) => cheerio.load(n).text()).get();

describe('filling a line', () => {
  const fill = (t: string, who: SignaturePerson) => fillLine([{ text: t }], who)?.map((r) => r.text).join('') ?? null;
  it('takes the label and the separator away with a missing detail', () => {
    expect(fill('{{person.title}}, {{person.department}}', { title: 'Analyst' })).toBe('Analyst');
    expect(fill('{{person.title}}, {{person.department}}', { department: 'Risk' })).toBe('Risk');
    expect(fill('T {{person.phone}} | M {{person.mobile}} | {{person.email}}', { phone: '1', email: 'a@b.c' })).toBe('T 1 | a@b.c');
    expect(fill('T {{person.phone}} | M {{person.mobile}}', {})).toBeNull();
    expect(fill('{{person.name}} ({{person.pronouns}})', { name: 'Ana' })).toBe('Ana');
    expect(fill('{{person.name}} ({{person.pronouns}}), {{person.title}}', { name: 'Ana', title: 'CFO' })).toBe('Ana, CFO');
  });
  it('leaves lines without personal details alone', () => { expect(fill('Acme Bank, N.A. (Member FDIC) | Equal Housing Lender', {})).toBe('Acme Bank, N.A. (Member FDIC) | Equal Housing Lender'); });
  it('never reads a value again for tags', () => { expect(fill('{{person.title}}', { title: '{{person.phone}} {{x|y}}', phone: '555' })).toBe('{{person.phone}} {{x|y}}'); });
  it('keeps formatting on the right words', () => { expect(fillLine([{ text: '{{person.name}}', bold: true }, { text: ' | {{person.title}}', italic: true }], { name: 'A', title: 'B' })).toEqual([{ text: 'A', bold: true }, { text: ' | B', italic: true }]); });
  it('treats spaces as empty and unknown details as missing', () => { expect(fill('{{person.title}}', { title: '  \n ' })).toBeNull(); expect(fill('Pay {{person.salary}}', { salary: '1' } as never)).toBeNull(); });
});

describe('links', () => {
  it('accepts plain https addresses only', () => {
    expect(safeLink('https://book.example/ana')).toBe('https://book.example/ana');
    for (const bad of ['http://book.example', 'javascript:alert(1)', 'data:text/html,x', 'https://a:b@book.example', 'https://localhost/x', 'https://127.0.0.1/x', 'https://[::1]/', 'https://10.0.0.1', '//book.example', '', undefined]) expect(safeLink(bad), String(bad)).toBe('');
  });
  it('makes numbers a phone can dial', () => { expect(dialable('+1 (617) 555-0142 ext 12')).toBe('+16175550142'); expect(dialable('n/a')).toBe(''); });
});

describe('drawing a signature', () => {
  it('is a fragment with inline styles and nothing Gmail or Outlook removes', () => {
    const { html } = draw(ana);
    expect(html).toMatch(/^<table role="presentation"/);
    expect(html).not.toMatch(/<(?:!doctype|html|head|body|style|script|meta|link|h[1-6])\b|<!--|class=|data-g-|\sid=/i);
    expect(html).toContain('href="tel:+16175550142"'); expect(html).toContain('src="https://cdn.acme.example/a/p1"'); expect(html).toContain('alt="Photo of Ana Ruiz"'); expect(html).toContain('bgcolor="#C9A227"');
  });
  it('drops the whole line for an empty detail, the picture for a missing photo, and the bar beside it', () => {
    const { html, text: plain } = draw({ name: 'Bo Li', title: 'Teller' });
    expect(lines(html)).toEqual(['Bo Li', 'Teller']);
    expect(html).not.toContain('<img'); expect(html).not.toContain('#C9A227'); expect(plain).toBe('Bo Li\nTeller');
  });
  it('writes plain text with the links people need', () => { expect(draw(ana).text).toBe('Ana Ruiz (she/her)\nAnalyst, Risk\nT +1 (617) 555-0142 ext 12  |  M 617 555 0100\n1 Main St, Boston\nBook a time with me https://book.example/ana'); });
  it('escapes everything a person or directory can supply', () => {
    const nasty = '"><img src=x onerror=alert(1)><script>';
    const { html } = draw({ name: nasty, title: nasty, department: nasty, address: nasty, phone: `1${nasty}`, booking: `https://x.example/"onmouseover="alert(1)`, photo: `asset:p"onerror="x` }), $ = cheerio.load(html);
    expect($('script').length).toBe(0); expect($('img').length).toBe(0); // A photo address that is not one Galley stores is dropped whole.
    $('*').each((_, n) => { for (const a of Object.keys((n as unknown as { attribs?: object }).attribs ?? {})) expect(a).not.toMatch(/^on/); });
    expect(draw({ name: 'x', booking: 'javascript:alert(1)' }).html).not.toContain('<a ');
  });
  it('removes characters that reverse or hide text', () => { expect(draw({ name: 'Ana\u202egnp.exe\u200b' }).text).toBe('Ana gnp.exe'); });
});

describe('who sees which part, and when', () => {
  const legal = (id: number, t: string, when: ModuleInstance['when']) => mod(id, 'legal', [[text(1, p(t))]], when);
  const d = doc(legal(2, 'German text', { countries: ['DE', 'AT'] }), legal(3, 'Everyone else', { others: true }), mod(4, 'banner', [[text(1, p('Visit us in March'))]], { from: '2026-03-01', to: '2026-03-31' }));
  const says = (country: string | undefined, day: string) => draw({ name: 'A', ...(country ? { country } : {}) }, d, day).text;
  it('chooses legal text by office country, with one copy for the rest', () => {
    expect(says('AT', '2026-01-01')).toBe('A\n\nGerman text'); expect(says('US', '2026-01-01')).toBe('A\n\nEveryone else'); expect(says(undefined, '2026-01-01')).toBe('A\n\nEveryone else');
  });
  it('shows a banner from its first day through its last', () => { for (const [day, on] of [['2026-02-28', false], ['2026-03-01', true], ['2026-03-31', true], ['2026-04-01', false]] as const) expect(says('US', day).includes('Visit us'), day).toBe(on); });
  it('puts every version in front of the approver, and never depends on today', () => {
    const v = compileVariants(d, opt);
    expect(v.map((x) => x.key)).toEqual(['full', 'bare', 'country-DE-AT']);
    expect(v[0]!.html).toContain('Visit us in March'); expect(v[0]!.html).toContain('Everyone else'); expect(v[1]!.html).not.toContain('Visit us'); expect(v[2]!.html).toContain('German text'); expect(v[2]!.html).not.toContain('Everyone else');
    expect(v[0]!.rules).toEqual(['banner: shown from 2026-03-01 until 2026-03-31']);
  });
  it('changes the approved content when a country or date changes', () => {
    const r = applyOps(d, [{ op: 'set_when', moduleId: 4, when: { from: '2026-03-01', to: '2026-04-30' } }], ctx);
    expect(r.applied).toEqual(['banner: who and when']); expect(contentHash(r.doc)).not.toBe(contentHash(d));
    expect(() => applyOps(d, [{ op: 'set_when', moduleId: 4, when: { from: '2026-05-01', to: '2026-04-30' } }], ctx)).toThrow('before the start');
    expect(() => applyOps(makeDoc(), [{ op: 'set_when', moduleId: 1, when: null }], ctx)).toThrow('signatures only');
  });
});

describe('checks', () => {
  const check = (d: Doc) => runQa(compileVariants(d, { ...opt, annotate: true }), { ...ctx, modules: d.modules.map((m) => ({ ...m, category: 'x', rationale: 'x', channels: ['signature'], updatePolicy: 'optional', variations: [] })) });
  it('does not ask a signature for a subject, preheader, tracking, unsubscribe link or marketing disclaimer', () => { expect(check(doc()).issues).toEqual([]); });
  it('still applies the brand rules', () => {
    const bad = doc(mod(9, 'x', [[{ ...text(1, p('This gives guaranteed returns')), style: { color: '#C9A227' } } as Element, text(2, line(link('Our site', 'https://evil.example')))]]));
    const rules = check(bad).issues.map((i) => i.rule);
    expect(rules).toContain('contrast'); expect(rules).toContain('guardrail');
  });
  it('stops a signature Gmail would refuse, one without a name, and a detail nobody has', () => {
    expect(check(doc(mod(9, 'x', [[text(1, p('Long. '.repeat(2000)))]]))).issues.map((i) => i.rule)).toContain('signature-size');
    expect(check({ ...doc(), modules: [mod(1, 'x', [[text(1, p('{{person.salary}} Acme'))]])] }).issues.map((i) => i.rule)).toEqual(['signature-person', 'signature-person']);
  });
  it('allows personal links and photos in signatures only', () => {
    const el = text(1, p('x')), patch = { content: [line(link('Book', '{{person.booking}}'))] };
    expect(vetPatch(el, patch, 'x', { ...ctx, channel: 'signature' }).declined).toEqual([]); expect(vetPatch(el, patch, 'x', { ...ctx, channel: 'email' }).declined[0]!.rule).toBe('url-invalid');
    expect(vetPatch(photo, { src: '{{person.photo}}' }, 'x', { ...ctx, channel: 'email' }).declined[0]!.rule).toBe('image-source');
  });
  it('cannot be sent through an email platform', () => { expect(() => compileFor(doc(), 'braze', opt)).toThrow('rolled out'); });
  it('leaves the hash of existing documents as it was', () => { expect('when' in makeDoc().modules[0]!).toBe(false); });
  it('marks parts for the editor in previews only', () => { expect(compileVariants(doc(), { ...opt, annotate: true })[0]!.html).toContain('data-g-el="1:3"'); expect(signatureBody(compileVariants(doc(), opt)[0]!.html)).not.toContain('data-g-'); });
});
