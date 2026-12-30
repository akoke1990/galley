import { describe, expect, it } from 'vitest';
import { checkLinks, checkSenderDomain, inboxPreviewMeta, type OpenLink } from '../src/index.js';

const fails = (code: string) => Object.assign(new Error(code), { code });
type Answer = Awaited<ReturnType<OpenLink>> | Error;
/** Answers by address, or by method and address. Anything else is an address nobody has. */
const web = (answers: Record<string, Answer>, calls: string[] = []): OpenLink => async (url, { method }) => { calls.push(`${method} ${url}`); const r = answers[`${method} ${url}`] ?? answers[url] ?? fails('ENOTFOUND'); if (r instanceof Error) throw r; return r; };
const one = async (url: string, answers: Record<string, Answer>, html = `<a href="${url}">Link</a>`) => (await checkLinks(html, { open: web(answers) })).results[0]!;
const site = 'https://www.acme.example';

describe('checkLinks', () => {
  it('accounts for every link and picture, and says why one was not opened', async () => {
    const report = await checkLinks(`
      <a href="${site}/ok?utm_campaign=spring">Fine</a><a href="${site}/ok?utm_campaign=spring">Same again</a><a href="${site}/gone">Gone</a>
      <a href="mailto:hello@acme.example">Email</a><a href="tel:+16175550100">Phone</a><a href="{{system.unsubscribe}}">Unsubscribe</a><a href="https://preview.galley.invalid/unsubscribe" data-g-system="1">Unsubscribe</a><a href="#top">Top</a><a href="">Empty</a><a href="www.acme.example">No https</a>
      <img src="https://cdn.acme.example/hero.png"><img src="data:image/png;base64,AAAA"><table background="https://cdn.acme.example/back.png"></table><section style="color:red;background-image:url(https://cdn.acme.example/page.png);background-size:cover"></section>`,
      { open: web({ [`${site}/ok?utm_campaign=spring`]: { status: 200 }, [`${site}/gone`]: { status: 404 }, 'https://cdn.acme.example/hero.png': { status: 200, type: 'image/png' }, 'https://cdn.acme.example/back.png': { status: 200, type: 'image/png' }, 'https://cdn.acme.example/page.png': { status: 200, type: 'image/jpeg' } }), requiredTracking: ['utm_campaign'], allowedDomains: ['acme.example'] });
    const { summary: x, results } = report, by = (u: string) => results.find((r) => r.url.startsWith(u))!;
    expect(x.total).toBe(results.length); expect(x.works + x.broken + x.notChecked).toBe(x.total); expect(x).toMatchObject({ total: 13, works: 4, broken: 3, notChecked: 6 });
    for (const r of results) if (r.state !== 'works') expect(r.why, r.url).toMatch(/\.$/);
    expect(by('{{system').why).toMatch(/email platform fills this in/); expect(by('https://preview.galley.invalid').why).toMatch(/email platform fills this in/); expect(by('mailto:').state).toBe('not_checked'); expect(by('data:').why).toMatch(/part of the email/);
    expect(results.find((r) => r.url === '')).toMatchObject({ state: 'broken' }); expect(by('www.')).toMatchObject({ state: 'broken', why: expect.stringMatching(/complete web address/) });
  });

  it('calls a page broken only when it was asked for in full', async () => {
    const calls: string[] = [], r = (await checkLinks(`<a href="${site}/shy">Shy</a>`, { open: web({ [`HEAD ${site}/shy`]: { status: 404 }, [`GET ${site}/shy`]: { status: 200 } }, calls) })).results[0]!;
    expect(calls).toEqual([`HEAD ${site}/shy`, `GET ${site}/shy`]); expect(r).toMatchObject({ state: 'works', status: 200 });
    expect(await one(`${site}/a`, { [`${site}/a`]: { status: 410 } })).toMatchObject({ state: 'broken', status: 410 });
    expect(await one(`${site}/a`, { [`${site}/a`]: { status: 500 } })).toMatchObject({ state: 'broken', why: expect.stringContaining('500') });
  });

  it('never calls a link broken when the site only turned the check away or did not answer', async () => {
    for (const status of [401, 403, 429, 503]) expect(await one(`${site}/a`, { [`${site}/a`]: { status } }), String(status)).toMatchObject({ state: 'not_checked', status, why: expect.stringContaining('turned Galley away') });
    for (const code of ['ECONNREFUSED', 'ECONNRESET', 'EAI_AGAIN', 'SELF_SIGNED_CERT_IN_CHAIN']) expect(await one(`${site}/a`, { [`${site}/a`]: fails(code) }), code).toMatchObject({ state: 'not_checked', status: null, why: expect.stringMatching(/couldn’t/) });
    const slow: OpenLink = (_u, { signal }) => new Promise((_ok, no) => signal.addEventListener('abort', () => no(signal.reason as Error)));
    expect((await checkLinks(`<a href="${site}/slow">Slow</a>`, { open: slow, timeoutMs: 30 })).results[0]).toMatchObject({ state: 'not_checked', why: expect.stringMatching(/didn’t answer/) });
  });

  it('is sure about an address nobody has and a certificate browsers refuse', async () => {
    expect(await one(`${site}/a`, {})).toMatchObject({ state: 'broken', why: 'There is no site at this address.' });
    expect(await one(`${site}/a`, { [`${site}/a`]: fails('CERT_HAS_EXPIRED') })).toMatchObject({ state: 'broken', why: expect.stringContaining('expired') });
  });

  it('follows redirects to the end, and does not call an endless one fine', async () => {
    const r = await one(`${site}/go`, { [`${site}/go`]: { status: 301, location: '/next' }, [`${site}/next`]: { status: 302, location: 'https://shop.example/end' }, 'https://shop.example/end': { status: 200 } });
    expect(r).toMatchObject({ state: 'works', redirectCount: 2, finalUrl: 'https://shop.example/end' });
    expect(await one(`${site}/loop`, { [`${site}/loop`]: { status: 302, location: '/loop' } })).toMatchObject({ state: 'not_checked', why: expect.stringContaining('more than 10 times') });
    expect(await one(`${site}/go`, { [`${site}/go`]: { status: 302, location: 'https://gone.example/' } })).toMatchObject({ state: 'broken', why: expect.stringMatching(/^It redirects\. There is no site/) });
    expect(await one(`${site}/go`, { [`${site}/go`]: { status: 302 } })).toMatchObject({ state: 'not_checked' });
  });

  it('does not take a web page for a picture', async () => {
    const src = 'https://cdn.acme.example/a.png', img = `<img src="${src}">`;
    expect(await one(src, { [src]: { status: 200, type: 'text/html; charset=utf-8' } }, img)).toMatchObject({ kind: 'image', state: 'broken', why: expect.stringContaining('isn’t a picture') });
    expect(await one(src, { [src]: { status: 200, type: 'image/png', stored: true } }, img)).toMatchObject({ state: 'works', why: expect.stringContaining('Stored in Galley') });
  });

  it('asks for tracking and approved sites only where the rules do', async () => {
    const report = await checkLinks(`<a href="https://other.example/a">A</a><a href="${site}/b" data-g-untracked="1">B</a><a href="https://preview.galley.invalid/unsubscribe" data-g-system="1">C</a><img src="https://pictures.example/c.png">`, { open: web({ 'https://other.example/a': { status: 200 }, [`${site}/b`]: { status: 200 }, 'https://pictures.example/c.png': { status: 200 } }), requiredTracking: ['utm_source'], allowedDomains: ['acme.example'] });
    expect(report.results.map((r) => [r.missingTracking.length, r.domainAllowed])).toEqual([[1, false], [0, true], [0, true], [0, true]]);
    expect(report.summary).toMatchObject({ missingTracking: 1, disallowedDomains: 1 });
  });

  it('opens a few at a time', async () => {
    let now = 0, most = 0; const open: OpenLink = async () => { most = Math.max(most, ++now); await new Promise((ok) => setTimeout(ok, 5)); now--; return { status: 200 }; };
    const r = await checkLinks(Array.from({ length: 30 }, (_, i) => `<a href="${site}/${i}">x</a>`).join(''), { open }); expect(r.summary.works).toBe(30); expect(most).toBeLessThanOrEqual(8);
  });
});

describe('checkSenderDomain', () => {
  const dns = (records: Record<string, string[][] | string>) => async (host: string): Promise<string[][]> => { const r = records[host] ?? 'ENOTFOUND'; if (typeof r === 'string') throw fails(r); return r; };
  const good = { 'acme.example': [['v=spf1 include:_spf.mail.example -all']], '_dmarc.acme.example': [['v=DMARC1; p=reject; rua=mailto:dmarc@acme.example']], 'one._domainkey.acme.example': [['v=DKIM1; k=rsa; p=MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8A', 'MIIBCgKCAQEAtoken123==']], 'default._bimi.acme.example': [['v=BIMI1; l=https://cdn.acme.example/logo.svg']] };

  it('reports what each record says, gives no score, and admits what it did not follow', async () => {
    const r = await checkSenderDomain('ACME.EXAMPLE.', { resolveTxt: dns(good), dkimSelectors: ['one', 'two'] });
    expect(r).not.toHaveProperty('score'); expect(r.domain).toBe('acme.example');
    for (const x of [r.spf, r.dmarc, r.dkim, r.bimi]) { expect(x.state).toBe('found'); expect(x.problems).toEqual([]); }
    expect(r.spf.record).toContain('v=spf1'); expect(r.spf.notes.join(' ')).toMatch(/didn’t follow.*limit of 10/); expect(JSON.stringify(r)).not.toMatch(/lookupCount/);
    expect(r.dkim.selectors.map((x) => [x.selector, x.state])).toEqual([['one', 'found'], ['two', 'none']]); expect(r.dkim.notes.join(' ')).toMatch(/doesn’t show that your mail is signed/);
    expect(r.bimi.notes.join(' ')).toMatch(/didn’t open the logo/);
  });

  it('does not say a record is missing when the lookup failed', async () => {
    const r = await checkSenderDomain('acme.example', { resolveTxt: dns({ 'acme.example': 'ETIMEOUT', '_dmarc.acme.example': 'ESERVFAIL', 'default._bimi.acme.example': 'EREFUSED', 'one._domainkey.acme.example': 'ETIMEOUT' }), dkimSelectors: ['one'] });
    for (const x of [r.spf, r.dmarc, r.dkim, r.bimi]) { expect(x.state).toBe('not_looked_up'); expect(x.problems).toEqual([]); expect(x.notes.join(' ')).toMatch(/couldn’t look/); }
    expect(await checkSenderDomain('acme.example', { resolveTxt: dns({}), dkimSelectors: ['one'] })).toMatchObject({ spf: { state: 'none' }, dmarc: { state: 'none' }, bimi: { state: 'none' } });
    expect((await checkSenderDomain('acme.example', { resolveTxt: dns({ 'acme.example': 'ENODATA' }) })).spf.state).toBe('none');
  });

  it('never says DKIM is missing after guessing where to look', async () => {
    const guessed = await checkSenderDomain('acme.example', { resolveTxt: dns({}) }); expect(guessed.dkim.state).toBe('none'); expect(guessed.dkim.problems).toEqual([]); expect(guessed.dkim.notes.join(' ')).toMatch(/common names.*yours may be different/);
    const part = await checkSenderDomain('acme.example', { resolveTxt: dns({ 'two._domainkey.acme.example': 'ETIMEOUT' }), dkimSelectors: ['one', 'two'] }); expect(part.dkim.state).toBe('not_looked_up');
    const revoked = await checkSenderDomain('acme.example', { resolveTxt: dns({ 'one._domainkey.acme.example': [['v=DKIM1; p=']] }), dkimSelectors: ['one'] }); expect(revoked.dkim).toMatchObject({ state: 'found', problems: [expect.stringMatching(/empty key/)] });
  });

  it('says a parent domain may still set the DMARC policy', async () => {
    const r = await checkSenderDomain('mail.acme.example', { resolveTxt: dns(good) }); expect(r.dmarc.state).toBe('none'); expect(r.dmarc.notes.join(' ')).toMatch(/parent domain/);
    expect((await checkSenderDomain('empty.example', { resolveTxt: dns({}) })).dmarc.notes).toEqual([]);
  });

  it('finds real problems', async () => {
    const includes = Array.from({ length: 11 }, (_, i) => `include:s${i}.example`).join(' ');
    const r = await checkSenderDomain('weak.example', { dkimSelectors: ['one'], resolveTxt: dns({ 'weak.example': [[`v=spf1 ${includes} +all`]], '_dmarc.weak.example': [['v=DMARC1; p=none; pct=50']], 'default._bimi.weak.example': [['v=BIMI1; l=http://cdn.weak.example/logo.svg']] }) });
    expect(r.spf.problems.join(' ')).toMatch(/11 lookups.*more than 10/); expect(r.spf.problems.join(' ')).toMatch(/any server/); expect(r.dmarc.problems.join(' ')).toMatch(/only asks for reports/); expect(r.dmarc.problems.join(' ')).toMatch(/50%/); expect(r.bimi.problems.join(' ')).toMatch(/https/); expect(r.bimi.problems.join(' ')).toMatch(/DMARC/);
    const no = await checkSenderDomain('no.example', { resolveTxt: dns({ 'default._bimi.no.example': [['v=BIMI1; l=; a=;']] }) }); expect(no.bimi).toMatchObject({ state: 'found', problems: [], notes: [expect.stringMatching(/not to show a logo/)] });
    const two = await checkSenderDomain('two.example', { resolveTxt: dns({ 'two.example': [['v=spf1 -all'], ['v=spf1 ~all']], '_dmarc.two.example': 'ETIMEOUT', 'default._bimi.two.example': [['v=BIMI1; l=https://a.example/l.svg']] }) });
    expect(two.spf.problems.join(' ')).toMatch(/2 SPF records/); expect(two.bimi.problems).toEqual([]);
    const over = await checkSenderDomain('over.example', { resolveTxt: dns({ 'over.example': [['v=spf1 redirect=_spf.big.example']] }) }); expect(over.spf.problems).toEqual([]); expect(over.spf.notes.join(' ')).toMatch(/hands over to _spf\.big\.example/);
  });
});

describe('inboxPreviewMeta', () => {
  it('returns all 4 client truncation previews, emoji detection, grapheme-safe truncation, and actionable tips', () => {
    const longSubject = '🚀✨🔥 BIG NEWS!! Check out our completely new enterprise analytics platform launch today';
    const shortPreheader = 'See details';
    const meta = inboxPreviewMeta(longSubject, shortPreheader, 'Acme Financial');

    expect(meta.senderName).toBe('Acme Financial');
    expect(meta.clients.map((c) => c.key)).toEqual(['gmail_desktop', 'apple_mail_ios', 'outlook_desktop', 'outlook_mobile']);
    expect(meta.hasEmoji).toBe(true);
    expect(meta.subject.emojis).toEqual(['🚀', '✨', '🔥']);
    expect(meta.subject.length).toBeGreaterThan(70);

    const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    for (const c of meta.clients) {
      expect(c.subjectTruncated).toBe(true);
      expect(c.subject.endsWith('…')).toBe(true);
      // Verify no split surrogate pairs in truncated output.
      expect(c.subject).not.toMatch(loneSurrogate);
    }

    // Truncating right across a multi-codepoint emoji boundary stays well-formed.
    const boundary = inboxPreviewMeta(`${'A'.repeat(39)}🚀🎉`, 'Helpful preheader copy for your inbox readers');
    const outlookMobile = boundary.clients.find((c) => c.key === 'outlook_mobile')!;
    expect(outlookMobile.subjectTruncated).toBe(true);
    expect(outlookMobile.subject).not.toMatch(loneSurrogate);
    expect(outlookMobile.subject).toBe(`${'A'.repeat(39)}…`);

    expect(meta.tips.some((t) => t.includes('likely to cut it short'))).toBe(true);
    expect(meta.tips.some((t) => t.includes('exclamation'))).toBe(true);
    expect(meta.tips.some((t) => t.includes('emojis'))).toBe(true);
    expect(meta.tips.some((t) => t.includes('preheader is short'))).toBe(true);
  });

  it('says its cut-off points are estimates, never what an inbox will do', () => {
    const all = ['', 'Your Q4 summary', 'A subject that is long enough to be cut on phones', 'A'.repeat(90)].flatMap((x) => ['', 'Short', 'B'.repeat(120)].map((y) => inboxPreviewMeta(x, y)));
    for (const m of all) { expect(m.basis).toMatch(/estimates/); expect(m.tips.join(' ')).not.toMatch(/will |truncates|fits|spam/); }
  });

  it('produces clean previews and zero tips for an ideal subject & preheader', () => {
    const meta = inboxPreviewMeta(
      'Your Q4 portfolio summary is ready',
      'Review performance highlights, dividend totals, and next steps for Q1.',
      'Acme Advisors',
    );
    expect(meta.hasEmoji).toBe(false);
    expect(meta.tips).toEqual([]);
    expect(meta.clients.every((c) => !c.subjectTruncated)).toBe(true);
    const gmail = meta.clients.find((c) => c.key === 'gmail_desktop')!;
    expect(gmail.preheaderTruncated).toBe(false);
    const outlookMobile = meta.clients.find((c) => c.key === 'outlook_mobile')!;
    expect(outlookMobile.preheaderTruncated).toBe(true);
  });
});
