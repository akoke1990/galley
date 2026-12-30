import type { Doc, ModuleInstance, Variant } from '@galley/ast'; import type { Declined, QaIssue } from '@galley/governance';
import { elementsOf } from './doc';
/** What the AI routes answer. Nothing in it is saved until a person accepts it. */
export interface Target { label: string; moduleId?: number; module?: string; elementId?: number; element?: string; audienceId?: string; audience?: string; setting?: 'title' | 'subject' | 'preheader' }
export interface Flag { type: 'added' | 'dropped'; kind: 'number' | 'percentage' | 'price' | 'date' | 'claim' | 'name'; text: string; message: string }
export interface AiOp { op: string; moduleId?: number; beforeModuleId?: number; patch?: { visible?: boolean } }
export interface Change { id: string; kind: 'copy' | 'audience' | 'setting' | 'style' | 'module' | 'tracking'; target: Target; before: string; after: string; reason: string; op: AiOp; requires: string[]; flags: Flag[]; notes: string[] }
export interface Writer { label: string; model: string; sample: boolean }
export interface Tally { passed: boolean; blocking: number; warnings: number }
export interface Copy { ref: string; moduleId: number; elementId: number; element: string; base: string; text: string; change: string | null; flags: Flag[] }
export interface Proposal {
  proposal: string | null; expires_at: string | null; save_version: number; writer: Writer; changes: Change[]; refused: (Declined & { target: Target | null; text?: string })[]; cannot: string[]; doc: Doc; quality: { before: Tally; after: Tally; introduced: QaIssue[] }; ends_review: boolean; preview?: { variant: string; label: string; html: string };
  issues?: (QaIssue & { outcome: 'fixed' | 'needs_person'; changes: string[]; why?: string })[]; segment_set?: { id: string; name: string }; audiences?: { id: string; name: string; fallback: boolean; copy: Copy[] }[];
}
export interface Finding { id: string; kind: string; concern: 'high' | 'medium' | 'low'; quote: string; target: Target; why: string; suggestion: string; compare?: { quote: string; target: Target }; source: 'rule' | 'model' }
export interface Reading { save_version: number; findings: Finding[]; discarded: number; checked: number; writer: Writer; notice: string; /** Why the model read nothing. */ unreviewed?: string }

/** Choosing a change brings everything it needs. Leaving one out drops everything that needs it. */
export function choose(list: Change[], now: ReadonlySet<string>, id: string, on: boolean): Set<string> {
  const next = new Set(now), at = new Map(list.map((c) => [c.id, c])), take = (x: string) => { if (next.has(x) && x !== id) return; next.add(x); for (const r of at.get(x)?.requires ?? []) take(r); }, drop = (x: string) => { next.delete(x); for (const c of list) if (next.has(c.id) && c.requires.includes(x)) drop(c.id); };
  if (on) take(id); else drop(id);
  // Giving a section audience versions only makes sense while it has copy for one.
  for (const c of list) if (c.op.op === 'apply_segment_set' && c.id !== id && !list.some((x) => next.has(x.id) && x.requires.includes(c.id))) next.delete(c.id); return next;
}
export const isSetup = (c: Change) => c.op.op === 'apply_segment_set';
/** Everything except changes that bring in or lose a fact. Those wait for someone to look. */
export const firstChoice = (list: Change[]): Set<string> => list.filter((c) => !c.flags.length && !isSetup(c)).reduce((s, c) => { const next = choose(list, s, c.id, true); return [...next].some((id) => list.find((x) => x.id === id)?.flags.length) ? s : next; }, new Set<string>());

/** Splits a rewrite into the words kept, removed and written in. Null when so little is shared that the two read better whole. */
export function wordDiff(a: string, b: string): { t: string; k: 'same' | 'out' | 'in' }[] | null {
  const x = a.split(/(\s+)/).filter(Boolean), y = b.split(/(\s+)/).filter(Boolean); if (!a || !b || x.length * y.length > 250_000) return null;
  const n = Array.from({ length: x.length + 1 }, () => new Uint16Array(y.length + 1)); for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) n[i]![j] = x[i] === y[j] ? n[i + 1]![j + 1]! + 1 : Math.max(n[i + 1]![j]!, n[i]![j + 1]!);
  if (n[0]![0]! < Math.min(x.length, y.length) * 0.5) return null;
  const out: { t: string; k: 'same' | 'out' | 'in' }[] = [], put = (t: string, k: 'same' | 'out' | 'in') => { const l = out.at(-1); if (l?.k === k) l.t += t; else out.push({ t, k }); };
  let i = 0, j = 0; while (i < x.length || j < y.length) { if (i < x.length && j < y.length && x[i] === y[j]) { put(x[i]!, 'same'); i++; j++; } else if (j >= y.length || (i < x.length && n[i + 1]![j]! >= n[i]![j + 1]!)) put(x[i++]!, 'out'); else put(y[j++]!, 'in'); }
  return out.length > 9 ? null : out;
}

const shown = (doc: Doc, v?: Variant) => doc.modules.filter((m) => !m.dynamic?.versions.find((x) => x.segmentId === v?.selection[m.dynamic!.set.id])?.hidden);
const route = (from: Element, to: Element): number[] => { const out: number[] = []; for (let n = to; n !== from; n = n.parentElement!) out.unshift([...n.parentElement!.children].indexOf(n)); return out; };
const walk = (from: Element, at: number[]) => at.reduce<Element | undefined>((n, i) => n?.children[i], from);
/** Puts the current page's markers onto the compiler's result, so both can be pointed at. The parts line up by position, and anything that does not is left alone. */
function label(was: Document, html: string, now: Doc, v?: Variant): Map<number, HTMLElement> | null {
  const next = new DOMParser().parseFromString(html, 'text/html'), old = [...was.querySelectorAll<HTMLElement>('[data-g-mod]')], list = shown(now, v); let nodes: HTMLElement[];
  if (now.channel === 'landing_page') nodes = [...next.querySelectorAll<HTMLElement>('body > header, body > main > *, body > footer')];
  else {
    const box = old[0]?.parentElement; if (!box || old.some((m) => m.parentElement !== box)) return null;
    // A preheader adds a node above the page, so the wrapper is found by name before it is found by position.
    const cls = box.getAttribute('class'), alike = cls ? [...next.querySelectorAll(box.tagName)].filter((x) => x.getAttribute('class') === cls) : [], into = alike.length === 1 ? alike[0] : walk(next.body, route(was.body, box)), kids = [...box.children], first = kids.indexOf(old[0]!), rest = kids.length - 1 - kids.indexOf(old.at(-1)!); if (!into) return null;
    nodes = [...into.children].slice(first, into.children.length - rest) as HTMLElement[];
  }
  if (nodes.length !== list.length) return null;
  return new Map(list.map((m, i) => { const n = nodes[i]!, o = old.find((x) => x.dataset.gMod === String(m.id)); n.dataset.gMod = String(m.id); if (o) for (const e of o.querySelectorAll<HTMLElement>('[data-g-el]')) { const to = walk(n, route(o, e)) as HTMLElement | undefined; if (to?.tagName === e.tagName) to.dataset.gEl = e.dataset.gEl; } return [m.id, n]; }));
}
/** The current page with the chosen changes in it, cut from the compiler's own drawing of the result. `rough` means part of a choice could not be drawn on its own. Null when the two pages do not line up. */
export function compose(html: string, after: string, was: Doc, now: Doc, changes: Change[], chosen: ReadonlySet<string>, v?: Variant): { html: string; rough: boolean } | null {
  const d = new DOMParser().parseFromString(html, 'text/html'), made = label(d, after, now, v); if (!made) return null;
  const at = (id: number) => d.querySelector<HTMLElement>(`[data-g-mod="${id}"]`), take = (id: number) => { const n = made.get(id); return n && (d.importNode(n, true) as HTMLElement); }, seen = (c: Change) => !c.target.audienceId || !v || Object.values(v.selection).includes(c.target.audienceId), on = (c: Change) => chosen.has(c.id);
  let rough = changes.some((c) => c.target.moduleId === undefined && c.kind === 'style' && on(c));
  const foot = was.modules.find((m) => m.role === 'footer')?.id, box = d.querySelector('main') ?? d.querySelector('[data-g-mod]')!.parentElement!;
  const place = (n: HTMLElement, before?: number) => { const next = (before !== undefined ? at(before) : null) ?? (foot !== undefined ? at(foot) : null); box.insertBefore(n, next?.parentElement === box ? next : null); };
  for (const m of was.modules) {
    const mine = changes.filter((c) => c.target.moduleId === m.id && c.kind !== 'module' && seen(c)), old = at(m.id); if (!old || !mine.some(on)) continue;
    const fresh = take(m.id); if (!fresh) continue; const whole = mine.filter((c) => c.target.elementId === undefined || c.op.patch?.visible !== undefined), parts = [...new Set(mine.flatMap((c) => (c.target.elementId === undefined ? [] : [c.target.elementId])))];
    if (mine.every(on)) { old.replaceWith(fresh); continue; }
    const base = whole.some(on) ? fresh : old, other = whole.some(on) ? old.cloneNode(true) as HTMLElement : fresh; if (base === fresh) { old.replaceWith(fresh); rough = true; }
    for (const e of parts) { const want = mine.filter((c) => c.target.elementId === e), yes = want.some(on), q = `[data-g-el="${m.id}:${e}"]`; if (yes && !want.every(on)) rough = true; if (yes === (base === fresh)) continue; const to = base.querySelector(q), from = other.querySelector(q); if (to && from) to.replaceWith(d.importNode(from, true)); else rough = true; }
  }
  for (const c of changes.filter((x) => x.kind === 'module' && on(x))) { const id = c.target.moduleId ?? c.op.moduleId; if (id === undefined) { rough = true; continue; }
    if (c.op.op === 'delete_module') at(id)?.remove(); else if (c.op.op === 'move_module') { const n = at(id); if (n) place(n, c.op.beforeModuleId); } else if (c.op.op === 'add_module') { const n = take(id); if (n) place(n, c.op.beforeModuleId); else rough = true; if (changes.some((x) => x.kind !== 'module' && x.target.moduleId === id && !on(x))) rough = true; } else rough = true; }
  return { html: `<!doctype html>${d.documentElement.outerHTML}`, rough };
}
/** Where a change shows on a page. A removed section is marked on whatever now sits in its place. */
export function spot(c: Change, was: Doc, now: ReadonlySet<number>): { moduleId: number; elementId?: number } | null {
  const id = c.target.moduleId ?? c.op.moduleId; if (id === undefined) return null; if (now.has(id)) return { moduleId: id, ...(c.target.elementId !== undefined ? { elementId: c.target.elementId } : {}) };
  const i = was.modules.findIndex((m) => m.id === id), next = i < 0 ? undefined : was.modules.slice(i + 1).find((m) => now.has(m.id)); return next ? { moduleId: next.id } : null;
}
export const isLocked = (m?: ModuleInstance, elementId?: number) => !!m && elementId !== undefined && !!elementsOf(m).find((e) => e.id === elementId)?.guardrails.locked;
