import { elementsOf, isLegalPart, mergePatch, type Doc, type Element, type ElementPatch, type RichBlock, type Run } from '@galley/ast';
import { z } from 'zod';

/** One place a model may write. Everything else in the document is invisible to it. */
export interface Slot { ref: string; module: string; purpose: string; kind: 'text' | 'button' | 'image_alt'; current: string; heading: boolean; maxChars?: number; minChars?: number; audience?: string }

const runsMd = (runs: Run[]) => runs.map((r) => { const s = r.bold ? `**${r.text}**` : r.text; return r.link ? `[${s}](${r.link.url})` : s; }).join('');
export const blocksMd = (b: RichBlock[]) => b.map((x) => (x.type === 'heading' ? `${'#'.repeat(x.level)} ${runsMd(x.runs)}` : x.type === 'list' ? x.items.map((i, n) => `${x.ordered ? `${n + 1}.` : '-'} ${runsMd(i)}`).join('\n') : runsMd(x.runs))).join('\n\n');
function mdRuns(s: string): Run[] {
  const out: Run[] = [], re = /\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*/g; let at = 0;
  for (const m of s.matchAll(re)) {
    if (m.index > at) out.push({ text: s.slice(at, m.index) });
    out.push(m[1] ? { text: m[1].replace(/\*\*/g, ''), link: { url: m[2]! }, ...(m[1].startsWith('**') ? { bold: true } : {}) } : { text: m[3]!, bold: true });
    at = m.index + m[0].length;
  }
  if (at < s.length || !out.length) out.push({ text: s.slice(at) });
  return out;
}
/** A small Markdown subset, so models write real headings and lists rather than typed bullets. */
export function mdBlocks(md: string): RichBlock[] {
  const out: RichBlock[] = [];
  for (const part of md.replace(/\r/g, '').split(/\n{2,}|\n(?=#{1,3} )|(?<=^#{1,3} .*)\n/m)) {
    const lines = part.split('\n').map((l) => l.trim()).filter(Boolean);
    if (!lines.length) continue;
    const h = /^(#{1,3}) (.+)$/.exec(lines[0]!);
    if (h && lines.length === 1) { out.push({ type: 'heading', level: h[1]!.length as 1 | 2 | 3, runs: mdRuns(h[2]!) }); continue; }
    const items = lines.map((l) => /^(?:[-*•]|(\d+)[.)]) +(.+)$/.exec(l));
    if (items.every(Boolean)) out.push({ type: 'list', ordered: items[0]![1] !== undefined, items: items.map((m) => mdRuns(m![2]!)) });
    else out.push({ type: 'paragraph', runs: mdRuns(lines.join(' ')) });
  }
  return out.length ? out : [{ type: 'paragraph', runs: [{ text: '' }] }];
}

function slot(el: Element, ref: string, module: string, audience?: string): Slot[] {
  if (el.guardrails.locked || !el.visible) return [];
  const base = { ref, module, purpose: el.name ?? el.type, ...(el.guardrails.maxChars ? { maxChars: el.guardrails.maxChars } : {}), ...(el.guardrails.minChars ? { minChars: el.guardrails.minChars } : {}), ...(audience ? { audience } : {}) };
  if (el.type === 'text') return [{ ...base, kind: 'text', current: blocksMd(el.content), heading: el.content[0]?.type === 'heading' }];
  if (el.type === 'button') return [{ ...base, kind: 'button', current: el.label, heading: false }];
  if (el.type === 'image' && !el.decorative) return [{ ...base, kind: 'image_alt', current: el.alt, heading: false }];
  return [];
}
/**
 * Slots for base copy and, when asked, for each audience version that has its own copy. A draft leaves the header, the footer and legal
 * text alone, locked or not: they say who is writing and how to stop it, and no brief is about that. `frame` offers them to a translation.
 */
export function slotsOf(doc: Doc, opt: { audiences?: boolean; images?: boolean; frame?: boolean } = {}): Slot[] {
  return doc.modules.filter((m) => opt.frame || (m.role === 'content' && !isLegalPart(m))).flatMap((m) => elementsOf(m).flatMap((el) => [
    ...slot(el, `${m.id}.${el.id}`, m.name),
    ...(opt.audiences && m.dynamic ? m.dynamic.versions.flatMap((v) => (v.overrides[el.id] && !v.hidden ? slot(mergePatch(el, v.overrides[el.id]!), `${m.id}.${el.id}@${v.segmentId}`, m.name, m.dynamic!.set.segments.find((s) => s.id === v.segmentId)?.name) : [])) : []),
  ])).filter((s) => opt.images || s.kind !== 'image_alt');
}
export const CopyOutput = z.object({ subject: z.string(), preheader: z.string(), copy: z.array(z.object({ ref: z.string(), text: z.string() })) });
export type CopyOutput = z.infer<typeof CopyOutput>;
export const COPY_SCHEMA = { type: 'object', additionalProperties: false, required: ['subject', 'preheader', 'copy'], properties: { subject: { type: 'string' }, preheader: { type: 'string' }, copy: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['ref', 'text'], properties: { ref: { type: 'string' }, text: { type: 'string' } } } } } };
export const slotPatch = (s: Slot, text: string): ElementPatch => (s.kind === 'text' ? { content: mdBlocks(text) } : s.kind === 'button' ? { label: text.trim() } : { alt: text.trim() });
