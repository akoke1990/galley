import { enumerateVariants, findElement, findModule, mergePatch, type Doc, type Element, type RichBlock, type Run } from '@galley/ast';
import { BULLET, VAGUE, auditElement, evaluateVoice, type PolicyContext, type QaIssue } from '@galley/governance';
import type { LlmConfig } from './gateway.js';
import { docText, opFor, placesOf, plain, type Place } from './places.js';
import { guardOf, notOffered, refuse, report, toRound, tryCopy, viewsOf, type Common, type OpenPlace, type Proposal } from './propose.js';
import { EDITS_SCHEMA, Edits, SOURCE_RULE, Workspace, ask, brandRules, fence, softly, tryWith, writerOf, type Refusal, type Round } from './workspace.js';
import { MAX_ROUNDS } from './draft.js';

/** `fixed` was proved by running the same checks on the result. `needs_person` says why AI should not or could not. */
export interface FixedIssue extends QaIssue { outcome: 'fixed' | 'needs_person'; changes: string[]; why?: string }
export interface FixProposal extends Proposal { issues: FixedIssue[]; before: Tally; after: Tally }
export interface Tally { passed: boolean; blocking: number; warnings: number }
export const tally = (issues: QaIssue[]): Tally => { const blocking = issues.filter((i) => i.severity === 'block').length; return { passed: !blocking, blocking, warnings: issues.length - blocking }; };
export interface FixInput extends Common {
  /** Checks a document exactly as a release would. */
  qa(doc: Doc): QaIssue[];
  /** Descriptions people gave pictures in the asset library, by src. AI can't see pictures. */
  knownAlt?: Record<string, string>;
  /** Campaign values already set on the source email of a translation. */
  knownTracking?: Record<string, string>;
}
const PERSON: Record<string, string> = {
  'alt-missing': 'AI can\'t see the picture. Someone who can must describe it.', 'alt-filename': 'AI can\'t see the picture. Someone who can must describe it.', 'tracking-missing': 'The value is not known. Someone must choose it.', 'placeholder-text': 'Only a person knows what belongs here.', 'disclaimer-missing': 'Legal text comes from an approved module. Add that module, or ask an admin.',
  'contrast': 'Choose an approved color pair with enough contrast.', 'module-removed': 'Replace the module with one from the library.', 'module-outdated': 'Update the module, then check its copy.', 'gmail-clip': 'Shorten the email or remove a module.', 'link-invalid': 'Someone must supply the correct link.', 'image-weight': 'Upload a smaller picture.', 'image-dimensions': 'Choose the picture again so its size is recorded.', 'unsubscribe-missing': 'Use the library\'s approved footer.', 'spam-trigger': 'Decide which phrases to change.', 'heading-order': 'Change the heading level, or move the section.',
};
const NOT_COPY = 'This rule is about more than wording, so a person must choose an approved value.', LOCKED = 'This content is locked. An admin must change the module.', NO_COPY = 'AI doesn\'t edit this kind of content. Fix it in the editor.';
const WRITABLE = new Set(['link-vague', 'link-empty', 'voice', 'guardrail', 'subject-missing', 'preheader-missing']), COPY_RULES = new Set(['max-chars', 'min-chars', 'prohibited-term']);

/** Which copy causes an issue: the base, or the version written for one audience. Fixing the wrong one would fix nothing. */
function causes(doc: Doc, issue: QaIssue): (string | null)[] {
  const m = issue.moduleId === undefined ? undefined : findModule(doc, issue.moduleId);
  if (!m?.dynamic || issue.elementId === undefined) return [null];
  const out = new Set<string | null>();
  for (const v of enumerateVariants(doc)) if (issue.variants.includes(v.label)) { const id = v.selection[m.dynamic.set.id]!, over = m.dynamic.versions.find((x) => x.segmentId === id)?.overrides[issue.elementId]; out.add(over && ['content', 'label', 'alt', 'caption', 'submitLabel', 'variables'].some((k) => over[k as keyof typeof over] !== undefined) ? id : null); }
  return [...out];
}
const seenAs = (doc: Doc, moduleId: number, elementId: number, segment: string | null): Element | undefined => { const m = findModule(doc, moduleId), el = m && findElement(m, elementId), over = segment ? m?.dynamic?.versions.find((v) => v.segmentId === segment)?.overrides[elementId] : undefined; return el && over ? mergePatch(el, over) : el; };
/** Typed bullets become a real list. Words, bold and links stay as they are. Returns null when there is nothing to convert. */
export function realLists(blocks: RichBlock[]): RichBlock[] | null {
  let changed = false;
  const lines: { runs: Run[]; bullet: 'ul' | 'ol' | null; block?: RichBlock }[] = blocks.flatMap((b) => {
    if (b.type !== 'paragraph') return [{ runs: [], bullet: null, block: b }];
    const rows: Run[][] = [[]];
    for (const r of b.runs) r.text.split('\n').forEach((t, i) => { if (i) rows.push([]); if (t) rows.at(-1)!.push({ ...r, text: t }); });
    const parsed = rows.filter((r) => r.length).map((runs) => { const text = runs.map((r) => r.text).join(''), mark = /^\s*(?:([•·▪◦‣●*–—-])|\d{1,2}[.)])\s+/.exec(text); return { runs, bullet: mark && BULLET.test(text) && runs[0]!.text.length >= mark[0].length ? (mark[1] ? ('ul' as const) : ('ol' as const)) : null, cut: mark?.[0].length ?? 0 }; });
    if (!parsed.some((x) => x.bullet)) return [{ runs: [], bullet: null, block: b }];
    changed = true;
    return parsed.map(({ runs, bullet, cut }) => ({ bullet, runs: bullet ? [{ ...runs[0]!, text: runs[0]!.text.slice(cut) }, ...runs.slice(1)].filter((r) => r.text) : runs }));
  });
  if (!changed) return null;
  const out: RichBlock[] = [];
  for (const l of lines) { const last = out.at(-1); if (l.block) out.push(l.block); else if (!l.bullet) out.push({ type: 'paragraph', runs: l.runs }); else if (last?.type === 'list' && last.ordered === (l.bullet === 'ol') && !blocks.includes(last)) last.items.push(l.runs); else out.push({ type: 'list', ordered: l.bullet === 'ol', items: [l.runs] }); }
  return out;
}
const spot = (i: QaIssue) => `${i.rule}|${i.moduleId ?? ''}|${i.elementId ?? ''}`;
/** Gone for every audience it affected, and not replaced by a new complaint of the same kind in the same place. */
function solved(issue: QaIssue, before: QaIssue[], after: QaIssue[]): boolean {
  return issue.variants.every((v) => { const at = (list: QaIssue[]) => list.filter((x) => spot(x) === spot(issue) && x.variants.includes(v)), old = at(before), now = at(after); return !now.some((x) => x.message === issue.message) && now.length < old.length && now.every((x) => old.some((y) => y.message === x.message)); });
}
/** Problems the result has that the original did not. Messages quote the copy, so only places are compared. An audience that is new is compared with whichever original version was worst. */
export function introduced(start: Doc, before: QaIssue[], after: QaIssue[]): QaIssue[] {
  const labels = enumerateVariants(start).map((v) => v.label), count = (list: QaIssue[], i: QaIssue, v: string) => list.filter((x) => spot(x) === spot(i) && x.variants.includes(v)).length;
  return after.filter((a) => a.variants.some((v) => count(after, a, v) > (labels.includes(v) ? count(before, a, v) : Math.max(0, ...labels.map((l) => count(before, a, l))))));
}

export async function fixIssues(cfg: LlmConfig, start: Doc, ctx: PolicyContext, o: FixInput): Promise<FixProposal> {
  const before = o.qa(start), ws = new Workspace(start, o.tryOp ?? tryWith(ctx)), guard = guardOf(start, o.brief ? [o.brief] : []), rounds: Round[] = [], cannot: string[] = [], why = new Map<QaIssue, string>(), touched = new Map<QaIssue, Set<string>>(), open = new Map<string, OpenPlace & { issues: Set<QaIssue>; rules: Set<string> }>();
  const link = (i: QaIssue, key: string) => { touched.set(i, (touched.get(i) ?? new Set()).add(key)); };
  const places = placesOf(start, ctx, { settings: true, own: true });
  const queue = (i: QaIssue, p: Place, rule: string, message: string) => { const x = open.get(p.ref) ?? { place: p, problem: '', issues: new Set(), rules: new Set() }; if (!x.problem!.includes(message)) x.problem = `${x.problem} ${message}`.trim(); x.issues.add(i); x.rules.add(rule); open.set(p.ref, x); link(i, p.ref); };
  const waiting = new Map<string, Refusal[]>();

  for (const i of before) {
    if (i.rule === 'tracking-missing') {
      // Defaults are already filled in when an email is compiled, so only these two sources can know a missing value.
      const values = Object.fromEntries(ctx.library.tracking.params.filter((x) => x.required && x.level === 'campaign' && !start.tracking[x.key] && !x.default).flatMap((x) => { const v = o.knownTracking?.[x.key] ?? (x.allowed?.length === 1 ? x.allowed[0] : undefined); return v ? [[x.key, v]] : []; }));
      if (Object.keys(values).length) { if (!ws.has('tracking')) { const target = { label: 'Campaign tracking' }, d = await ws.attempt({ key: 'tracking', kind: 'tracking', target, before: '', after: Object.entries(values).map(([k, v]) => `${k}=${v}`).join(', '), reason: Object.keys(values).some((k) => o.knownTracking?.[k]) ? 'Copied from the source email.' : 'The library accepts only this value.', op: { op: 'set_tracking', values } }); if (d.length) ws.refused.push(...report(d, target)); } link(i, 'tracking'); }
      continue;
    }
    if (i.moduleId === undefined || i.elementId === undefined) {
      if (i.rule === 'subject-missing' || i.rule === 'preheader-missing') { const p = places.find((x) => x.ref === i.rule.split('-')[0]); if (p) queue(i, p, i.rule, 'It is empty. Write it from the copy already in the email.'); }
      else if (i.rule === 'voice') { for (const p of places.filter((x) => x.ref === 'subject' || x.ref === 'preheader')) for (const n of evaluateVoice(p.view.current, ctx.brand)) queue(i, p, n.rule, n.message); }
      continue;
    }
    for (const segment of causes(start, i)) {
      const el = seenAs(start, i.moduleId, i.elementId, segment), ref = `${i.moduleId}.${i.elementId}`, here = places.filter((p) => p.ref.replace(/#[^@]*/, '') === `${ref}${segment ? `@${segment}` : ''}`);
      if (!el) continue;
      if (el.guardrails.locked) { why.set(i, LOCKED); continue; }
      if (i.rule === 'alt-missing' || i.rule === 'alt-filename') {
        const p = here[0], alt = el.type === 'image' ? o.knownAlt?.[el.src]?.trim() : undefined;
        if (p && alt && !/\.(png|jpe?g|gif|webp|svg)$|^(img|dsc|image)[_-]?\d+/i.test(alt)) { if (!ws.has(p.ref)) { const d = await ws.attempt({ key: p.ref, kind: segment ? 'audience' : 'copy', target: p.target, before: p.view.current, after: alt, reason: 'The description saved with this picture in the asset library.', op: opFor(p, { alt }) }); if (d.length) ws.refused.push(...report(d, p.target, alt)); } link(i, p.ref); }
        continue;
      }
      if (i.rule === 'fake-list') {
        const p = here[0], content = el.type === 'text' ? realLists(el.content) : null;
        if (!p || !content || el.type !== 'text') { why.set(i, NO_COPY); continue; }
        if (!ws.has(p.ref)) { const d = await ws.attempt({ key: p.ref, kind: segment ? 'audience' : 'copy', target: p.target, before: plain(el.content), after: plain(content), reason: 'Typed bullets become a real list. The words stay the same.', op: opFor(p, { content }) }); if (d.length) ws.refused.push(...report(d, p.target)); }
        link(i, p.ref); continue;
      }
      if (!WRITABLE.has(i.rule)) continue;
      if (i.rule === 'guardrail') { const rules = auditElement(el, '', ctx).filter((d) => d.message === i.message).map((d) => d.rule); if (!rules.length || !rules.every((r) => COPY_RULES.has(r))) { why.set(i, NOT_COPY); continue; } }
      const writable = here.filter((p) => p.view.kind !== 'image_alt');
      if (!writable.length) { why.set(i, here.length ? PERSON['alt-missing']! : NO_COPY); continue; }
      // One element can hold several pieces of copy. Only the ones that show the problem are rewritten.
      const shows = writable.length === 1 ? writable : writable.filter((p) => (i.rule === 'voice' ? evaluateVoice(p.view.current, ctx.brand).some((n) => n.message === i.message) : auditElement(el, '', ctx).some((d) => d.path.endsWith(p.variable ?? p.field) && d.message === i.message)));
      if (!shows.length) why.set(i, NO_COPY);
      for (const p of shows) queue(i, p, i.rule, i.rule === 'link-vague' ? `${i.message} Keep the same link address.` : i.message);
    }
  }
  // A list conversion that is still off-voice or too long is rewritten from its new form.
  for (const x of open.values()) if (ws.has(x.place.ref)) { const p = placesOf(ws.doc, ctx, { settings: true, own: true }).find((y) => y.ref === x.place.ref); if (p) x.place = p; }

  const system = `You repair copy that failed quality checks in an approved ${start.channel === 'email' ? 'email' : 'landing page'} for ${ctx.brand.name}. A person accepts or rejects each repair.
${brandRules(ctx, start.lang)}
How to answer:
- Return one rewrite edit for every item in copy, with its ref, property "" and the repaired copy in value.
- Fix the stated problem and change as little else as you can. Keep every fact, link and condition.
- Give each edit a reason of at most 15 words. Use cannot for anything you can't repair without new facts, and why.
${SOURCE_RULE}`;
  let list = [...open.values()];
  for (let round = 0; round < MAX_ROUNDS && list.length; round++) {
    const first = round === 0, request = { task: 'fix', round, lang: start.lang, email: docText(start).slice(0, 8000), copy: viewsOf(list) };
    const out = await softly(first, () => ask(cfg, { system, before: o.brief ? fence('brief', o.brief) : '', request, schema: EDITS_SCHEMA, shape: Edits, signal: o.signal, meta: { brand: ctx.brand } }));
    if (typeof out === 'string') { cannot.push(`Some repairs could not be finished. ${out}`); break; }
    if (first) cannot.push(...out.cannot.slice(0, 10).map((x) => x.slice(0, 500)).filter(Boolean));
    const byRef = new Map(list.map((x) => [x.place.ref, x])), declined: Refusal[] = [], retry: typeof list = [], seen = new Set<string>(), landed: typeof list = [];
    for (const e of out.edits.slice(0, 200)) {
      const x = byRef.get(e.ref);
      if (!x && open.has(e.ref)) continue; // Already settled in an earlier round.
      if (!x || e.action !== 'rewrite') { const r = x ? { ...refuse('not-offered', 'Only wording can be repaired here.', e.ref), target: x.place.target } : notOffered(start, e.ref); declined.push(r); ws.refused.push(r); continue; }
      if (seen.has(e.ref)) continue; seen.add(e.ref);
      const old = ws.items.find((i) => i.key === e.ref); if (old) await ws.drop([e.ref]);
      const r = await tryCopy(ws, ctx, guard, x.place, e.value, { first, strict: true, reason: e.reason, check: (w) => [
        ...(x.rules.has('link-vague') && x.place.view.kind === 'button' && VAGUE.test(w.after) ? [refuse('link-vague', `"${w.after}" still does not say where it goes.`, e.ref)] : []),
        ...w.links.before.filter((u) => !w.links.after.includes(u)).map((u) => refuse('link-removed', `Keep the link to ${u.slice(0, 200)}.`, e.ref)),
      ] });
      if (r.declined.length) { const d = report(r.declined, x.place.target, e.value); declined.push(...d); waiting.set(e.ref, d); retry.push({ ...x, problem: `${x.problem} Your last answer was refused: ${r.declined.map((y) => y.message).join(' ')}` }); if (old) { const { requires: _r, ...back } = old; await ws.attempt(back); } }
      else if (!r.same) { waiting.delete(e.ref); landed.push(x); }
    }
    // The checks, not the model, say whether a repair worked.
    const now = landed.length ? o.qa(ws.doc) : before;
    for (const x of landed) { const left = [...x.issues].filter((i) => !solved(i, before, now)); if (left.length) retry.push({ ...x, problem: `Your last answer did not fix this: ${now.filter((n) => left.some((i) => spot(i) === spot(n))).map((n) => n.message).join(' ') || left.map((i) => i.message).join(' ')}` }); }
    rounds.push(toRound(list.length, landed.length, declined)); list = retry;
  }

  // Take back anything that caused a new problem, then anything that solved nothing.
  await ws.replay();
  let after = o.qa(ws.doc);
  for (let n = 0; n < 3; n++) {
    const fresh = introduced(start, before, after), bad = ws.items.filter((c) => fresh.some((f) => (f.moduleId === undefined ? c.target.setting !== undefined || c.key === 'tracking' : f.moduleId === c.target.moduleId && f.elementId === c.target.elementId))).map((c) => c.key), idle = ws.items.filter((c) => ![...touched].some(([i, keys]) => keys.has(c.key) && solved(i, before, after))).map((c) => c.key);
    if (!bad.length && !idle.length) break;
    await ws.drop([...bad, ...idle]); after = o.qa(ws.doc);
  }
  const issues = before.map((i): FixedIssue => {
    const keys = [...(touched.get(i) ?? [])], changes = keys.flatMap((k) => ws.idOf(k) ?? []);
    if (solved(i, before, after)) return { ...i, outcome: 'fixed', changes };
    const refused = keys.flatMap((k) => waiting.get(k) ?? []).at(0);
    return { ...i, outcome: 'needs_person', changes: [], why: why.get(i) ?? (keys.length && WRITABLE.has(i.rule) ? `The writer did not find an acceptable fix.${refused ? ` Last refusal: ${refused.message}` : ''}` : PERSON[i.rule] ?? 'A person must fix this in the editor.') };
  });
  return { changes: ws.changes(), doc: ws.doc, refused: [...ws.refused, ...[...waiting].filter(([k]) => !ws.has(k)).flatMap(([, d]) => d)], cannot, rounds, writer: writerOf(cfg), issues, before: tally(before), after: tally(after) };
}
