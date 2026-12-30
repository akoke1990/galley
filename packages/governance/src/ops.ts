import { z } from 'zod';
import { ElementPatch, EventBadge, GmailAnnotation, MAX_VARIANTS, ModuleInstance, SegmentSet, SignatureInternalRules, SignatureMeta, When, elementsOf, findElement, findModule, instantiate, mapElements, mergePatch, nextModuleId, type Doc, type DynamicModule } from '@galley/ast';
import { GalleyError, type Declined } from './errors.js';
import { planUpgrade } from './migrate.js';
import { auditElement, checkEventBadges, checkGmailAnnotation, checkTextVersion, checkTracking, locked, vetPatch, vetStyle, type PolicyContext } from './policy.js';
import { prohibitedTerms } from './voice.js';

/** The complete vocabulary for changing a document. Every client speaks this. */
const segmentCopy = z.object({ segment: z.string().describe('Segment id or name'), hidden: z.boolean().optional(), elements: z.array(z.object({ id: z.number().int(), patch: ElementPatch })).default([]) });
const settingsShape = {
  title: z.string().optional(),
  subject: z.string().optional(),
  preheader: z.string().optional(),
  plainTextOverride: z.string().max(100_000).nullable().optional(),
  gmailAnnotation: GmailAnnotation.nullable().optional(),
};
export const Op = z.discriminatedUnion('op', [
  z.object({ op: z.literal('update_element'), moduleId: z.number().int(), elementId: z.number().int(), patch: ElementPatch }),
  z.object({
    op: z.literal('update_module_style'),
    moduleId: z.number().int(),
    background: z.string().optional(),
    backgroundImage: z.string().nullable().optional(),
    backgroundSize: z.enum(['cover', 'contain']).nullable().optional(),
    borderColor: z.string().nullable().optional(),
    borderRadius: z.number().min(0).max(40).nullable().optional(),
  }),
  z.object({ op: z.literal('update_settings'), ...settingsShape }),
  z.object({ op: z.literal('set_settings'), ...settingsShape }),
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
  z.object({
    op: z.literal('set_signature_meta'),
    signatureMeta: SignatureMeta.nullable().optional(),
    compactModules: z.array(ModuleInstance).nullable().optional(),
    replyLegal: z.boolean().nullable().optional(),
    internalRules: SignatureInternalRules.nullable().optional(),
    bannerCampaignKey: z.string().nullable().optional(),
    eventBadges: z.array(EventBadge).max(20).nullable().optional(),
  }),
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
      const m = need(doc, op.moduleId), { ok, declined: dec } = vetStyle(m, op, ctx), what = Object.keys(ok);
      const style = Object.fromEntries(Object.entries({ ...m.style, ...ok }).filter(([, v]) => v !== null && v !== ''));
      return what.length ? done(put(doc, { ...m, style }), `${m.name}: ${what.join(', ')}`, dec) : decline(...dec);
    }
    case 'update_settings':
    case 'set_settings': {
      const next = { ...doc.settings }, what: string[] = [], dec: Declined[] = [];
      const fields = (['title', 'subject', 'preheader'] as const).filter((k) => op[k] !== undefined);
      const off = fields.filter((k) => !ctx.library.settings[k].enabled);
      if (off.length) throw new GalleyError('FIELD_NOT_ENABLED', `${off.join(', ')} not enabled for this library.`, { fields: off });
      for (const k of fields) {
        const v = op[k]!, max = ctx.library.settings[k].maxChars, path = `settings.${k}`, d = prohibitedTerms(v, ctx.brand, path);
        if (v.length > max) d.push({ code: 'GUARDRAIL_VIOLATION', rule: 'max-chars', path, message: `${v.length} characters; the limit is ${max}.`, attempted: v.length, allowed: max });
        if (d.length) dec.push(...d); else { next[k] = v; what.push(k); }
      }
      const extra = <K extends 'plainTextOverride' | 'gmailAnnotation'>(k: K, v: (typeof next)[K] | null, check: () => Declined[]) => {
        if (v && doc.channel !== 'email') throw bad('Only emails have a text version and a Gmail annotation.');
        // A library can lower the disclaimer and unsubscribe rules. Those then show up in checks and don't stop a save.
        const d = v ? check().filter((x) => (ctx.library.qa[x.rule] ?? 'block') === 'block') : [];
        if (d.length) { dec.push(...d); return; }
        if (v) next[k] = v; else delete next[k];
        what.push(k);
      };
      if (op.plainTextOverride !== undefined) extra('plainTextOverride', op.plainTextOverride, () => checkTextVersion(op.plainTextOverride!, doc.modules, ctx));
      if (op.gmailAnnotation !== undefined) extra('gmailAnnotation', op.gmailAnnotation, () => checkGmailAnnotation(op.gmailAnnotation!, ctx));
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
      const { upgraded, declined: dec, diff } = planUpgrade(doc, op.moduleId, ctx);
      return done(put(doc, upgraded), `updated ${upgraded.name} to v${diff.toVersion}`, dec);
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
    case 'set_signature_meta': {
      if (doc.channel !== 'signature') throw bad('Signature metadata applies to signatures only.');
      if (op.signatureMeta === null) {
        const { signatureMeta: _old, ...rest } = doc;
        return done(rest, 'cleared signature metadata');
      }
      const next: SignatureMeta = structuredClone(doc.signatureMeta ?? {});
      const what: string[] = [], dec: Declined[] = [];
      const compactInput = op.compactModules !== undefined ? op.compactModules : op.signatureMeta?.compactModules;
      const rulesInput = op.internalRules !== undefined ? op.internalRules : op.signatureMeta?.internalRules;
      const bannerInput = op.bannerCampaignKey !== undefined ? op.bannerCampaignKey : op.signatureMeta?.bannerCampaignKey;
      const badgesInput = op.eventBadges !== undefined ? op.eventBadges : op.signatureMeta?.eventBadges;

      if (op.compactModules === null) {
        delete next.compactModules;
        what.push('signatureMeta.compactModules');
      } else if (compactInput !== undefined && compactInput !== null) {
        const layout = compactInput.map(replyPart), found = layout.flatMap((m) => auditReplyPart(m, `signatureMeta.compactModules.${m.id}`, ctx));
        if (found.length) dec.push(...found);
        else { next.compactModules = layout; what.push('signatureMeta.compactModules'); }
      }

      const legal = op.replyLegal !== undefined ? op.replyLegal : op.signatureMeta?.replyLegal;
      if (legal !== undefined) { if (legal) next.replyLegal = true; else delete next.replyLegal; what.push('signatureMeta.replyLegal'); }

      if (op.internalRules === null) {
        delete next.internalRules;
        what.push('signatureMeta.internalRules');
      } else if (rulesInput !== undefined && rulesInput !== null) {
        const DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
        const domains = [...new Set((rulesInput.internalDomains ?? []).map((d) => d.trim().toLowerCase()).filter(Boolean))];
        if (domains.some((d) => !DOMAIN_RE.test(d))) throw bad('Internal domains must be valid domain names (for example, acme.example).');
        const anyone = domains.find((d) => PUBLIC_MAIL.has(d)); if (anyone) throw bad(`Anyone can have an address at ${anyone}, so it can’t count as inside your company.`);
        // Leaving something out depends on knowing who is inside, and whoever approves the design has to see it.
        if ((rulesInput.hideBanners || rulesInput.hideDisclaimers) && !domains.length) throw bad('Name the domains your company’s own addresses use, such as acme.example.');
        next.internalRules = { ...rulesInput, internalDomains: domains };
        what.push('signatureMeta.internalRules');
      }

      if (op.bannerCampaignKey === null || bannerInput === '') {
        delete next.bannerCampaignKey;
        what.push('signatureMeta.bannerCampaignKey');
      } else if (bannerInput !== undefined && bannerInput !== null) {
        const d = prohibitedTerms(bannerInput, ctx.brand, 'signatureMeta.bannerCampaignKey');
        if (d.length) dec.push(...d);
        else { next.bannerCampaignKey = bannerInput; what.push('signatureMeta.bannerCampaignKey'); }
      }

      if (op.eventBadges === null) {
        delete next.eventBadges;
        what.push('signatureMeta.eventBadges');
      } else if (badgesInput !== undefined && badgesInput !== null) {
        const badgeDeclined = checkEventBadges(badgesInput, ctx, 'signatureMeta.eventBadges');
        if (badgeDeclined.length) dec.push(...badgeDeclined);
        else { next.eventBadges = structuredClone(badgesInput); what.push('signatureMeta.eventBadges'); }
      }

      if (!what.length) return { doc, applied: [], declined: dec };
      if (!Object.keys(next).length) {
        const { signatureMeta: _old, ...rest } = doc;
        return done(rest, what, dec);
      }
      return done({ ...doc, signatureMeta: next }, what, dec);
    }
  }
}

/** Everything the signature renderer can draw. */
const IN_SIGNATURES: ReadonlySet<string> = new Set(['text', 'image', 'button', 'divider', 'spacer', 'social']);
/** Mail services open to anyone. */
const PUBLIC_MAIL: ReadonlySet<string> = new Set(['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'yahoo.com', 'ymail.com', 'icloud.com', 'me.com', 'mac.com', 'aol.com', 'proton.me', 'protonmail.com', 'gmx.com', 'gmx.net', 'gmx.de', 'web.de', 'mail.com', 'zoho.com', 'yandex.com', 'qq.com', '163.com']);
/**
 * The reply layout arrives whole from whoever is editing, so nothing it says about its own limits counts: guardrails come
 * from library modules, and this is not one. What is left is held to the Brand Book like any other content.
 */
function replyPart(m: ModuleInstance, i: number): ModuleInstance {
  const { background, borderColor, borderRadius, paddingX, paddingY } = m.style;
  const style = Object.fromEntries(Object.entries({ background, borderColor, borderRadius, paddingX, paddingY }).filter(([, v]) => v !== undefined));
  return structuredClone({ id: i + 1, key: m.key, version: m.version, name: m.name, role: 'content', style, rows: m.rows.map((r) => ({ ...r, columns: r.columns.map((c) => ({ ...c, elements: c.elements.map((e) => ({ ...e, guardrails: {} })) })) })), ...(m.when ? { when: m.when } : {}) }) as ModuleInstance;
}
export function auditReplyPart(m: ModuleInstance, at: string, ctx: PolicyContext): Declined[] {
  const palette = ctx.brand.palette.map((c) => c.hex), out: Declined[] = [];
  for (const k of ['background', 'borderColor'] as const) { const v = m.style[k]; if (v && !palette.some((c) => c.toLowerCase() === v.toLowerCase())) out.push({ code: 'GUARDRAIL_VIOLATION', rule: 'off-palette', path: `${at}.style.${k}`, message: `${v} is outside the approved Brand Book palette.`, attempted: v, allowed: palette }); }
  for (const el of elementsOf(m)) {
    if (IN_SIGNATURES.has(el.type)) out.push(...auditElement(el, `${at}.elements.${el.id}`, ctx));
    else out.push({ code: 'GUARDRAIL_VIOLATION', rule: 'signature-part', path: `${at}.elements.${el.id}`, message: `A signature can’t hold a ${el.type}. Use text, pictures, buttons, lines, spacing or social links.` });
  }
  return out;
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
