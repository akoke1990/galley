import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { afterAll, describe, expect, it } from 'vitest';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { chooseBreaks, closeRenderer, MAX_SHOT_HEIGHT, PROFILES, renderShots, renderThumb, stackedPdf } from '../src/index.js';
import { assetResolver, email, variants } from './fixture.js';

const save = (name: string, b: Uint8Array) => { if (process.env.GALLEY_ARTIFACTS) { mkdirSync(process.env.GALLEY_ARTIFACTS, { recursive: true }); writeFileSync(`${process.env.GALLEY_ARTIFACTS}/${name}`, b); } };
afterAll(closeRenderer);

const pdfText = async (bytes: Uint8Array) => {
  const doc = await getDocument({ data: bytes.slice(), useSystemFonts: true }).promise, pages: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) pages.push((await (await doc.getPage(i)).getTextContent()).items.map((x) => ('str' in x ? x.str : '')).join(' ').replace(/\s+/g, ' '));
  return { count: doc.numPages, pages, all: pages.join(' ') };
};
const variant = (html: string, label = 'High Net Worth') => ({ label, rules: ['Wealth: High Net Worth when assets gte 1000000'], html, tracking: { utm_campaign: 'spring-2027' }, qa: { passed: true, blocking: 0, warnings: 1 } });
const base = { title: 'Spring review', meta: [{ label: 'Library', value: 'Wealth Management' }], contentHash: 'a'.repeat(64), assetResolver };

describe('captures', () => {
  it('draws every profile as a real, non-blank PNG at the client width', async () => {
    const shots = await renderShots(email, { profileIds: PROFILES.map((p) => p.id), assetResolver });
    for (const s of shots) {
      save(`${s.profileId}.png`, s.png);
      expect(s.png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
      expect(s.width).toBe(PROFILES.find((p) => p.id === s.profileId)!.viewport.width);
      expect(s.png.length).toBeGreaterThan(5000);
    }
    const by = (id: string) => shots.find((s) => s.profileId === id)!.png;
    for (const [a, b] of [['outlook-classic', 'outlook-classic-dark'], ['apple-mail-mac', 'apple-mail-mac-dark'], ['apple-mail-ios', 'apple-mail-ios-dark']] as const) expect(by(a).equals(by(b))).toBe(false);
  }, 60_000);
  it('never touches the network and does not run scripts', async () => {
    let hits = 0;
    const server = createServer((_q, r) => { hits++; r.end('x'); });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/a.png`, asked: string[] = [];
    await renderShots(`<body><img src="${url}" width="10" height="10"><script>new Image().src='${url}?js'</script></body>`, { profileIds: ['apple-mail-mac'], assetResolver: (u) => { asked.push(u); return null; } });
    server.close();
    expect(asked).toEqual([url]); expect(hits).toBe(0);
  }, 30_000);
  it('caps very long captures', async () => { const [s] = await renderShots('<body><div style="height:12000px">x</div></body>', { profileIds: ['apple-mail-mac'] }); expect(s!.height).toBe(MAX_SHOT_HEIGHT); }, 30_000);
  it('makes thumbnails', async () => expect((await renderThumb(email, { width: 640, assetResolver })).readUInt32BE(16)).toBe(640), 30_000);
});

describe('page breaks', () => {
  const rows = (n: number, h: number) => Array.from({ length: n }, (_, i) => ({ top: i * h, bottom: i * h + h - 2 }));
  it('fall between items and never exceed the page', () => {
    const spans = rows(50, 30), cuts = chooseBreaks(1500, spans, 400, 700);
    let at = 0;
    for (const c of [...cuts, 1500]) { expect(c).toBeGreaterThan(at); expect(c - at).toBeLessThanOrEqual(at ? 700 : 400); expect(spans.some((s) => s.top < c && s.bottom > c)).toBe(false); at = c; }
  });
  it('move above overlapping items', () => expect(chooseBreaks(200, [{ top: 90, bottom: 110 }, { top: 80, bottom: 95 }], 100, 200)).toEqual([80]));
  it('still finish when one item is taller than a page', () => expect(chooseBreaks(1000, [{ top: 0, bottom: 1000 }], 300, 400)).toEqual([300, 700]));
  it('are not needed for short emails', () => expect(chooseBreaks(100, [], 300, 400)).toEqual([]));
});

describe('stacked PDF', () => {
  it('holds every version with its rule, tracking and QA result as real text', async () => {
    const pdf = await stackedPdf({ ...base, variants: variants.map((v, i) => ({ label: v.label, rules: v.rules, html: v.html, tracking: { utm_campaign: `spring-${i}` }, qa: { passed: i === 0, blocking: i, warnings: 2 } })), approvals: [{ stage: 'Legal', decision: 'Approved', by: 'Lee Park', at: '2026-12-27' }] });
    save('proof.pdf', pdf);
    const t = await pdfText(pdf);
    expect(t.count).toBeGreaterThanOrEqual(3);
    for (const s of ['Spring review', 'Wealth Management', 'Lee Park', 'a'.repeat(64), ...variants.flatMap((v) => [v.label, ...v.rules]), 'utm_campaign=spring-0', 'utm_campaign=spring-1', 'QA passed', 'QA failed', '1 blocking, 2 warnings', 'Private advice', `Page ${t.count} of ${t.count}`]) expect(t.all).toContain(s);
    expect(t.pages.some((p) => p.includes('Version 1 of 2') && p.includes('Private advice'))).toBe(true);
  }, 60_000);
  it('continues a long email over several pages without losing any of it', async () => {
    const lines = Array.from({ length: 120 }, (_, i) => `Line-${i}-end`), pdf = await stackedPdf({ ...base, variants: [variant(`<body>${lines.map((l, i) => `<p style="font-size:${14 + (i % 5) * 3}px">${l}</p>`).join('')}</body>`)] });
    save('long.pdf', pdf);
    const t = await pdfText(pdf);
    expect(t.count).toBeGreaterThan(4);
    for (const l of lines) expect(t.all).toContain(l);
  }, 60_000);
  it('escapes labels and refuses an empty proof', async () => {
    const x = '<img src=x onerror=alert(1)>', t = await pdfText(await stackedPdf({ ...base, title: x, variants: [variant('<p>hi</p>', '</dd><script>1</script>')] }));
    expect(t.all).toContain(x); expect(t.all).toContain('</dd><script>1</script>');
    await expect(stackedPdf({ ...base, variants: [] })).rejects.toThrow(/at least one/);
  }, 60_000);
});
