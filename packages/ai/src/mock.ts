import type { BrandBook } from '@galley/ast';
import { sampleAnswer } from './sample.js';
import type { Slot } from './slots.js';

interface Meta { round: number; task: 'brief' | 'translate'; lang: string; brief: string; brand: BrandBook; subject: unknown; preheader: unknown; slots: (Slot & { problem?: string })[] }
const clip = (s: string, max = 400) => { if (s.length <= max) return s; const cut = s.slice(0, max); return (cut.lastIndexOf('. ') > max * 0.4 ? cut.slice(0, cut.lastIndexOf('. ') + 1) : cut.slice(0, Math.max(cut.lastIndexOf(' '), 1))).trim().replace(/[,;:]$/, ''); };
const field = (brief: string, names: string) => new RegExp(`^(?:[-*#\\s]*)(?:\\*\\*)?(?:${names})(?:\\*\\*)?\\s*:\\s*(?:\\*\\*)?\\s*(.+)$`, 'im').exec(brief)?.[1]?.trim();

/**
 * A deterministic stand-in for a model, so the product works with no key. It rearranges sentences from the brief.
 * Its first answer to a brief deliberately breaks a rule, so the decline and repair loop is always exercised.
 */
export function mockComplete(meta: unknown): unknown {
  const special = sampleAnswer(meta); if (special) return special;
  const m = meta as Meta, max = (x: unknown) => (typeof x === 'object' && x ? (x as { maxChars: number }).maxChars : 0);
  if (m.task === 'translate') return { subject: '', preheader: '', copy: m.slots.map((s) => ({ ref: s.ref, text: s.kind === 'text' ? s.current.replace(/^(#{1,3} |- )?/, `$1[${m.lang}] `) : clip(`[${m.lang}] ${s.current}`, s.maxChars) })).map((c, i) => ({ ...c, text: m.slots[i]!.maxChars && c.text.length > m.slots[i]!.maxChars! ? m.slots[i]!.current : c.text })) };
  const topic = field(m.brief, 'headline|campaign|title|subject') ?? m.brief.split('\n').map((l) => l.replace(/^#+\s*/, '').trim()).find(Boolean) ?? 'Your update';
  const cta = field(m.brief, 'cta|call to action|button') ?? 'See your options', audience = field(m.brief, 'message|key message|summary');
  const facts = m.brief.split('\n').map((l) => l.replace(/^[-*]\s+/, '').trim()).filter((l) => l.length > 30 && !/^#|^\*{0,2}[A-Z][\w ]{2,24}\*{0,2}:/.test(l));
  // A fact about one of several audiences isn't for the copy they all get.
  const groups = (field(m.brief, 'audiences?') ?? '').split(/,|\band\b/).map((g) => g.trim().toLowerCase()).filter((g) => g.length > 3);
  const everyone = facts.filter((l) => { const named = groups.filter((g) => l.toLowerCase().includes(g)).length; return !named || named === groups.length; });
  const lines = [...(audience ? [audience] : []), ...everyone], term = m.brand.prohibited[0]?.term ?? '';
  // The first fact is the preheader, so it comes last in the email itself. Each is used once, and a place with no fact left keeps its words.
  const left = [...lines.slice(1), ...lines.slice(0, 1)];
  const copy = m.slots.map((s, i) => {
    if (s.kind === 'button') return { ref: s.ref, text: clip(cta, s.maxChars) };
    if (s.heading) return { ref: s.ref, text: `${/^#+/.exec(s.current)?.[0] ?? '#'} ${m.round === 0 && i === 0 && term ? `${clip(topic, 30)} with ${term}` : clip(i === 0 || !s.current ? topic : s.current.replace(/^#+\s*/, '').split('\n')[0]!, s.maxChars)}` };
    // What a list is about, and who a letter is from, can't be told from a brief by rearranging it.
    if (/^(?:-|\d+\.) /.test(s.current)) return { ref: s.ref, text: s.current };
    const greeting = /^(?:hello|hi|dear)\b[^\n]*\n+/i.exec(s.current)?.[0] ?? '', body = left.shift();
    return { ref: s.ref, text: body ? greeting + clip(body, (s.maxChars ?? 400) - greeting.length) : (m.round === 0 && s.current) || clip(topic, s.maxChars) };
  });
  return { subject: max(m.subject) ? clip(topic, max(m.subject)) : '', preheader: max(m.preheader) ? clip(lines[0] ?? topic, max(m.preheader)) : '', copy };
}
