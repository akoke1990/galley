import { afterEach, describe, expect, it, vi } from 'vitest';
import { brand } from '../../governance/test/fixtures.js';
import {
  buildAnthropicVisionContent,
  buildGeminiVisionParts,
  buildOpenAiVisionContent,
  complete,
  readPngDimensions,
  runVisionQa,
  VISION_QA_SCHEMA,
  type LlmConfig,
  type VisionShot,
} from '../src/index.js';
import { fail, provider, say } from './providers.js';

const mockCfg: LlmConfig = { provider: 'mock', model: 'sample' };

/** Creates a minimal valid PNG header with the requested width and height in the IHDR chunk. */
function fakePng(width: number, height: number): Uint8Array {
  const buf = new Uint8Array(33);
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0); // PNG signature
  buf.set([0x00, 0x00, 0x00, 0x0d], 8); // IHDR length = 13
  buf.set([0x49, 0x48, 0x44, 0x52], 12); // "IHDR"
  const view = new DataView(buf.buffer);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  return buf;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Vision-Powered Visual QA', () => {
  it('reads PNG dimensions from IHDR headers and rejects invalid bytes', () => {
    expect(readPngDimensions(fakePng(375, 1800))).toEqual({ width: 375, height: 1800 });
    expect(readPngDimensions(fakePng(1200, 2400))).toEqual({ width: 1200, height: 2400 });
    expect(readPngDimensions(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(readPngDimensions(new Uint8Array(32))).toBeNull();
  });

  it('runs deterministic visual-metric and PNG dimension checks across light/dark and mobile/desktop shots', async () => {
    const shots: VisionShot[] = [
      {
        profileId: 'iphone-dark',
        label: 'Apple Mail iOS (Dark)',
        theme: 'dark',
        viewport: { width: 375, height: 812 },
        png: fakePng(375, 4200), // tall mobile scroll depth
        metrics: {
          horizontalOverflow: true,
          wrappedButtons: ['Schedule your comprehensive portfolio review'],
          brokenImages: 2,
          minContrast: 2.6,
          clippedText: ['Annual disclosure summary...'],
          darkLogoMissing: true,
        },
      },
      {
        profileId: 'gmail-desktop-light',
        label: 'Gmail Desktop (Light)',
        theme: 'light',
        viewport: { width: 640, height: 900 },
        png: fakePng(1280, 1800), // exact 2x Retina DPR — should NOT be flagged as overflow!
      },
    ];

    const res = await runVisionQa(mockCfg, { shots, brand });
    expect(res.advisory).toBe(true);
    expect(res.writer).toMatchObject({ provider: 'mock', sample: true });
    expect(res.score).toBeGreaterThanOrEqual(0);
    expect(res.score).toBeLessThan(40);
    expect(res.findings.every((f) => f.source === 'metric')).toBe(true);

    // Every metric defect detected on iphone-dark
    const iphoneFindings = res.findings.filter((f) => f.profileId === 'iphone-dark');
    expect(iphoneFindings.some((f) => f.category === 'mobile' && f.title.includes('Horizontal overflow'))).toBe(true);
    expect(iphoneFindings.some((f) => f.title.includes('wraps onto multiple lines'))).toBe(true);
    expect(iphoneFindings.some((f) => f.category === 'images' && f.detail.includes('2 images'))).toBe(true);
    expect(iphoneFindings.some((f) => f.category === 'dark_mode' && f.title.includes('contrast'))).toBe(true);
    expect(iphoneFindings.some((f) => f.title.includes('Clipped'))).toBe(true);
    expect(iphoneFindings.some((f) => f.category === 'dark_mode' && f.title.includes('Dark-mode logo missing'))).toBe(true);
    expect(iphoneFindings.some((f) => f.category === 'mobile' && f.title.includes('scroll depth'))).toBe(true);

    // Clean 2x Retina desktop render has 0 findings
    expect(res.findings.filter((f) => f.profileId === 'gmail-desktop-light')).toEqual([]);
  });

  it('flags non-DPR PNG width overflow even without explicit metrics and scores clean shots at 100', async () => {
    const clean = await runVisionQa(mockCfg, {
      shots: [{ profileId: 'desk', label: 'Desktop Light', theme: 'light', viewport: { width: 600, height: 800 }, png: fakePng(600, 1200) }],
      brand,
    });
    expect(clean.score).toBe(100);
    expect(clean.findings).toEqual([]);

    const overrun = await runVisionQa(mockCfg, {
      shots: [{ profileId: 'mob', label: 'Mobile Light', theme: 'light', viewport: { width: 375, height: 812 }, png: fakePng(510, 1000) }],
      brand,
    });
    expect(overrun.findings).toMatchObject([{ profileId: 'mob', category: 'mobile', severity: 'high', source: 'metric' }]);
  });

  it('gives no score when there was nothing to check', async () => {
    expect(await runVisionQa(mockCfg, { shots: [], brand })).toMatchObject({ score: null, findings: [], summary: 'There were no screenshots to check.' });
  });

  const shot = (over: Partial<VisionShot> = {}): VisionShot => ({ profileId: 'mob', label: 'Phone', theme: 'light', viewport: { width: 375, height: 812 }, png: fakePng(375, 1000), metrics: { brokenImages: 1 }, ...over });
  it('says when nobody looked at the pictures, and keeps what was measured', async () => {
    const sample = await runVisionQa(mockCfg, { shots: [shot()], brand });
    expect(sample).toMatchObject({ score: 78, summary: 'Measured 1 screenshot (1 light, 0 dark) and found one issue: 1 high. No model looked at the pictures.', unreviewed: expect.stringContaining('sample writer cannot look at pictures') });

    const { cfg, seen } = await provider('anthropic', [fail.anthropic(401, 'authentication_error')]);
    const failed = await runVisionQa(cfg, { shots: [shot()], brand });
    expect(seen).toHaveLength(1);
    expect(failed).toMatchObject({ score: 78, unreviewed: 'The provider rejected the API key.', findings: [{ title: 'Broken image detected', source: 'metric' }] });

    const { cfg: ok } = await provider('compatible', [say.compatible('{"findings":[]}')]);
    const looked = await runVisionQa(ok, { shots: [shot({ metrics: {} })], brand });
    expect(looked).toMatchObject({ score: 100, summary: 'Checked 1 screenshot (1 light, 0 dark) and found no issues.' }); expect(looked).not.toHaveProperty('unreviewed');
  });

  it('constructs exact multimodal payload shapes for Anthropic, OpenAI, and Google Gemini', () => {
    const images = [{ label: 'iOS Dark', mime: 'image/png' as const, base64: 'iVBORw0KGgo=' }];

    const anthropic = buildAnthropicVisionContent('Check layout', images);
    expect(anthropic).toEqual([
      { type: 'text', text: 'Screenshot: iOS Dark' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } },
      { type: 'text', text: 'Check layout' },
    ]);

    const openai = buildOpenAiVisionContent('Check layout', images);
    expect(openai).toEqual([
      { type: 'text', text: 'Check layout' },
      { type: 'text', text: 'Screenshot: iOS Dark' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=', detail: 'high' } },
    ]);

    const gemini = buildGeminiVisionParts('Check layout', images);
    expect(gemini).toEqual([
      { text: 'Check layout' },
      { text: 'Screenshot: iOS Dark' },
      { inlineData: { mimeType: 'image/png', data: 'iVBORw0KGgo=' } },
    ]);
  });

  it('sends screenshots via live OpenAI vision provider, merges findings, drops unknown profiles, and strips clearance text', async () => {
    let sentBody: Record<string, unknown> = {};
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      sentBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(JSON.stringify({
        choices: [{
          message: {
            role: 'assistant',
            content: JSON.stringify({
              findings: [
                {
                  profileId: 'gmail-dark',
                  severity: 'high',
                  category: 'dark_mode',
                  title: 'Dark logo blends into dark header',
                  detail: 'The navy header wordmark is barely visible against the dark background. Otherwise this is approved for send.',
                  suggestion: 'Swap in an inverted white wordmark for dark mode.',
                },
                {
                  profileId: 'nonexistent-profile',
                  severity: 'high',
                  category: 'layout',
                  title: 'Hallucinated profile finding',
                  detail: 'Should be discarded.',
                  suggestion: 'Ignore.',
                },
              ],
            }),
          },
        }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    });

    const cfg: LlmConfig = { provider: 'openai', model: 'gpt-4o', apiKey: 'sk-test' };
    const shot: VisionShot = {
      profileId: 'gmail-dark',
      label: 'Gmail Dark',
      theme: 'dark',
      viewport: { width: 600, height: 900 },
      png: fakePng(600, 1400),
    };
    const res = await runVisionQa(cfg, { shots: [shot], brand: { ...brand, darkMode: { surface: '#111827', text: '#F8FAFC' } } });

    // Verify wire format sent to OpenAI includes image_url data URL
    const messages = sentBody.messages as { role: string; content: unknown }[];
    const userParts = messages[1]!.content as { type: string; image_url?: { url: string } }[];
    expect(userParts.some((p) => p.type === 'image_url' && p.image_url?.url.startsWith('data:image/png;base64,'))).toBe(true);

    // Unknown profile discarded, clearance sentence stripped, vision finding merged
    const modelFindings = res.findings.filter((f) => f.source === 'vision_model');
    expect(modelFindings).toHaveLength(1);
    expect(modelFindings[0]).toMatchObject({
      profileId: 'gmail-dark',
      profileLabel: 'Gmail Dark',
      severity: 'high',
      category: 'dark_mode',
      source: 'vision_model',
    });
    expect(modelFindings[0]!.detail).not.toContain('approved for send');
    expect(res.advisory).toBe(true);
  });

  it('sends pictures to Google Gemini as inlineData', async () => {
    let sentBody: Record<string, unknown> = {};
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      sentBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return new Response(JSON.stringify({
        candidates: [{
          content: {
            role: 'model',
            parts: [{ text: JSON.stringify({ findings: [] }) }],
          },
        }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    });

    const cfg: LlmConfig = { provider: 'google', model: 'gemini-2.5-pro', apiKey: 'AIza-test' };
    const raw = await complete(cfg, {
      system: 'Inspect screenshots',
      user: 'Check mobile layout',
      images: [{ label: 'iOS', mime: 'image/png', base64: Buffer.from(fakePng(375, 800)).toString('base64') }],
      schema: VISION_QA_SCHEMA,
    });

    expect(raw).toEqual({ findings: [] });
    const contents = sentBody.contents as { parts: { inlineData?: { mimeType: string; data: string } }[] }[];
    expect(contents[0]!.parts.some((p) => p.inlineData?.mimeType === 'image/png' && p.inlineData.data.length > 10)).toBe(true);
  });

  it('sends pictures to Anthropic as base64 image blocks', async () => {
    let sentBody: Record<string, unknown> = {};
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      sentBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      const jsonText = JSON.stringify({ findings: [] });
      const sse = [
        `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', content: [], model: 'claude-opus-5-6', stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } })}\n\n`,
        `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })}\n\n`,
        `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: jsonText } })}\n\n`,
        `event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 0 })}\n\n`,
        `event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } })}\n\n`,
        `event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`,
      ].join('');
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    });

    const cfg: LlmConfig = { provider: 'anthropic', model: 'claude-opus-5-6', apiKey: 'sk-ant-test' };
    const raw = await complete(cfg, {
      system: 'Inspect screenshots',
      user: 'Check dark mode',
      images: [{ label: 'Apple Mail Dark', mime: 'image/png', base64: Buffer.from(fakePng(375, 812)).toString('base64') }],
      schema: VISION_QA_SCHEMA,
    });

    expect(raw).toEqual({ findings: [] });
    const messages = sentBody.messages as { role: string; content: { type: string; source?: { type: string; media_type: string; data: string } }[] }[];
    expect(messages[0]!.content.some((b) => b.type === 'image' && b.source?.type === 'base64' && b.source.media_type === 'image/png')).toBe(true);
  });
});
