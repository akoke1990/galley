import {
  BrandBook,
  DarkModePalette,
  Hex,
  ModuleDef,
  h,
  p,
  type BrandBook as BrandBookType,
  type DarkModePalette as DarkModePaletteType,
  type ModuleDef as ModuleDefType,
  type Variation,
} from '@galley/ast';
import { contrast, luminance, parseColor } from '@galley/governance';
import { z } from 'zod';
import { LlmError, isSample, type LlmConfig } from './gateway.js';
import { sampleAnswer } from './sample.js';
import type { GuidelineItems } from './guidelines.js';
import { locate } from './review.js';
import { SOURCE_RULE, ask, fence, writerOf, type Writer } from './workspace.js';

export type StarterModuleKey = 'header' | 'hero' | 'body_letter' | 'callout_cta' | 'legal_footer';

export interface BootstrapInput {
  name?: string;
  websiteUrl?: string;
  /** Where the page came from in the end, when the address redirected. */
  pageUrl?: string;
  websiteHtml?: string;
  /** Why the address gave no page. */
  websiteProblem?: string;
  pastEmails?: { name: string; html: string }[];
  guidelineText?: string;
  signal?: AbortSignal;
}

export interface ExtractedColor {
  hex: string;
  count: number;
  role: 'ink' | 'surface' | 'accent' | 'neutral';
  luminance: number;
  saturation: number;
  suggestedName: string;
  /** The guidelines call it this, so nothing may rename it. */
  named?: true;
}

export interface ExtractedLogo {
  name: string;
  src: string;
  darkSrc?: string;
  width: number;
  height: number;
  /** False when the page did not give both sizes, so one here is a guess. */
  sized: boolean;
}

/** One value, one source, and the first place in that source where it turned up. */
export interface Sighting {
  kind: 'color' | 'font' | 'domain' | 'logo' | 'disclaimer' | 'rule';
  value: string;
  source: string;
  at: string;
}
type See = (kind: Sighting['kind'], value: string, at: string) => void;

export interface ExtractedSignals {
  inferredName: string;
  colors: ExtractedColor[];
  fonts: { heading?: string; body?: string; all: string[] };
  domains: string[];
  logos: ExtractedLogo[];
  disclaimers: { key: string; text: string; source: string }[];
  sampleCopy: string[];
  sightings: Sighting[];
}

/**
 * Where a proposed value came from. `read` was in a source, `typed` was entered by the person, `worked_out` was
 * calculated, `model` is the AI's suggestion, and `default` is Galley's own starting value.
 */
export interface Origin {
  kind: 'read' | 'typed' | 'worked_out' | 'model' | 'default';
  /** In words: the source and the place in it, or what the value was worked out from. */
  where?: string;
}

/** The Brand Book's shape with an origin in place of each value. Lists keep the Brand Book's order. */
export interface BrandOrigins {
  name: Origin;
  palette: Origin[];
  fonts: { heading: Origin; body: Origin };
  spacing: Origin;
  logos: Origin[];
  disclaimers: Origin[];
  prohibited: Origin[];
  allowedDomains: Origin[];
  voice: { description: Origin; maxExclamations: Origin; maxSentenceWords: Origin; avoidAllCaps: Origin; preferred: Origin[] };
  darkMode: Origin;
  emailWidth: Origin;
  /** The text in the locked footer. */
  legalLine: Origin;
}

/** What one source gave. */
export interface SourceReport {
  name: string;
  state: 'read' | 'nothing_found' | 'not_read';
  /** In words, such as "3 colors". */
  found: string[];
  /** Why it was not read, or why something is missing. */
  note?: string;
}

export interface BootstrapResult {
  brand: BrandBookType;
  /** Kept beside the brand, never inside it, because the brand is what gets saved. */
  origins: BrandOrigins;
  sources: SourceReport[];
  modules: ModuleDefType[];
  signals: ExtractedSignals;
  notes: string[];
  writer: Writer;
}

const WEBSITE = 'Website';
const GUIDELINES = 'Guideline notes';
const DEFAULT_SPACING = [8, 12, 16, 24, 32, 48];
const DEFAULT_HEADING_FONT = 'Georgia, serif';
const DEFAULT_BODY_FONT = 'Arial, Helvetica, sans-serif';
const SAFE_FONT_RE = /^[\p{L}\d][\p{L}\d -]{0,58}$/u;
const DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;

const IGNORED_DOMAINS = new Set([
  'w3.org',
  'schema.org',
  'fonts.googleapis.com',
  'fonts.gstatic.com',
  'use.typekit.net',
  'googletagmanager.com',
  'google-analytics.com',
  'doubleclick.net',
  'facebook.com',
  'instagram.com',
  'twitter.com',
  'x.com',
  'linkedin.com',
  'youtube.com',
  'youtu.be',
  'vimeo.com',
  'apple.com',
  'microsoft.com',
]);

const GENERIC_FONTS = new Set([
  'serif',
  'sans-serif',
  'monospace',
  'cursive',
  'fantasy',
  'system-ui',
  '-apple-system',
  'blinkmacsystemfont',
  'ui-sans-serif',
  'ui-serif',
  'ui-monospace',
  'inherit',
  'initial',
  'unset',
]);

const SERIF_HINTS = /\b(?:serif|georgia|garamond|times|merriweather|playfair|lora|baskerville|caslon|cambria|palatino|bodoni|eb garamond|crimson|source serif|pt serif|libre baskerville|fraunces|newsreader)\b/i;

const LEGAL_RE = /\b(?:confidential|unsubscribe|all rights reserved|investing involves|past performance|member finra|sipc|fdic|registered investment|privacy policy|terms (?:and|&) conditions|subject to (?:change|eligibility|approval)|not a guarantee|copyright|©|opt out|manage preferences|view in browser)\b/i;

// ---------- Color math & naming ----------

function rgbToHex(r: number, g: number, b: number): string {
  const c = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`.toUpperCase();
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let hDeg: number;
  if (max === rn) hDeg = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
  else if (max === gn) hDeg = ((bn - rn) / d + 2) * 60;
  else hDeg = ((rn - gn) / d + 4) * 60;
  return [hDeg, s, l];
}

function hslToHex(hDeg: number, s: number, l: number): string {
  const hNorm = (((hDeg % 360) + 360) % 360) / 360;
  const sClamped = Math.max(0, Math.min(1, s));
  const lClamped = Math.max(0, Math.min(1, l));
  if (sClamped === 0) {
    const v = Math.round(lClamped * 255);
    return rgbToHex(v, v, v);
  }
  const q = lClamped < 0.5 ? lClamped * (1 + sClamped) : lClamped + sClamped - lClamped * sClamped;
  const pVal = 2 * lClamped - q;
  const hue2rgb = (t: number) => {
    const tt = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
    if (tt < 1 / 6) return pVal + (q - pVal) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return pVal + (q - pVal) * (2 / 3 - tt) * 6;
    return pVal;
  };
  return rgbToHex(hue2rgb(hNorm + 1 / 3) * 255, hue2rgb(hNorm) * 255, hue2rgb(hNorm - 1 / 3) * 255);
}

function colorDistance(hexA: string, hexB: string): number {
  const a = parseColor(hexA), b = parseColor(hexB);
  if (!a || !b) return 999;
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function normalizeHex(raw: string): string | null {
  const s = raw.trim();
  const h6 = /^#([0-9a-f]{6})$/i.exec(s)?.[1];
  if (h6) return `#${h6.toUpperCase()}`;
  const h3 = /^#([0-9a-f]{3})$/i.exec(s)?.[1];
  if (h3) return `#${h3[0]}${h3[0]}${h3[1]}${h3[1]}${h3[2]}${h3[2]}`.toUpperCase();
  const rgb = /^rgba?\(\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})(?:\s*[,/]\s*([0-9.]+%?))?\s*\)$/i.exec(s);
  if (rgb) {
    if (rgb[4] !== undefined) {
      const alpha = rgb[4].endsWith('%') ? parseFloat(rgb[4]) / 100 : parseFloat(rgb[4]);
      if (Number.isFinite(alpha) && alpha <= 0.1) return null;
    }
    const r = Number(rgb[1]), g = Number(rgb[2]), b = Number(rgb[3]);
    if (r <= 255 && g <= 255 && b <= 255) return rgbToHex(r, g, b);
  }
  return null;
}

function cleanHintName(raw: string): string | null {
  const cleaned = raw
    .replace(/^--+/, '')
    .replace(/^(?:color|brand|theme|bg|background|text|fg|ui)[-_]/i, '')
    .replace(/[-_]+/g, ' ')
    .trim();
  if (!cleaned || cleaned.length < 2 || cleaned.length > 36 || /^\d+$/.test(cleaned)) return null;
  return cleaned
    .split(/\s+/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(' ');
}

/** Words that say what a color is for, not what it is called. */
const ROLE_WORD = /^(?:Primary|Secondary|Default|Base|Main|Color|Hex)$/i;
function nameHexColor(hex: string, hint?: string): string {
  const hinted = hint ? cleanHintName(hint) : null;
  if (hinted && !ROLE_WORD.test(hinted)) return hinted;
  const rgb = parseColor(hex);
  if (!rgb) return hex;
  const [hDeg, s, l] = rgbToHsl(rgb[0], rgb[1], rgb[2]);
  if (l >= 0.98) return 'White';
  if (l >= 0.93 && s < 0.25) return hDeg >= 25 && hDeg <= 65 ? 'Ivory' : 'Soft Surface';
  if (l <= 0.08) return 'Obsidian';
  if (s < 0.12) {
    if (l < 0.22) return 'Charcoal';
    if (l < 0.42) return 'Slate';
    if (l < 0.68) return 'Cool Gray';
    return 'Mist Gray';
  }
  if (hDeg < 15 || hDeg >= 345) return l < 0.35 ? 'Burgundy' : l > 0.65 ? 'Rose' : 'Crimson';
  if (hDeg < 38) return l < 0.38 ? 'Rust' : l > 0.65 ? 'Peach' : 'Coral';
  if (hDeg < 58) return l < 0.42 ? 'Ochre' : 'Gold';
  if (hDeg < 80) return l < 0.4 ? 'Olive' : 'Amber';
  if (hDeg < 160) return l < 0.3 ? 'Forest Green' : l > 0.62 ? 'Sage' : 'Emerald';
  if (hDeg < 195) return l < 0.32 ? 'Deep Teal' : 'Teal';
  if (hDeg < 225) return l < 0.26 ? 'Navy' : l > 0.62 ? 'Sky Blue' : 'Azure';
  if (hDeg < 252) return l < 0.28 ? 'Navy' : l > 0.62 ? 'Periwinkle' : 'Royal Blue';
  if (hDeg < 285) return l < 0.3 ? 'Indigo' : l > 0.65 ? 'Lavender' : 'Violet';
  if (hDeg < 325) return l < 0.32 ? 'Plum' : 'Magenta';
  return 'Berry';
}

function classifyColor(hex: string): { role: ExtractedColor['role']; lum: number; sat: number } {
  const rgb = parseColor(hex) ?? [15, 23, 42];
  const lum = luminance(rgb);
  const [, sat] = rgbToHsl(rgb[0], rgb[1], rgb[2]);
  const chroma = (Math.max(rgb[0], rgb[1], rgb[2]) - Math.min(rgb[0], rgb[1], rgb[2])) / 255;
  if (lum >= 0.78 && (sat <= 0.35 || chroma <= 0.12)) return { role: 'surface', lum, sat };
  if (lum <= 0.14) return { role: 'ink', lum, sat };
  if (sat > 0.22 && chroma > 0.12 && lum > 0.03 && lum < 0.85) return { role: 'accent', lum, sat };
  return { role: 'neutral', lum, sat };
}

/**
 * Derives a WCAG AA/AAA-compliant dark-mode palette pair from light-mode brand colors.
 * Ensures text >= 7:1, mutedText >= 4.5:1, accent >= 4.5:1 on surface, and accentText >= 4.5:1 on accent.
 */
export function deriveDarkModePalette(input: { ink: string; surface: string; accent: string; muted?: string }): DarkModePaletteType {
  const inkRgb = parseColor(input.ink) ?? [15, 23, 42];
  const [inkH, inkS] = rgbToHsl(inkRgb[0], inkRgb[1], inkRgb[2]);
  const tintS = Math.min(0.32, Math.max(0.08, inkS * 0.45));

  const pageBackground = hslToHex(inkH, tintS, 0.07);
  const surface = hslToHex(inkH, tintS, 0.12);
  const text = '#F8FAFC';
  const mutedText = '#CBD5E1';

  const accRgb = parseColor(input.accent) ?? [29, 78, 216];
  const [accH, accS, accL] = rgbToHsl(accRgb[0], accRgb[1], accRgb[2]);
  const targetSat = Math.max(0.45, Math.min(0.85, accS < 0.2 ? 0.55 : accS));

  let accent = input.accent.toUpperCase();
  let accentText = '#0B1120';

  const fitsBoth = (cand: string): { ok: boolean; fg: string } => {
    const onSurface = contrast(cand, surface) ?? 0;
    const onPage = contrast(cand, pageBackground) ?? 0;
    if (onSurface < 4.5 || onPage < 4.5) return { ok: false, fg: '#0B1120' };
    const darkFg = contrast('#0B1120', cand) ?? 0;
    const lightFg = contrast('#FFFFFF', cand) ?? 0;
    if (darkFg >= 4.5 && darkFg >= lightFg) return { ok: true, fg: '#0B1120' };
    if (lightFg >= 4.5) return { ok: true, fg: '#FFFFFF' };
    return { ok: false, fg: darkFg >= lightFg ? '#0B1120' : '#FFFFFF' };
  };

  const initial = fitsBoth(accent);
  if (initial.ok) {
    accentText = initial.fg;
  } else {
    let found = false;
    // Try lifting lightness incrementally to reach AA against dark surface AND AA button text contrast.
    for (let step = 0; step <= 40; step++) {
      const l = Math.min(0.84, Math.max(0.48, accL) + step * 0.01);
      const cand = hslToHex(accH, targetSat, l);
      const check = fitsBoth(cand);
      if (check.ok) {
        accent = cand;
        accentText = check.fg;
        found = true;
        break;
      }
    }
    if (!found) {
      accent = hslToHex(accH, Math.min(0.75, targetSat), 0.72);
      accentText = (contrast('#0B1120', accent) ?? 0) >= (contrast('#FFFFFF', accent) ?? 0) ? '#0B1120' : '#FFFFFF';
    }
  }

  return DarkModePalette.parse({ pageBackground, surface, text, mutedText, accent, accentText });
}

// ---------- HTML & CSS extraction helpers ----------

function stripScripts(html: string): string {
  return html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ');
}

function htmlToPlain(html: string): string {
  return stripScripts(html)
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6]|section|article|footer|header)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&copy;/gi, '©')
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

function attrOf(tag: string, name: string): string | undefined {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  return (m?.[1] ?? m?.[2] ?? m?.[3])?.trim();
}

function normalizeDomain(host: string): string | null {
  const clean = host.trim().toLowerCase().replace(/^\.+|\.+$/g, '').replace(/^www\./, '');
  if (!clean || !DOMAIN_RE.test(clean)) return null;
  return clean;
}

function domainOf(url?: string): string | null {
  try {
    return url ? normalizeDomain(new URL(url).hostname) : null;
  } catch {
    return null;
  }
}

function isIgnoredDomain(domain: string): boolean {
  return IGNORED_DOMAINS.has(domain) || [...IGNORED_DOMAINS].some((d) => domain.endsWith(`.${d}`));
}

function resolveHttpsUrl(raw: string, baseUrl?: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('javascript:') || trimmed.startsWith('cid:')) return null;
  try {
    const u = baseUrl ? new URL(trimmed, baseUrl) : new URL(trimmed);
    if (u.protocol !== 'https:') return null;
    return u.toString();
  } catch {
    return null;
  }
}

function cleanFontFamily(raw: string): string | null {
  const parts = raw
    .replace(/!important/gi, '')
    .split(',')
    .map((pItem) => pItem.trim().replace(/^["']|["']$/g, '').trim())
    .filter((pItem) => pItem.length > 0 && SAFE_FONT_RE.test(pItem));
  const primary = parts.find((f) => !GENERIC_FONTS.has(f.toLowerCase()));
  if (!primary) return null;
  const formatted = /\s|\d/.test(primary) ? `"${primary}"` : primary;
  const hasSerif = parts.some((f) => f.toLowerCase() === 'serif') || SERIF_HINTS.test(primary);
  const hasSans = parts.some((f) => f.toLowerCase() === 'sans-serif');
  const fallback = hasSerif && !hasSans ? DEFAULT_HEADING_FONT : DEFAULT_BODY_FONT;
  if (fallback.toLowerCase().startsWith(primary.toLowerCase())) return fallback;
  return `${formatted}, ${fallback}`;
}

function extractFontsFromHtml(html: string, see: See): { heading: string[]; body: string[]; all: string[] } {
  const heading: string[] = [];
  const body: string[] = [];
  const all: string[] = [];
  const clean = stripScripts(html);

  const pushUnique = (arr: string[], val: string | null) => {
    if (val && !arr.some((x) => x.toLowerCase() === val.toLowerCase())) arr.push(val);
  };

  // Google Fonts links
  for (const m of clean.matchAll(/fonts\.googleapis\.com\/css2?\?([^"'\s>]+)/gi)) {
    const query = m[1] ?? '';
    for (const fam of query.matchAll(/family=([^&:"';]+)/gi)) {
      const decoded = decodeURIComponent((fam[1] ?? '').replace(/\+/g, ' ')).split(':')[0] ?? '';
      const cleaned = cleanFontFamily(decoded);
      pushUnique(all, cleaned);
      if (cleaned) {
        see('font', cleaned, 'a Google Fonts link');
        if (SERIF_HINTS.test(decoded)) pushUnique(heading, cleaned);
        else pushUnique(body, cleaned);
      }
    }
  }

  // <style> blocks with selectors
  for (const styleMatch of clean.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
    const css = styleMatch[1] ?? '';
    for (const rule of css.matchAll(/([^{}@]+)\{([^{}]+)\}/g)) {
      const selector = (rule[1] ?? '').toLowerCase();
      const decls = rule[2] ?? '';
      for (const fm of decls.matchAll(/font-family\s*:\s*([^;}\n]+)/gi)) {
        const cleaned = cleanFontFamily(fm[1] ?? '');
        if (!cleaned) continue;
        see('font', cleaned, short(selector.replace(/\s+/g, ' ').trim(), 40));
        pushUnique(all, cleaned);
        if (/\b(?:h[1-3]|\.heading|\.headline|\.title|\.display)\b/.test(selector)) pushUnique(heading, cleaned);
        if (/\b(?:body|html|p|td|\.body|\.copy)\b/.test(selector)) pushUnique(body, cleaned);
      }
    }
  }

  // Inline styles on headings vs body elements
  for (const m of clean.matchAll(/<(h[1-3]|p|td|body|div|span)\b([^>]*)>/gi)) {
    const tag = (m[1] ?? '').toLowerCase();
    const attrs = m[2] ?? '';
    const style = attrOf(`<${tag} ${attrs}>`, 'style');
    if (!style) continue;
    const fm = /font-family\s*:\s*([^;]+)/i.exec(style);
    if (!fm?.[1]) continue;
    const cleaned = cleanFontFamily(fm[1]);
    if (!cleaned) continue;
    see('font', cleaned, `<${tag}>`);
    pushUnique(all, cleaned);
    if (tag.startsWith('h')) pushUnique(heading, cleaned);
    else if (tag === 'body' || tag === 'p' || tag === 'td') pushUnique(body, cleaned);
  }

  return { heading, body, all };
}

function extractColorsFromSource(
  html: string,
  counts: Map<string, { count: number; hint?: string }>,
  weightBoost: number,
  see: See,
): void {
  const clean = stripScripts(html);
  const record = (raw: string, weight: number, at: string, hint?: string) => {
    const hex = normalizeHex(raw);
    if (!hex) return;
    see('color', hex, at);
    const existing = counts.get(hex);
    if (existing) {
      existing.count += weight;
      if (!existing.hint && hint) existing.hint = hint;
    } else {
      counts.set(hex, { count: weight, ...(hint ? { hint } : {}) });
    }
  };

  // CSS custom properties (high signal + semantic naming hint)
  for (const m of clean.matchAll(/(--[a-z0-9_-]{2,40})\s*:\s*(#[0-9a-f]{3,6}\b|rgba?\([^)]+\))/gi)) {
    record(m[2]!, 4 * weightBoost, m[1]!, m[1]!);
  }

  // Explicit CSS color properties
  for (const m of clean.matchAll(/(background-color|background|color|border-color|border-top-color|border-left-color|border|outline|fill|stroke)\s*:\s*([^;}"'\n]+)/gi)) {
    const value = m[2] ?? '';
    for (const c of value.matchAll(/#[0-9a-f]{6}\b|#[0-9a-f]{3}\b|rgba?\(\s*\d{1,3}\s*[,\s]\s*\d{1,3}\s*[,\s]\s*\d{1,3}(?:\s*[,/]\s*[0-9.]+%?)?\s*\)/gi)) {
      record(c[0], 2 * weightBoost, m[1]!.toLowerCase());
    }
  }

  // Legacy HTML email bgcolor="..." attributes
  for (const m of clean.matchAll(/\bbgcolor\s*=\s*["']?(#[0-9a-f]{3,6})["']?/gi)) {
    record(m[1]!, 2 * weightBoost, 'bgcolor');
  }
}

function extractLogosFromHtml(html: string, baseUrl?: string): ExtractedLogo[] {
  const clean = stripScripts(html);
  const candidates: (ExtractedLogo & { score: number; isDark: boolean })[] = [];

  for (const m of clean.matchAll(/<img\b[^>]*>/gi)) {
    const tag = m[0];
    const rawSrc = attrOf(tag, 'src');
    if (!rawSrc) continue;
    const src = resolveHttpsUrl(rawSrc, baseUrl);
    if (!src) continue;
    const alt = attrOf(tag, 'alt') ?? '';
    const cls = attrOf(tag, 'class') ?? '';
    const id = attrOf(tag, 'id') ?? '';
    const haystack = `${src} ${alt} ${cls} ${id}`.toLowerCase();

    let score = 0;
    if (/\blogo\b|wordmark|brand[-_]?mark/.test(haystack)) score += 5;
    if (/header|nav|navbar/.test(haystack)) score += 2;
    if (/tracking|pixel|spacer|beacon|1x1|avatar|icon|social/.test(haystack)) score -= 6;

    const style = attrOf(tag, 'style') ?? '';
    const wRaw = attrOf(tag, 'width') ?? /\bwidth\s*:\s*(\d+)px/i.exec(style)?.[1];
    const hRaw = attrOf(tag, 'height') ?? /\bheight\s*:\s*(\d+)px/i.exec(style)?.[1];
    const width = wRaw ? parseInt(wRaw, 10) : 160;
    const height = hRaw ? parseInt(hRaw, 10) : 40;
    if (Number.isFinite(width) && width <= 4) continue; // tracking pixel
    if (Number.isFinite(height) && height <= 4) continue;
    if (score <= 0) continue;

    const isDark = /\b(?:dark|white|inverse|light[-_]?text|reversed|mono[-_]?white)\b/i.test(haystack);
    candidates.push({
      name: alt.trim() || (isDark ? 'Logo (Dark Mode)' : 'Primary Logo'),
      src,
      width: Number.isFinite(width) && width > 0 ? Math.min(600, width) : 160,
      height: Number.isFinite(height) && height > 0 ? Math.min(240, height) : 40,
      sized: !!wRaw && !!hRaw,
      score,
      isDark,
    });
  }

  candidates.sort((a, b) => b.score - a.score);
  const light = candidates.find((c) => !c.isDark) ?? candidates[0];
  if (!light) return [];
  const dark = candidates.find((c) => c.isDark && c.src !== light.src);
  return [{
    name: light.name.slice(0, 80),
    src: light.src,
    ...(dark ? { darkSrc: dark.src } : {}),
    width: light.width,
    height: light.height,
    sized: light.sized,
  }];
}

function extractDisclaimersFromHtml(html: string, source: string, see: See): { key: string; text: string; source: string }[] {
  const clean = stripScripts(html);
  const found: { key: string; text: string; source: string }[] = [];
  const seen = new Set<string>();
  const add = (rawText: string, at: string) => {
    const text = rawText.replace(/\s+/g, ' ').trim();
    if (text.length < 24 || text.length > 900) return;
    if (!LEGAL_RE.test(text)) return;
    const norm = text.toLowerCase();
    if (seen.has(norm)) return;
    seen.add(norm);
    const key = /investing|finra|sipc|risk|past performance/i.test(text)
      ? 'investment_risk'
      : /confidential|privileged/i.test(text)
        ? 'confidentiality'
        : /copyright|©|all rights reserved/i.test(text)
          ? 'copyright'
          : `legal_${found.length + 1}`;
    see('disclaimer', text, at);
    found.push({ key, text, source });
  };

  // Explicit <footer>, <small>, or disclaimer/legal blocks
  for (const m of clean.matchAll(/<(footer|small|p|div|td)\b([^>]*)>([\s\S]*?)<\/\1>/gi)) {
    const tag = (m[1] ?? '').toLowerCase();
    const attrs = (m[2] ?? '').toLowerCase();
    const inner = htmlToPlain(m[3] ?? '');
    if (tag === 'footer' || tag === 'small' || /footer|legal|disclaimer|disclosure|fine[-_]?print/.test(attrs)) {
      for (const line of inner.split('\n')) add(line, tag === 'footer' ? 'the footer' : 'the small print');
    }
  }

  // Fallback: last lines of email plain text that match legal terms
  if (!found.length) {
    const lines = htmlToPlain(clean).split('\n').slice(-10);
    for (const line of lines) add(line, 'the last lines');
  }
  return found.slice(0, 3);
}

const short = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
const quoted = (line: string) => `“${short(line.trim(), 80)}”`;

/** A value and where it came from, kept together until the Brand Book is built. */
interface Kept<T> { value: T; origin: Origin }

function inferBrandName(input: BootstrapInput): Kept<string> {
  if (input.name?.trim()) return { value: input.name.trim().slice(0, 80), origin: { kind: 'typed' } };
  if (input.websiteHtml) {
    const og = /<meta\b[^>]*property\s*=\s*["']og:site_name["'][^>]*content\s*=\s*["']([^"']+)["']/i.exec(input.websiteHtml)?.[1]
      ?? /<meta\b[^>]*content\s*=\s*["']([^"']+)["'][^>]*property\s*=\s*["']og:site_name["']/i.exec(input.websiteHtml)?.[1];
    if (og?.trim()) return { value: og.trim().slice(0, 80), origin: { kind: 'read', where: `${WEBSITE} (og:site_name)` } };

    const title = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(input.websiteHtml)?.[1];
    if (title?.trim()) {
      const cleaned = htmlToPlain(title);
      const segments = cleaned.split(/\s*[|—–:-]\s*/).map((s) => s.trim()).filter(Boolean);
      const best = segments.find((s) => s.length >= 2 && s.length <= 36) ?? segments[0];
      if (best) return { value: best.slice(0, 80), origin: { kind: 'read', where: `${WEBSITE} (the page title)` } };
    }
  }
  if (input.websiteUrl) {
    try {
      const host = new URL(input.websiteUrl).hostname.replace(/^www\./i, '');
      const label = host.split('.')[0] ?? '';
      if (label) {
        const value = label
          .split(/[-_]+/)
          .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
          .join(' ');
        return { value, origin: { kind: 'worked_out', where: 'from the web address' } };
      }
    } catch { /* ignore invalid url */ }
  }
  return { value: 'Your Brand', origin: { kind: 'default' } };
}

/** Rules a guideline states outright, found without a model. */
const statedRules = (text?: string): GuidelineItems['items'] => (text?.trim() ? (sampleAnswer({ task: 'guidelines', text }) as GuidelineItems).items : []);

/**
 * Deterministic analyzer for website HTML, past email HTML, and brand guideline text.
 * Runs in both sample mode and as grounded pre-extraction before invoking a live LLM.
 */
export function analyzeBrandSources(input: BootstrapInput): ExtractedSignals {
  const inferredName = inferBrandName(input).value;
  const sightings: Sighting[] = [];
  const known = new Set<string>();
  const sees = (source: string): See => (kind, value, at) => {
    const key = JSON.stringify([source, kind, value]);
    if (known.has(key)) return;
    known.add(key);
    sightings.push({ kind, value, source, at });
  };
  const colorCounts = new Map<string, { count: number; hint?: string; named?: string }>();
  const domains = new Set<string>();
  const logos: ExtractedLogo[] = [];
  const disclaimers: { key: string; text: string; source: string }[] = [];
  const sampleCopy: string[] = [];
  const headingFonts: string[] = [];
  const bodyFonts: string[] = [];
  const allFonts: string[] = [];

  const typed = domainOf(input.websiteUrl);
  if (typed) domains.add(typed);
  const landed = domainOf(input.pageUrl);
  if (landed && landed !== typed) {
    domains.add(landed);
    sees(WEBSITE)('domain', landed, 'where the address leads');
  }

  const processHtml = (html: string, source: string, weight: number, baseUrl?: string) => {
    const see = sees(source);
    extractColorsFromSource(html, colorCounts, weight, see);
    const fonts = extractFontsFromHtml(html, see);
    for (const f of fonts.heading) if (!headingFonts.includes(f)) headingFonts.push(f);
    for (const f of fonts.body) if (!bodyFonts.includes(f)) bodyFonts.push(f);
    for (const f of fonts.all) if (!allFonts.includes(f)) allFonts.push(f);

    for (const logo of extractLogosFromHtml(html, baseUrl)) {
      see('logo', logo.src, 'a picture');
      if (!logos.some((l) => l.src === logo.src)) logos.push(logo);
    }

    const clean = stripScripts(html);
    for (const m of clean.matchAll(/\b(href|src)\s*=\s*["'](https:\/\/[^"'\s>]+)["']/gi)) {
      const d = domainOf(m[2]);
      if (!d || isIgnoredDomain(d)) continue;
      domains.add(d);
      see('domain', d, m[1]!.toLowerCase() === 'href' ? 'a link' : 'a picture');
    }

    for (const disc of extractDisclaimersFromHtml(html, source, see)) {
      if (!disclaimers.some((x) => x.text.toLowerCase() === disc.text.toLowerCase())) {
        disclaimers.push(disc);
      }
    }

    const plainLines = htmlToPlain(html)
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length >= 16 && l.length <= 280 && !LEGAL_RE.test(l));
    for (const line of plainLines.slice(0, 6)) {
      if (sampleCopy.length < 18 && !sampleCopy.includes(line)) sampleCopy.push(line);
    }
  };

  if (input.websiteHtml) processHtml(input.websiteHtml, WEBSITE, 2, input.pageUrl ?? input.websiteUrl);
  for (const email of input.pastEmails ?? []) {
    processHtml(email.html, email.name, 1, input.websiteUrl);
  }

  // Also mine colors, fonts, and disclaimers from guidelineText deterministically
  if (input.guidelineText?.trim()) {
    const see = sees(GUIDELINES);
    for (const item of statedRules(input.guidelineText)) {
      if (item.field === 'palette') {
        const hex = normalizeHex(item.value);
        if (hex) {
          see('color', hex, quoted(item.quote));
          const cur = colorCounts.get(hex), name = item.name.trim().slice(0, 60);
          colorCounts.set(hex, { count: (cur?.count ?? 0) + 6, hint: item.name || cur?.hint, ...(name && !ROLE_WORD.test(name) ? { named: name } : {}) });
        }
      } else if (item.field === 'font_heading') {
        const f = cleanFontFamily(item.value);
        if (f) { see('font', f, quoted(item.quote)); headingFonts.unshift(f); if (!allFonts.includes(f)) allFonts.push(f); }
      } else if (item.field === 'font_body') {
        const f = cleanFontFamily(item.value);
        if (f) { see('font', f, quoted(item.quote)); bodyFonts.unshift(f); if (!allFonts.includes(f)) allFonts.push(f); }
      } else if (item.field !== 'disclaimer') {
        see('rule', `${item.field}:${item.name}:${item.value}`, quoted(item.quote));
      } else if (item.value.length >= 12) {
        see('disclaimer', item.value, quoted(item.quote));
        disclaimers.unshift({ key: (item.name || 'guideline_legal').toLowerCase().replace(/[^a-z0-9_]+/g, '_').slice(0, 40) || 'legal', text: item.value, source: 'guideline' });
      }
    }
    // Also grab raw hex codes mentioned in guidelines
    for (const m of input.guidelineText.matchAll(/#([0-9a-f]{6})\b/gi)) {
      const hex = `#${m[1]!.toUpperCase()}`;
      see('color', hex, hex);
      if (!colorCounts.has(hex)) colorCounts.set(hex, { count: 4 });
    }
  }

  // Make sure logo domains are in allowedDomains
  for (const d of logos.flatMap((logo) => [domainOf(logo.src), domainOf(logo.darkSrc)])) {
    if (!d) continue;
    domains.add(d);
    // An address written without its host, such as "/logo.png", is on the site itself.
    if (d !== typed && !sightings.some((x) => x.kind === 'domain' && x.value === d)) sees(WEBSITE)('domain', d, 'the logo');
  }

  const colors: ExtractedColor[] = [...colorCounts.entries()]
    .map(([hex, info]) => {
      const { role, lum, sat } = classifyColor(hex);
      return {
        hex,
        count: info.count,
        role,
        luminance: Number(lum.toFixed(4)),
        saturation: Number(sat.toFixed(4)),
        suggestedName: info.named ?? nameHexColor(hex, info.hint),
        ...(info.named ? { named: true as const } : {}),
      };
    })
    .sort((a, b) => b.count - a.count);

  return {
    inferredName,
    colors,
    fonts: {
      heading: headingFonts[0] ?? allFonts[0],
      body: bodyFonts[0] ?? allFonts.find((f) => f !== headingFonts[0]) ?? allFonts[0],
      all: allFonts.slice(0, 8),
    },
    domains: [...domains].slice(0, 12),
    logos: logos.slice(0, 4),
    disclaimers: disclaimers.slice(0, 4),
    sampleCopy,
    sightings,
  };
}

function buildPaletteFromSignals(signals: ExtractedSignals): {
  palette: { name: string; hex: string }[];
  ink: string;
  surface: string;
  softSurface: string;
  accent: string;
  muted: string;
} {
  const picked: { name: string; hex: string }[] = [];
  const usedNames = new Set<string>();
  const addColor = (hex: string, preferredName: string) => {
    const upper = hex.toUpperCase();
    if (picked.some((c) => c.hex === upper)) return upper;
    let name = preferredName.trim() || upper;
    let n = 2;
    while (usedNames.has(name.toLowerCase())) name = `${preferredName} ${n++}`;
    usedNames.add(name.toLowerCase());
    picked.push({ name, hex: upper });
    return upper;
  };

  const inks = signals.colors.filter((c) => c.role === 'ink');
  const accents = signals.colors.filter((c) => c.role === 'accent');
  const surfaces = signals.colors.filter((c) => c.role === 'surface');
  const neutrals = signals.colors.filter((c) => c.role === 'neutral');

  const ink = addColor(inks[0]?.hex ?? '#0F172A', inks[0]?.suggestedName ?? 'Ink');
  const accent = addColor(accents[0]?.hex ?? '#1D4ED8', accents[0]?.suggestedName ?? 'Brand Accent');
  const secondaryAccent = accents.find((c) => colorDistance(c.hex, accent) >= 48 && colorDistance(c.hex, ink) >= 36);
  if (secondaryAccent) addColor(secondaryAccent.hex, secondaryAccent.suggestedName);

  const surface = addColor('#FFFFFF', 'White');
  const extractedSoft = surfaces.find((c) => c.hex !== '#FFFFFF' && colorDistance(c.hex, '#FFFFFF') >= 6);
  const softSurface = addColor(extractedSoft?.hex ?? '#F8FAFC', extractedSoft?.suggestedName ?? 'Soft Surface');

  const extractedMuted = neutrals.find((c) => colorDistance(c.hex, ink) >= 35 && colorDistance(c.hex, surface) >= 45);
  const muted = addColor(extractedMuted?.hex ?? '#475569', extractedMuted?.suggestedName ?? 'Slate');

  // Include up to 2 extra high-frequency distinct colors
  for (const c of signals.colors) {
    if (picked.length >= 8) break;
    if (picked.every((x) => colorDistance(x.hex, c.hex) >= 36)) {
      addColor(c.hex, c.suggestedName);
    }
  }

  return { palette: picked, ink, surface, softSurface, accent, muted };
}

function bestTextOn(bgHex: string, lightHex: string, darkHex: string): string {
  const cLight = contrast(lightHex, bgHex) ?? 0;
  const cDark = contrast(darkHex, bgHex) ?? 0;
  return cLight >= cDark ? lightHex : darkHex;
}

/**
 * Fills Galley's own five starter layouts (`header`, `hero`, `body_letter`, `callout_cta`, `legal_footer`) with a
 * Brand Book's colors, logo, first domain and first legal line. The same Brand Book always gives the same modules.
 */
export function buildStarterModules(
  brand: BrandBookType,
  rationales: Partial<Record<StarterModuleKey, string>> = {},
): ModuleDefType[] {
  const paletteHexes = brand.palette.map((c) => c.hex);
  const byLum = [...brand.palette].sort((a, b) => (luminance(parseColor(a.hex) ?? [0, 0, 0])) - (luminance(parseColor(b.hex) ?? [0, 0, 0])));
  const ink = byLum[0]?.hex ?? '#0F172A';
  const white = brand.palette.find((c) => c.hex.toUpperCase() === '#FFFFFF')?.hex ?? byLum.at(-1)?.hex ?? '#FFFFFF';
  const softSurface = brand.palette.find((c) => c.hex !== white && luminance(parseColor(c.hex) ?? [0, 0, 0]) >= 0.78)?.hex ?? white;
  const accent = brand.palette.find((c) => {
    const rgb = parseColor(c.hex);
    if (!rgb) return false;
    const [, s] = rgbToHsl(rgb[0], rgb[1], rgb[2]);
    return c.hex !== ink && c.hex !== white && s > 0.2;
  })?.hex ?? brand.palette[1]?.hex ?? ink;
  const muted = brand.palette.find((c) => c.hex !== ink && c.hex !== white && c.hex !== accent && c.hex !== softSurface)?.hex ?? ink;

  const ctaText = bestTextOn(accent, white, ink);
  const primaryDomain = brand.allowedDomains[0] ?? 'example.com';
  const primaryUrl = `https://${primaryDomain}`;
  const spacerHeight = brand.spacing.includes(16) ? 16 : (brand.spacing[0] ?? 16);
  const primaryLogo = brand.logos[0];
  const primaryDisclaimer = brand.disclaimers[0]?.text
    ?? `© ${new Date().getUTCFullYear()} ${brand.name}. All rights reserved. You are receiving this message because you opted in to updates from ${brand.name}.`;

  const darkVariationKeys = brand.variations.map((v) => v.key);
  const textColors = [...new Set([ink, muted, accent, white].filter((x) => paletteHexes.includes(x)))];
  const ctaBackgrounds = [...new Set([accent, ink].filter((x) => paletteHexes.includes(x)))];
  const ctaTextColors = [...new Set([ctaText, white, ink].filter((x) => paletteHexes.includes(x)))];
  const heroBackgrounds = [...new Set([white, softSurface, ink].filter((x) => paletteHexes.includes(x)))];

  const heroHeadline = `What is next from ${brand.name}`.length <= 65 ? `What is next from ${brand.name}` : 'Your latest update';
  const heroCtaLabel = `Explore ${brand.name}`.length <= 28 ? `Explore ${brand.name}` : 'Explore updates';

  const rawModules: ModuleDefType[] = [
    ModuleDef.parse({
      key: 'header',
      name: 'Brand Header',
      category: 'header',
      rationale: rationales.header ?? `The ${brand.name} name or logo with a thin accent line. Locked.`,
      role: 'header',
      channels: ['email', 'landing_page'],
      version: 1,
      updatePolicy: 'mandatory',
      style: { background: white, paddingY: 16, paddingX: 24 },
      variations: darkVariationKeys,
      rows: [{
        columns: [{
          width: 100,
          elements: [
            primaryLogo
              ? {
                  id: 1,
                  type: 'image',
                  name: 'Brand logo',
                  src: primaryLogo.src,
                  alt: `${brand.name} logo`,
                  width: primaryLogo.width,
                  height: primaryLogo.height,
                  url: primaryUrl,
                  style: { align: 'left' },
                  guardrails: { locked: true, requireAlt: true },
                }
              : {
                  id: 1,
                  type: 'text',
                  name: 'Brand wordmark',
                  content: [h(2, brand.name)],
                  style: { color: ink, fontSize: 20, align: 'left' },
                  guardrails: { locked: true },
                },
            {
              id: 2,
              type: 'divider',
              name: 'Header accent rule',
              style: { color: accent, thickness: 2 },
              guardrails: { locked: true },
            },
          ],
        }],
      }],
    }),

    ModuleDef.parse({
      key: 'hero',
      name: 'Hero Banner',
      category: 'opening',
      rationale: rationales.hero ?? 'Opens a campaign with a headline, a short introduction and one button.',
      role: 'content',
      channels: ['email', 'landing_page'],
      version: 1,
      updatePolicy: 'optional',
      style: { background: white, paddingY: 32, paddingX: 24 },
      backgrounds: heroBackgrounds,
      variations: darkVariationKeys,
      rows: [{
        columns: [{
          width: 100,
          elements: [
            {
              id: 1,
              type: 'text',
              name: 'Headline',
              content: [h(1, heroHeadline)],
              style: { color: ink, fontSize: 28, lineHeight: 1.25 },
              guardrails: { maxChars: 65, colors: textColors, fontSizes: [24, 28, 32] },
            },
            {
              id: 2,
              type: 'text',
              name: 'Lead copy',
              content: [p(`Share one clear message with your audience, grounded in your brief and ${brand.name} voice guidelines.`)],
              style: { color: muted, fontSize: 16, lineHeight: 1.5 },
              guardrails: { maxChars: 240, colors: textColors, fontSizes: [14, 16, 18] },
            },
            {
              id: 3,
              type: 'button',
              name: 'Primary CTA',
              label: heroCtaLabel,
              url: primaryUrl,
              style: { background: accent, color: ctaText, fontSize: 15, radius: 6 },
              guardrails: { maxChars: 28, backgrounds: ctaBackgrounds, colors: ctaTextColors },
            },
          ],
        }],
      }],
    }),

    ModuleDef.parse({
      key: 'body_letter',
      name: 'Editorial Body',
      category: 'editorial',
      rationale: rationales.body_letter ?? 'A heading and body copy for announcements and letters.',
      role: 'content',
      channels: ['email', 'landing_page'],
      version: 1,
      updatePolicy: 'optional',
      style: { background: white, paddingY: 24, paddingX: 24 },
      backgrounds: [...new Set([white, softSurface])],
      variations: darkVariationKeys,
      rows: [{
        columns: [{
          width: 100,
          elements: [
            {
              id: 1,
              type: 'text',
              name: 'Section heading',
              content: [h(2, 'Key highlights for your team')],
              style: { color: ink, fontSize: 22, lineHeight: 1.3 },
              guardrails: { maxChars: 80, colors: textColors, fontSizes: [18, 22, 24] },
            },
            {
              id: 2,
              type: 'text',
              name: 'Body copy',
              content: [
                p('Hello {{first_name|there}},'),
                p('Use this editorial section to explain the details clearly, keep paragraphs scannable, and highlight what matters most to the reader.'),
              ],
              style: { color: ink, fontSize: 15, lineHeight: 1.6 },
              guardrails: { maxChars: 1200, colors: textColors, fontSizes: [14, 15, 16] },
            },
            {
              id: 3,
              type: 'spacer',
              name: 'Section spacer',
              height: spacerHeight,
              guardrails: {},
            },
            {
              id: 4,
              type: 'divider',
              name: 'Section divider',
              style: { color: muted, thickness: 1 },
              guardrails: {},
            },
          ],
        }],
      }],
    }),

    ModuleDef.parse({
      key: 'callout_cta',
      name: 'Callout & CTA',
      category: 'conversion',
      rationale: rationales.callout_cta ?? 'One figure or date in a card, with a button.',
      role: 'content',
      channels: ['email', 'landing_page'],
      version: 1,
      updatePolicy: 'optional',
      style: { background: softSurface, paddingY: 24, paddingX: 24 },
      backgrounds: [...new Set([softSurface, white])],
      variations: darkVariationKeys,
      rows: [{
        columns: [{
          width: 100,
          elements: [
            {
              id: 1,
              type: 'callout',
              name: 'Spotlight card',
              eyebrow: 'Key highlight',
              metric: 'Your figure',
              body: 'Put one checked figure, date or milestone here, and say what it means.',
              style: { background: white, accentColor: accent, color: ink, radius: 8, fontSize: 15 },
              guardrails: { maxChars: 220, colors: textColors, backgrounds: [...new Set([white, softSurface])] },
            },
            {
              id: 2,
              type: 'button',
              name: 'Callout button',
              label: 'Review your details',
              url: primaryUrl,
              style: { background: accent, color: ctaText, fontSize: 15, radius: 6 },
              guardrails: { maxChars: 28, backgrounds: ctaBackgrounds, colors: ctaTextColors },
            },
          ],
        }],
      }],
    }),

    ModuleDef.parse({
      key: 'legal_footer',
      name: 'Legal Footer',
      category: 'legal',
      rationale: rationales.legal_footer ?? 'The legal line and the unsubscribe link. Locked.',
      role: 'footer',
      channels: ['email', 'landing_page'],
      version: 1,
      updatePolicy: 'mandatory',
      style: { background: softSurface, paddingY: 20, paddingX: 24 },
      variations: darkVariationKeys,
      rows: [{
        columns: [{
          width: 100,
          elements: [
            {
              id: 1,
              type: 'divider',
              name: 'Footer divider',
              style: { color: muted, thickness: 1 },
              guardrails: { locked: true },
            },
            {
              id: 2,
              type: 'text',
              name: 'Legal disclosure',
              content: [p(primaryDisclaimer)],
              style: { color: muted, fontSize: 12, lineHeight: 1.5 },
              guardrails: { locked: true },
            },
            {
              id: 3,
              type: 'text',
              name: 'Unsubscribe notice',
              content: [{
                type: 'paragraph',
                runs: [
                  { text: `${brand.name} · ` },
                  { text: 'Unsubscribe', link: { url: '{{system.unsubscribe}}' } },
                ],
              }],
              style: { color: muted, fontSize: 12, lineHeight: 1.5 },
              guardrails: { locked: true },
            },
          ],
        }],
      }],
    }),
  ];

  return rawModules;
}

// ---------- LLM refinement schema ----------

const S = { type: 'string' };
const BOOTSTRAP_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['brandName', 'palette', 'voice', 'prohibited', 'additionalDomains', 'disclaimers', 'moduleRationales'],
  properties: {
    brandName: S,
    palette: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'hex'],
        properties: { name: S, hex: S },
      },
    },
    voice: {
      type: 'object',
      additionalProperties: false,
      required: ['description', 'maxExclamations', 'maxSentenceWords', 'avoidAllCaps', 'preferred'],
      properties: {
        description: S,
        maxExclamations: { type: 'integer' },
        maxSentenceWords: { type: 'integer' },
        avoidAllCaps: { type: 'boolean' },
        preferred: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['avoid', 'use'],
            properties: { avoid: S, use: S },
          },
        },
      },
    },
    prohibited: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['term', 'reason', 'suggestion'],
        properties: { term: S, reason: S, suggestion: S },
      },
    },
    additionalDomains: { type: 'array', items: S },
    disclaimers: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['key', 'text'],
        properties: { key: S, text: S },
      },
    },
    moduleRationales: {
      type: 'object',
      additionalProperties: false,
      required: ['header', 'hero', 'body_letter', 'callout_cta', 'legal_footer'],
      properties: {
        header: S,
        hero: S,
        body_letter: S,
        callout_cta: S,
        legal_footer: S,
      },
    },
  },
};

const BootstrapModelOutput = z.object({
  brandName: z.string(),
  palette: z.array(z.object({ name: z.string(), hex: z.string() })),
  voice: z.object({
    description: z.string(),
    maxExclamations: z.number().int(),
    maxSentenceWords: z.number().int(),
    avoidAllCaps: z.boolean(),
    preferred: z.array(z.object({ avoid: z.string(), use: z.string() })),
  }),
  prohibited: z.array(z.object({ term: z.string(), reason: z.string(), suggestion: z.string() })),
  additionalDomains: z.array(z.string()),
  disclaimers: z.array(z.object({ key: z.string(), text: z.string() })),
  moduleRationales: z.object({
    header: z.string(),
    hero: z.string(),
    body_letter: z.string(),
    callout_cta: z.string(),
    legal_footer: z.string(),
  }),
});

function slugDomainFromName(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'brand';
  return `${slug}.example`;
}

/** Whether a text names this host itself, and not only a longer one. */
const namesHost = (text: string | undefined, host: string) => !!text && new RegExp(`(?<![\\w.-])(?:www\\.)?${host.replace(/\./g, '\\.')}(?![\\w-]|\\.\\w)`, 'i').test(text);
const counted = (n: number, one: string, many = `${one}s`) => (n ? [`${n} ${n === 1 ? one : many}`] : []);
const listed = (parts: string[]) => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`);

/** Says what each source gave, what it did not, and why. */
function reportSources(cfg: LlmConfig, input: BootstrapInput, sightings: Sighting[]): SourceReport[] {
  const from = (name: string, kind: Sighting['kind']) => sightings.filter((x) => x.source === name && x.kind === kind).length;
  const report = (name: string, note?: string): SourceReport => {
    const found = [
      ...counted(from(name, 'color'), 'color'),
      ...counted(from(name, 'font'), 'font'),
      ...counted(from(name, 'logo'), 'logo'),
      ...counted(from(name, 'domain'), 'web address', 'web addresses'),
      ...counted(from(name, 'disclaimer'), 'legal line'),
      ...counted(from(name, 'rule'), 'wording rule'),
    ];
    return { name, state: found.length ? 'read' : 'nothing_found', found, ...(note ? { note } : {}) };
  };
  const out: SourceReport[] = [];
  if (input.websiteHtml) {
    const missing = [...(from(WEBSITE, 'color') ? [] : ['colors']), ...(from(WEBSITE, 'font') ? [] : ['fonts'])];
    out.push(report(WEBSITE, missing.length ? `The page itself has no ${missing.join(' or ')}. Galley does not read the style files a page links to.` : undefined));
  } else if (input.websiteUrl) {
    out.push({ name: WEBSITE, state: 'not_read', found: [], note: input.websiteProblem ?? 'The page was not fetched.' });
  }
  for (const name of new Set((input.pastEmails ?? []).map((e) => e.name))) out.push(report(name));
  if (input.guidelineText?.trim()) {
    const plain = sightings.some((x) => x.source === GUIDELINES);
    out.push(report(GUIDELINES, plain ? undefined : isSample(cfg) ? 'The sample writer found no rule it recognizes.' : 'No rule was stated outright. The model read the notes for its suggestions.'));
  }
  return out;
}

/**
 * Proposes a Brand Book and five starter modules from a website, past emails and guideline notes.
 *
 * A page rarely states a whole brand, so part of the result is always calculated, suggested or a starting default.
 * `origins` says which is which for every value. A live model may name colors and suggest wording rules, but a color,
 * legal line or web address that no source contains is left out, and it never replaces what a person typed or a
 * guideline states.
 */
export async function bootstrapBrand(cfg: LlmConfig, input: BootstrapInput): Promise<BootstrapResult> {
  const signals = analyzeBrandSources(input);
  const notes: string[] = [];
  const byDefault = <T>(value: T): Kept<T> => ({ value, origin: { kind: 'default' } });
  const seen = (kind: Sighting['kind'], value: string): Origin => {
    const places = signals.sightings.filter((x) => x.kind === kind && x.value === value).map((x) => `${x.source} (${x.at})`);
    return places.length ? { kind: 'read', where: places.slice(0, 3).join(', ') } : { kind: 'default' };
  };

  const { palette, ink, surface, accent, muted } = buildPaletteFromSignals(signals);
  let darkMode = deriveDarkModePalette({ ink, surface, accent, muted });

  let brandName = inferBrandName(input);
  let voiceDescription = byDefault(`Clear, trustworthy, and direct communication representing ${signals.inferredName}.`);
  let maxExclamations = byDefault(1);
  let maxSentenceWords = byDefault(24);
  let avoidAllCaps = byDefault(true);
  const preferred: Kept<{ avoid: string; use: string }>[] = [];
  const prohibited: Kept<{ term: string; reason: string; suggestion?: string }>[] = [];

  if (signals.sampleCopy.length > 0) {
    const sentences = signals.sampleCopy.flatMap((line) => line.split(/[.!?]+/)).map((s) => s.trim()).filter((s) => s.split(/\s+/).length >= 4);
    if (sentences.length >= 3) {
      const avgWords = sentences.reduce((sum, s) => sum + s.split(/\s+/).length, 0) / sentences.length;
      maxSentenceWords = { value: Math.max(16, Math.min(30, Math.round(avgWords + 8))), origin: { kind: 'worked_out', where: `from ${sentences.length} sentences of your copy` } };
    }
    if (signals.sampleCopy.length >= 4 && !signals.sampleCopy.join(' ').includes('!')) {
      maxExclamations = { value: 0, origin: { kind: 'worked_out', where: `none in ${signals.sampleCopy.length} lines of your copy` } };
    }
  }

  for (const item of statedRules(input.guidelineText)) {
    const origin: Origin = { kind: 'read', where: `${GUIDELINES} (${quoted(item.quote)})` };
    const n = Number(item.value);
    switch (item.field) {
      case 'voice_description':
        if (item.value.trim()) voiceDescription = { value: item.value.trim().slice(0, 600), origin };
        break;
      case 'voice_max_exclamations':
        if (Number.isInteger(n) && n >= 0 && n <= 10) maxExclamations = { value: n, origin };
        break;
      case 'voice_max_sentence_words':
        if (Number.isInteger(n) && n >= 8 && n <= 60) maxSentenceWords = { value: n, origin };
        break;
      case 'voice_avoid_all_caps':
        avoidAllCaps = { value: item.value.toLowerCase() === 'true', origin };
        break;
      case 'preferred':
        if (item.name && item.value && !preferred.some((x) => x.value.avoid.toLowerCase() === item.name.toLowerCase())) {
          preferred.push({ value: { avoid: item.name, use: item.value }, origin });
        }
        break;
      case 'prohibited':
        if (item.value && !prohibited.some((x) => x.value.term.toLowerCase() === item.value.toLowerCase())) {
          prohibited.push({
            value: { term: item.value, reason: item.name || 'Listed in brand guidelines.', ...(item.detail ? { suggestion: item.detail } : {}) },
            origin,
          });
        }
        break;
      default:
        break;
    }
  }

  const typedDomain = domainOf(input.websiteUrl);
  const allowedDomains: Kept<string>[] = signals.domains.map((d) => ({ value: d, origin: d === typedDomain ? { kind: 'typed' } : seen('domain', d) }));
  if (allowedDomains.length === 0) {
    const placeholder = slugDomainFromName(signals.inferredName);
    allowedDomains.push(byDefault(placeholder));
    notes.push(`No web address was given or found, so links use the placeholder ${placeholder}. Replace it before anyone uses these modules.`);
  }

  const disclaimers: Kept<{ key: string; text: string; required: boolean }>[] = signals.disclaimers
    .map((d) => ({ value: { key: d.key, text: d.text, required: false }, origin: seen('disclaimer', d.text) }));

  let finalPalette = [...palette];
  let finalAccent = accent;
  let rationales: Partial<Record<StarterModuleKey, string>> = {};

  const askModel = async () => {
    const contextPieces = [
      input.guidelineText ? fence('guidelines', input.guidelineText.slice(0, 12_000)) : '',
      signals.sampleCopy.length ? fence('copy_samples', signals.sampleCopy.join('\n').slice(0, 6_000)) : '',
    ].filter(Boolean).join('');

    const system = `You refine a Galley Brand Book from colors, fonts, copy and legal text already read from a company's website and emails, and from its brand guidelines when it gave any. A brand admin checks the result.
Rules:
- palette: use only hex values listed under extractedColors or written in the guidelines. Give each a clean, human name.
- voice, preferred and prohibited: concise rules that follow from the supplied material. A rule the guidelines state is kept as it is.
- disclaimers: copy legal text from the sources word for word, or return an empty list. Never write one.
- additionalDomains: bare hostnames only, such as "help.acme.com", and only ones under extractedDomains or named in the guidelines.
- moduleRationales: say what each module is for, in under 25 words.
- A color, legal line or hostname that is not in the sources is thrown away.
${SOURCE_RULE}`;

    return ask(cfg, {
      system,
      before: contextPieces,
      request: {
        task: 'bootstrap',
        inferredName: signals.inferredName,
        websiteUrl: input.websiteUrl ?? '',
        extractedColors: signals.colors.slice(0, 12).map((c) => ({ hex: c.hex, role: c.role, count: c.count, suggestedName: c.suggestedName })),
        extractedFonts: signals.fonts,
        extractedDomains: signals.domains,
        extractedDisclaimers: signals.disclaimers.map((d) => ({ key: d.key, text: d.text })),
      },
      schema: BOOTSTRAP_SCHEMA,
      shape: BootstrapModelOutput,
      signal: input.signal,
    }).catch((e: unknown) => {
      // What the sources say doesn't depend on a model.
      if (!(e instanceof LlmError)) throw e;
      notes.unshift(`The AI model did not help with names, voice or words. ${e.message}`);
      return null;
    });
  };
  const refined = isSample(cfg) ? null : await askModel();
  if (refined) {
    const suggested = <T>(value: T, words: string[] = []): Kept<T> => ({
      value,
      origin: { kind: 'model', ...(words.some((w) => input.guidelineText?.toLowerCase().includes(w.toLowerCase())) ? { where: 'your guideline notes mention it' } : {}) },
    });
    const theirs = (x: Kept<unknown>) => x.origin.kind === 'read' || x.origin.kind === 'typed';
    let unknownColors = 0, unknownLines = 0, unknownHosts = 0;

    const named = refined.brandName.trim().slice(0, 80);
    if (named && brandName.origin.kind !== 'typed' && named.toLowerCase() !== brandName.value.toLowerCase()) brandName = suggested(named);

    // The model names colors that the guidelines don't. The hex values stay the ones the sources use, plus the starting white, ink and grays.
    const given = new Map<string, string>();
    for (const c of signals.colors) if (c.named && ![...given.values()].some((n) => n.toLowerCase() === c.suggestedName.toLowerCase())) given.set(c.hex, c.suggestedName);
    const mergedPalette: { name: string; hex: string }[] = [];
    const seenHex = new Set<string>();
    const seenName = new Set([...given.values()].map((n) => n.toLowerCase()));
    const pushPal = (name: string, hexRaw: string) => {
      const upper = hexRaw.trim().toUpperCase();
      if (!Hex.safeParse(upper).success || seenHex.has(upper)) return;
      if (!signals.colors.some((c) => c.hex === upper) && !palette.some((c) => c.hex === upper)) { unknownColors++; return; }
      let cleanName = given.get(upper) ?? (name.trim().slice(0, 60) || upper);
      let idx = 2;
      while (!given.has(upper) && seenName.has(cleanName.toLowerCase())) cleanName = `${name.trim().slice(0, 54)} ${idx++}`;
      seenHex.add(upper);
      seenName.add(cleanName.toLowerCase());
      mergedPalette.push({ name: cleanName, hex: upper });
    };
    for (const c of refined.palette.slice(0, 10)) pushPal(c.name, c.hex);
    for (const c of palette) pushPal(c.name, c.hex);
    if (mergedPalette.length > 0) finalPalette = mergedPalette;

    if (refined.voice.description.trim() && !theirs(voiceDescription)) voiceDescription = suggested(refined.voice.description.trim().slice(0, 600));
    if (!theirs(maxExclamations)) maxExclamations = suggested(Math.max(0, Math.min(5, refined.voice.maxExclamations)));
    if (!theirs(maxSentenceWords)) maxSentenceWords = suggested(Math.max(8, Math.min(45, refined.voice.maxSentenceWords)));
    if (!theirs(avoidAllCaps)) avoidAllCaps = suggested(refined.voice.avoidAllCaps);
    for (const pref of refined.voice.preferred.slice(0, 20)) {
      const avoid = pref.avoid.trim().slice(0, 80), use = pref.use.trim().slice(0, 80);
      if (avoid && use && !preferred.some((x) => x.value.avoid.toLowerCase() === avoid.toLowerCase())) {
        preferred.push(suggested({ avoid, use }, [avoid, use]));
      }
    }
    for (const ban of refined.prohibited.slice(0, 30)) {
      const term = ban.term.trim().slice(0, 80), reason = ban.reason.trim().slice(0, 200), suggestion = ban.suggestion.trim().slice(0, 80);
      if (term && !prohibited.some((x) => x.value.term.toLowerCase() === term.toLowerCase())) {
        prohibited.push(suggested({ term, reason: reason || 'Suggested by AI.', ...(suggestion ? { suggestion } : {}) }, [term]));
      }
    }
    for (const rawDom of refined.additionalDomains.slice(0, 10)) {
      const dom = normalizeDomain(rawDom);
      if (!dom || isIgnoredDomain(dom) || allowedDomains.some((x) => x.value === dom)) continue;
      if (namesHost(input.guidelineText, dom)) allowedDomains.push({ value: dom, origin: { kind: 'read', where: GUIDELINES } });
      else if (signals.domains.some((own) => dom.endsWith(`.${own}`))) allowedDomains.push(suggested(dom));
      else unknownHosts++;
    }
    const texts = [
      ...(input.websiteHtml ? [{ name: WEBSITE, text: htmlToPlain(input.websiteHtml) }] : []),
      ...(input.pastEmails ?? []).map((e) => ({ name: e.name, text: htmlToPlain(e.html) })),
      ...(input.guidelineText ? [{ name: GUIDELINES, text: input.guidelineText }] : []),
    ];
    for (const disc of refined.disclaimers.slice(0, 5)) {
      const claimed = disc.text.replace(/\s+/g, ' ').trim().slice(0, 1500);
      if (claimed.length < 12) continue;
      // Legal text has to be the company's own words, so the source's wording is kept and anything else is dropped.
      const source = texts.find((x) => locate(x.text, claimed));
      if (!source) { unknownLines++; continue; }
      const text = locate(source.text, claimed)!.replace(/\s+/g, ' ');
      if (disclaimers.some((x) => x.value.text.toLowerCase().includes(text.toLowerCase()))) continue;
      const key = disc.key.toLowerCase().replace(/[^a-z0-9_]+/g, '_').slice(0, 50) || `legal_${disclaimers.length + 1}`;
      disclaimers.push({ value: { key, text, required: false }, origin: { kind: 'read', where: source.name } });
    }
    const unknown = unknownColors + unknownLines + unknownHosts;
    if (unknown) {
      notes.push(`The model also suggested ${listed([...counted(unknownColors, 'color'), ...counted(unknownLines, 'legal line'), ...counted(unknownHosts, 'web address', 'web addresses')])} that your sources do not contain. Galley left ${unknown === 1 ? 'it' : 'them'} out.`);
    }

    rationales = {
      header: refined.moduleRationales.header.trim().slice(0, 300) || undefined,
      hero: refined.moduleRationales.hero.trim().slice(0, 300) || undefined,
      body_letter: refined.moduleRationales.body_letter.trim().slice(0, 300) || undefined,
      callout_cta: refined.moduleRationales.callout_cta.trim().slice(0, 300) || undefined,
      legal_footer: refined.moduleRationales.legal_footer.trim().slice(0, 300) || undefined,
    };

    // Renaming can change the order, so the dark pair is worked out again from the final palette.
    const byLum = [...finalPalette].sort((a, b) => luminance(parseColor(a.hex) ?? [0, 0, 0]) - luminance(parseColor(b.hex) ?? [0, 0, 0]));
    finalAccent = finalPalette.find((c) => {
      const rgb = parseColor(c.hex);
      return rgb ? rgbToHsl(rgb[0], rgb[1], rgb[2])[1] > 0.22 : false;
    })?.hex ?? accent;
    darkMode = deriveDarkModePalette({ ink: byLum[0]?.hex ?? ink, surface: '#FFFFFF', accent: finalAccent, muted });
  }

  const variations: Variation[] = [{
    key: 'dark',
    name: 'Dark',
    background: darkMode.surface ?? '#111827',
    text: darkMode.text ?? '#F8FAFC',
    accent: darkMode.accent ?? finalAccent,
    accentText: darkMode.accentText ?? '#0B1120',
  }];
  const valuesOf = <T>(list: Kept<T>[]) => list.map((x) => x.value);
  const originsOf = (list: Kept<unknown>[]) => list.map((x) => x.origin);

  const brand = BrandBook.parse({
    name: brandName.value,
    palette: finalPalette,
    fonts: {
      heading: signals.fonts.heading ?? DEFAULT_HEADING_FONT,
      body: signals.fonts.body ?? DEFAULT_BODY_FONT,
    },
    spacing: DEFAULT_SPACING,
    logos: signals.logos,
    disclaimers: valuesOf(disclaimers),
    prohibited: valuesOf(prohibited),
    allowedDomains: valuesOf(allowedDomains),
    voice: {
      description: voiceDescription.value,
      maxExclamations: maxExclamations.value,
      maxSentenceWords: maxSentenceWords.value,
      avoidAllCaps: avoidAllCaps.value,
      preferred: valuesOf(preferred),
    },
    variations,
    darkMode,
    emailWidth: 600,
  });

  const guessed = signals.logos.find((l) => !l.sized);
  if (guessed) notes.push(`The page does not give the logo's size, so ${guessed.width} × ${guessed.height} is a guess. Check it.`);
  if (!disclaimers.length) notes.push('No legal line was found, so the locked footer holds sample text. Have your legal team supply the real one before you publish it.');

  const origins: BrandOrigins = {
    name: brandName.origin,
    palette: brand.palette.map((c) => seen('color', c.hex)),
    fonts: { heading: seen('font', brand.fonts.heading), body: seen('font', brand.fonts.body) },
    spacing: { kind: 'default' },
    logos: brand.logos.map((l) => seen('logo', l.src)),
    disclaimers: originsOf(disclaimers),
    prohibited: originsOf(prohibited),
    allowedDomains: originsOf(allowedDomains),
    voice: {
      description: voiceDescription.origin,
      maxExclamations: maxExclamations.origin,
      maxSentenceWords: maxSentenceWords.origin,
      avoidAllCaps: avoidAllCaps.origin,
      preferred: originsOf(preferred),
    },
    darkMode: { kind: 'worked_out', where: 'from the palette, for readable contrast' },
    emailWidth: { kind: 'default' },
    legalLine: disclaimers[0]?.origin ?? { kind: 'default' },
  };

  return {
    brand,
    origins,
    sources: reportSources(cfg, input, signals.sightings),
    modules: buildStarterModules(brand, rationales),
    signals,
    notes,
    // Read after the request, because a stand-in model may have answered it.
    writer: writerOf(cfg),
  };
}
