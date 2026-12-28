import { findModule, type Doc, type SegmentSet } from '@galley/ast';
import { GalleyError, type Declined, type PolicyContext } from '@galley/governance';
import type { Flag } from './facts.js';
import type { LlmConfig } from './gateway.js';
import { docText, placesOf, type Place } from './places.js';
import { guardOf, refuse, report, toRound, tryCopy, notOffered, viewsOf, type Common, type OpenPlace, type Proposal } from './propose.js';
import { EDITS_SCHEMA, Edits, SOURCE_RULE, Workspace, ask, brandRules, fence, softly, tryWith, writerOf, type Refusal, type Round } from './workspace.js';
import { MAX_ROUNDS } from './draft.js';

export const MAX_AUDIENCE_PLACES = 120;
export interface AudienceCopy { ref: string; moduleId: number; elementId: number; element: string; base: string; text: string; /** The change that writes this copy, or null when the audience keeps what it has. */ change: string | null; flags: Flag[] }
export interface AudienceProposal extends Proposal { audiences: { id: string; name: string; fallback: boolean; copy: AudienceCopy[] }[] }
const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Writes one version per audience of the same message. Facts, offers and legal wording must match the base. */
export async function writeAudiences(cfg: LlmConfig, start: Doc, ctx: PolicyContext, o: Common & { set: SegmentSet & { id: string }; moduleIds?: number[]; guidance?: string }): Promise<AudienceProposal> {
  const ids = o.moduleIds?.length ? [...new Set(o.moduleIds)] : start.modules.filter((m) => m.dynamic?.set.id === o.set.id).map((m) => m.id);
  if (!ids.length) throw new GalleyError('VALIDATION', 'Choose the modules to write for each audience.');
  for (const id of ids) if (!findModule(start, id)) throw new GalleyError('NOT_FOUND', `Module ${id} is not in this email.`);
  const ws = new Workspace(start, o.tryOp ?? tryWith(ctx)), sources = [o.brief ?? '', o.guidance ?? ''].filter(Boolean), guard = { ...guardOf(start, sources), sources: [docText(start), ...(o.brief ? [o.brief] : [])], own: false }, rounds: Round[] = [], cannot: string[] = [], needs = new Map<number, string>();
  for (const id of ids) {
    const m = findModule(start, id)!, target = { label: m.name, moduleId: id, module: m.name };
    if (m.dynamic?.set.id === o.set.id) continue;
    if (m.dynamic) { ws.refused.push(...report([refuse('other-segment-set', `${m.name} already varies by ${m.dynamic.set.name}. Using ${o.set.name} would discard that copy, so a person must decide.`, `modules.${id}`)], target)); continue; }
    const key = `set:${id}`, d = await ws.attempt({ key, kind: 'audience', target, before: 'Same for everyone', after: `Varies by ${o.set.name}`, reason: 'Needed before each audience can have its own copy.', op: { op: 'apply_segment_set', moduleId: id, segmentSetId: o.set.id, segments: [] } });
    if (d.length) ws.refused.push(...report(d, target)); else needs.set(id, key);
  }
  const ready = ids.filter((id) => ws.doc.modules.some((m) => m.id === id && m.dynamic?.set.id === o.set.id)), each = o.set.segments.map((s) => s.id);
  const all: OpenPlace[] = ready.flatMap((moduleId) => placesOf(ws.doc, ctx, { base: false, each, moduleId }).filter((p) => p.view.kind !== 'image_alt').map((place) => ({ place, ...(needs.has(moduleId) ? { requires: [needs.get(moduleId)!] } : {}) })));
  if (all.length > MAX_AUDIENCE_PLACES) throw new GalleyError('VALIDATION', `That is ${all.length} pieces of copy; the limit is ${MAX_AUDIENCE_PLACES}. Choose fewer modules.`);
  const legal = (p: Place) => (w: { after: string }): Declined[] => ctx.brand.disclaimers.filter((d) => squash(p.view.base ?? '').includes(squash(d.text)) && !squash(w.after).includes(squash(d.text))).map((d) => refuse('legal-wording', `Keep the "${d.key}" wording exactly as it is.`, p.ref));
  const system = `You write one version of the same message for each audience of an approved email for ${ctx.brand.name}. A person accepts or rejects each one.
${brandRules(ctx, start.lang)}
How to answer:
- Return one rewrite edit for every item, with its ref, property "" and the copy in value.
- Change emphasis, order and tone for the audience. Every version must state the same facts, offers, dates, conditions and legal wording as its base. Add none and drop none.
- Never mention the audience by name, or say what you know about the reader. The audience name is internal.
- The fallback audience gets general wording. To keep an item as it is, return its current text.
- Give each edit a reason of at most 15 words. Use cannot for anything you could not write, and why.
${SOURCE_RULE}`;
  let open = all, waiting: Refusal[] = [];
  const answered = new Set<string>(), flags = new Map<string, Flag[]>();
  for (let round = 0; round < MAX_ROUNDS && open.length; round++) {
    const first = round === 0, request = { task: 'audiences', round, lang: start.lang, audiences: o.set.segments.map((s) => ({ name: s.name, fallback: s.condition === null })), ...(o.guidance ? { guidance: o.guidance } : {}), ...(first ? {} : { note: 'Only these items are left. Fix each problem and return only these items.' }), email: docText(start).slice(0, 8000), copy: viewsOf(open) };
    const out = await softly(first, () => ask(cfg, { system, before: o.brief ? fence('brief', o.brief) : '', request, schema: EDITS_SCHEMA, shape: Edits, signal: o.signal, meta: { brand: ctx.brand } }));
    if (typeof out === 'string') { cannot.push(`Some versions could not be repaired. ${out}`); break; }
    if (first) cannot.push(...out.cannot.slice(0, 10).map((x) => x.slice(0, 500)).filter(Boolean));
    const byRef = new Map(open.map((p) => [p.place.ref, p])), retry: OpenPlace[] = [], declined: Refusal[] = [], seen = new Set<string>(); let ok = 0;
    for (const e of out.edits.slice(0, MAX_AUDIENCE_PLACES * 2)) {
      const at = byRef.get(e.ref);
      if (!at && all.some((p) => p.place.ref === e.ref)) continue; // Already settled in an earlier round.
      if (!at || e.action !== 'rewrite') { const r = at ? { ...refuse('not-offered', 'Only copy can differ between audiences here.', e.ref), target: at.place.target } : notOffered(start, e.ref); declined.push(r); ws.refused.push(r); continue; }
      if (seen.has(e.ref)) continue; seen.add(e.ref); answered.add(e.ref);
      const r = await tryCopy(ws, ctx, guard, at.place, e.value, { first, dropped: true, reason: e.reason, requires: at.requires, check: legal(at.place) });
      if (r.declined.length) { const d = report(r.declined, at.place.target, e.value).map((x) => ({ ...x, path: e.ref })); declined.push(...d); waiting = [...waiting.filter((w) => w.path !== e.ref), ...d]; retry.push({ ...at, problem: r.declined.map((x) => x.message).join(' ') }); }
      else { flags.set(e.ref, r.flags); if (!r.same) ok++; }
    }
    // A version that never arrived gets one more request.
    if (first) retry.push(...open.filter((p) => !seen.has(p.place.ref)).map((p) => ({ ...p, problem: 'No copy was returned for this item.' })));
    rounds.push(toRound(open.length, ok, declined)); open = retry;
  }
  await ws.drop([...needs.values()].filter((k) => !ws.items.some((i) => i.requires.includes(k))));
  const quiet = all.filter((p) => !answered.has(p.place.ref)).length;
  if (quiet) cannot.push(`${quiet} ${quiet === 1 ? 'item was' : 'items were'} not written, so ${quiet === 1 ? 'it keeps its' : 'they keep their'} current copy.`);
  const changes = ws.changes();
  return {
    changes, doc: ws.doc, refused: [...ws.refused, ...waiting.filter((w) => !ws.has(w.path))], cannot, rounds, writer: writerOf(cfg),
    audiences: o.set.segments.map((s) => ({ id: s.id, name: s.name, fallback: s.condition === null, copy: all.filter((p) => p.place.target.audienceId === s.id).map(({ place: p }) => { const change = ws.idOf(p.ref), c = changes.find((x) => x.id === change), strip = (t: string) => t.replace(/^#{1,3} /gm, ''); return { ref: p.ref, moduleId: p.target.moduleId!, elementId: p.target.elementId!, element: p.view.purpose, base: strip(p.view.base ?? ''), text: c?.after ?? strip(p.view.current), change, flags: c?.flags ?? [] }; }) })),
  };
}
