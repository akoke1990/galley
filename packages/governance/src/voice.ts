import type { BrandBook } from '@galley/ast';
import type { Declined } from './errors.js';

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const termRe = (t: string) => new RegExp(`(?<![\\p{L}\\p{N}])${esc(t).replace(/\s+/g, '\\s+')}(?![\\p{L}\\p{N}])`, 'iu');

/** Prohibited terms are hard rules: copy containing one is declined on write. */
export function prohibitedTerms(text: string, brand: BrandBook, path: string): Declined[] {
  return brand.prohibited.filter((x) => termRe(x.term).test(text)).map((x) => ({
    code: 'GUARDRAIL_VIOLATION', rule: 'prohibited-term', path, attempted: x.term, allowed: x.suggestion,
    message: `"${x.term}" is a prohibited term: ${x.reason}${x.suggestion ? ` Try "${x.suggestion}".` : ''}`,
  }));
}

export interface VoiceNote { rule: string; message: string; excerpt: string }
/** Voice is advisory: it reports and never blocks a write. */
export function evaluateVoice(text: string, brand: BrandBook): VoiceNote[] {
  const { voice } = brand, out: VoiceNote[] = [], excerpt = text.slice(0, 80);
  const bangs = (text.match(/!/g) ?? []).length;
  if (bangs > voice.maxExclamations) out.push({ rule: 'voice-exclamation', message: `${bangs} exclamation marks; the brand voice allows ${voice.maxExclamations}.`, excerpt });
  if (voice.avoidAllCaps) {
    const caps = text.match(/\b[A-Z]{5,}\b/g);
    if (caps) out.push({ rule: 'voice-caps', message: `Avoid all-caps words: ${[...new Set(caps)].join(', ')}.`, excerpt });
  }
  for (const s of text.split(/[.!?\n]+/)) {
    const n = s.trim().split(/\s+/).filter(Boolean).length;
    if (n > voice.maxSentenceWords) out.push({ rule: 'voice-sentence-length', message: `A ${n}-word sentence; the brand voice allows ${voice.maxSentenceWords}.`, excerpt: s.trim().slice(0, 80) });
  }
  for (const x of voice.preferred) if (termRe(x.avoid).test(text)) out.push({ rule: 'voice-preferred-term', message: `Say "${x.use}" instead of "${x.avoid}".`, excerpt });
  return out;
}
