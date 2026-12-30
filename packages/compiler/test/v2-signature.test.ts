import { describe, expect, it } from 'vitest';
import * as cheerio from 'cheerio';
import { contentHash, instantiate, p, plainSignature, type Doc, type ModuleInstance, type SignaturePerson } from '@galley/ast';
import { runQa } from '@galley/governance';
import { brand, ctx, library } from '../../governance/test/fixtures.js';
import {
  SAMPLE_PERSON,
  buildQrMatrix,
  compileVariants,
  partsFor,
  renderQrSvg,
  renderSignature,
  renderSignatureForContext,
  renderVcard,
} from '../src/index.js';

const opt = { brand, library, resolveAsset: (s: string) => s.replace(/^asset:/, 'https://cdn.acme.example/') };

const fullPerson: SignaturePerson & { company?: string } = {
  name: 'Elena Rostova',
  pronouns: 'she/her',
  title: 'Managing Director',
  department: 'Private Wealth',
  company: 'Acme Bank, N.A.',
  email: 'elena.rostova@acme.example',
  phone: '+1 (212) 555-0190',
  mobile: '+1 (917) 555-0144',
  office: 'New York',
  address: '200 Park Ave, Suite 1200, New York, NY 10166',
  booking: 'https://book.acme.example/elena',
  linkedin: 'https://www.linkedin.com/in/elenarostova',
  website: 'https://www.acme.example/team/elena',
  twitter: 'https://x.com/elenarostova',
  github: 'https://github.com/erostova',
  credentials: 'CFA, CFP',
  license: 'NMLS #440192',
  calendarLabel: 'Book a 20-min call',
  photo: 'asset:elena.jpg',
  country: 'US',
};

describe('new PERSON_FIELDS, the plain part, social & spacer in signatures', () => {
  it('renders the plain part a library can start from, with zero forbidden email markup', () => {
    const doc: Doc = { channel: 'signature', lang: 'en-US', settings: { title: 'Plain', subject: '', preheader: '' }, tracking: {}, modules: [instantiate(plainSignature('signature_details', brand), 1)] };
    const full = renderSignature(doc, fullPerson, '2026-06-15', opt), bare = renderSignature(doc, { name: 'Elena Rostova' }, '2026-06-15', opt);
    expect(full.html).toMatch(/^<table role="presentation"/);
    expect(full.html).not.toMatch(/<(?:!doctype|html|head|body|style|script|meta|link|h[1-6])\b|<!--|class=|data-g-|\sid=/i);
    expect(full.text).toBe('Elena Rostova\nManaging Director\n+1 (212) 555-0190\nelena.rostova@acme.example');
    expect(bare.text).toBe('Elena Rostova');
  });

  it('validates website, twitter, github as safe https links and renders social and spacer elements', () => {
    const mod: ModuleInstance = {
      id: 1, key: 'sig_social', version: 1, name: 'Social signature', role: 'content', style: {},
      rows: [{
        columns: [{
          width: 100,
          elements: [
            { id: 1, type: 'text', visible: true, guardrails: {}, style: {}, content: [{ type: 'paragraph', runs: [{ text: '{{person.name}}, {{person.credentials}}' }] }, { type: 'paragraph', runs: [{ text: 'License: {{person.license}}' }] }] },
            { id: 2, type: 'spacer', visible: true, guardrails: {}, height: 12 },
            {
              id: 3, type: 'social', visible: true, guardrails: {},
              links: [
                { network: 'linkedin', url: '{{person.linkedin}}' },
                { network: 'x', url: '{{person.twitter}}' },
                { network: 'github', url: '{{person.github}}' },
                { network: 'website', url: '{{person.website}}' },
              ],
              style: { color: '#0B2545', iconSize: 20 },
            },
          ],
        }],
      }],
    };
    const doc: Doc = { channel: 'signature', lang: 'en-US', settings: { title: '', subject: '', preheader: '' }, tracking: {}, modules: [mod] };
    const sig = renderSignature(doc, fullPerson, '2026-06-15', opt);
    expect(sig.html).toContain('Elena Rostova, CFA, CFP');
    expect(sig.html).toContain('License: NMLS #440192');
    expect(sig.html).toContain('height="12"');
    expect(sig.html).toContain('https://www.linkedin.com/in/elenarostova');
    expect(sig.html).toContain('https://x.com/elenarostova');
    expect(sig.html).toContain('https://github.com/erostova');
    expect(sig.html).toContain('https://www.acme.example/team/elena');
    expect(sig.html).not.toMatch(/class=|<!--|<style/);

    // Unsafe javascript: website or missing links are dropped safely
    const stripped = renderSignature(doc, { name: 'Alex', website: 'javascript:alert(1)', github: 'https://github.com/alex' }, '2026-06-15', opt);
    expect(stripped.html).not.toContain('javascript:');
    expect(stripped.html).toContain('https://github.com/alex');
    expect(stripped.html).not.toContain('LinkedIn');
  });

  it('populates every PERSON_FIELD in SAMPLE_PERSON', () => {
    expect(SAMPLE_PERSON.credentials).toBeTruthy();
    expect(SAMPLE_PERSON.license).toBeTruthy();
    expect(SAMPLE_PERSON.calendarLabel).toBeTruthy();
    expect(SAMPLE_PERSON.website).toMatch(/^https:\/\//);
    expect(SAMPLE_PERSON.twitter).toMatch(/^https:\/\//);
    expect(SAMPLE_PERSON.github).toMatch(/^https:\/\//);
  });
});

describe('what one message gets', () => {
  const baseModules: ModuleInstance[] = [
    {
      id: 1, key: 'sig_identity', version: 1, name: 'Identity card', role: 'content', style: {},
      rows: [{ columns: [{ width: 100, elements: [{ id: 1, type: 'text', visible: true, guardrails: {}, style: {}, content: [p('{{person.name}} — {{person.title}}')] }] }] }],
    },
    {
      id: 2, key: 'sig_campaign_banner', version: 1, name: 'Campaign banner', role: 'content', style: { background: '#F1F5F9', paddingY: 8, paddingX: 12 },
      when: { from: '2026-01-01', to: '2026-12-31' },
      rows: [{ columns: [{ width: 100, elements: [{ id: 1, type: 'text', visible: true, guardrails: {}, style: {}, content: [p('Join our 2026 Annual Summit')] }] }] }],
    },
    {
      id: 3, key: 'sig_compliance_disclaimer', version: 1, name: 'Confidentiality disclosure', role: 'footer', style: {},
      rows: [{ columns: [{ width: 100, elements: [{ id: 1, type: 'text', visible: true, guardrails: {}, style: {}, content: [p('Confidential legal notice.')] }] }] }],
    },
  ];

  const makeSigDoc = (withCompact = false): Doc => ({
    channel: 'signature',
    lang: 'en-US',
    settings: { title: 'Corp Sig', subject: '', preheader: '' },
    tracking: {},
    modules: baseModules,
    signatureMeta: {
      internalRules: { hideBanners: true, hideDisclaimers: true, internalDomains: ['acme.example'] },
      bannerCampaignKey: 'sig_campaign_banner',
      ...(withCompact ? {
        compactModules: [{
          id: 10, key: 'sig_reply', version: 1, name: 'Reply', role: 'content', style: {},
          rows: [{ columns: [{ width: 100, elements: [{ id: 1, type: 'text', visible: true, guardrails: {}, style: {}, content: [p('Custom compact: {{person.name}}')] }] }] }],
        }],
      } : {}),
    },
  });

  const day = '2026-06-15', words = (doc: Doc, o: Partial<Parameters<typeof renderSignatureForContext>[3]> = {}, who: SignaturePerson = fullPerson) => renderSignatureForContext(doc, who, day, { ...opt, ...o }).text;

  it('keeps the whole signature, legal text included, on a reply when the design has no shorter layout', () => {
    expect(words(makeSigDoc(false), { mode: 'compact' })).toBe(words(makeSigDoc(false)));
    expect(words(makeSigDoc(false), { mode: 'compact' })).toContain('Confidential legal notice');
    const empty = makeSigDoc(false); empty.signatureMeta = { ...empty.signatureMeta, compactModules: [] };
    expect(words(empty, { mode: 'compact' })).toContain('Confidential legal notice');
  });

  it('uses the shorter layout when the design has one', () => { expect(words(makeSigDoc(true), { mode: 'compact' })).toBe('Custom compact: Elena Rostova'); });

  it('picks legal text by office country in a reply layout too', () => {
    const d = makeSigDoc(true), legal = (id: number, text: string, when: ModuleInstance['when']): ModuleInstance => ({ id, key: 'sig_reply_legal', version: 1, name: 'Legal', role: 'content', style: {}, when, rows: [{ columns: [{ width: 100, elements: [{ id: 1, type: 'text', visible: true, guardrails: {}, style: {}, content: [p(text)] }] }] }] });
    d.signatureMeta!.compactModules!.push(legal(11, 'Hinweis', { countries: ['DE'] }), legal(12, 'Notice', { others: true }));
    expect(words(d, { mode: 'compact' }, { ...fullPerson, country: 'DE' })).toContain('Hinweis'); expect(words(d, { mode: 'compact' }, { ...fullPerson, country: 'DE' })).not.toContain('Notice'); expect(words(d, { mode: 'compact' })).toContain('Notice');
  });

  it('leaves out banners and legal text inside the company only where the design says so', () => {
    const ext = renderSignatureForContext(makeSigDoc(false), fullPerson, '2026-06-15', { ...opt, mode: 'full', internal: false });
    expect(ext.text).toContain('Annual Summit');
    expect(ext.text).toContain('Confidential legal notice');

    const int = renderSignatureForContext(makeSigDoc(false), fullPerson, '2026-06-15', { ...opt, mode: 'full', internal: true });
    expect(int.text).toContain('Elena Rostova');
    expect(int.text).not.toContain('Annual Summit');
    expect(int.text).not.toContain('Confidential legal notice');
    const quiet = makeSigDoc(false); quiet.signatureMeta = { bannerCampaignKey: 'sig_campaign_banner' }; expect(words(quiet, { internal: true })).toBe(words(quiet));
    // A notice with a last day is still a notice.
    const dated = makeSigDoc(false); dated.modules = [...dated.modules.slice(0, 1), { ...dated.modules[1]!, key: 'sig_notice', name: 'Office move' }]; dated.signatureMeta = { internalRules: { hideBanners: true, internalDomains: ['acme.example'] } };
    expect(words(dated, { internal: true })).toContain('Annual Summit');
  });

  it('puts a running banner in the part the design names, and nowhere on replies or inside the company', () => {
    const override = {
      imageUrl: 'https://live.acme.example/banners/q3.png',
      targetUrl: 'https://live.acme.example/click/q3',
      alt: 'Q3 Client Forum',
      width: 960,
      height: 240,
    };
    const ext = renderSignatureForContext(makeSigDoc(false), fullPerson, '2026-06-15', { ...opt, mode: 'full', internal: false, bannerOverride: override });
    const $ = cheerio.load(ext.html);
    expect($('img').attr('src')).toBe(override.imageUrl);
    expect($('img').attr('alt')).toBe('Q3 Client Forum');
    expect($('a').attr('href')).toBe(override.targetUrl);
    // Drawn at its own shape, never squeezed into a fixed one.
    expect([$('img').attr('width'), $('img').attr('height')]).toEqual(['480', '120']);
    expect(ext.text).toContain('Confidential legal notice');
    expect(ext.text).not.toContain('Annual Summit');

    const int = renderSignatureForContext(makeSigDoc(false), fullPerson, '2026-06-15', { ...opt, mode: 'full', internal: true, bannerOverride: override });
    expect(int.html).not.toContain(override.imageUrl);

    const compact = renderSignatureForContext(makeSigDoc(true), fullPerson, '2026-06-15', { ...opt, mode: 'compact', bannerOverride: override });
    expect(compact.text).toBe('Custom compact: Elena Rostova');
    expect(compact.html).not.toContain(override.imageUrl);
    expect(words(makeSigDoc(false), { mode: 'compact', bannerOverride: override })).toContain('Annual Summit');
  });

  it('never puts a banner over legal text or a locked part', () => {
    const banner = { imageUrl: 'https://live.acme.example/b.png', targetUrl: 'https://live.acme.example/go', alt: 'Live banner', width: 480, height: 90 };
    const onLegal = makeSigDoc(false); onLegal.signatureMeta = { bannerCampaignKey: 'sig_compliance_disclaimer' };
    const text = words(onLegal, { bannerOverride: banner }); expect(text).toContain('Confidential legal notice'); expect(text.indexOf('Live banner')).toBeLessThan(text.indexOf('Confidential legal notice'));
    const fixed = makeSigDoc(false); fixed.modules = structuredClone(fixed.modules); for (const e of fixed.modules[1]!.rows[0]!.columns[0]!.elements) e.guardrails = { locked: true };
    expect(words(fixed, { bannerOverride: banner })).toContain('Annual Summit');
    for (const bad of ['javascript:alert(1)', 'http://live.acme.example/go']) expect(words(makeSigDoc(false), { bannerOverride: { ...banner, targetUrl: bad } })).toContain('Annual Summit');
  });

  it('puts every message a design treats differently in front of the approver, and nothing else', () => {
    const plain: Doc = { ...makeSigDoc(false), signatureMeta: undefined }; expect(compileVariants(plain, opt).map((v) => v.key)).toEqual(['full', 'bare']);
    const all = compileVariants(makeSigDoc(true), opt); expect(all.map((v) => v.key)).toEqual(['full', 'bare', 'reply', 'reply-bare', 'inside', 'banner']);
    const of = (k: string) => all.find((v) => v.key === k)!; expect(of('reply').text).toContain('Custom compact'); expect(of('inside').text).not.toContain('Confidential legal notice'); expect(of('inside').rules).toEqual(['Everyone it goes to is at acme.example']);
    expect(of('banner').html).toContain('data:image/svg+xml'); expect(of('banner').text).toContain('Confidential legal notice');
    // Parts of a reply have numbers of their own, so clicking one must not edit a part of the main design.
    const marked = compileVariants(makeSigDoc(true), { ...opt, annotate: true }); expect(marked.filter((v) => !/data-g-/.test(v.html)).map((v) => v.key)).toEqual(['reply', 'reply-bare', 'banner']);
    expect(contentHash(makeSigDoc(true))).not.toBe(contentHash(makeSigDoc(false)));
  });

  it('warns when a reply leaves out legal text, and holds a reply layout to the Brand Book', () => {
    const lib = (d: Doc) => ({ ...ctx, channel: 'signature' as const, modules: d.modules.map((m) => ({ ...m, category: 'sig', rationale: '', channels: ['signature' as const], updatePolicy: 'optional' as const, variations: [] })) });
    const found = (d: Doc) => runQa(compileVariants(d, { ...opt, annotate: true }), lib(d)).issues, said = found(makeSigDoc(true));
    expect(said.filter((i) => i.rule === 'signature-reply-legal').map((i) => [i.severity, i.message])).toEqual([['warn', 'Replies and forwards leave out \u201cConfidentiality disclosure\u201d.']]);
    expect(found(makeSigDoc(false)).filter((i) => i.rule === 'signature-reply-legal')).toEqual([]);
    const kept = makeSigDoc(true); kept.signatureMeta!.compactModules!.push({ ...baseModules[2]!, id: 11, role: 'content' }); expect(found(kept).filter((i) => i.rule === 'signature-reply-legal')).toEqual([]);
    // Asked for by name, the legal parts come from the design itself, so a reply can never carry an older wording.
    const asked = makeSigDoc(true); asked.signatureMeta!.replyLegal = true; expect(found(asked).filter((i) => i.rule === 'signature-reply-legal')).toEqual([]);
    expect(partsFor(asked, { reply: true }).slice(asked.signatureMeta!.compactModules!.length)).toEqual(asked.modules.filter((m) => m.id === baseModules[2]!.id)); expect(partsFor(asked)).toEqual(asked.modules);
    const off = makeSigDoc(true); off.signatureMeta!.compactModules![0]!.style = { background: '#123456' }; expect(found(off).filter((i) => i.rule === 'guardrail').map((i) => i.message)).toEqual(['#123456 is outside the approved Brand Book palette.']);
  });

  it('puts a banner above the legal text when the design names no part for it', () => {
    const noBannerDoc: Doc = {
      channel: 'signature',
      lang: 'en-US',
      settings: { title: '', subject: '', preheader: '' },
      tracking: {},
      modules: [baseModules[0]!, baseModules[2]!],
    };
    const out = renderSignatureForContext(noBannerDoc, fullPerson, '2026-06-15', {
      ...opt,
      bannerOverride: { imageUrl: 'https://live.acme.example/b.png', targetUrl: 'https://live.acme.example/go', alt: 'Live Banner', width: 480, height: 90 },
    });
    expect(out.html.indexOf('Live Banner')).toBeGreaterThan(out.html.indexOf('Elena Rostova'));
    expect(out.html.indexOf('Live Banner')).toBeLessThan(out.html.indexOf('Confidential legal notice'));
  });
});

describe('renderVcard (RFC 6350 / vCard 3.0)', () => {
  it('generates a complete, properly escaped vCard 3.0 string', () => {
    const vcf = renderVcard(fullPerson);
    expect(vcf).toMatch(/^BEGIN:VCARD\r\nVERSION:3\.0\r\n/);
    expect(vcf).toMatch(/END:VCARD\r\n$/);
    expect(vcf).toContain('FN:Elena Rostova\r\n');
    expect(vcf).toContain('N:Rostova;Elena;;;\r\n');
    expect(vcf).toContain('ORG:Acme Bank\\, N.A.;Private Wealth\r\n');
    expect(vcf).toContain('TITLE:Managing Director\r\n');
    expect(vcf).toContain('EMAIL;TYPE=INTERNET,WORK:elena.rostova@acme.example\r\n');
    expect(vcf).toContain('TEL;TYPE=WORK,VOICE:+1 (212) 555-0190\r\n');
    expect(vcf).toContain('TEL;TYPE=CELL:+1 (917) 555-0144\r\n');
    expect(vcf).toContain('ADR;TYPE=WORK:;;200 Park Ave\\, Suite 1200\\, New York\\, NY 10166;;;;\r\n');
    expect(vcf).toContain('URL:https://www.acme.example/team/elena\r\n');
    expect(vcf).toContain('NOTE:Credentials: CFA\\, CFP | License: NMLS #440192 | Pronouns: she/her\r\n');
  });

  it('prevents CRLF injection and escapes semicolons and backslashes', () => {
    const vcf = renderVcard({ name: 'Ada; Lovelace\\X\r\nEMAIL:evil@attacker.test', email: 'ada@acme.example' });
    expect(vcf).not.toContain('\r\nEMAIL:evil@attacker.test');
    expect(vcf).toContain('FN:Ada\\; Lovelace\\\\X EMAIL:evil@attacker.test\r\n');
  });
});

describe('renderQrSvg (deterministic zero-dep ISO/IEC 18004 QR Code)', () => {
  it('produces deterministic, crisp SVG with finder patterns, timing strips, and valid BCH format bits', () => {
    const svg = renderQrSvg('https://book.acme.example/elena', { size: 200, fg: '#0B2545', bg: '#FFFFFF' });
    expect(renderQrSvg('https://book.acme.example/elena', { size: 200, fg: '#0B2545', bg: '#FFFFFF' })).toBe(svg);
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 \d+ \d+" width="200" height="200"/);
    expect(svg).toContain('fill="#0B2545"');
    expect(svg).toContain('fill="#FFFFFF"');

    const { size: n, version, modules } = buildQrMatrix('https://book.acme.example/elena');
    expect(version).toBe(2); // 31 bytes fits in V2-L (max 32 bytes)
    expect(n).toBe(25);
    const at = (r: number, c: number) => modules[r * n + c]!;

    // Verify all three 7x7 finder patterns
    for (const [tr, tc] of [[0, 0], [0, n - 7], [n - 7, 0]] as const) {
      for (let dr = 0; dr < 7; dr++) {
        for (let dc = 0; dc < 7; dc++) {
          const expected = dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4) ? 1 : 0;
          expect(at(tr + dr, tc + dc)).toBe(expected);
        }
      }
    }
    // Verify timing patterns & dark module
    for (let i = 8; i < n - 8; i++) {
      expect(at(6, i)).toBe(i % 2 === 0 ? 1 : 0);
      expect(at(i, 6)).toBe(i % 2 === 0 ? 1 : 0);
    }
    expect(at(4 * version + 9, 8)).toBe(1);

    // Verify both format strips match identically and pass BCH(15, 5) parity check
    const tlCoords: readonly [number, number][] = [
      [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
      [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
    ];
    let fmt1 = 0, fmt2 = 0;
    for (let k = 0; k < 15; k++) {
      const [r, c] = tlCoords[k]!;
      fmt1 = (fmt1 << 1) | at(r, c);
    }
    for (let k = 0; k < 7; k++) fmt2 = (fmt2 << 1) | at(n - 1 - k, 8);
    for (let k = 0; k < 8; k++) fmt2 = (fmt2 << 1) | at(8, n - 8 + k);
    expect(fmt1).toBe(fmt2);
    // Unmask with 0x5412 and verify divisible by 0x537 in GF(2)
    let rem = fmt1 ^ 0x5412;
    for (let i = 14; i >= 10; i--) if ((rem >> i) & 1) rem ^= 0x537 << (i - 10);
    expect(rem).toBe(0);
    // Confirm EC level bits are 01 (Level L)
    expect(((fmt1 ^ 0x5412) >> 13) & 0b11).toBe(0b01);

    // Unmask & read back byte-mode payload from the zig-zag bitstream to prove full ISO/IEC 18004 decodability
    const maskId = ((fmt1 ^ 0x5412) >> 10) & 0b111;
    const maskFns: ((r: number, c: number) => boolean)[] = [
      (r, c) => (r + c) % 2 === 0,
      (r) => r % 2 === 0,
      (_r, c) => c % 3 === 0,
      (r, c) => (r + c) % 3 === 0,
      (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
      (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
      (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
      (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
    ];
    const isFunc = (r: number, c: number) =>
      (r <= 8 && c <= 8) || (r <= 8 && c >= n - 8) || (r >= n - 8 && c <= 8) || r === 6 || c === 6
      || (r >= 16 && r <= 20 && c >= 16 && c <= 20); // V2 alignment at (18, 18)
    const rawBits: number[] = [];
    for (let right = n - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      const pairIdx = Math.floor((n - 1 - (right < 6 ? right + 1 : right)) / 2);
      const goUp = pairIdx % 2 === 0;
      for (let step = 0; step < n; step++) {
        const r = goUp ? n - 1 - step : step;
        for (let dx = 0; dx < 2; dx++) {
          const c = right - dx;
          if (isFunc(r, c)) continue;
          const v = at(r, c) ^ (maskFns[maskId]!(r, c) ? 1 : 0);
          rawBits.push(v);
        }
      }
    }
    const readBits = (offset: number, len: number) => {
      let val = 0;
      for (let i = 0; i < len; i++) val = (val << 1) | rawBits[offset + i]!;
      return val;
    };
    expect(readBits(0, 4)).toBe(0b0100); // Byte mode
    const payloadLen = readBits(4, 8);
    expect(payloadLen).toBe('https://book.acme.example/elena'.length);
    const decodedBytes = new Uint8Array(payloadLen);
    for (let i = 0; i < payloadLen; i++) decodedBytes[i] = readBits(12 + i * 8, 8);
    expect(new TextDecoder().decode(decodedBytes)).toBe('https://book.acme.example/elena');

    // Verify all 10 Reed-Solomon syndromes at alpha^0..alpha^9 are zero in GF(256)
    const exp = new Uint8Array(512), log = new Uint8Array(256);
    for (let i = 0, x = 1; i < 255; i++) { exp[i] = x; log[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
    for (let i = 255; i < 512; i++) exp[i] = exp[i - 255]!;
    const cw = Array.from({ length: 44 }, (_, i) => readBits(i * 8, 8));
    for (let k = 0; k < 10; k++) {
      let syn = 0;
      for (const byte of cw) syn = (syn === 0 ? 0 : exp[log[syn]! + k]!) ^ byte;
      expect(syn).toBe(0);
    }
  });

  it('scales cleanly across Versions 1 through 9 including multi-block vCard payloads', () => {
    expect(buildQrMatrix('Hi').version).toBe(1);
    expect(buildQrMatrix('A'.repeat(120)).version).toBe(6); // Multi-block V6-L
    const vcf = renderVcard({ name: 'Elena Rostova', email: 'elena@acme.example', phone: '+12125550190', title: 'MD' });
    const q = buildQrMatrix(vcf);
    expect(q.version).toBeGreaterThanOrEqual(5);
    expect(renderQrSvg(vcf)).toContain('<svg ');
    expect(() => renderQrSvg('')).toThrow(/not be empty/);
  });
});
