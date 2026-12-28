import type { Doc, ModuleInstance, SegmentSet } from './schema.js';
import { mapElements, mergePatch } from './util.js';

/** One concrete audience: which segment is active for each Segment Set used in the document. */
export interface Variant { key: string; label: string; selection: Record<string, string>; rules: string[] }
export const MAX_VARIANTS = 64;

export function setsIn(doc: Doc): SegmentSet[] {
  const seen = new Map<string, SegmentSet>();
  for (const m of doc.modules) if (m.dynamic) seen.set(m.dynamic.set.id, m.dynamic.set);
  return [...seen.values()];
}

export function describeCondition(set: SegmentSet, segmentId: string): string {
  const seg = set.segments.find((s) => s.id === segmentId);
  if (!seg) return 'unknown segment';
  if (!seg.condition) return 'everyone not matched above (fallback)';
  return seg.condition.predicates.map((x) => (x.op === 'exists' ? `${x.attribute} exists` : `${x.attribute} ${x.op} ${JSON.stringify(x.value)}`)).join(seg.condition.match === 'all' ? ' AND ' : ' OR ');
}

/** Every audience combination. Throws rather than silently truncating: unchecked variants must never ship. */
export function enumerateVariants(doc: Doc): Variant[] {
  const sets = setsIn(doc);
  if (!sets.length) return [{ key: 'default', label: 'Everyone', selection: {}, rules: [] }];
  const total = sets.reduce((n, s) => n * s.segments.length, 1);
  if (total > MAX_VARIANTS) throw new Error(`This document has ${total} audience combinations; the limit is ${MAX_VARIANTS}. Use fewer Segment Sets.`);
  let out: Variant[] = [{ key: '', label: '', selection: {}, rules: [] }];
  for (const set of sets)
    out = out.flatMap((v) => set.segments.map((s) => ({
      key: v.key ? `${v.key}+${s.id}` : s.id,
      label: v.label ? `${v.label} / ${s.name}` : s.name,
      selection: { ...v.selection, [set.id]: s.id },
      rules: [...v.rules, `${set.name}: ${s.name} when ${describeCondition(set, s.id)}`],
    })));
  return out;
}

/** The module as one segment sees it, or null when that segment hides it. */
export function moduleForSegment(m: ModuleInstance, segmentId: string): ModuleInstance | null {
  const { dynamic, ...rest } = m;
  const v = dynamic?.versions.find((x) => x.segmentId === segmentId);
  if (!v) return rest;
  if (v.hidden) return null;
  return mapElements(rest, (e) => (v.overrides[e.id] ? mergePatch(e, v.overrides[e.id]!) : e));
}
export function resolveVariant(doc: Doc, variant: Pick<Variant, 'selection'>): Doc {
  return { ...doc, modules: doc.modules.flatMap((m) => {
    if (!m.dynamic) return [m];
    const r = moduleForSegment(m, variant.selection[m.dynamic.set.id] ?? m.dynamic.set.segments.at(-1)!.id);
    return r ? [r] : [];
  }) };
}
