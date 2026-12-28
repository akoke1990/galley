import { z } from 'zod';
import { ElementPatch, MAX_VARIANTS, SegmentSet, When, findElement, findModule, instantiate, mapElements, mergePatch, nextModuleId, type Doc, type DynamicModule, type ModuleInstance } from '@galley/ast';
import { GalleyError, type Declined } from './errors.js';
import { checkTracking, locked, vetPatch, type PolicyContext } from './policy.js';
import { prohibitedTerms } from './voice.js';

/** The complete vocabulary for changing a document. Every client speaks this. */
const segmentCopy = z.object({ segment: z.string().describe('Segment id or name'), hidden: z.boolean().optional(), elements: z.array(z.object({ id: z.number().int(), patch: ElementPatch })).default([]) });
export const Op = z.discriminatedUnion('op', [
  z.object({ op: z.literal('update_element'), moduleId: z.number().int(), elementId: z.number().int(), patch: ElementPatch }),
  z.object({ op: z.literal('update_module_style'), moduleId: z.number().int(), background: z.string() }),
  z.object({ op: z.literal('update_settings'), title: z.string().optional(), subject: z.string().optional(), preheader: z.string().optional() }),
  z.object({ op: z.literal('add_module'), key: z.string(), beforeModuleId: z.number().int().optional(), moduleId: z.number().int().positive().optional().describe('An unused id for the new module. Leave out to get the next one') }),
  z.object({ op: z.literal('move_module'), moduleId: z.number().int(), beforeModuleId: z.number().int().optional().describe('Leave out to move it to the end') }),
  z.object({ op: z.literal('duplicate_module'), moduleId: z.number().int() }),
  z.object({ op: z.literal('delete_module'), moduleId: z.number().int() }),
  z.object({ op: z.literal('update_module_version'), moduleId: z.number().int() }),
  z.object({ op: z.literal('reorder'), order: z.array(z.number().int()) }),
  z.object({ op: z.literal('set_tracking'), values: z.record(z.string(), z.string()) }),
  z.object({ op: z.literal('apply_variation'), variation: z.string(), moduleId: z.number().int().optional() }),
  z.object({ op: z.literal('apply_segment_set'), moduleId: z.number().int(), set: SegmentSet, segments: z.array(segmentCopy).default([]) }),
  z.object({ op: z.literal('update_segment'), dynamicId: z.string(), segment: segmentCopy }),
  z.object({ op: z.literal('remove_segment_set'), moduleId: z.number().int() }),
  z.object({ op: z.literal('set_when'), moduleId: z.number().int(), when: When.nullable().describe('Signatures only: the office countries and dates this part is for. null shows it to everyone, always') }),
]);
export type Op = z.infer<typeof Op>;
export interface ApplyResult { doc: Doc; applied: string[]; declined: Declined[] }

const bad = (m: string, d?: unknown) => new GalleyError('VALIDATION', m, d);
const need = (doc: Doc, id: number): ModuleInstance => { const m = findModule(doc, id); if (!m) throw new GalleyError('NOT_FOUND', `Module ${id} is not in this document.`); return m; };
const put = (doc: Doc, m: ModuleInstance): Doc => ({ ...doc, modules: doc.modules.map((x) => (x.id === m.id ? m : x)) });

/** Pure: takes a document and operations, returns the new document plus what was applied and declined. */
export function applyOps(start: Doc, ops: Op[], context: PolicyContext): ApplyResult {
  const ctx = { ...context, channel: start.channel };
  let doc = start;
  const applied: string[] = [], declined: Declined[] = [];
  for (const op of ops) {
    const r = applyOne(doc, op, ctx);
    doc = r.doc; applied.push(...r.applied); declined.push(...r.declined);
  }
  return { doc, applied, declined };
}

function writeSegment(m: ModuleInstance, dyn: DynamicModule, copy: z.infer<typeof segmentCopy>, ctx: PolicyContext): { dyn: DynamicModule; applied: string[]; declined: Declined[] } {
  const seg = dyn.set.segments.find((s) => s.id === copy.segment || s.name.toLowerCase() === copy.segment.toLowerCase());
  if (!seg) throw bad(`There is no segment "${copy.segment}" in ${dyn.set.name}.`, { segments: dyn.set.segments.map((s) => s.name) });
  const v = structuredClone(dyn.versions.find((x) => x.segmentId === seg.id) ?? { segmentId: seg.id, hidden: false, overrides: {} });
  const applied: string[] = [], declined: Declined[] = [];
  if (copy.hidden !== undefined) { v.hidden = copy.hidden; applied.push(`${m.name} / ${seg.name}: ${copy.hidden ? 'hidden' : 'shown'}`); }
  for (const e of copy.elements) {
    const el = findElement(m, e.id);
    if (!el) throw new GalleyError('NOT_FOUND', `Element ${e.id} is not in module ${m.id}.`);
    const current = v.overrides[e.id] ? mergePatch(el, v.overrides[e.id]!) : el;
    const r = vetPatch(current, e.patch, `modules.${m.id}.segments.${seg.id}.elements.${e.id}`, ctx);
    declined.push(...r.declined);
    if (Object.keys(r.patch).length) {
      const old = v.overrides[e.id] ?? {};
      v.overrides[e.id] = { ...old, ...r.patch, ...(old.style || r.patch.style ? { style: { ...old.style, ...r.patch.style } } : {}), ...(old.variables || r.patch.variables ? { variables: { ...old.variables, ...r.patch.variables } } : {}) };
      applied.push(`${m.name} / ${seg.name}: ${Object.keys(r.patch).join(', ')}`);
    }
  }
  return { dyn: { ...dyn, versions: [...dyn.versions.filter((x) => x.segmentId !== seg.id), v] }, applied, declined };
}

function applyOne(doc: Doc, op: Op, ctx: PolicyContext): ApplyResult {
  const done = (next: Doc, what: string | string[], dec: Declined[] = []): ApplyResult => ({ doc: next, applied: [what].flat(), declined: dec });
  const decline = (...d: Declined[]): ApplyResult => ({ doc, applied: [], declined: d });
  const fixed = (m: ModuleInstance) => m.role !== 'content' && (m.key === ctx.library.fixedHeader || m.key === ctx.library.fixedFooter);
  const rank = { header: 0, content: 1, footer: 2 }, misplaced = (list: ModuleInstance[]) => (list.some((m, i) => i > 0 && rank[m.role] < rank[list[i - 1]!.role]) ? decline(locked('modules', 'Headers stay at the top and footers stay at the bottom.')) : null);
  switch (op.op) {
    case 'update_element': {
      const m = need(doc, op.moduleId), el = findElement(m, op.elementId);
      if (!el) throw new GalleyError('NOT_FOUND', `Element ${op.elementId} is not in module ${op.moduleId}.`);
      const r = vetPatch(el, op.patch, `modules.${m.id}.elements.${el.id}`, ctx), keys = Object.keys(r.patch);
      if (!keys.length) return { doc, applied: [], declined: r.declined };
      return done(put(doc, mapElements(m, (e) => (e.id === el.id ? mergePatch(e, r.patch) : e))), `${m.name} / ${el.name ?? el.type}: ${keys.join(', ')}`, r.declined);
    }
    case 'update_module_style': {
      const m = need(doc, op.moduleId), allowed = m.backgrounds;
      if (!allowed?.length) return decline(locked(`modules.${m.id}.style.background`, `The background of ${m.name} is locked.`));
      if (!allowed.some((c) => c.toLowerCase() === op.background.toLowerCase())) return decline({ code: 'GUARDRAIL_VIOLATION', rule: 'off-palette', path: `modules.${m.id}.style.background`, message: `${op.background} is outside the approved palette for ${m.name}.`, attempted: op.background, allowed });
      return done(put(doc, { ...m, style: { ...m.style, background: op.background } }), `${m.name}: background`);
    }
    case 'update_settings': {
      const next = { ...doc.settings }, what: string[] = [], dec: Declined[] = [];
      const fields = (['title', 'subject', 'preheader'] as const).filter((k) => op[k] !== undefined);
      const off = fields.filter((k) => !ctx.library.settings[k].enabled);
      if (off.length) throw new GalleyError('FIELD_NOT_ENABLED', `${off.join(', ')} not enabled for this library.`, { fields: off });
      for (const k of fields) {
        const v = op[k]!, max = ctx.library.settings[k].maxChars, path = `settings.${k}`, d = prohibitedTerms(v, ctx.brand, path);
        if (v.length > max) d.push({ code: 'GUARDRAIL_VIOLATION', rule: 'max-chars', path, message: `${v.length} characters; the limit is ${max}.`, attempted: v.length, allowed: max });
        if (d.length) dec.push(...d); else { next[k] = v; what.push(k); }
      }
      return done(what.length ? { ...doc, settings: next } : doc, what, dec);
    }
    case 'add_module': {
      const def = ctx.modules.find((m) => m.key === op.key);
      if (!def || !def.channels.includes(doc.channel)) throw bad(`Module "${op.key}" is not available in this library.`);
      if (def.key === ctx.library.fixedHeader || def.key === ctx.library.fixedFooter) throw bad(`${def.name} is a fixed header or footer and cannot be added.`);
      if (op.moduleId !== undefined && findModule(doc, op.moduleId)) throw bad(`Module id ${op.moduleId} is already used in this document.`);
      if (op.moduleId !== undefined && op.moduleId > nextModuleId(doc) + 1000) throw bad('Choose a module id close to the ones already used.');
      const m = instantiate(def, op.moduleId ?? nextModuleId(doc)), list = [...doc.modules];
      let at = list.findIndex((x) => x.role === 'footer');
      if (at < 0) at = list.length;
      if (op.beforeModuleId !== undefined) {
        const i = list.findIndex((x) => x.id === op.beforeModuleId);
        if (i < 0) throw bad('The "before" module is not in this document. Read it again.');
        at = Math.min(Math.max(i, list.findLastIndex((x) => x.role === 'header') + 1), at);
      }
      list.splice(at, 0, m);
      return done({ ...doc, modules: list }, `added ${m.name}`);
    }
    case 'duplicate_module': {
      const m = need(doc, op.moduleId);
      if (fixed(m)) return decline(locked(`modules.${m.id}`, `${m.name} is fixed by the library.`));
      const id = nextModuleId(doc), list = [...doc.modules], copy = { ...structuredClone(m), id };
      if (copy.dynamic) copy.dynamic.id = `dyn_${id}_${copy.dynamic.set.id}`;
      list.splice(list.indexOf(m) + 1, 0, copy);
      return done({ ...doc, modules: list }, `duplicated ${m.name}`);
    }
    case 'delete_module': {
      const m = need(doc, op.moduleId);
      if (fixed(m)) return decline(locked(`modules.${m.id}`, `${m.name} is fixed by the library and cannot be removed.`));
      return done({ ...doc, modules: doc.modules.filter((x) => x.id !== m.id) }, `removed ${m.name}`);
    }
    case 'update_module_version': {
      const m = need(doc, op.moduleId), def = ctx.modules.find((x) => x.key === m.key);
      if (!def) throw bad(`${m.name} was removed from the library. Replace it with another module.`);
      const fresh = instantiate(def, m.id), dec: Declined[] = [];
      // Carry copy forward only where the new version's rules still allow it.
      const merged = mapElements(fresh, (e) => {
        const old = findElement(m, e.id);
        if (!old || old.type !== e.type || e.guardrails.locked) return e;
        const src = old as unknown as Record<string, unknown>, patch: Record<string, unknown> = {};
        for (const k of ['content', 'label', 'url', 'src', 'alt', 'width', 'height', 'caption', 'headers', 'rows', 'items', 'slides', 'tracking'] as const) if (src[k] !== undefined) patch[k] = src[k];
        if (old.type === 'custom') patch.variables = Object.fromEntries(old.variables.map((v) => [v.key, v.value]));
        const r = vetPatch(e, patch as ElementPatch, `modules.${m.id}.elements.${e.id}`, ctx);
        dec.push(...r.declined);
        return mergePatch(e, r.patch);
      });
      return done(put(doc, { ...merged, ...(m.dynamic ? { dynamic: m.dynamic } : {}), ...(m.variation ? { variation: m.variation } : {}), ...(m.when ? { when: m.when } : {}) }), `updated ${m.name} to v${def.version}`, dec);
    }
    case 'reorder': {
      const ids = doc.modules.map((m) => m.id);
      if (op.order.length !== ids.length || new Set(op.order).size !== ids.length || op.order.some((i) => !ids.includes(i))) throw bad('Send every module id exactly once.');
      const list = op.order.map((i) => need(doc, i));
      return misplaced(list) ?? done({ ...doc, modules: list }, 'reordered modules');
    }
    // Names one module and one neighbor, so it still means the same thing when other changes were left out.
    case 'move_module': {
      const m = need(doc, op.moduleId), list = doc.modules.filter((x) => x.id !== m.id);
      const at = op.beforeModuleId !== undefined ? list.findIndex((x) => x.id === op.beforeModuleId) : m.role === 'footer' ? list.length : list.findLastIndex((x) => x.role === m.role || (m.role === 'content' && x.role === 'header')) + 1;
      if (at < 0) throw bad('The "before" module is not in this document. Read it again.');
      list.splice(at, 0, m);
      return misplaced(list) ?? done({ ...doc, modules: list }, `moved ${m.name}`);
    }
    case 'set_tracking': {
      const t = checkTracking(op.values, 'campaign', 'tracking', ctx.library), keys = Object.keys(t.ok);
      return done(keys.length ? { ...doc, tracking: Object.fromEntries(Object.entries({ ...doc.tracking, ...t.ok }).filter(([, v]) => v !== '')) } : doc, keys.map((k) => `tracking ${k}`), t.declined);
    }
    case 'apply_variation': {
      if (op.variation === '') { // Back to the standard style
        const strip = ({ variation: _v, ...m }: ModuleInstance): ModuleInstance => m, { variation: _d, ...rest } = doc;
        return done(op.moduleId === undefined ? { ...rest, modules: doc.modules.map(strip) } : put(doc, strip(need(doc, op.moduleId))), 'Standard style');
      }
      const mode = ctx.library.variationsMode, v = ctx.brand.variations.find((x) => x.key === op.variation || x.name === op.variation);
      if (!v) throw bad(`There is no variation "${op.variation}".`, { variations: ctx.brand.variations.map((x) => x.key) });
      if (mode === 'all' && op.moduleId !== undefined) throw bad('This library applies one variation to the whole document. Omit the module.');
      if (mode === 'individual' && op.moduleId === undefined) throw bad('This library applies variations per module. Name a module.');
      const supports = (m: ModuleInstance) => ctx.modules.find((d) => d.key === m.key)?.variations.includes(v.key) ?? false;
      if (op.moduleId !== undefined) {
        const m = need(doc, op.moduleId);
        if (!supports(m)) return decline({ code: 'GUARDRAIL_VIOLATION', rule: 'variation', path: `modules.${m.id}.variation`, message: `${m.name} does not support the ${v.name} variation.` });
        return done(put(doc, { ...m, variation: v.key }), `${m.name}: ${v.name}`);
      }
      return done({ ...doc, variation: v.key, modules: doc.modules.map((m) => (supports(m) ? { ...m, variation: v.key } : m)) }, `variation ${v.name}`);
    }
    case 'apply_segment_set': {
      if (!ctx.library.segmentSetsEnabled) throw bad('Segment Sets are not enabled for this library.');
      if (doc.channel !== 'email') throw bad(`Segment Sets apply to emails. ${doc.channel === 'signature' ? 'Signatures' : 'Landing pages'} do not support them.`);
      const m = need(doc, op.moduleId);
      if (m.role !== 'content') return decline(locked(`modules.${m.id}`, `${m.name} cannot be personalized.`));
      const others = new Map(doc.modules.filter((x) => x.dynamic && x.id !== m.id).map((x) => [x.dynamic!.set.id, x.dynamic!.set.segments.length])), total = [...others].reduce((n, [k, v]) => (k === op.set.id ? n : n * v), op.set.segments.length);
      if (total > MAX_VARIANTS) throw bad(`This would make ${total} audience combinations; the limit is ${MAX_VARIANTS}. Use fewer Segment Sets.`);
      let dyn: DynamicModule = { id: `dyn_${m.id}_${op.set.id}`, set: op.set, versions: op.set.segments.map((s) => ({ segmentId: s.id, hidden: false, overrides: {} })) };
      const what = [`${m.name}: Segment Set ${op.set.name}`], dec: Declined[] = [];
      for (const s of op.segments) { const r = writeSegment(m, dyn, s, ctx); dyn = r.dyn; what.push(...r.applied); dec.push(...r.declined); }
      return done(put(doc, { ...m, dynamic: dyn }), what, dec);
    }
    case 'update_segment': {
      const m = doc.modules.find((x) => x.dynamic?.id === op.dynamicId);
      if (!m) throw new GalleyError('NOT_FOUND', `Dynamic content ${op.dynamicId} is not in this document.`);
      const r = writeSegment(m, m.dynamic!, op.segment, ctx);
      return { doc: r.applied.length ? put(doc, { ...m, dynamic: r.dyn }) : doc, applied: r.applied, declined: r.declined };
    }
    case 'remove_segment_set': {
      const { dynamic, ...m } = need(doc, op.moduleId);
      if (!dynamic) throw bad(`${m.name} has no Segment Set.`);
      return done(put(doc, m), `${m.name}: removed Segment Set`);
    }
    case 'set_when': {
      if (doc.channel !== 'signature') throw bad('Countries and dates apply to signatures only.');
      const { when: _old, ...m } = need(doc, op.moduleId), w = op.when;
      if (!w || !Object.keys(w).length) return done(put(doc, m), `${m.name}: shown to everyone`);
      if (w.countries && w.others) throw bad('Choose countries or everyone else, not both.');
      if (w.from && w.to && w.from > w.to) throw bad('The end date is before the start date.');
      return done(put(doc, { ...m, when: w }), `${m.name}: who and when`);
    }
  }
}

/** Reasons a document can't be completed because of module lifecycle. */
export function moduleLifecycleIssues(doc: Doc, ctx: PolicyContext): { moduleId: number; rule: string; message: string; blocking: boolean }[] {
  return doc.modules.flatMap((m) => {
    const def = ctx.modules.find((d) => d.key === m.key);
    if (!def) return [{ moduleId: m.id, rule: 'module-removed', message: `${m.name} was removed from the library and must be replaced.`, blocking: true }];
    if (def.version > m.version) return [{ moduleId: m.id, rule: 'module-outdated', message: `${m.name} has a newer ${def.updatePolicy} version (v${def.version}).`, blocking: def.updatePolicy === 'mandatory' }];
    return [];
  });
}
