import type { Doc, Element, ElementPatch, RichBlock, Variant } from '@galley/ast';
import type { Declined } from '@galley/governance';
import { elementsOf, forAudience } from '@/lib/doc';
import { fill, read } from '@/lib/rich';
import { same } from '@/lib/unsaved';
import type { EditOp } from '../workspace';

/*
  Words someone typed, from the first key until the server has taken them.

  A field, or the page, is only where words are shown. Both are replaced whenever the campaign is saved, undone, loaded
  again or left, and words that lived only there went with them. Here nothing removes them except the server accepting
  exactly those words, or the person putting the saved ones back.
*/

/** A place words can be typed. Plain data, so it outlives the field that showed it and can follow its item along a list. */
export interface Place { module?: number; element?: number; /** The audience whose copy this is. */ segment?: string; /** `['label']`, `['rows', 2, 1]`, `['settings', 'subject']`. */ path: readonly (string | number)[] }
export const keyOf = (p: Place) => `${p.module ?? ''}:${p.element ?? ''}:${p.segment ?? ''}:${p.path.join('.')}`;

/** An edit, or how to make one from the campaign as it is when the edit is saved. Null means there is nothing to do any more. */
export type Edit = EditOp[] | ((d: Doc) => EditOp[] | null);
/** A refusal, with the edit that was refused and the draft it belongs to. */
export interface Turned extends Declined { ops: EditOp[]; key?: string }
export interface Answer { ok: boolean; /** The version that now holds the words. */ version?: number; declined?: Declined[]; ops?: EditOp[]; why?: string; /** Other words were saved here first, so the person has to choose. This names the choice against their own. */ other?: string }
/** Words that could not be saved: a rule turned them down, or something else went wrong. */
export interface Problem { key: string; place: Place; value: unknown; at: number; declined?: Turned[]; why?: string; other?: string }
export interface Draft { key: string; place: Place; value: unknown; /** The kind of section it was typed in. A number is used again once its section is deleted, so the number alone does not say it is the same one. */ kind?: string; /** They have left their field once, so the page shows them too. */ tried?: boolean; sending?: { value: unknown }; saved?: { value: unknown; version: number }; no?: Problem }

const partAt = (d: Doc, p: Place): Element | undefined => {
  const m = d.modules.find((x) => x.id === p.module), e = m && elementsOf(m).find((x) => x.id === p.element); if (!m || !e || !p.segment) return e;
  return m.dynamic?.versions.some((v) => v.segmentId === p.segment) ? forAudience(m, e, { selection: { [m.dynamic.set.id]: p.segment } } as unknown as Variant).el : undefined;
};
type Bag = Record<string | number, unknown>;
/** What the campaign says at a place. Undefined when the place is gone. */
export function valueAt(d: Doc, p: Place): unknown {
  if (!p.path.length) return partAt(d, p); const last = p.path.at(-1)!;
  if (p.module === undefined) return (p.path[0] === 'tracking' ? d.tracking : (d.settings as Bag))[last] ?? '';
  const e = partAt(d, p) as Bag | undefined; if (!e) return undefined;
  if (p.path[0] === 'variables') return (e.variables as { key: string; value: string }[] | undefined)?.find((x) => x.key === last)?.value;
  if (p.path[0] === 'tracking') return (e.tracking as Bag | undefined)?.[last] ?? '';
  const home = p.path.slice(0, -1).reduce<unknown>((x, k) => (x as Bag | undefined)?.[k], e); return home === undefined ? undefined : (home as Bag)[last] ?? '';
}
export const patchOps = (d: Doc, p: Omit<Place, 'path'>, patch: ElementPatch): EditOp[] | null => {
  if (!p.segment) return [{ op: 'update_element', moduleId: p.module!, elementId: p.element!, patch }]; const set = d.modules.find((x) => x.id === p.module)?.dynamic;
  return set ? [{ op: 'update_segment', dynamicId: set.id, segment: { segment: p.segment, elements: [{ id: p.element!, patch }] } }] : null;
};
const put = (x: unknown, [k, ...rest]: readonly (string | number)[], v: unknown): unknown => (k === undefined ? v : Array.isArray(x) ? x.map((y, i) => (i === k ? put(y, rest, v) : y)) : { ...(x as Bag), [k]: put((x as Bag | undefined)?.[k], rest, v) });
/** The edit that writes words at a place. Lists are saved whole, so the list is read here, at the last moment: built any earlier, two quick edits to one table would undo each other. */
export function editAt(d: Doc, p: Place, value: unknown): EditOp[] | null {
  if (valueAt(d, p) === undefined) return null; const [top, ...rest] = p.path as [string, ...(string | number)[]];
  if (p.module === undefined) return [top === 'tracking' ? { op: 'set_tracking', values: { [rest[0]!]: value as string } } : ({ op: 'update_settings', [rest[0]!]: value } as EditOp)];
  return patchOps(d, p, { [top]: top === 'variables' || top === 'tracking' ? { [rest[0]!]: value } : put((partAt(d, p) as unknown as Bag)[top], rest, value) } as ElementPatch);
}
const SETTING: Record<string, string> = { title: 'Title', subject: 'Subject line', preheader: 'Preheader' };
/** What people call a place. */
export function nameAt(d: Doc, p: Place): string {
  if (p.module === undefined) return SETTING[p.path[1]!] ?? `Tracking: ${p.path[1]}`;
  const m = d.modules.find((x) => x.id === p.module), e = m && elementsOf(m).find((x) => x.id === p.element), who = p.segment && m?.dynamic?.set.segments.find((x) => x.id === p.segment)?.name;
  return [m?.name, e && (e.name ?? e.type)].filter(Boolean).join(', ') + (who ? ` for ${who}` : '');
}
/** The same text as it comes back out of an editor, which joins and trims it a little. */
const tidy = (b: RichBlock[]) => { const box = document.createElement('div'); fill(box, b); return read(box); };

const stuck = (d: Draft) => !!d.no && same(d.value, d.no.value), done = (d: Draft) => !!d.saved && same(d.value, d.saved.value);

export class Drafts {
  #all: ReadonlyMap<string, Draft> = new Map(); #problems: Problem[] = []; #turned = 0; #subs = new Set<() => void>(); #held = false;
  #doc: () => Doc | undefined = () => undefined; #put: ((edit: Edit, place: Place) => Promise<Answer>) | null = null;

  subscribe = (f: () => void) => { this.#subs.add(f); return () => { this.#subs.delete(f); }; };
  get = (key: string) => this.#all.get(key);
  all = () => [...this.#all.values()];
  /** Newest first. The same list until one comes or goes, so typing does not redraw what only shows problems. */
  problems = () => this.#problems;
  /** Grows with every problem, so a screen can tell a new one from the last. */
  turned = () => this.#turned;
  state = (): '' | 'typing' | 'stuck' => { const wait = this.all().filter((d) => !done(d)); return wait.some(stuck) ? 'stuck' : wait.length ? 'typing' : ''; };
  saved = (p: Place) => { const d = this.#doc(); return d && valueAt(d, p); };
  #kind = (p: Place) => this.#doc()?.modules.find((m) => m.id === p.module)?.key;

  /** Where edits go, and the newest campaign there is. */
  connect = (doc: () => Doc | undefined, save: (edit: Edit, place: Place) => Promise<Answer>) => { this.#doc = doc; this.#put = save; };
  /** While suggestions wait for an answer, saving would make them out of date, so words wait here until they are settled. */
  hold = (on: boolean) => { this.#held = on; if (!on) this.flush(); };

  /** Called with every change. Typing the saved words back leaves nothing to save. */
  type = (place: Place, value: unknown) => {
    const key = keyOf(place), was = this.#all.get(key), now = this.saved(place);
    if (!was?.sending && now !== undefined && (same(value, now) || (place.path[0] === 'content' && same(value, tidy(now as RichBlock[]))))) { if (was) this.#set(key, null); } else this.#set(key, { ...was, key, place, value, kind: was?.kind ?? this.#kind(place) });
  };
  /** Saves what is at one place. Words that were turned down are not sent again until they change, or until someone asks. */
  send = async (key: string, again = false): Promise<void> => {
    const d = this.#all.get(key); if (!d || !this.#put || done(d) || (!again && stuck(d)) || (d.sending && same(d.sending.value, d.value))) return;
    if (!d.tried) this.#set(key, { ...d, tried: true }); let sent: { value: unknown } | undefined;
    const a = await this.#put((doc) => {
      const now = this.#all.get(key); if (!now || this.#held || done(now) || (!again && stuck(now))) return null;
      const ops = editAt(doc, now.place, now.value); if (!ops) { this.#set(key, null); return null; }
      sent = { value: now.value }; this.#set(key, { ...now, sending: sent }); return ops;
    }, d.place);
    const now = this.#all.get(key); if (!now) return; const { sending: _, no: was, ...rest } = now;
    if (!a.ok) this.#fail({ ...rest }, sent ? sent.value : now.value, a);
    else if (sent) this.#set(key, { ...rest, saved: { value: sent.value, version: a.version! } });
    else if (now.sending) this.#set(key, { ...rest, ...(was ? { no: was } : {}) });
  };
  /** Sends everything that waits. `again` includes what failed, but never what a rule turned down. */
  flush = (again = false) => { for (const d of this.all()) void this.send(d.key, again && !d.no?.declined); };
  /** Puts other words in a place and saves them. */
  fix = (key: string, value: unknown) => { const d = this.#all.get(key); if (!d) return; this.type(d.place, value); void this.send(key); };
  /** The saved words come back. */
  drop = (...keys: string[]) => { for (const k of keys) if (this.#all.has(k)) this.#set(k, null); };
  /** The campaign on screen is this version now. Words it has are let go here and not before, or the old ones would flash by. Words whose section was deleted go with it. */
  loaded = (version: number) => {
    for (const d of this.all()) {
      if (this.saved(d.place) === undefined || this.#kind(d.place) !== d.kind) this.#set(d.key, null);
      else if (d.saved && d.saved.version <= version) { const { saved: _, ...rest } = d; this.#set(d.key, done(d) ? null : rest); }
    }
  };
  /** An item left a list. Words typed further down move up with their own item. */
  removed = (list: Place, i: number) => {
    const n = list.path.length, base = `${keyOf(list)}.`;
    for (const d of this.all().filter((x) => x.key.startsWith(base) && (x.place.path[n] as number) >= i)) { this.#set(d.key, null); const at = d.place.path[n] as number; if (at > i) { const place = { ...d.place, path: d.place.path.with(n, at - 1) }, key = keyOf(place); this.#set(key, { ...d, key, place, ...(d.no ? { no: { ...d.no, key, place, ...(d.no.declined ? { declined: d.no.declined.map((x) => ({ ...x, key })) } : {}) } } : {}) }); } }
  };
  /** Runs a change made in some other way. Where it rewrote a place with words waiting, both are kept: the change is saved, and the person decides about the words. */
  around = async <T>(change: () => Promise<T>, why: string, other: string): Promise<T> => {
    const was = this.all().map((d) => [d.key, this.saved(d.place)] as const), out = await change();
    for (const [key, before] of was) { const d = this.#all.get(key); if (d && !done(d) && !same(before, this.saved(d.place))) this.#fail(d, d.value, { ok: false, why, other }); }
    return out;
  };

  #fail(d: Draft, value: unknown, a: Answer) { const { key, place } = d; this.#set(key, { ...d, no: { key, place, value, at: ++this.#turned, ...(a.declined?.length ? { declined: a.declined.map((x) => ({ ...x, ops: a.ops ?? [], key })) } : { why: a.why ?? 'Something went wrong.', ...(a.other ? { other: a.other } : {}) }) } }); }
  #set(key: string, d: Draft | null) {
    const next = new Map(this.#all); if (d) next.set(key, d); else next.delete(key); this.#all = next;
    const list = [...next.values()].flatMap((x) => (x.no ? [x.no] : [])).sort((a, b) => b.at - a.at); if (list.length !== this.#problems.length || list.some((x, i) => x !== this.#problems[i])) this.#problems = list;
    for (const f of [...this.#subs]) f();
  }
}
const kept = new Map<string, Drafts>();
/** One set for each campaign, for as long as the tab is open, so words that could not be saved are still there after a visit to another screen. */
export const draftsOf = (id: string): Drafts => { if (typeof window === 'undefined') return new Drafts(); const d = kept.get(id) ?? new Drafts(); kept.set(id, d); return d; };
