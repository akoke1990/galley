import { findElement, type Doc } from '@galley/ast';
import { applyOps } from '@galley/governance';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ctx, makeDoc } from '../../governance/test/fixtures.js';
import { localizeDoc, tryWith, type LlmConfig } from '../src/index.js';

const mockCfg: LlmConfig = { provider: 'mock', model: 'sample' };

afterEach(() => {
  vi.restoreAllMocks();
});

describe('1-Click AI Localization + Expansion Guardrails', () => {
  it('localizes settings and unlocked modules to de-DE, enforces maxChars through tryOp, flags expansion, and keeps locked footer untouched', async () => {
    const start = makeDoc();
    const res = await localizeDoc(mockCfg, start, ctx, {
      targetLang: 'de-DE',
      tryOp: tryWith(ctx),
    });

    expect(res.sourceLang).toBe('en-US');
    expect(res.targetLang).toBe('de-DE');
    expect(res.doc.lang).toBe('de-DE');
    // Original doc is never mutated
    expect(start.lang).toBe('en-US');
    expect(start.settings.subject).toBe('Plan ahead');

    // Settings and Hero elements translated
    expect(res.doc.settings.subject).not.toBe(start.settings.subject);
    expect(res.doc.settings.preheader).not.toBe(start.settings.preheader);
    const btn = findElement(res.doc.modules[0]!, 2);
    expect(btn?.type).toBe('button');
    if (btn?.type === 'button') {
      expect(btn.label).not.toBe('Book a review');
      expect(btn.label.length).toBeLessThanOrEqual(24); // guardrail preserved!
    }

    // Locked legal footer completely untouched
    expect(res.doc.modules[1]).toEqual(start.modules[1]);

    // Expansion guardrails triggered for expanded German copy (> 125% & near maxChars)
    expect(res.expansionFlags.some((f) => f.reason === 'expansion_ratio')).toBe(true);
    expect(res.expansionFlags.some((f) => f.reason === 'near_max_chars' && f.ref === '1.2')).toBe(true);

    // Regional disclaimer review surfaced
    expect(res.disclaimerReview.required).toBe(true);
    expect(res.disclaimerReview.notes.some((n) => n.key === 'risk')).toBe(true);
    expect(res.disclaimerReview.notes.some((n) => n.key === 'locked_module_footer')).toBe(true);

    // All accepted ops replay cleanly with zero guardrail declines
    const replayed = applyOps(start, res.changes.map((c) => c.op as Parameters<typeof applyOps>[1][number]), ctx);
    expect(replayed.declined).toEqual([]);
  });

  it('flags buttons longer than 28 characters as likely to wrap on mobile', async () => {
    const doc = makeDoc();
    const btn = findElement(doc.modules[0]!, 2)!;
    btn.guardrails.maxChars = 60; // allow longer German button through guardrail so wrap warning fires

    const res = await localizeDoc(mockCfg, doc, ctx, {
      targetLang: 'de-DE',
      tryOp: tryWith(ctx),
    });

    const wrapFlag = res.expansionFlags.find((f) => f.reason === 'button_mobile_wrap' && f.ref === '1.2');
    expect(wrapFlag).toBeDefined();
    expect(wrapFlag?.severity).toBe('high');
    expect(wrapFlag?.translatedChars).toBeGreaterThan(28);
  });

  it('enforces glossary terms deterministically in sample mode and works cleanly for ja-JP', async () => {
    const resDe = await localizeDoc(mockCfg, makeDoc(), ctx, {
      targetLang: 'de-DE',
      glossary: [{ source: 'review', target: 'Portfoliogespräch' }],
      tryOp: tryWith(ctx),
    });

    expect(resDe.glossaryChecks.length).toBeGreaterThan(0);
    expect(resDe.glossaryChecks.every((g) => g.matched)).toBe(true);

    const resJa = await localizeDoc(mockCfg, makeDoc(), ctx, {
      targetLang: 'ja-JP',
      tryOp: tryWith(ctx),
    });
    expect(resJa.doc.lang).toBe('ja-JP');
    expect(resJa.doc.settings.subject).toBe('将来の計画を立てる');
    // Concise Japanese should not falsely trigger expansion ratio warnings
    expect(resJa.expansionFlags.filter((f) => f.reason === 'expansion_ratio')).toEqual([]);
  });

  it('supports v2 callout elements and checks live LLM glossary misses, dropped figures, and forbidden links', async () => {
    const doc: Doc = structuredClone(makeDoc());
    doc.modules[0]!.rows[0]!.columns[0]!.elements.push({
      id: 5,
      type: 'callout',
      name: 'Rate card',
      visible: true,
      eyebrow: 'Annual review',
      metric: '45 minutes',
      body: 'Hello {{first_name|there}}, review your 2026 plan.',
      style: { color: '#0B2545', background: '#FFFFFF', accentColor: '#C9A227' },
      guardrails: { maxChars: 120 },
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({
      choices: [{
        message: {
          role: 'assistant',
          content: JSON.stringify({
            edits: [
              { action: 'rewrite', ref: 'subject', property: '', value: 'Planifiez votre avenir', reason: 'Translated subject' },
              { action: 'rewrite', ref: 'preheader', property: '', value: 'Un bilan rapide', reason: 'Translated preheader' },
              { action: 'rewrite', ref: '1.1', property: '', value: '# Planifiez votre avenir', reason: 'Translated heading' },
              { action: 'rewrite', ref: '1.2', property: '', value: 'Réserver votre bilan', reason: 'Translated button (missed glossary)' },
              { action: 'rewrite', ref: '1.5#eyebrow', property: '', value: 'Bilan annuel', reason: 'Translated eyebrow' },
              { action: 'rewrite', ref: '1.5#metric', property: '', value: 'Une heure', reason: 'Dropped 45' },
              { action: 'rewrite', ref: '1.5#body', property: '', value: 'Bonjour, examinez votre plan 2026.', reason: 'Dropped first_name tag' },
              { action: 'rewrite', ref: '2.1', property: '', value: 'Tentative sur pied de page verrouillé', reason: 'Locked element attack' },
            ],
            cannot: [],
          }),
        },
      }],
    }), { status: 200, headers: { 'content-type': 'application/json' } }));

    const liveCfg: LlmConfig = { provider: 'openai', model: 'gpt-4.1', apiKey: 'sk-test' };
    const res = await localizeDoc(liveCfg, doc, ctx, {
      targetLang: 'fr-FR',
      glossary: [{ source: 'review', target: 'entretien conseil' }],
      tryOp: tryWith(ctx),
    });

    // Locked footer attack refused
    expect(res.refused.some((r) => r.rule === 'locked')).toBe(true);
    // Dropping {{first_name}} refused
    expect(res.refused.some((r) => r.rule === 'dropped-fact' && r.message.includes('first_name'))).toBe(true);
    // Missed glossary term flagged
    expect(res.glossaryChecks.some((g) => g.ref === '1.2' && !g.matched)).toBe(true);
    // Dropped numeric figure (45) flagged on accepted callout metric
    const metricChange = res.changes.find((c) => c.target.element === 'Rate card' && c.before === '45 minutes');
    expect(metricChange?.flags).toMatchObject([{ type: 'dropped', kind: 'number', text: '45' }]);
  });
});
