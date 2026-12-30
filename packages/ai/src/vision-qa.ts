import type { BrandBook } from '@galley/ast';
import { z } from 'zod';
import { LlmError, complete, isSample, type LlmConfig, type VisionImage } from './gateway.js';
import { SOURCE_RULE, asData, misshapen, writerOf, type Writer } from './workspace.js';

export const VISION_SEVERITIES = ['high', 'medium', 'low'] as const;
export const VISION_CATEGORIES = ['layout', 'dark_mode', 'typography', 'mobile', 'images', 'contrast'] as const;
export type VisionSeverity = (typeof VISION_SEVERITIES)[number];
export type VisionCategory = (typeof VISION_CATEGORIES)[number];

export interface VisionShotMetrics {
  horizontalOverflow?: boolean;
  wrappedButtons?: string[];
  brokenImages?: number;
  minContrast?: number;
  clippedText?: string[];
  darkLogoMissing?: boolean;
}

export interface VisionShot {
  profileId: string;
  label: string;
  theme: 'light' | 'dark';
  viewport: { width: number; height: number };
  png: Uint8Array;
  metrics?: VisionShotMetrics;
}

export interface VisionQaFinding {
  id: string;
  profileId: string;
  profileLabel: string;
  severity: VisionSeverity;
  category: VisionCategory;
  title: string;
  detail: string;
  suggestion: string;
  source: 'metric' | 'vision_model';
}

export interface VisionQaInput {
  shots: VisionShot[];
  brand: BrandBook;
  signal?: AbortSignal;
}

export interface VisionQaResult {
  writer: Writer;
  advisory: true;
  /** Null when there was no screenshot to check. */
  score: number | null;
  summary: string;
  findings: VisionQaFinding[];
  /** Why no model looked at the pictures. The findings then come from measurements alone. */
  unreviewed?: string;
}

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Reads width & height directly from a PNG IHDR header without external image dependencies. */
export function readPngDimensions(png: Uint8Array): { width: number; height: number } | null {
  if (png.byteLength < 24) return null;
  for (let i = 0; i < PNG_SIG.length; i++) if (png[i] !== PNG_SIG[i]) return null;
  // IHDR chunk name sits at bytes 12..15
  if (png[12] !== 0x49 || png[13] !== 0x48 || png[14] !== 0x44 || png[15] !== 0x52) return null;
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  return width > 0 && height > 0 ? { width, height } : null;
}

type RawFinding = Omit<VisionQaFinding, 'id'>;

const CLEARANCE_RE = /\b(?:is|are|looks?|seems?|fully|now) (?:approved|cleared|compliant|ready to send)\b|\bapproved for (?:send|release|deployment)\b/i;
const sanitizeText = (s: string, max = 360) =>
  s
    .replace(/\s+/g, ' ')
    .trim()
    .split(/(?<=[.!?])\s+/)
    .filter((sentence) => !CLEARANCE_RE.test(sentence))
    .join(' ')
    .slice(0, max);

const S = { type: 'string' };
export const VISION_QA_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['findings'],
  properties: {
    findings: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['profileId', 'severity', 'category', 'title', 'detail', 'suggestion'],
        properties: {
          profileId: S,
          severity: { type: 'string', enum: [...VISION_SEVERITIES] },
          category: { type: 'string', enum: [...VISION_CATEGORIES] },
          title: S,
          detail: S,
          suggestion: S,
        },
      },
    },
  },
};

const VisionModelOutput = z.object({
  findings: z.array(z.object({
    profileId: z.string(),
    severity: z.enum(VISION_SEVERITIES),
    category: z.enum(VISION_CATEGORIES),
    title: z.string(),
    detail: z.string(),
    suggestion: z.string(),
  })),
});

function metricChecksForShot(shot: VisionShot, brand: BrandBook): RawFinding[] {
  const out: RawFinding[] = [];
  const isMobile = shot.viewport.width <= 480;
  const m = shot.metrics;
  const dims = readPngDimensions(shot.png);

  const push = (
    severity: VisionSeverity,
    category: VisionCategory,
    title: string,
    detail: string,
    suggestion: string,
  ) => {
    out.push({
      profileId: shot.profileId,
      profileLabel: shot.label,
      severity,
      category,
      title,
      detail,
      suggestion,
      source: 'metric',
    });
  };

  // 1. Horizontal overflow (explicit Playwright metric or non-DPR PNG width overrun)
  let flaggedOverflow = false;
  if (m?.horizontalOverflow) {
    flaggedOverflow = true;
    push(
      'high',
      isMobile ? 'mobile' : 'layout',
      'Horizontal overflow detected',
      `${shot.label} (${shot.viewport.width}px viewport) scrolls horizontally beyond its container width.`,
      'Check fixed-width tables, wide images without max-width: 100%, or long unbroken URLs.',
    );
  }
  if (!flaggedOverflow && dims && shot.viewport.width > 0 && dims.width > shot.viewport.width + 4) {
    const ratio = dims.width / shot.viewport.width;
    const nearestIntScale = Math.round(ratio);
    const isCleanRetinaDpr = (nearestIntScale === 2 || nearestIntScale === 3) && Math.abs(dims.width - shot.viewport.width * nearestIntScale) <= 4;
    if (!isCleanRetinaDpr) {
      push(
        'high',
        isMobile ? 'mobile' : 'layout',
        'Rendered screenshot wider than viewport',
        `${shot.label} rendered at ${dims.width}px wide for a ${shot.viewport.width}px viewport, indicating horizontal overflow.`,
        'Ensure outer tables and images constrain cleanly to the viewport width.',
      );
    }
  }

  // 2. Multi-line CTA button wrapping
  if (m?.wrappedButtons && m.wrappedButtons.length > 0) {
    const labels = m.wrappedButtons.slice(0, 4).map((b) => `"${b}"`).join(', ');
    push(
      isMobile ? 'high' : 'medium',
      isMobile ? 'mobile' : 'typography',
      'CTA button wraps onto multiple lines',
      `${m.wrappedButtons.length === 1 ? 'Button' : 'Buttons'} ${labels} wrapped onto more than one line in ${shot.label}.`,
      'Shorten the button label to 24 characters or fewer, or reduce horizontal button padding.',
    );
  }

  // 3. Broken images (0x0 or failed load)
  if ((m?.brokenImages ?? 0) > 0) {
    const n = m!.brokenImages!;
    push(
      'high',
      'images',
      n === 1 ? 'Broken image detected' : `${n} broken images detected`,
      `${n} ${n === 1 ? 'image failed' : 'images failed'} to load or rendered at 0×0 pixels in ${shot.label}.`,
      'Verify every image uses an approved HTTPS URL or asset library reference with explicit width and height.',
    );
  }

  // 4. Contrast measurement
  if (m?.minContrast !== undefined && m.minContrast < 4.5) {
    const ratio = m.minContrast.toFixed(2);
    push(
      m.minContrast < 3.0 ? 'high' : 'medium',
      shot.theme === 'dark' ? 'dark_mode' : 'contrast',
      'Insufficient text contrast',
      `Lowest measured contrast ratio in ${shot.label} is ${ratio}:1, below the WCAG AA 4.5:1 target.`,
      shot.theme === 'dark'
        ? 'Adjust dark-mode text or surface tokens in the Brand Book so copy stays crisp against dark backgrounds.'
        : 'Switch to a higher-contrast approved color pair from the Brand Book palette.',
    );
  }

  // 5. Clipped text
  if (m?.clippedText && m.clippedText.length > 0) {
    const samples = m.clippedText.slice(0, 3).map((t) => `"${t.slice(0, 48)}"`).join(', ');
    push(
      'high',
      isMobile ? 'mobile' : 'layout',
      'Clipped or truncated text detected',
      `Text overflowed or was clipped in ${shot.label}: ${samples}.`,
      'Shorten the copy or remove fixed container heights and overflow clipping.',
    );
  }

  // 6. Dark-mode logo & palette coverage
  if (shot.theme === 'dark') {
    if (m?.darkLogoMissing) {
      push(
        'high',
        'dark_mode',
        'Dark-mode logo missing or low visibility',
        `${shot.label} shows no logo made for dark mode, so the logo may disappear on a dark background.`,
        'Add a light version of the logo to the Brand Book.',
      );
    } else if (brand.logos.length > 0 && brand.logos.every((l) => !l.darkSrc)) {
      push(
        'medium',
        'dark_mode',
        'No logo for dark mode',
        `No logo in the "${brand.name}" Brand Book has a dark mode version, so ${shot.label} may show a dark logo on a dark background.`,
        'Ask a brand admin to add a light version of the logo to the Brand Book.',
      );
    }
    if (!brand.darkMode) {
      push(
        'low',
        'dark_mode',
        'No dark mode colors',
        `The "${brand.name}" Brand Book has no dark mode colors, so ${shot.label} chooses its own.`,
        'Ask a brand admin to set them under Dark mode & layout in the Brand Book.',
      );
    }
  }

  // 7. Tall email scroll depth (computed from PNG height, compensating for Retina DPR)
  if (dims && shot.viewport.height > 0 && shot.viewport.width > 0) {
    const scale = dims.width >= shot.viewport.width * 1.75 ? Math.max(1, Math.round(dims.width / shot.viewport.width)) : 1;
    const cssHeight = Math.round(dims.height / scale);
    const screens = cssHeight / shot.viewport.height;
    if (isMobile && (cssHeight > 3200 || screens > 5.0)) {
      push(
        cssHeight > 4800 ? 'high' : 'medium',
        'mobile',
        'Excessive mobile scroll depth',
        `${shot.label} renders ${cssHeight}px tall (~${screens.toFixed(1)} mobile viewports), making the email long to scroll.`,
        'Trim body copy, remove redundant modules, and ensure the primary CTA appears near the top.',
      );
    } else if (!isMobile && cssHeight > 4500) {
      push(
        'low',
        'layout',
        'Very tall desktop layout',
        `${shot.label} renders ${cssHeight}px tall, which may reduce engagement or risk email clipping.`,
        'Tighten section padding and copy to keep total rendered height concise.',
      );
    }
  }

  return out;
}

const SEVERITY_ORDER: Record<VisionSeverity, number> = { high: 0, medium: 1, low: 2 };
const SEVERITY_PENALTY: Record<VisionSeverity, number> = { high: 22, medium: 10, low: 4 };

/** Sends the pictures to the workspace's model and returns what it saw that the measurements did not. */
async function lookAt(cfg: LlmConfig, input: VisionQaInput, measured: RawFinding[]): Promise<RawFinding[]> {
  const rawFindings = [...measured];
  const validShots = input.shots.filter((s) => s.png.byteLength > 0);
  const byId = new Map(validShots.map((s) => [s.profileId, s]));
  const images: VisionImage[] = validShots.map((s) => ({
    label: `${s.label} (${s.profileId}, ${s.theme} mode, ${s.viewport.width}x${s.viewport.height})`,
    mime: 'image/png',
    base64: Buffer.from(s.png).toString('base64'),
  }));

  const system = `You are a visual QA reviewer inspecting rendered email screenshots for ${input.brand.name}.
Your review is strictly advisory; never claim the email is approved, cleared, or ready to send.
Inspect each screenshot carefully for subtle visual defects that automated DOM metrics miss:
- text overlapping images or busy backgrounds
- awkward single-word orphan lines in headings or buttons
- cramped padding, misaligned columns, or broken visual hierarchy
- dark-mode invisibility (dark logos/icons/borders blending into dark surfaces, harsh white boxes)
- visual contrast or typography readability issues on mobile and desktop
Rules:
- Use ONLY a profileId listed in the prompt.
- Do not repeat findings already listed under existingMetricFindings.
- Keep title under 80 characters, detail and suggestion concise and actionable. Return an empty findings array if screenshots look clean.
${SOURCE_RULE}`;

  const prompt = `Inspect the attached rendered email screenshots against the Brand Book and report visual defects.\n<request>\n${asData({
    brand: {
      name: input.brand.name,
      palette: input.brand.palette,
      darkMode: input.brand.darkMode ?? null,
      fonts: input.brand.fonts,
    },
    profiles: validShots.map((s) => ({
      profileId: s.profileId,
      label: s.label,
      theme: s.theme,
      viewport: s.viewport,
      dimensions: readPngDimensions(s.png),
    })),
    existingMetricFindings: rawFindings.map((f) => ({
      profileId: f.profileId,
      category: f.category,
      title: f.title,
    })),
  })}\n</request>`;

  const { findings: seen } = VisionModelOutput.parse(await complete(cfg, {
    system,
    user: prompt,
    images,
    schema: VISION_QA_SCHEMA,
    check: misshapen(VisionModelOutput),
    effort: 'high',
    signal: input.signal,
  }));

  for (const f of seen.slice(0, 30)) {
    const shot = byId.get(f.profileId);
    if (!shot) continue;
    const title = sanitizeText(f.title, 100);
    const detail = sanitizeText(f.detail, 360);
    const suggestion = sanitizeText(f.suggestion, 280);
    if (!title || !detail) continue;
    const dup = rawFindings.some(
      (x) => x.profileId === shot.profileId && x.category === f.category && x.title.toLowerCase() === title.toLowerCase(),
    );
    if (dup) continue;
    rawFindings.push({
      profileId: shot.profileId,
      profileLabel: shot.label,
      severity: f.severity,
      category: f.category,
      title,
      detail,
      suggestion: suggestion || 'Review this rendered client view and adjust module layout or styling.',
      source: 'vision_model',
    });
  }
  return rawFindings.slice(measured.length);
}

const NO_EYES = 'The built-in sample writer cannot look at pictures. Add a model under Connections > Draft writer.';

/**
 * Advisory visual QA. Measurements of each screenshot always run. When the workspace has a model, it also looks at the
 * pictures. If it can't, the measurements still stand and `unreviewed` says why nobody looked.
 */
export async function runVisionQa(cfg: LlmConfig, input: VisionQaInput): Promise<VisionQaResult> {
  if (input.shots.length === 0) return { writer: writerOf(cfg), advisory: true, score: null, summary: 'There were no screenshots to check.', findings: [] };

  const rawFindings = input.shots.flatMap((shot) => metricChecksForShot(shot, input.brand));
  let unreviewed: string | undefined;
  if (isSample(cfg)) unreviewed = NO_EYES;
  else if (input.shots.every((s) => !s.png.byteLength)) unreviewed = 'The screenshots came back empty.';
  else {
    try {
      rawFindings.push(...(await lookAt(cfg, input, rawFindings)));
    } catch (e) {
      if (!(e instanceof LlmError)) throw e;
      unreviewed = e.message;
    }
  }

  rawFindings.sort((a, b) =>
    SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]
    || (a.source === b.source ? 0 : a.source === 'metric' ? -1 : 1),
  );

  const findings: VisionQaFinding[] = rawFindings.map((f, i) => ({ id: `vq${i + 1}`, ...f }));
  const penalty = findings.reduce((sum, f) => sum + SEVERITY_PENALTY[f.severity], 0);
  const score = Math.max(0, Math.min(100, 100 - penalty));

  const high = findings.filter((f) => f.severity === 'high').length;
  const medium = findings.filter((f) => f.severity === 'medium').length;
  const low = findings.filter((f) => f.severity === 'low').length;
  const darkCount = input.shots.filter((s) => s.theme === 'dark').length;
  const lightCount = input.shots.length - darkCount;
  const checked = `${unreviewed ? 'Measured' : 'Checked'} ${input.shots.length} screenshot${input.shots.length === 1 ? '' : 's'} (${lightCount} light, ${darkCount} dark)`;
  const found = ([[high, 'high'], [medium, 'medium'], [low, 'low']] as const).filter(([n]) => n).map(([n, level]) => `${n} ${level}`).join(', ');
  const summary = `${checked} and found ${findings.length ? `${findings.length === 1 ? 'one issue' : `${findings.length} issues`}: ${found}` : 'no issues'}.${unreviewed ? ' No model looked at the pictures.' : ''}`;

  // Read after the request, because a stand-in model may have answered it.
  return { writer: writerOf(cfg), advisory: true, score, summary, findings, ...(unreviewed ? { unreviewed } : {}) };
}
