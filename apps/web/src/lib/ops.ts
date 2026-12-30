import type { Declined } from '@galley/governance';
import { elementsOf } from './doc';
import type { Doc } from './types';
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const same = (a: unknown, b: unknown) => (typeof a === 'string' && typeof b === 'string' ? a.toLowerCase() === b.toLowerCase() : a === b);
/** Walks any JSON value and swaps the leaves `f` recognizes. */
const walk = (x: unknown, f: (leaf: unknown) => unknown): unknown => (Array.isArray(x) ? x.map((y) => walk(y, f)) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, k === 'op' || k === 'moduleId' || k === 'elementId' || k === 'id' ? v : walk(v, f)])) : f(x));
/** The refused edit with one value replaced by one the rule allows. Null when nothing in it matches, for example a phrase split across bold text. */
export function swap<T>(ops: T, d: Declined, to: unknown): T | null {
  let hit = false; const term = d.rule === 'prohibited-term' && typeof d.attempted === 'string' ? new RegExp(esc(d.attempted).replace(/\s+/g, '\\s+'), 'giu') : null;
  const next = walk(ops, (v) => { if (term) { if (typeof v !== 'string' || !term.test(v)) return v; term.lastIndex = 0; hit = true; return v.replace(term, (m) => (/^\p{Lu}/u.test(m) ? String(to).charAt(0).toUpperCase() + String(to).slice(1) : String(to))); } if (!same(v, d.attempted)) return v; hit = true; return to; }) as T;
  return hit ? next : null;
}
/** Where a banned phrase sits: the words before it, the phrase as typed, the words after. */
export function sentence(ops: unknown, term: string): [string, string, string] | null { let out: [string, string, string] | null = null; const re = new RegExp(`^([\\s\\S]*?)(${esc(term).replace(/\s+/g, '\\s+')})([\\s\\S]*)$`, 'iu'); walk(ops, (v) => { const m = typeof v === 'string' && !out ? re.exec(v) : null; if (m) out = [m[1]!.length > 60 ? `…${m[1]!.slice(-50)}` : m[1]!, m[2]!, m[3]!.length > 60 ? `${m[3]!.slice(0, 50)}…` : m[3]!]; return v; }); return out; }
/** The longest text in the edit, which is what a length rule was measuring. */
export function longest(ops: unknown): string { let out = ''; walk(ops, (v) => { if (typeof v === 'string' && v.length > out.length) out = v; return v; }); return out; }
/** "modules.2.elements.4.style.background" is section 2, part 4. */
export function placeOf(path: string): { moduleId: number; elementId?: number } | null { const m = /modules\.(\d+)(?:.*?elements\.(\d+))?/.exec(path); return m ? { moduleId: Number(m[1]), ...(m[2] ? { elementId: Number(m[2]) } : {}) } : null; }
/** The same place in words, such as "Hero, headline". */
export function nameOf(doc: Doc, path: string): string { const p = placeOf(path), m = p && doc.modules.find((x) => x.id === p.moduleId), e = m && elementsOf(m).find((x) => x.id === p.elementId); return m ? `${m.name}${e ? `, ${(e.name ?? e.type).toLowerCase()}` : ''}` : /^settings\.(\w+)/.exec(path)?.[1]?.replace('subject', 'subject line') ?? 'campaign'; }
