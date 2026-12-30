import { canonicalJson, elementText, elementsOf, findElement, findModule, mapElements, mergePatch, type Doc, type ElementPatch, type ModuleInstance } from '@galley/ast';
import type { Declined } from '@galley/governance';

const SETTINGS = { subject: 'Subject line', preheader: 'Preheader', title: 'Title' } as const;
/** A place in a document that holds words. */
export interface Spot { moduleId?: number; elementId?: number; audienceId?: string; setting?: keyof typeof SETTINGS }
export type NamedSpot = Spot & { moduleId: number; name: string };
/** Anything to translate once merge tags are left out. A price or a lone tag reads the same in every language. */
const wordy = (s: string) => /\p{L}/u.test(s.replace(/\{\{[^}]*\}\}/g, ''));

export function wordsAt(d: Doc, s: Spot): string | undefined {
  if (s.setting) return d.settings[s.setting];
  const m = findModule(d, s.moduleId ?? 0), e = m && findElement(m, s.elementId ?? 0); if (!e) return undefined; if (!s.audienceId) return elementText(e);
  const own = m.dynamic?.versions.find((v) => v.segmentId === s.audienceId)?.overrides[String(e.id)]; return own && elementText(mergePatch(e, own));
}
/** Everything a translator writes: settings, sections, picture descriptions, and what each audience reads. */
const spots = (d: Doc): NamedSpot[] => [
  ...(Object.keys(SETTINGS) as (keyof typeof SETTINGS)[]).map((setting) => ({ moduleId: 0, setting, name: SETTINGS[setting] })),
  ...d.modules.flatMap((m) => elementsOf(m).filter((e) => !e.guardrails.locked).flatMap((e) => {
    const at = { moduleId: m.id, elementId: e.id, name: `${m.name} / ${e.name ?? e.type}` };
    return [at, ...(m.dynamic?.versions ?? []).filter((v) => { const own = v.overrides[String(e.id)]; return own && elementText(mergePatch(e, own)) !== elementText(e); }).map((v) => ({ ...at, audienceId: v.segmentId, name: `${at.name} for ${m.dynamic!.set.segments.find((s) => s.id === v.segmentId)?.name ?? 'an audience'}` }))];
  })),
];

/** True while a translation still says here what its original said when the two were last matched. */
export const asInSource = (mine: Doc, was: Doc, s: Spot) => { const words = wordsAt(mine, s); return !!words && wordy(words) && words === wordsAt(was, s); };
export const untranslated = (mine: Doc, was: Doc) => spots(mine).filter((s) => asInSource(mine, was, s));
/** Copy that is translated already, but whose original says something else now. Only a person can tell whether it still holds. */
export const outdated = (mine: Doc, was: Doc, now: Doc) => spots(mine).filter((s) => { const then = wordsAt(was, s); return !!then && wordy(then) && !asInSource(mine, was, s) && wordsAt(now, s) !== undefined && wordsAt(now, s) !== then; });

const same = (a: unknown, b: unknown) => canonicalJson(a ?? null) === canonicalJson(b ?? null);
/** Field by field: what the translation left alone follows the original, and what it changed stays. */
function merge<T extends object>(mine: T, was: T, now: T, keep: (keyof T)[] = []): T {
  const out = { ...mine }; for (const k of new Set([...Object.keys(mine), ...Object.keys(now)]) as Set<keyof T & string>) if (!keep.includes(k) && same(mine[k], was[k])) { if (now[k] === undefined) delete out[k]; else out[k] = structuredClone(now[k]); } return out;
}
type Dynamic = ModuleInstance['dynamic'];
function mergeAudiences(mine: Dynamic, was: Dynamic, now: Dynamic, lost: (segmentId: string, elementId: string, own?: ElementPatch) => boolean): Dynamic {
  if (!now || !mine || !was || mine.set.id !== now.set.id) return structuredClone(now);
  const versions = now.versions.map((n) => {
    const find = (d: NonNullable<Dynamic>) => d.versions.find((v) => v.segmentId === n.segmentId), m = find(mine), w = find(was); if (!m || !w) return structuredClone(n);
    const own = Object.fromEntries(Object.entries(m.overrides).filter(([id, x]) => !lost(n.segmentId, id, x)));
    // An audience's own copy goes when the original drops it, unless it only ever existed here.
    const ours = Object.entries(own).filter(([id]) => !n.overrides[id] && !w.overrides[id]), theirs = Object.entries(n.overrides).map(([id, x]) => [id, own[id] ? merge(own[id], w.overrides[id] ?? {}, x) : structuredClone(x)] as const);
    return { ...merge(m, w, n, ['overrides']), overrides: Object.fromEntries([...theirs, ...ours]) };
  });
  return { ...structuredClone(now), versions };
}

/** The version a section meets on: the newest that the translation, the original or the last match is using. */
const meet = (...all: ModuleInstance[]) => Math.max(...all.map((m) => m.version));
const three = (mine: Doc, was: Doc, n: ModuleInstance) => { const m = findModule(mine, n.id), w = findModule(was, n.id); return m && w && m.key === n.key && w.key === n.key ? [m, w, n] as const : null; };
/** The module versions needed to bring sections together that are not all on the same one. */
export const versionsToMeet = (mine: Doc, was: Doc, now: Doc) => now.modules.flatMap((n) => { const all = three(mine, was, n); return all && all.some((x) => x.version !== meet(...all)) ? [{ key: n.key, version: meet(...all) }] : []; });
/** Moves a section to a version of its module under today's rules, and lists what that version turned down. */
export type Lift = (m: ModuleInstance, version: number) => { upgraded: ModuleInstance; declined: Declined[] };

/**
 * Brings a translation back in line with its original: the same sections in the same order, with every translated word kept.
 * Where one side is on a newer version of a section, the others move up to it first. Translated words that version does not
 * allow are listed, and the original's stand in for them.
 */
export function matchOriginal(mine: Doc, was: Doc, now: Doc, lift: Lift): { doc: Doc; declined: Declined[] } {
  const declined: Declined[] = [];
  const modules = now.modules.map((original) => {
    const all = three(mine, was, original); if (!all) return structuredClone(original);
    const to = meet(...all), [up, before, after] = all.map((x) => (x.version === to ? { upgraded: x, declined: [] } : lift(x, to))) as [ReturnType<Lift>, ReturnType<Lift>, ReturnType<Lift>], m = up.upgraded, w = before.upgraded, n = after.upgraded;
    // What the original said and nobody had translated is no loss.
    const no = up.declined.filter((d) => !before.declined.some((x) => x.path === d.path && same(x.attempted, d.attempted))); declined.push(...no);
    const lost = (at: string, words: string) => up.declined.some((d) => (d.path === `modules.${n.id}.${at}` || d.path.startsWith(`modules.${n.id}.${at}.`)) && d.attempted !== words);
    const { dynamic: _d, ...rest } = merge(m, w, n, ['rows', 'dynamic']), dynamic = mergeAudiences(m.dynamic, w.dynamic, n.dynamic, (seg, id, own) => { const e = findElement(m, Number(id)); return lost(`segments.${seg}.elements.${id}`, e && own ? elementText(mergePatch(e, own)) : ''); });
    const rows = mapElements(n, (e) => { const a = findElement(m, e.id), b = findElement(w, e.id); return a && b && a.type === e.type && b.type === e.type && !lost(`elements.${e.id}`, elementText(a)) ? merge(a, b, e) : structuredClone(e); }).rows;
    return { ...rest, rows, ...(dynamic ? { dynamic } : {}) };
  });
  // A hand-written text version is in the original's language, so it never crosses over.
  return { doc: { ...mine, settings: merge(mine.settings, was.settings, now.settings, ['plainTextOverride']), modules }, declined };
}
