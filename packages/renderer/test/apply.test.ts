import * as cheerio from 'cheerio';
import { describe, expect, it } from 'vitest';
import { applyProfile, PROFILES } from '../src/index.js';
import { email } from './fixture.js';

const page = (head: string, body: string) => `<html><head>${head}</head><body>${body}</body></html>`;
const styles = (html: string) => cheerio.load(html)('style').text();
const inline = (style: string, id: string, tag = 'p') => cheerio.load(applyProfile(page('', `<${tag} id="x" style="${style}">t</${tag}>`), id).html)('#x').attr('style') ?? '';
const features = (html: string, id: string) => applyProfile(html, id).removed.map((r) => r.feature);

it('covers the contract', () => { expect(PROFILES).toHaveLength(12); expect(new Set(PROFILES.map((p) => p.id)).size).toBe(12); expect(() => applyProfile('', 'nope')).toThrow(/Unknown client profile/); });

describe('Gmail', () => {
  it.each([
    ['a syntax error', '.a{color:red}.b{color:}} .c{'],
    [':is()', ':is(.a,.b){color:red}'],
    ['a range query', '@media (width >= 500px){.a{color:red}}'],
    ['modern colors', '.a{color:rgb(0 0 0 / 50%)}'],
  ])('drops the whole block on %s and keeps other blocks', (_n, bad) => {
    const css = styles(applyProfile(page(`<style>${bad}</style><style>.ok{color:#111111}</style>`, ''), 'gmail-web').html);
    expect(css).toBe('.ok{color:#111111}');
  });
  it('drops the overflowing block and every later one', () => {
    const big = `.a{color:#111111}${'.b{color:#222222}'.repeat(1000)}`;
    expect(styles(applyProfile(page(`<style>.first{color:#000000}</style><style>${big}</style><style>.z{color:#333333}</style>`, ''), 'gmail-web').html)).toBe('.first{color:#000000}');
  });
  it('drops style in the body, prefers-* queries, attribute selectors and most pseudo-classes', () => {
    const r = applyProfile(page('<style>@media (prefers-color-scheme:dark){.a{color:#fff}}@media screen and (max-width:599px){.m{width:100%}}[data-x] .a{color:red}[class~="k"]{color:red}a:hover{color:red}a:focus{color:red}</style>', '<style>.body{color:red}</style>'), 'gmail-web');
    expect(styles(r.html)).toMatch(/max-width:599px/); expect(styles(r.html)).toContain('[class~="k"]'); expect(styles(r.html)).toContain('a:hover');
    expect(styles(r.html)).not.toMatch(/prefers|data-x|:focus|\.body/);
  });
  it('filters inline styles', () => {
    expect(inline('position:absolute;display:flex;box-shadow:0 0 1px #000;margin:-4px;color:#111;white-space:pre', 'gmail-web')).toBe('color:#111;white-space:pre-wrap');
    expect(inline('color:rgb(0 0 0 / 50%);font-size:20px', 'gmail-web')).toBe('');
  });
  it('keeps inline styles only for non-Google accounts', () => { const r = applyProfile(email, 'gmail-imap'); expect(styles(r.html)).toBe(''); expect(r.html).toContain('style="'); });
});

describe('Outlook classic', () => {
  const r = applyProfile(email, 'outlook-classic'), $ = cheerio.load(r.html);
  it('uses the VML button and drops the modern one', () => {
    expect($('a:contains("Book a review")')).toHaveLength(1);
    const td = $('a:contains("Book a review")').closest('td');
    expect(td.attr('bgcolor')).toBe('#0B2545'); expect(td.attr('style')).toMatch(/border-radius:\d+px/);
    expect(r.html).not.toMatch(/v:roundrect|\[if|w:anchorlock|data-vml/);
    expect(r.removed).toContainEqual({ feature: 'VML drawn as HTML', count: 1 });
  });
  it('drops media queries and unsupported properties by element', () => {
    expect(styles(r.html)).not.toContain('@media');
    expect(inline('padding:10px;width:50px;max-width:9px;border-radius:4px;color:#111', 'outlook-classic', 'div')).toBe('color:#111');
    const cell = applyProfile(page('', '<table><tr><td id="x" style="padding:10px;border-radius:4px;background:#ffffff url(a.png)">t</td></tr></table>'), 'outlook-classic').html;
    expect(cheerio.load(cell)('#x').attr('style')).toBe('padding:10px;background-color:#ffffff');
  });
  it('sizes images from the width attribute', () => expect($('img').attr('style')).toContain('width:536px'));
});

describe('other clients', () => {
  it('ignore mso blocks and show the modern button', () => { for (const id of ['gmail-web', 'yahoo-web', 'outlook-web', 'apple-mail-mac']) { const h = applyProfile(email, id).html; expect(h).not.toMatch(/v:roundrect|\[if/); expect(cheerio.load(h)('a:contains("Book a review")')).toHaveLength(1); } });
  it('Yahoo rewrites height but not on images', () => { expect(inline('height:40px;box-shadow:0 0 1px red', 'yahoo-web', 'div')).toBe('min-height:40px'); expect(inline('height:40px', 'yahoo-web', 'img')).toBe('height:40px'); });
  it('Outlook.com drops gradients, transforms and nested media', () => {
    expect(inline('background:linear-gradient(red,blue);transform:scale(2);color:#111', 'outlook-web')).toBe('color:#111');
    expect(styles(applyProfile(page('<style>@media screen{.a{color:red}@media (max-width:9px){.b{color:red}}}</style>', ''), 'outlook-web').html)).not.toContain('.b');
  });
  it('Apple Mail keeps everything the email declares', () => expect(styles(applyProfile(email, 'apple-mail-mac').html)).toContain('prefers-color-scheme:dark'));
});

describe('dark mode', () => {
  const body = '<div id="l" style="background-color:#FFFFFF;color:#111111">a</div><div id="d" style="background-color:#0B2545;color:#FFFFFF">b</div>';
  const get = (id: string, sel: string, head = '') => cheerio.load(applyProfile(page(head, body), id).html)(sel).attr('style')!;
  it('full inversion flips dark areas too', () => { expect(get('outlook-classic-dark', '#l')).toMatch(/background-color:#1[0-9a-f]{5}/i); expect(get('gmail-ios-dark', '#d')).not.toContain('#0B2545'); });
  it('partial inversion leaves dark areas alone', () => { expect(get('gmail-android-dark', '#l')).not.toContain('#FFFFFF'); expect(get('gmail-android-dark', '#d')).toBe('background-color:#0B2545;color:#FFFFFF'); });
  it('honors opt-out and author control', () => {
    expect(get('gmail-ios-dark', '#l', '<meta name="color-scheme" content="light only">')).toContain('#FFFFFF');
    expect(get('apple-mail-mac-dark', '#l')).toContain('#FFFFFF');
    expect(get('apple-mail-mac-dark', '#l', '<meta name="color-scheme" content="light dark">')).not.toContain('#FFFFFF');
    expect(get('apple-mail-mac-dark', '#l', '<meta name="color-scheme" content="light dark"><style>@media (prefers-color-scheme:dark){p{color:#fff}}</style>')).toContain('#FFFFFF');
  });
});
it('is pure and reports what it removed', () => { expect(applyProfile(email, 'gmail-web')).toEqual(applyProfile(email, 'gmail-web')); expect(features(email, 'gmail-web')).toContain('@media (prefers-color-scheme:dark)'); });
