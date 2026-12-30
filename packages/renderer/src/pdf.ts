import { PDFDocument } from 'pdf-lib';
import { applyProfile } from './apply.js';
import { withContext, type AssetResolver } from './shots.js';

export interface PdfVariant { label: string; rules: string[]; html: string; tracking: Record<string, string>; qa: { passed: boolean; blocking: number; warnings: number } }
export interface StackedPdfInput {
  title: string;
  meta: { label: string; value: string }[];
  variants: PdfVariant[];
  approvals?: { stage: string; decision: string; by: string; at: string }[];
  contentHash: string;
  assetResolver?: AssetResolver;
}
const esc = (s: unknown) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const badge = (q: PdfVariant['qa']) => `<span class="${q.passed ? 'ok' : 'bad'}">${q.passed ? 'QA passed' : 'QA failed'}</span> <span class="n">${q.blocking} blocking, ${q.warnings} ${q.warnings === 1 ? 'warning' : 'warnings'}</span>`;
const rules = (v: PdfVariant) => (v.rules.length ? v.rules.map((r) => `<div>${esc(r)}</div>`).join('') : '<div>No targeting. Everyone receives this version.</div>');
const track = (v: PdfVariant) => { const t = Object.entries(v.tracking); return t.length ? t.map(([k, x]) => `<div class="mono">${esc(k)}=${esc(x)}</div>`).join('') : '<div>None</div>'; };
const CSS = `*{box-sizing:border-box}body{margin:0;font:13px/1.5 "Helvetica Neue",Arial,sans-serif;color:#16202b}h1{font-size:26px;line-height:1.25;margin:0 0 4px;overflow-wrap:anywhere}h2{font-size:15px;margin:28px 0 8px}p{margin:0 0 12px}table{width:100%;border-collapse:collapse}th,td{text-align:left;vertical-align:top;padding:7px 10px 7px 0;border-bottom:1px solid #cfd6de;overflow-wrap:anywhere}th{font-weight:600}tr{break-inside:avoid}.sub{color:#4a5866}.ok,.bad{display:inline-block;font-weight:700;padding:1px 8px;border:1.5px solid;border-radius:3px;white-space:nowrap}.ok{color:#0b6b3a}.bad{color:#a3201b}.n{white-space:nowrap}.mono{font-family:Menlo,Consolas,monospace;font-size:11.5px;overflow-wrap:anywhere}dl{display:grid;grid-template-columns:130px 1fr;gap:5px 12px;margin:0}dt{font-weight:600}dd{margin:0;overflow-wrap:anywhere}`;
const shell = (body: string) => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Compliance proof</title><style>${CSS}</style></head><body>${body}</body></html>`;

function cover(i: StackedPdfInput): string {
  const failed = i.variants.filter((v) => !v.qa.passed).length;
  return shell(`<h1>${esc(i.title)}</h1><p class="sub">Compliance proof. ${i.variants.length} audience ${i.variants.length === 1 ? 'version' : 'versions'}, ${failed ? `${failed} failing QA` : 'all passing QA'}.</p>
<dl>${i.meta.map((m) => `<dt>${esc(m.label)}</dt><dd>${esc(m.value)}</dd>`).join('')}<dt>Content hash</dt><dd class="mono">${esc(i.contentHash)}</dd></dl>
<h2>Audience versions</h2><table><thead><tr><th style="width:24px">#</th><th style="width:26%">Audience</th><th>Targeting rule</th><th style="width:30%">QA</th></tr></thead><tbody>${i.variants.map((v, n) => `<tr><td>${n + 1}</td><td>${esc(v.label)}</td><td>${rules(v)}</td><td>${badge(v.qa)}</td></tr>`).join('')}</tbody></table>
${i.approvals?.length ? `<h2>Approvals</h2><table><thead><tr><th>Stage</th><th>Decision</th><th>By</th><th>Date</th></tr></thead><tbody>${i.approvals.map((a) => `<tr><td>${esc(a.stage)}</td><td>${esc(a.decision)}</td><td>${esc(a.by)}</td><td>${esc(a.at)}</td></tr>`).join('')}</tbody></table>` : ''}
<p class="sub" style="margin-top:24px">Emails in this document are drawn by Chromium. They do not show how a specific email client renders the message.</p>`);
}
const head = (v: PdfVariant, n: number, total: number) => shell(`<p class="sub" style="margin:0">Version ${n + 1} of ${total}</p><h1 style="font-size:20px;margin-bottom:10px">${esc(v.label)}</h1><dl><dt>Targeting rule</dt><dd>${rules(v)}</dd><dt>Tracking</dt><dd>${track(v)}</dd><dt>QA</dt><dd>${badge(v.qa)}</dd></dl>`);

export interface Span { top: number; bottom: number }
/**
 * Page break offsets that fall between lines and images. A single item taller than a page has no gap to use,
 * so it is split at the page edge and continues on the next page.
 */
export function chooseBreaks(total: number, spans: Span[], first: number, rest: number): number[] {
  const cuts: number[] = [];
  for (let at = 0, room = first; total - at > room + 0.5; room = rest) {
    let y = at + room;
    for (let moved = true; moved;) {
      moved = false;
      for (const s of spans) if (s.top < y - 0.01 && s.bottom > y + 0.01) { y = s.top; moved = true; }
    }
    // Breaking near the top of the first page would strand the header, but never loses content.
    if (y <= at + 1) y = at + room;
    cuts.push(y); at = y;
  }
  return cuts;
}
/** Boxes that must not be cut: each line of text, each image, each link drawn as a button. Runs in the page. */
const SPANS = `(() => { const out = []; const add = (r) => { if (r.height > 0 && r.width > 0) out.push({ top: r.top + scrollY, bottom: r.bottom + scrollY }); };
const w = document.createTreeWalker(document.body, 4); for (let n; (n = w.nextNode());) { if (!n.data.trim()) continue; const r = document.createRange(); r.selectNodeContents(n); for (const x of r.getClientRects()) add(x); }
document.querySelectorAll('img,a,button').forEach((e) => add(e.getBoundingClientRect())); return out; })()`;

const PAGE = { w: 612, h: 792 }, MARGIN = 36, FOOT = 30, PX = 0.75, EMAIL_W = 680, GAP = 14;

/**
 * One proof for sign-off. Text stays selectable. An email that is taller than the page continues on the next
 * page at the same size, so nothing is cut or shrunk until it can't be read.
 */
export async function stackedPdf(input: StackedPdfInput): Promise<Uint8Array> {
  if (!input.variants.length) throw new Error('A proof needs at least one audience version.');
  const assets = input.assetResolver ? { assetResolver: input.assetResolver } : {}, out = await PDFDocument.create();
  const print = (html: string, width: number, opts: { tall?: boolean }) => withContext({ width, height: 900, ...assets }, async (ctx) => {
    const page = await ctx.newPage();
    await page.setContent(html, { waitUntil: 'load', timeout: 20_000 });
    await page.emulateMedia({ media: 'screen' });
    if (!opts.tall) return { pdf: await page.pdf({ format: 'Letter', printBackground: true, margin: { top: '0.6in', bottom: '0.7in', left: '0.6in', right: '0.6in' } }), height: 0, spans: [] as Span[] };
    const height = Math.ceil(await page.evaluate<number>('document.documentElement.offsetHeight'));
    return { pdf: await page.pdf({ width: `${width}px`, height: `${height + 2}px`, printBackground: true, margin: { top: '0', bottom: '0', left: '0', right: '0' }, pageRanges: '1' }), height, spans: await page.evaluate<Span[]>(SPANS) };
  });
  const c = await PDFDocument.load((await print(cover(input), 800, {})).pdf);
  for (const p of await out.copyPages(c, c.getPageIndices())) out.addPage(p);

  const parts = await Promise.all(input.variants.map(async (v, n) => Promise.all([print(head(v, n, input.variants.length), 720, { tall: true }), print(applyProfile(v.html, 'apple-mail-mac').html, EMAIL_W, { tall: true })])));
  const inner = PAGE.w - MARGIN * 2;
  for (const [h, e] of parts) {
    const [hp] = await out.embedPdf(h.pdf), src = (await PDFDocument.load(e.pdf)).getPage(0), { width: sw, height: sh } = src.getSize();
    const hs = inner / hp!.width, headH = Math.min(hp!.height * hs, PAGE.h * 0.6), scale = Math.min(1, inner / sw), total = Math.min(sh, e.height * PX + 1);
    let page = out.addPage([PAGE.w, PAGE.h]), y = PAGE.h - MARGIN - headH, done = 0;
    page.drawPage(hp!, { x: MARGIN, y, xScale: headH / hp!.height, yScale: headH / hp!.height });
    y -= GAP;
    const cuts = chooseBreaks(total, e.spans.map((x) => ({ top: x.top * PX, bottom: x.bottom * PX })), (y - MARGIN - FOOT) / scale, (PAGE.h - MARGIN * 2 - FOOT) / scale);
    for (const end of [...cuts, total]) {
      const take = end - done;
      const slice = await out.embedPage(src, { left: 0, right: sw, top: sh - done, bottom: sh - done - take });
      const w = sw * scale, H = take * scale, x = (PAGE.w - w) / 2;
      page.drawPage(slice, { x, y: y - H, xScale: scale, yScale: scale });
      done = end;
      if (done < total - 0.5) { page = out.addPage([PAGE.w, PAGE.h]); y = PAGE.h - MARGIN; }
    }
  }
  // Footers go on last, once the page count is known. Printed by Chromium so any script is covered.
  const n = out.getPageCount(), foot = await print(shell(Array.from({ length: n }, (_, i) => `<div style="height:22px;overflow:hidden;font-size:9.5px;color:#4a5866;display:flex;justify-content:space-between;gap:16px"><span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:380px">${esc(input.title)}</span><span class="mono" style="font-size:9px;white-space:nowrap">${esc(input.contentHash.slice(0, 16))}</span><span style="white-space:nowrap">Page ${i + 1} of ${n}</span></div>`).join('')), 720, { tall: true });
  const fsrc = (await PDFDocument.load(foot.pdf)).getPage(0), fh = fsrc.getHeight();
  for (let i = 0; i < n; i++) {
    const strip = await out.embedPage(fsrc, { left: 0, right: fsrc.getWidth(), top: fh - i * 22 * PX, bottom: fh - (i + 1) * 22 * PX });
    out.getPage(i).drawPage(strip, { x: MARGIN, y: 18, xScale: inner / fsrc.getWidth(), yScale: inner / fsrc.getWidth() });
  }
  out.setTitle(input.title); out.setProducer('Galley'); out.setCreator('Galley');
  return out.save();
}

export interface EvidencePdfOptions {
  format?: 'Letter' | 'A4';
  title?: string;
  assetResolver?: AssetResolver;
}

/** Prints an approval record page to a Letter or A4 PDF. */
export async function renderEvidencePdf(evidenceHtml: string, opt: EvidencePdfOptions = {}): Promise<Uint8Array> {
  const format = opt.format ?? 'Letter';
  const rawPdf = await withContext(
    { width: 816, height: 1056, ...(opt.assetResolver ? { assetResolver: opt.assetResolver } : {}) },
    async (ctx) => {
      const page = await ctx.newPage();
      await page.setContent(evidenceHtml, { waitUntil: 'load', timeout: 20_000 });
      await page.emulateMedia({ media: 'print' });
      return page.pdf({
        format,
        printBackground: true,
        margin: { top: '0.45in', bottom: '0.5in', left: '0.5in', right: '0.5in' },
      });
    },
  );
  const doc = await PDFDocument.load(rawPdf);
  doc.setTitle(opt.title ?? 'Approval record');
  doc.setProducer('Galley');
  doc.setCreator('Galley');
  return doc.save();
}
