import { canonicalJson, elementText, elementsOf, findModule, instantiate, mapElements, mergePatch, type Doc, type DynamicModule, type Element, type ElementPatch, type ModuleDef, type ModuleInstance } from '@galley/ast';
import { GalleyError, type Declined } from './errors.js';
import { vetPatch, writerFields, type PolicyContext } from './policy.js';

export interface ModuleMigrationDiff {
  fromVersion: number;
  toVersion: number;
  /** Slots whose copy came along. */
  preserved: string[];
  added: string[];
  removed: string[];
  warnings: string[];
}
/** `declined` lists copy the new version does not allow. Its slot holds the new version's own copy instead. */
export interface ModuleMigrationResult { upgraded: ModuleInstance; diff: ModuleMigrationDiff; declined: Declined[] }

const label = (e: Element): string => e.name ?? e.type.replace(/^./, (c) => c.toUpperCase());
const same = (a: unknown, b: unknown): boolean => canonicalJson(a ?? null) === canonicalJson(b ?? null);
/** Fields that only make sense together. A refused link must not leave its label on another link, nor a refused picture its alt text on another picture. */
const APART: ReadonlySet<string> = new Set(['visible', 'tracking', 'trackingDisabled', 'variables', 'style']);
const PICTURE = ['width', 'height', 'bytes'] as const;

/**
 * Pairs old slots with new ones: the same id under the same name, or a name that only one slot of that type has on each side.
 * A slot is never matched by position, because copy in the wrong slot is worse than copy that has to be typed again.
 */
function pairs(before: Element[], after: Element[]): Map<Element, Element> {
  const alike = (a: Element, b: Element) => a.type === b.type && a.name === b.name, out = new Map<Element, Element>(), used = new Set<Element>();
  const pair = (next: Element, old?: Element) => { if (old && !used.has(old)) { out.set(next, old); used.add(old); } };
  for (const next of after) pair(next, before.find((old) => old.id === next.id && alike(old, next)));
  for (const next of after) if (next.name && !out.has(next) && after.filter((x) => alike(x, next)).length === 1) { const old = before.filter((x) => alike(x, next)); if (old.length === 1) pair(next, old[0]); }
  return out;
}

/** What a writer changed in a slot, as a patch on its new version. Colors and sizes are left out, because those follow the new version. */
function carried(old: Element, next: Element): ElementPatch {
  const { style: _style, ...mine } = writerFields(old) as Record<string, unknown>, theirs = writerFields(next) as Record<string, unknown>;
  const patch = Object.fromEntries(Object.entries(mine).filter(([k, v]) => k !== 'variables' && !same(v, theirs[k])));
  // Sizes belong to the picture. If it stays the same, so does the new version's crop.
  if ((next.type === 'image' || next.type === 'video') && !('src' in patch) && !('thumbnailSrc' in patch)) for (const k of PICTURE) delete patch[k];
  if (old.type === 'custom' && next.type === 'custom') {
    const now = new Map(next.variables.map((v) => [v.key, v.value])), vars = Object.fromEntries(old.variables.filter((v) => v.editable && !same(v.value, now.get(v.key))).map((v) => [v.key, v.value]));
    if (Object.keys(vars).length) patch.variables = vars;
  }
  return patch as ElementPatch;
}

/**
 * Moves a section to a newer version of its module. Everything it carries is checked against the new version, like any edit:
 * what is refused is listed and never kept. Audience versions are checked too, and follow their slots.
 */
export function migrateModuleInstance(instance: ModuleInstance, target: ModuleDef, ctx: PolicyContext): ModuleMigrationResult {
  const fresh = instantiate(target, instance.id), before = elementsOf(instance), matched = pairs(before, elementsOf(fresh)), at = `modules.${instance.id}`;
  const declined: Declined[] = [], preserved: string[] = [], added: string[] = [], warnings: string[] = [];
  /** Applies what the new version allows, and lists the rest with the copy it replaced. Copy goes in whole or not at all. */
  const take = (next: Element, patch: ElementPatch, path: string, slot: string, was: string): ElementPatch => {
    const r = vetPatch(next, patch, path, ctx);
    if (!r.declined.length) return r.patch;
    declined.push(...r.declined.map((d) => ({ ...d, message: d.rule === 'locked' && next.guardrails.locked ? `${slot} is locked in v${target.version}, so it has the approved wording now.` : `${slot}: ${d.message}`, ...(was ? { attempted: was } : {}) })));
    const whole = Object.keys(patch).every((k) => APART.has(k) || k in r.patch);
    return whole ? r.patch : Object.fromEntries(Object.entries(r.patch).filter(([k]) => APART.has(k))) as ElementPatch;
  };

  const base = mapElements(fresh, (next) => {
    const old = matched.get(next);
    if (!old) { added.push(label(next)); return next; }
    const patch = carried(old, next);
    // Wording that was locked before was never the writer's, so replacing it is not a loss.
    if (next.guardrails.locked && old.guardrails.locked) return next;
    const refusals = declined.length, ok = Object.keys(patch).length ? take(next, patch, `${at}.elements.${next.id}`, label(next), elementText(old)) : {};
    if (declined.length === refusals && !next.guardrails.locked) preserved.push(label(next));
    return mergePatch(next, ok);
  });
  const kept = new Set(matched.values()), removed = before.filter((e) => !kept.has(e)).map(label), now = new Map(elementsOf(base).map((e) => [e.id, e])), home = new Map([...matched].map(([next, old]) => [String(old.id), next.id]));

  let dynamic: DynamicModule | undefined;
  if (instance.dynamic) {
    dynamic = structuredClone(instance.dynamic);
    for (const v of dynamic.versions) {
      const who = dynamic.set.segments.find((s) => s.id === v.segmentId)?.name ?? v.segmentId, moved: Record<string, ElementPatch> = {};
      for (const [id, patch] of Object.entries(v.overrides)) {
        const old = before.find((e) => String(e.id) === id), next = now.get(home.get(id) ?? NaN);
        if (!next) { warnings.push(`${old ? label(old) : 'A slot'} is gone, and so is its copy for ${who}.`); continue; }
        const ok = take(next, patch, `${at}.segments.${v.segmentId}.elements.${next.id}`, `${label(next)} for ${who}`, old ? elementText(mergePatch(old, patch)) : '');
        if (Object.keys(ok).length) moved[next.id] = ok;
      }
      v.overrides = moved;
    }
  }

  const variation = instance.variation && target.variations.includes(instance.variation) ? instance.variation : undefined;
  if (instance.variation && !variation) declined.push({ code: 'GUARDRAIL_VIOLATION', rule: 'variation', path: `${at}.variation`, message: `The ${ctx.brand.variations.find((v) => v.key === instance.variation)?.name ?? instance.variation} style is not available in v${target.version}, so the standard one is used.`, attempted: instance.variation, allowed: target.variations });
  const look = (e: Element) => ('style' in e ? e.style : null);
  if (!same(instance.style, fresh.style) || [...matched].some(([next, old]) => !same(look(next), look(old)))) warnings.push(`Colors, sizes and spacing now follow v${target.version}.`);

  const upgraded: ModuleInstance = { ...base, ...(dynamic ? { dynamic } : {}), ...(variation ? { variation } : {}), ...(instance.when ? { when: structuredClone(instance.when) } : {}) };
  return { upgraded, declined, diff: { fromVersion: instance.version, toVersion: target.version, preserved, added, removed, warnings } };
}

/** Works out what moving one section to its module's latest version would do. Throws when there is nothing to move to. */
export function planUpgrade(doc: Doc, moduleId: number, ctx: PolicyContext): ModuleMigrationResult {
  const m = findModule(doc, moduleId), target = ctx.modules.find((x) => x.key === m?.key);
  if (!m) throw new GalleyError('NOT_FOUND', `Module ${moduleId} is not in this document.`);
  if (!target) throw new GalleyError('VALIDATION', `${m.name} was removed from the library. Replace it with another module.`);
  if (target.version <= m.version) throw new GalleyError('VALIDATION', `${m.name} is already on the latest version.`);
  return migrateModuleInstance(m, target, { ...ctx, channel: doc.channel });
}
