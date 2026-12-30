import type { Page } from 'playwright';
import { applyProfile } from './apply.js';
import { getProfile } from './profiles.js';
import { withContext, type AssetResolver } from './shots.js';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export interface SignatureThreadOptions {
  fromName?: string;
  fromEmail?: string;
  toName?: string;
  toEmail?: string;
  subject?: string;
  dark?: boolean;
  mode?: 'thread' | 'compose';
}

/**
 * Wraps full and compact signatures inside a realistic multi-message email thread preview,
 * showing both the initial outgoing message (full signature) and a follow-up reply (compact signature).
 */
export function renderSignatureThreadHtml(sigHtml: string, compactHtml?: string, opts: SignatureThreadOptions = {}): string {
  const fromName = opts.fromName ?? 'Morgan Adeyemi-Castellanos';
  const fromEmail = opts.fromEmail ?? 'morgan.adeyemi@example.com';
  const toName = opts.toName ?? 'Alex Chen';
  const toEmail = opts.toEmail ?? 'alex.chen@client.example';
  const subject = opts.subject ?? 'Q2 Portfolio Review & Next Steps';
  const dark = !!opts.dark;
  const showThread = opts.mode !== 'compose' && compactHtml !== undefined;

  const pageBg = dark ? '#0B0F14' : '#F1F5F9';
  const cardBg = dark ? '#161B22' : '#FFFFFF';
  const border = dark ? '#30363D' : '#CBD5E1';
  const text = dark ? '#F0F3F6' : '#0F172A';
  const muted = dark ? '#9BA7B4' : '#475569';
  const badgeBg = dark ? '#1F2937' : '#EFF6FF';
  const badgeFg = dark ? '#93C5FD' : '#1D4ED8';
  const quoteBorder = dark ? '#475569' : '#CBD5E1';

  const replyBlock = showThread ? `
<article class="msg">
  <header class="msg-head">
    <div><strong>${esc(toName)}</strong> <span class="muted">&lt;${esc(toEmail)}&gt;</span></div>
    <div class="muted">Today, 10:14 AM</div>
  </header>
  <div class="msg-body">
    <p>Hi ${esc(fromName.split(/\s+/)[0] ?? fromName)},</p>
    <p>Thanks for sending this over. Tuesday afternoon works great—could you share a quick calendar link?</p>
  </div>
</article>
<article class="msg">
  <header class="msg-head">
    <div><strong>${esc(fromName)}</strong> <span class="muted">&lt;${esc(fromEmail)}&gt;</span> <span class="badge">Reply · Compact signature</span></div>
    <div class="muted">Today, 10:22 AM</div>
  </header>
  <div class="msg-body">
    <p>Sounds good—just sent a calendar invite for Tuesday at 2:00 PM ET.</p>
    <div class="sig-slot" data-sig-role="compact">${compactHtml}</div>
    <blockquote class="quote">On Today at 10:14 AM, ${esc(toName)} wrote: Tuesday afternoon works great…</blockquote>
  </div>
</article>` : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(subject)}</title>
<style>
*{box-sizing:border-box}
body{margin:0;padding:24px;background-color:${pageBg};color:${text};font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;font-size:14px;line-height:1.5}
.thread{max-width:740px;margin:0 auto;display:grid;gap:16px}
.subject{margin:0;font-size:18px;font-weight:700;color:${text}}
.msg{background-color:${cardBg};border:1px solid ${border};border-radius:8px;overflow:hidden}
.msg-head{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:12px 18px;border-bottom:1px solid ${border};font-size:13px}
.muted{color:${muted}}
.badge{display:inline-block;margin-left:8px;padding:2px 8px;border-radius:999px;background-color:${badgeBg};color:${badgeFg};font-size:11px;font-weight:600}
.msg-body{padding:16px 18px}
.msg-body > p{margin:0 0 12px 0}
.sig-slot{margin-top:16px;padding-top:14px;border-top:1px dashed ${border}}
.quote{margin:16px 0 0 0;padding:4px 0 4px 12px;border-left:3px solid ${quoteBorder};color:${muted};font-size:12px}
</style>
</head>
<body>
<main class="thread">
  <h1 class="subject">${esc(subject)}</h1>
  <article class="msg">
    <header class="msg-head">
      <div><strong>${esc(fromName)}</strong> <span class="muted">&lt;${esc(fromEmail)}&gt;</span> <span class="badge">New email · Full signature</span></div>
      <div class="muted">Today, 9:45 AM</div>
    </header>
    <div class="msg-body">
      <p>Hi ${esc(toName.split(/\s+/)[0] ?? toName)},</p>
      <p>Great speaking earlier. Here is the summary we discussed—let me know what time works best next week to review.</p>
      <div class="sig-slot" data-sig-role="full">${sigHtml}</div>
    </div>
  </article>${replyBlock}
</main>
</body>
</html>
`;
}

export interface ButtonWrapIssue {
  text: string;
  lines: number;
  width: number;
  height: number;
  overflows: boolean;
  elMarker?: string;
}

export interface BrokenImageIssue {
  src: string;
  alt: string;
  width: number;
  height: number;
  naturalWidth: number;
  naturalHeight: number;
  reason: 'zero-size' | 'not-loaded';
  elMarker?: string;
}

export interface ContrastIssue {
  text: string;
  fg: string;
  bg: string;
  ratio: number;
  required: number;
  fontSize: number;
  bold: boolean;
  elMarker?: string;
}

export interface VisualMetrics {
  viewportWidth: number;
  scrollWidth: number;
  horizontalOverflowPx: number;
  hasHorizontalOverflow: boolean;
  buttonIssues: ButtonWrapIssue[];
  brokenImages: BrokenImageIssue[];
  contrastIssues: ContrastIssue[];
  summary: {
    passed: boolean;
    issueCount: number;
  };
}

const METRICS_SCRIPT = `(() => {
  const viewportWidth = window.innerWidth || document.documentElement.clientWidth || 0;
  const scrollWidth = Math.max(document.documentElement.scrollWidth || 0, document.body ? document.body.scrollWidth : 0);
  const horizontalOverflowPx = Math.max(0, Math.ceil(scrollWidth - viewportWidth));
  const hasHorizontalOverflow = horizontalOverflowPx > 1;

  const isHidden = (el) => {
    for (let cur = el; cur && cur.nodeType === 1; cur = cur.parentElement) {
      const cs = getComputedStyle(cur);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return true;
      if (cs.maxHeight === '0px' && (cs.overflow === 'hidden' || cs.overflowY === 'hidden')) return true;
    }
    return false;
  };

  const markerOf = (el) => {
    const hit = el.closest('[data-g-el]');
    return hit ? hit.getAttribute('data-g-el') : undefined;
  };

  // 1. CTA button wrapping & truncation
  const buttonIssues = [];
  const seenBtns = new Set();
  const candidates = document.querySelectorAll('a.g-btn, a.btn, button, a[style*="background-color"], td[bgcolor] > a');
  for (const el of candidates) {
    if (seenBtns.has(el)) continue;
    seenBtns.add(el);
    if (isHidden(el)) continue;
    const text = (el.textContent || '').replace(/\\s+/g, ' ').trim();
    if (!text) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;

    const lineTops = [];
    const tw = document.createTreeWalker(el, 4);
    for (let n; (n = tw.nextNode());) {
      if (!n.data || !n.data.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      for (const r of range.getClientRects()) {
        if (r.width <= 0 || r.height <= 0) continue;
        if (!lineTops.some((t) => Math.abs(t - r.top) <= 4)) lineTops.push(r.top);
      }
    }
    const lines = Math.max(1, lineTops.length);
    const overflows = el.scrollWidth > el.clientWidth + 1 || rect.right > viewportWidth + 1;
    if (lines > 1 || overflows) {
      const marker = markerOf(el);
      buttonIssues.push({
        text: text.slice(0, 80),
        lines,
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        overflows,
        ...(marker ? { elMarker: marker } : {}),
      });
    }
  }

  // 2. Invisible / 0x0 / failed-to-load images
  const brokenImages = [];
  for (const img of document.querySelectorAll('img')) {
    if (isHidden(img)) continue;
    const rect = img.getBoundingClientRect();
    const marker = markerOf(img);
    if (rect.width <= 0 || rect.height <= 0) {
      brokenImages.push({
        src: img.getAttribute('src') || '',
        alt: img.getAttribute('alt') || '',
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        naturalWidth: img.naturalWidth || 0,
        naturalHeight: img.naturalHeight || 0,
        reason: 'zero-size',
        ...(marker ? { elMarker: marker } : {}),
      });
    } else if (!img.complete || img.naturalWidth === 0 || img.naturalHeight === 0) {
      brokenImages.push({
        src: img.getAttribute('src') || '',
        alt: img.getAttribute('alt') || '',
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        naturalWidth: img.naturalWidth || 0,
        naturalHeight: img.naturalHeight || 0,
        reason: 'not-loaded',
        ...(marker ? { elMarker: marker } : {}),
      });
    }
  }

  // 3. Rendered contrast checks (light & dark mode aware)
  const parseRgba = (raw) => {
    if (!raw || raw === 'transparent') return [0, 0, 0, 0];
    const m = /rgba?\\(\\s*([\\d.]+)[\\s,]+([\\d.]+)[\\s,]+([\\d.]+)(?:[\\s,/]+([\\d.]+))?\\s*\\)/.exec(raw);
    if (!m) return null;
    return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
  };
  const blend = (top, bottom) => {
    const a = top[3];
    return [
      top[0] * a + bottom[0] * (1 - a),
      top[1] * a + bottom[1] * (1 - a),
      top[2] * a + bottom[2] * (1 - a),
    ];
  };
  const toHex = (rgb) => '#' + rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('').toUpperCase();
  const relLum = (rgb) => {
    const lin = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
    return 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
  };
  const contrastRatio = (a, b) => {
    const l1 = relLum(a), l2 = relLum(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };
  const prefersDark = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches;
  const defaultCanvas = prefersDark ? [18, 18, 18] : [255, 255, 255];

  const effectiveBg = (el) => {
    const layers = [];
    for (let cur = el; cur && cur.nodeType === 1; cur = cur.parentElement) {
      const c = parseRgba(getComputedStyle(cur).backgroundColor);
      if (c && c[3] > 0) {
        layers.push(c);
        if (c[3] >= 0.999) break;
      }
    }
    let acc = defaultCanvas;
    for (let i = layers.length - 1; i >= 0; i--) acc = blend(layers[i], acc);
    return acc;
  };

  const contrastIssues = [];
  const seenContrast = new Set();
  if (document.body) {
    const walker = document.createTreeWalker(document.body, 4);
    for (let node; (node = walker.nextNode());) {
      const txt = (node.data || '').replace(/\\s+/g, ' ').trim();
      if (!txt) continue;
      const parent = node.parentElement;
      if (!parent) continue;
      const tag = parent.tagName.toLowerCase();
      if (tag === 'script' || tag === 'style' || tag === 'noscript' || tag === 'title' || tag === 'option') continue;
      if (isHidden(parent)) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const r = range.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;

      const cs = getComputedStyle(parent);
      const fgRgba = parseRgba(cs.color);
      if (!fgRgba) continue;
      const bg = effectiveBg(parent);
      const fg = fgRgba[3] < 0.999 ? blend(fgRgba, bg) : [fgRgba[0], fgRgba[1], fgRgba[2]];
      const fontSize = parseFloat(cs.fontSize) || 16;
      const weight = cs.fontWeight;
      const bold = weight === 'bold' || Number(weight) >= 700;
      const required = fontSize >= 24 || (fontSize >= 18.66 && bold) ? 3 : 4.5;
      const ratio = contrastRatio(fg, bg);
      if (ratio + 0.01 < required) {
        const fgHex = toHex(fg), bgHex = toHex(bg), marker = markerOf(parent);
        const key = (marker || txt.slice(0, 30)) + '|' + fgHex + '|' + bgHex;
        if (!seenContrast.has(key)) {
          seenContrast.add(key);
          contrastIssues.push({
            text: txt.slice(0, 80),
            fg: fgHex,
            bg: bgHex,
            ratio: Number(ratio.toFixed(2)),
            required,
            fontSize: Math.round(fontSize),
            bold,
            ...(marker ? { elMarker: marker } : {}),
          });
        }
      }
    }
  }

  const issueCount = (hasHorizontalOverflow ? 1 : 0) + buttonIssues.length + brokenImages.length + contrastIssues.length;
  return {
    viewportWidth,
    scrollWidth,
    horizontalOverflowPx,
    hasHorizontalOverflow,
    buttonIssues,
    brokenImages,
    contrastIssues,
    summary: { passed: issueCount === 0, issueCount },
  };
})()`;

/**
 * Inspects real rendered bounding boxes and computed styles on a Playwright page:
 * horizontal overflow, CTA button wrapping/truncation, 0x0 or failed images, and rendered contrast.
 */
export async function analyzeVisualMetrics(page: Page): Promise<VisualMetrics> {
  return page.evaluate<VisualMetrics>(METRICS_SCRIPT);
}

export interface CaptureVisualMetricsOptions {
  profileId?: string;
  width?: number;
  height?: number;
  dark?: boolean;
  assetResolver?: AssetResolver;
}

/** Loads HTML into Chromium (optionally through a client profile) and returns real rendered VisualMetrics. */
export async function captureVisualMetrics(html: string, opt: CaptureVisualMetricsOptions = {}): Promise<VisualMetrics> {
  let targetHtml = html;
  let width = opt.width ?? 800;
  let height = opt.height ?? 900;
  let dark = opt.dark ?? false;
  if (opt.profileId) {
    const p = getProfile(opt.profileId);
    targetHtml = applyProfile(html, opt.profileId).html;
    width = opt.width ?? p.viewport.width;
    height = opt.height ?? p.viewport.height;
    dark = opt.dark ?? (p.dark === 'author');
  }
  return withContext({ width, height, dark, ...(opt.assetResolver ? { assetResolver: opt.assetResolver } : {}) }, async (ctx) => {
    const page = await ctx.newPage();
    await page.setContent(targetHtml, { waitUntil: 'load', timeout: 15_000 });
    return analyzeVisualMetrics(page);
  });
}

export interface SignatureThreadShotOptions extends SignatureThreadOptions {
  width?: number;
  assetResolver?: AssetResolver;
}

/** Renders a signature thread simulation to a PNG screenshot along with its visual metrics. */
export async function renderSignatureThreadShot(sigHtml: string, compactHtml?: string, opts: SignatureThreadShotOptions = {}): Promise<{ png: Buffer; width: number; height: number; metrics: VisualMetrics }> {
  const html = renderSignatureThreadHtml(sigHtml, compactHtml, opts);
  const width = opts.width ?? 800;
  return withContext({ width, height: 900, dark: !!opts.dark, ...(opts.assetResolver ? { assetResolver: opts.assetResolver } : {}) }, async (ctx) => {
    const page = await ctx.newPage();
    await page.setContent(html, { waitUntil: 'load', timeout: 15_000 });
    const metrics = await analyzeVisualMetrics(page);
    const png = await page.screenshot({ fullPage: true, animations: 'disabled', timeout: 15_000 });
    return { png, width: png.readUInt32BE(16), height: png.readUInt32BE(20), metrics };
  });
}
