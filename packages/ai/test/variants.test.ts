import { applyOps } from '@galley/governance';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ctx, makeDoc } from '../../governance/test/fixtures.js';
import { proposeAbVariants, tryWith, type LlmConfig } from '../src/index.js';

const mockCfg: LlmConfig = { provider: 'mock', model: 'sample' };

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Governed A/B Variant Generator', () => {
  it('generates distinct, measurable, guardrail-verified variants across subject, headline, cta, and all focuses in sample mode', async () => {
    const start = makeDoc();

    const subj = await proposeAbVariants(mockCfg, start, ctx, {
      focus: 'subject',
      count: 3,
      tryOp: tryWith(ctx),
    });
    expect(subj.variants).toHaveLength(3);
    expect(subj.refused).toEqual([]);
    expect(subj.variants.every((v) => v.target === 'subject')).toBe(true);
    expect(new Set(subj.variants.map((v) => v.angle)).size).toBe(3);
    expect(new Set(subj.variants.map((v) => v.after)).size).toBe(3);
    expect(subj.variants.every((v) => v.hypothesis.length > 20 && v.before === 'Plan ahead')).toBe(true);

    // Every single variant op applies cleanly through governance with 0 declines
    for (const v of subj.variants) {
      const r = applyOps(start, [v.op as Parameters<typeof applyOps>[1][number]], ctx);
      expect(r.declined).toEqual([]);
      expect(r.doc.settings.subject).toBe(v.after);
    }

    // CTA focus targets moduleId:elementId ("1:2")
    const cta = await proposeAbVariants(mockCfg, start, ctx, {
      focus: 'cta',
      count: 4,
      tryOp: tryWith(ctx),
    });
    expect(cta.variants).toHaveLength(4);
    expect(cta.variants.every((v) => v.target === '1:2')).toBe(true);
    for (const v of cta.variants) {
      const r = applyOps(start, [v.op as Parameters<typeof applyOps>[1][number]], ctx);
      expect(r.declined).toEqual([]);
    }

    // "all" focus generates variants across subject, preheader, headline (1:1), and cta (1:2)
    const all = await proposeAbVariants(mockCfg, start, ctx, {
      focus: 'all',
      count: 2,
      tryOp: tryWith(ctx),
    });
    expect(new Set(all.variants.map((v) => v.target))).toEqual(new Set(['subject', 'preheader', '1:1', '1:2']));
    expect(all.variants).toHaveLength(8);
    // Input doc never mutated
    expect(start).toEqual(makeDoc());
  });

  it('refuses prohibited terms, copy that is too long and vague buttons, and asks once more when a figure was invented', async () => {
    let callCount = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      callCount++;
      const payload = callCount === 1
        ? {
            variants: [
              // Prohibited term -> MUST be refused!
              { target: 'subject', label: 'Bad Prohibited', angle: 'hype', hypothesis: 'Promises returns', value: 'Get guaranteed returns today' },
              // Exceeds 50-char subject limit -> MUST be refused!
              { target: 'subject', label: 'Too Long', angle: 'verbose', hypothesis: 'Too long', value: 'A'.repeat(65) },
              // Passes the rules but states a figure nobody supplied -> sent back once
              { target: 'subject', label: 'Variant A — Curiosity', angle: 'curiosity', hypothesis: 'Tests numeric hook', value: 'Could you save 25% by planning ahead?' },
              // Valid clean copy grounded in brief (April 15) -> accepted with 0 flags!
              { target: 'subject', label: 'Variant B — Timeliness', angle: 'urgency', hypothesis: 'Tests deadline clarity', value: 'Plan ahead before April 15' },
              // Vague CTA -> MUST be refused!
              { target: '1:2', label: 'Vague CTA', angle: 'vague', hypothesis: 'Bad button', value: 'Click here' },
              // Clean CTA
              { target: '1:2', label: 'Action CTA', angle: 'clarity', hypothesis: 'Direct verb lifts CTR', value: 'Schedule your review' },
            ],
            cannot: [],
          }
        : {
            variants: [
              { target: 'subject', label: 'Variant C — Clarity', angle: 'clarity', hypothesis: 'Repaired concise angle', value: 'Your spring plan, simplified' },
              { target: '1:2', label: 'Benefit CTA', angle: 'benefit', hypothesis: 'Repaired clear CTA', value: 'Reserve your review' },
            ],
            cannot: [],
          };
      return new Response(
        JSON.stringify({ choices: [{ message: { role: 'assistant', content: JSON.stringify(payload) } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const liveCfg: LlmConfig = { provider: 'openai', model: 'gpt-4.1', apiKey: 'sk-test' };
    const res = await proposeAbVariants(liveCfg, makeDoc(), ctx, {
      focus: 'all',
      count: 2,
      brief: 'Remind clients to complete their spring review before April 15.',
      tryOp: tryWith(ctx),
    });

    // Zero prohibited terms or guardrail violations in accepted variants
    expect(res.variants.every((v) => !v.after.toLowerCase().includes('guaranteed returns'))).toBe(true);
    expect(res.variants.every((v) => v.after.toLowerCase() !== 'click here')).toBe(true);

    // Refusals explicitly recorded
    expect(res.refused.map((r) => r.rule)).toContain('prohibited-term');
    expect(res.refused.map((r) => r.rule)).toContain('max-chars');
    expect(res.refused.map((r) => r.rule)).toContain('link-vague');

    // The invented 25% gave way to the clean version from the second try, while April 15 is in the brief
    expect(res.refused).toContainEqual(expect.objectContaining({ rule: 'new-fact', message: '"25%" is not in the email or the brief. Remove it.', text: 'Could you save 25% by planning ahead?' }));
    expect(res.variants.filter((v) => v.target === 'subject').map((v) => v.after)).toEqual(['Plan ahead before April 15', 'Your spring plan, simplified']);
    const grounded = res.variants.find((v) => v.after.includes('April 15'));
    expect(grounded?.flags).toEqual([]);
  });

  it('reports cleanly in cannot when no editable target exists for the requested focus', async () => {
    const lockedDoc = makeDoc();
    lockedDoc.modules[0]!.rows[0]!.columns[0]!.elements[1]!.guardrails.locked = true; // lock button

    const res = await proposeAbVariants(mockCfg, lockedDoc, ctx, {
      focus: 'cta',
      tryOp: tryWith(ctx),
    });
    expect(res.variants).toEqual([]);
    expect(res.cannot[0]).toContain('No editable cta target');
  });
});
