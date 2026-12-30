import type { Condition, Doc, Element, ElementPatch, ModuleInstance, RichBlock, Variant } from '@galley/ast';
import type { Review } from './types';
export const elementsOf = (m: Pick<ModuleInstance, 'rows'>): Element[] => m.rows.flatMap((r) => r.columns.flatMap((c) => c.elements));
export const plain = (b: RichBlock[]) => b.map((x) => (x.type === 'list' ? x.items.map((i) => i.map((r) => r.text).join('')).join('\n') : x.runs.map((r) => r.text).join(''))).join('\n');
/** One line that stands for a part: its words, or what is in it. */
export const summary = (el: Element): string => { switch (el.type) { case 'text': return plain(el.content); case 'button': return el.label; case 'image': return el.alt || 'No alternative text'; case 'spacer': return `${el.height}px space`; case 'social': return el.links.map((l) => l.label || l.network).join(', '); case 'callout': return [el.eyebrow, el.metric, el.body].filter(Boolean).join(' — '); case 'video': return el.playLabel || el.alt || 'Video'; case 'table': return el.caption; case 'form': return el.submitLabel; case 'accordion': return `${el.items.length} questions`; case 'carousel': return `${el.slides.length} slides`; default: return ''; } };
/** The element as one audience sees it, plus the segment its edits belong to. */
export function forAudience(m: ModuleInstance, el: Element, v: Variant | undefined): { el: Element; segmentId?: string; hidden?: boolean; own?: boolean } {
  const seg = m.dynamic && v ? v.selection[m.dynamic.set.id] : undefined, ver = m.dynamic?.versions.find((x) => x.segmentId === seg);
  if (!seg || !ver) return { el };
  const o: ElementPatch | undefined = ver.overrides[String(el.id)];
  return { el: o ? ({ ...el, ...o, ...('style' in el || o.style ? { style: { ...('style' in el ? el.style : {}), ...o.style } } : {}), ...(o.variables && el.type === 'custom' ? { variables: el.variables.map((x) => ({ ...x, value: o.variables![x.key] ?? x.value })) } : {}) } as Element) : el, segmentId: seg, hidden: ver.hidden, own: !!o };
}
const OPS: Record<string, string> = { eq: 'is', neq: 'is not', gt: 'over', gte: 'at least', lt: 'under', lte: 'at most', contains: 'contains', exists: 'is known' };
export const conditionText = (c: Condition | null) => (c ? c.predicates.map((x) => `${x.attribute.replace(/_/g, ' ')} ${OPS[x.op]}${x.op === 'exists' ? '' : ` ${typeof x.value === 'number' ? x.value.toLocaleString('en-US') : x.value}`}`).join(c.match === 'all' ? ' and ' : ' or ') : 'Everyone not matched above');
/** Same test the server makes, so a banned phrase shows while typing. The server still decides. */
export const banned = (text: string, terms: { term: string; reason: string; suggestion?: string }[]) => { const x = terms.find((t) => t.term && new RegExp(`(?<![\\p{L}\\p{N}])${t.term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')}(?![\\p{L}\\p{N}])`, 'iu').test(text)); return x && `“${x.term}” is not allowed. ${x.reason}${x.suggestion ? ` Try “${x.suggestion}”.` : ''}`; };
export const variantOf = (vs: Variant[], key: string | null) => vs.find((v) => v.key === key) ?? vs.at(-1);
export const words = (s: string) => { const x = s.replace(/[_.]/g, ' '); return x.charAt(0).toUpperCase() + x.slice(1); };
export const when = (s: string) => new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(s));
export const day = (s: string) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }).format(new Date(s));
/** Where a document is worked on, and what people call it. */
export const homeOf = (e: { id: string; channel?: Doc['channel'] }) => `/${e.channel === 'signature' ? 'signatures' : 'emails'}/${e.id}`;
/** Whether the last review is about exactly what would be released now. */
export const covers = (e: { content_hash: string; review: Review | null }) => e.review?.contentHash === e.content_hash && !e.review.redrawn;
export const nounOf = (e: { channel?: Doc['channel'] }) => (e.channel === 'signature' ? 'signature' : 'campaign');
export type { Doc };
