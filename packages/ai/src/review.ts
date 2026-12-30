import type { Doc } from '@galley/ast';
import type { PolicyContext } from '@galley/governance';
import { z } from 'zod';
import { factsIn } from './facts.js';
import { LlmError, type LlmConfig } from './gateway.js';
import { passagesOf, type Passage, type Target } from './places.js';
import { SOURCE_RULE, ask, fence, writerOf, type Writer } from './workspace.js';

export const FINDING_KINDS = ['unsupported_claim', 'promissory', 'absolute', 'missing_qualifier', 'inconsistent_audiences', 'other'] as const, CONCERN = ['high', 'medium', 'low'] as const;
export interface Finding { id: string; kind: (typeof FINDING_KINDS)[number]; concern: (typeof CONCERN)[number]; quote: string; target: Target; why: string; suggestion: string; /** The other half of a contradiction. */ compare?: { quote: string; target: Target }; /** `rule`: a fixed word list or comparison. `model`: the configured model. */ source: 'rule' | 'model' }
export interface Review { findings: Finding[]; discarded: number; checked: number; writer: Writer; notice: string; /** Why the model read nothing. The findings then come from the word list and the comparison of figures alone. */ unreviewed?: string }
export const REVIEW_NOTICE = 'Suggestions to help you prepare for review. Not legal advice, not an approval, and not a substitute for your legal and compliance reviewers.';
const MAX_FINDINGS = 40, S = { type: 'string' };
export const REVIEW_SCHEMA = { type: 'object', additionalProperties: false, required: ['findings'], properties: { findings: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['ref', 'quote', 'kind', 'concern', 'why', 'suggestion', 'compare_ref', 'compare_quote'], properties: { ref: S, quote: S, kind: { type: 'string', enum: [...FINDING_KINDS] }, concern: { type: 'string', enum: [...CONCERN] }, why: S, suggestion: S, compare_ref: S, compare_quote: S } } } } };
const Findings = z.object({ findings: z.array(z.object({ ref: z.string(), quote: z.string(), kind: z.enum(FINDING_KINDS), concern: z.enum(CONCERN), why: z.string(), suggestion: z.string(), compare_ref: z.string(), compare_quote: z.string() })) });

/** Finds a quote in a text, forgiving only spacing and curly quotes, and returns the text's own words. */
export function locate(text: string, quote: string): string | null {
  const q = quote.trim(); if (q.length < 3 && !/\d/.test(q)) return null;
  const re = [...q.replace(/\s+/g, ' ')].map((c) => (c === ' ' ? '\\s+' : /['‘’]/.test(c) ? "['‘’]" : /["“”]/.test(c) ? '["“”]' : /[-–—]/.test(c) ? '[-–—]' : c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'))).join('');
  return new RegExp(re, 'u').exec(text)?.[0] ?? null;
}
const CLEARANCE = /\blegal(?:ly)? (?:advice|compliant|approved|cleared)\b|\b(?:is|are|looks?|seems?|fully|now) (?:compliant|approved|cleared)\b|\b(?:approved|cleared) (?:for|to)\b/gi;
// "Has not been approved for" is a finding, not a clearance.
const clears = (x: string) => [...x.matchAll(CLEARANCE)].some((m) => !/(?:\b(?:not|never|no longer)|n['’]t)\s+(?:(?:yet|been|be|fully|really)\s+){0,2}$/i.test(x.slice(0, m.index)));
// A review must never read as a clearance, whatever a model writes.
const tidy = (s: string) => s.replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s+/).filter((x) => !clears(x)).join(' ').slice(0, 400);

const LEXICON: { kind: Finding['kind']; concern: Finding['concern']; re: RegExp; why: string; suggestion: string }[] = [
  { kind: 'promissory', concern: 'high', re: /\b(?:guarantee[ds]?|guaranteed returns?|risk[- ]free|no risk|can(?:no|')t lose|will (?:double|grow|increase|outperform|beat|earn)|assured returns?|secure your future)\b/i, why: 'This reads as a promise of a result.', suggestion: 'Describe what the service does, or say what may happen and what it depends on.' },
  { kind: 'absolute', concern: 'medium', re: /\b(?:always|never|every client|everyone|completely|100%|zero (?:fees?|cost|risk)|no fees?|totally|without exception|instantly|unlimited)\b/i, why: 'An absolute statement is wrong if there is one exception.', suggestion: 'Add the conditions, or use a word such as "most" if records support it.' },
  { kind: 'unsupported_claim', concern: 'medium', re: /#1\b|\bnumber one\b|\b(?:best|leading|lowest|highest|fastest|top[- ]rated|award[- ]winning|most trusted|proven|safest|unmatched|industry[- ]leading)\b/i, why: 'A comparison or ranking needs evidence and a source.', suggestion: 'Name the source and date, or remove the comparison.' },
  { kind: 'missing_qualifier', concern: 'medium', re: /\bfree\b(?!\s+of\b)|\bsave (?:up to )?[$€£]?\d|\b\d+(?:\.\d+)?\s?%|\b(?:bonus|cash back|discount|lower rates?)\b/i, why: 'An offer, rate or saving usually needs its conditions close by.', suggestion: 'State who qualifies, any limits and when it ends.' },
];
/** The same every time, whatever writer is configured. */
export function ruleFindings(list: Passage[], lang: string): Omit<Finding, 'id'>[] {
  const out: Omit<Finding, 'id'>[] = [];
  for (const p of list) for (const l of LEXICON) {
    // "Does not guarantee" is a disclaimer, not a promise.
    const m = [...p.text.matchAll(new RegExp(l.re.source, 'gi'))].find((x) => !/\b(?:not|no|cannot|can't|never)\s+(?:\w+\s+)?$/i.test(p.text.slice(0, x.index)));
    if (!m || (l.kind === 'missing_qualifier' && /\b(?:terms|conditions) apply\b/i.test(p.text))) continue;
    out.push({ kind: l.kind, concern: l.concern, quote: m[0], target: p.target, why: l.why, suggestion: l.suggestion, source: 'rule' });
  }
  // The same element should not state different figures to different audiences.
  const hard = (t: string) => factsIn(t, lang).filter((f) => f.kind !== 'name' && f.kind !== 'claim');
  for (const p of list.filter((x) => x.target.audienceId)) {
    const base = list.find((x) => !x.target.audienceId && x.target.moduleId === p.target.moduleId && x.target.elementId === p.target.elementId); if (!base) continue;
    const mine = hard(p.text), theirs = hard(base.text);
    for (const kind of ['price', 'percentage', 'date', 'number'] as const) { const a = mine.filter((f) => f.kind === kind), b = theirs.filter((f) => f.kind === kind), odd = a.find((f) => !b.some((x) => x.keys.join() === f.keys.join())); if (odd && b[0]) out.push({ kind: 'inconsistent_audiences', concern: 'high', quote: odd.text, target: p.target, why: `${p.target.audience} sees "${odd.text}" where the base says "${b[0].text}".`, suggestion: 'Confirm that the difference is intended and can be supported.', compare: { quote: b[0].text, target: base.target }, source: 'rule' }); }
  }
  return out;
}

export async function reviewCopy(cfg: LlmConfig, doc: Doc, ctx: PolicyContext, o: { brief?: string; signal?: AbortSignal } = {}): Promise<Review> {
  const list = passagesOf(doc), found = ruleFindings(list, doc.lang), byRef = new Map(list.map((p) => [p.ref, p]));
  let discarded = 0, unreviewed: string | undefined;
  if (cfg.provider !== 'mock') {
    const out = await ask(cfg, { system: `You prepare marketing copy for review by a company's own legal and compliance team. You list what a careful reviewer would question. You do not approve, block or give legal advice.
Look for: unsupported claims, promissory or absolute language, missing qualifiers or conditions, and statements that disagree between audiences.
How to answer:
- quote: the exact words from the passage, copied character for character and as short as makes sense. A finding whose quote is not in the passage is thrown away.
- ref: the ref of that passage. For a disagreement between audiences also give compare_ref and compare_quote; otherwise "".
- why: one or two plain sentences. suggestion: what the writer could change or check, without new facts.
- At most ${MAX_FINDINGS} findings, most serious first. Return none if there are none. Never say the copy is compliant or approved.
Terms this brand already prohibits: ${ctx.brand.prohibited.map((x) => x.term).join(', ') || 'none'}.
${SOURCE_RULE}`, before: o.brief ? fence('brief', o.brief) : '', request: { task: 'review', lang: doc.lang, passages: list.map((p) => ({ ref: p.ref, where: p.target.label, text: p.text })) }, schema: REVIEW_SCHEMA, shape: Findings, signal: o.signal }).catch((e: unknown) => {
      // What the word list found is still true when the model can't answer.
      if (!(e instanceof LlmError)) throw e;
      unreviewed = e.message; return { findings: [] };
    });
    discarded += Math.max(0, out.findings.length - MAX_FINDINGS);
    for (const f of out.findings.slice(0, MAX_FINDINGS)) {
      const at = byRef.get(f.ref), quote = at && locate(at.text, f.quote), other = f.compare_ref ? byRef.get(f.compare_ref) : undefined, second = other && locate(other.text, f.compare_quote), why = tidy(f.why);
      if (!at || !quote || !why || (f.kind === 'inconsistent_audiences' && (!second || (other === at && second === quote)))) { discarded++; continue; }
      found.push({ kind: f.kind, concern: f.concern, quote, target: at.target, why, suggestion: tidy(f.suggestion), ...(second ? { compare: { quote: second, target: other!.target } } : {}), source: 'model' });
    }
  }
  const order = (c: Finding['concern']) => CONCERN.indexOf(c), kept = found.filter((f, i) => !found.slice(0, i).some((x) => x.target.label === f.target.label && x.kind === f.kind && x.quote === f.quote));
  return { findings: kept.sort((a, b) => order(a.concern) - order(b.concern)).slice(0, MAX_FINDINGS * 2).map((f, n) => ({ id: `f${n + 1}`, ...f })), discarded, checked: list.length, writer: writerOf(cfg), notice: REVIEW_NOTICE, ...(unreviewed ? { unreviewed } : {}) };
}
