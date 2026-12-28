import { describe, expect, it } from 'vitest';
import { runQa, type QaReport } from '../src/index.js';
import { ctx, makeDoc } from './fixtures.js';

const page = (body: string, attrs = 'lang="en"', head = '<title>T</title>') => `<html ${attrs}><head>${head}</head><body>${body}<p>Investing involves risk.</p><a data-g-system="1" href="{{u}}">Unsubscribe</a></body></html>`;
const check = (html: string, mod = (d: ReturnType<typeof makeDoc>) => d): QaReport => runQa([{ key: 'a', label: 'A', html, doc: mod(makeDoc()) }], ctx);
const has = (html: string, rule: string) => check(html).issues.some((i) => i.rule === rule);
const link = (t: string, h = 'https://www.acme.example/?utm_campaign=x') => `<a href="${h}">${t}</a>`;

describe('QA rules: each fails on bad input and passes on good input', () => {
  it.each([
    ['contrast', '<p style="color:#777777">x</p>', '<p style="color:#767676">x</p>'],
    ['contrast', '<div style="background-color:#0B2545"><p style="color:#333333;font-size:30px">x</p></div>', '<div style="background-color:#0B2545"><p style="color:#fff">x</p></div>'],
    ['contrast', '<p style="color:#949494;font-size:18px;font-weight:bold">x</p>', '<p style="color:#949494;font-size:19px;font-weight:bold">x</p>'],
    ['alt-missing', '<img src="a" width="1" height="1" alt="">', '<img src="a" width="1" height="1" alt="" data-g-decorative="1">'],
    ['alt-filename', '<img alt="hero-final.png">', '<img alt="A garden">'],
    ['image-dimensions', '<img alt="A garden">', '<img alt="A garden" width="1" height="1">'],
    ['image-weight', '<img alt="x" data-g-bytes="2000000">', '<img alt="x" data-g-bytes="90000">'],
    ['link-vague', link('Click here'), link('Read the 2027 outlook')],
    ['link-vague', link('Read more ›'), link('Read more about retirement')],
    ['link-empty', link(''), link('<img alt="Acme home">')],
    ['link-invalid', link('Home', '#'), link('Home')],
    ['link-invalid', link('Home', 'http://acme.example/?utm_campaign=x'), link('Home')],
    ['tracking-missing', link('Home', 'https://acme.example/'), link('Home')],
    ['layout-table-role', '<table><tr><td>x</td></tr></table>', '<table role="presentation"><tr><td>x</td></tr></table>'],
    ['data-table-headers', '<table data-g-table="data"><tr><td>1</td></tr></table>', '<table data-g-table="data"><caption>Rates</caption><tr><th scope="col">A</th></tr></table>'],
    ['fake-list', '<p>• One<br>• Two</p>', '<ul><li>One</li><li>Two</li></ul>'],
    ['fake-list', '<p>- One</p><p>- Two</p>', '<p>Rates rose 1 - 2 points</p>'],
    ['heading-order', '<h1>a</h1><h3>b</h3>', '<h1>a</h1><h2>b</h2>'],
    ['form-label', '<input id="q">', '<label for="q">Q</label><input id="q">'],
    ['duplicate-id', '<p id="a">x</p><p id="a">y</p>', '<p id="a">x</p><p id="b">y</p>'],
    ['spam-trigger', '<p>Act now</p>', '<p>Plan now</p>'],
    ['gmail-clip', `<p>${'x'.repeat(103 * 1024)}</p>`, `<p>${'x'.repeat(90 * 1024)}</p>`],
  ])('%s', (rule, bad, good) => { expect(has(page(bad), rule)).toBe(true); expect(has(page(good), rule)).toBe(false); });
  it('document rules', () => {
    expect(has(page('', ''), 'lang-missing')).toBe(true); expect(has(page('', 'lang="en"', ''), 'title-missing')).toBe(true);
    expect(has('<html lang="en"><body></body></html>', 'disclaimer-missing')).toBe(true); expect(has('<html lang="en"><body></body></html>', 'unsubscribe-missing')).toBe(true);
    expect(check(page(''), (d) => ({ ...d, settings: { ...d.settings, subject: '' } })).issues.map((i) => i.rule)).toContain('subject-missing');
    expect(check(page(''), (d) => ({ ...d, settings: { ...d.settings, subject: 'Lorem ipsum' } })).issues.map((i) => i.rule)).toContain('placeholder-text');
    expect(check(page('')).passed).toBe(true);
  });
  it('lets a library change severity, but not wave through removed modules', () => {
    const html = page(link('here'));
    expect(runQa([{ key: 'a', label: 'A', html, doc: makeDoc() }], { ...ctx, library: { ...ctx.library, qa: { 'link-vague': 'warn' } } }).passed).toBe(true);
    expect(runQa([{ key: 'a', label: 'A', html: page(''), doc: makeDoc() }], { ...ctx, modules: [] }).passed).toBe(false);
  });
});
