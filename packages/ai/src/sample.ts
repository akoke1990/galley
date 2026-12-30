import type { BrandBook } from '@galley/ast';
import { VAGUE } from '@galley/governance';
import type { GuidelineItems } from './guidelines.js';
import type { PlaceView } from './places.js';
import type { Edits } from './workspace.js';

type Item = PlaceView & { problem?: string };
interface Base { lang: string; brand: BrandBook; round: number; copy: Item[]; email?: string }
interface ProposeMeta extends Base { instruction: string; styles: { ref: string; name: string; property: Edits['edits'][number]['property']; current: string; options: { value: string; name: string }[] }[]; modules: { ref: string; name: string; canMove: boolean; canRemove: boolean }[]; add: { key: string; name: string }[] }
const HELP = 'The built-in sample writer follows fixed instructions only: shorten, make plainer, replace "x" with "y", set the subject, headline or button to "x", add, remove or move a named module, and change a background to a named color. Add a model under Connections > Draft writer for anything else.';
const cap = (s: string) => s.replace(/^\p{Ll}/u, (c) => c.toUpperCase()), esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const swap = (s: string, from: string, to: string) => s.replace(new RegExp(`(?<![\\p{L}\\p{N}])${esc(from).replace(/\s+/g, '\\s+')}(?![\\p{L}\\p{N}])`, 'giu'), (m) => (/^\p{Lu}/u.test(m) ? cap(to) : to));
const PLAIN: [string, string][] = [['in order to', 'to'], ['prior to', 'before'], ['utilize', 'use'], ['leverage', 'use'], ['assistance', 'help'], ['commence', 'start'], ['purchase', 'buy'], ['additional', 'more'], ['regarding', 'about'], ['approximately', 'about'], ['subsequently', 'later'], ['facilitate', 'help'], ['receive', 'get'], ['require', 'need'], ['at this time', 'now'], ['due to the fact that', 'because']];
/** Cuts at a sentence, then a clause, never inside a word, link or tag. Returns the text unchanged when there is no safe place. With no limit to meet, `gently` cuts only where a whole sentence is left. */
export function shorten(s: string, max: number, gently = false): string {
  if (/\n/.test(s) || /^- |\]\(/.test(s)) return s;
  const parts = s.split(/(?<=[.!?])\s+/); let out = '';
  for (const p of parts) { if (`${out} ${p}`.trim().length > max) break; out = `${out} ${p}`.trim(); }
  if (out) return out;
  const cut = s.slice(0, max + 1), at = Math.max(...[', ', '; ', ' and ', ' or ', ' so ', ...(gently ? [] : [' with '])].map((x) => cut.lastIndexOf(x))); if (gently && s.slice(0, Math.max(at, 0)).split(' ').length < 5) return s; if (at > 8) return `${s.slice(0, at).trim()}${/[.!?]$/.test(s) ? '.' : ''}`.slice(0, max);
  const word = cut.lastIndexOf(' '); if (word <= 8) return s;
  const kept = s.slice(0, word).replace(/\s+(?:a|an|the|of|to|for|with|and|or|in|on|your)$/i, '').replace(/[,;:]$/, ''); return /\w$/.test(kept) && /[.!?]$/.test(s) && kept.length < max ? `${kept}.` : kept;
}
const plainer = (s: string, brand: BrandBook) => { let t = s; for (const [a, b] of [...PLAIN, ...brand.voice.preferred.map((x) => [x.avoid, x.use] as [string, string])]) t = swap(t, a, b); return t; };
const shouting = (s: string) => s.replace(/\b[A-Z]{5,}\b/g, (w, at: number, all: string) => { const low = w.toLowerCase(); return at === 0 || /(?:[.!?]\s+|^#+\s)$/m.test(all.slice(0, at)) ? cap(low) : low; });
const split = (s: string, max: number) => s.split(/(?<=[.!?])\s+|(?<=\n)/).map((x) => { const words = x.trim().split(/\s+/).length; if (words <= max) return x; const spots = [...x.matchAll(/; |, and |, but |, so | and /g)], mid = x.length / 2, m = spots.sort((a, b) => Math.abs(a.index - mid) - Math.abs(b.index - mid))[0]; return m ? `${x.slice(0, m.index).trim()}. ${cap(x.slice(m.index + m[0].length))}` : x; }).join(' ').replace(/\n /g, '\n');
const nameOf = <T extends { name: string }>(list: T[], said: string): T | undefined => { const n = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(), q = ` ${n(said)} `, hits = list.filter((x) => q.includes(` ${n(x.name)} `) || n(x.name).split(' ').some((w) => w.length > 3 && !['with', 'image', 'your', 'band', 'card', 'module', 'section'].includes(w) && q.includes(` ${w} `))); return hits.find((x) => q.includes(` ${n(x.name)} `)) ?? hits[0]; };
const edit = (action: Edits['edits'][number]['action'], ref: string, value: string, reason: string, property: Edits['edits'][number]['property'] = ''): Edits['edits'][number] => ({ action, ref, property, value, reason });

function propose(m: ProposeMeta): Edits {
  if (m.round > 0) return { edits: m.copy.flatMap((c) => { const t = repair(c, m); return t && t !== c.current ? [edit('rewrite', c.ref, t, 'Adjusted to pass the rules.')] : []; }), cannot: [] };
  const said = m.instruction, low = said.toLowerCase(), edits: Edits['edits'] = [], cannot: string[] = [], text = m.copy.filter((c) => c.kind !== 'image_alt' && c.ref !== 'title');
  const swapped = /\breplace\s+["“]([^"”]+)["”]\s+with\s+["“]([^"”]+)["”]/i.exec(said), set = /\b(?:set|change|make)\s+the\s+(subject|preheader|headline|heading|button)(?:\s+line|\s+text|\s+label)?\s+(?:to\s+)?["“]([^"”]+)["”]/i.exec(said);
  if (swapped) { const hit = text.filter((c) => swap(c.current, swapped[1]!, swapped[2]!) !== c.current); for (const c of hit) edits.push(edit('rewrite', c.ref, swap(c.current, swapped[1]!, swapped[2]!), 'Replaced as asked.')); if (!hit.length) cannot.push(`"${swapped[1]}" is not in the copy AI can edit.`); }
  if (set) { const what = set[1]!.toLowerCase(), c = what === 'subject' || what === 'preheader' ? text.find((x) => x.ref === what) : text.find((x) => x.kind === (what === 'button' ? 'button' : 'heading')); if (c) edits.push(edit('rewrite', c.ref, c.kind === 'heading' ? `${/^#+/.exec(c.current)?.[0] ?? '#'} ${set[2]}` : set[2]!, 'Set as asked.')); else cannot.push(`There is no ${what} to change here.`); }
  const tight = /\b(?:short(?:en|er)|tight(?:en|er)|trim|cut|concise|briefer)\b/.test(low), simple = /\b(?:plain(?:er)?|simpler?|simplify|clear(?:er)?|jargon)\b/.test(low);
  if (tight || simple) {
    const n = edits.length;
    for (const c of text) { let t = c.current; if (simple) t = shouting(plainer(t, m.brand)); if (tight && (c.kind === 'text' || c.kind === 'setting') && t.length > 45) t = shorten(t, Math.max(30, Math.floor(t.length * 0.65)), true); if (t !== c.current) edits.push(edit('rewrite', c.ref, t, tight ? 'Shorter, cut at a natural break.' : 'Plainer words.')); }
    if (edits.length === n) cannot.push(tight ? 'The sample writer found nothing it could shorten without losing meaning.' : 'The sample writer found no words on its plain-language list.');
  }
  for (const part of low.split(/[.;\n]|\band then\b|,? and (?=add|remove|delete|move)/)) {
    const act = /\b(add|insert|remove|delete|drop|move)\b\s+(.+)/.exec(part); if (!act || (act[1] === 'drop' && !m.modules.length)) continue;
    const [what, where] = act[2]!.split(/\b(?:before|above|to the|after|below)\b/), end = /\b(?:end|bottom|last)\b/.test(act[2]!), top = /\b(?:top|start|first)\b/.test(act[2]!), below = /\b(?:after|below)\b/.test(act[2]!), near = where && !end && !top ? nameOf(m.modules, where) : undefined, i = near ? m.modules.indexOf(near) : -1;
    const spot = top ? m.modules.find((x) => x.canMove)?.ref ?? '' : near ? (below ? m.modules[i + 1]?.canMove ? m.modules[i + 1]!.ref : '' : near.ref) : '';
    if (act[1] === 'add' || act[1] === 'insert') { const x = nameOf(m.add, what!); if (x) edits.push(edit('add_module', x.key, spot, 'Added as asked.')); else cannot.push(`No available module matches "${what!.trim().slice(0, 60)}".`); continue; }
    const x = nameOf(m.modules, what!); if (!x) { cannot.push(`No module here matches "${what!.trim().slice(0, 60)}".`); continue; }
    if (act[1] === 'move') { if (!spot && !end && !below) cannot.push(`Say where to move ${x.name}.`); else if (spot !== x.ref) edits.push(edit('move_module', x.ref, spot, 'Moved as asked.')); } else edits.push(edit('remove_module', x.ref, '', 'Removed as asked.'));
  }
  if (/\bbackground\b/.test(low)) { const list = m.styles.filter((s) => s.property === 'background' && s.ref.startsWith('m')), s = nameOf(list, low) ?? (list.length === 1 ? list[0] : undefined), o = s?.options.find((x) => new RegExp(`\\b${esc(x.name.toLowerCase())}\\b`).test(low)); if (s && o) edits.push(edit('style', s.ref, o.value, 'Background changed as asked.', 'background')); else cannot.push(s ? `${s.name} can use: ${s.options.map((x) => x.name).join(', ')}.` : 'Name the module whose background should change.'); }
  if (!edits.length && !cannot.length) cannot.push(`It could not follow "${said.slice(0, 120)}". ${HELP}`);
  return { edits, cannot };
}

/** Repairs only what the stated problem names. Returns null when a repair would need a fact it doesn't have. */
function repair(c: Item, m: Base): string | null {
  const why = c.problem ?? '', { voice, prohibited } = m.brand; let t = c.current;
  if (/New module with its standard copy/.test(why)) return null;
  // A finished sentence is copy. A line without a stop is usually a heading or a picture's description.
  if (/is empty/.test(why)) { const lines = (m.email ?? '').split('\n').map((l) => l.trim()).filter((l) => l.length > 8); t = (c.ref === 'preheader' ? lines.find((l) => l.length > 30 && /[.!?]$/.test(l)) ?? lines.find((l) => l.length > 30) : lines[0]) ?? ''; if (!t) return null; }
  for (const p of prohibited) if (new RegExp(`"${esc(p.term)}" is a prohibited term`, 'i').test(why)) { if (!p.suggestion) return null; t = swap(t, p.term, p.suggestion); }
  if (/exclamation mark/.test(why)) { let left = voice.maxExclamations; t = t.replace(/!+/g, () => (left-- > 0 ? '!' : '.')); }
  if (/all-caps/.test(why)) t = shouting(t);
  if (/instead of/.test(why)) for (const p of voice.preferred) t = swap(t, p.avoid, p.use);
  if (/-word sentence/.test(why)) t = split(t, voice.maxSentenceWords);
  if (/does not say where it goes|Link has no text/.test(why)) {
    if (!/^en/i.test(m.lang)) return null;
    const label = (url: string) => { let words = ''; try { words = new URL(url).pathname.split('/').filter(Boolean).at(-1)?.replace(/\.\w+$/, '').replace(/[-_]+/g, ' ') ?? ''; } catch { /* not a web address */ } return /^[a-z][a-z ]+$/i.test(words) ? `Go to ${words}` : null; };
    if (c.kind === 'button') { const l = c.url ? label(c.url) : null; if (!l) return null; t = l; }
    else { let failed = false; t = t.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (all, words: string, url: string) => { if (!VAGUE.test(words.replace(/\*/g, ''))) return all; const l = label(url); if (!l) { failed = true; return all; } return `[${l.toLowerCase().replace(/^go to /, '')}](${url})`; }); if (failed) return null; }
  }
  if (c.maxChars && t.replace(/^#+ /, '').length > c.maxChars) { const head = /^#+ /.exec(t)?.[0] ?? ''; t = head + shorten(t.slice(head.length), c.maxChars); }
  return t === c.current ? null : t;
}
function fix(m: Base): Edits {
  const edits: Edits['edits'] = [], cannot: string[] = [];
  for (const c of m.copy) { const t = repair(c, m); if (t) edits.push(edit('rewrite', c.ref, t, 'Fixed with a set rule by the sample writer.')); else if (m.round === 0) cannot.push(`${c.module} / ${c.purpose}: the sample writer has no rule that fixes this without new facts.`); }
  return { edits, cannot };
}
const OPENERS = ['Your goals come first.', 'Go at the pace that suits you.', 'Bring the questions on your mind.', 'Think about your next step.'];
/** Adds a neutral opening sentence, so every fact stays as it was. It knows nothing about an audience, and leaves copy a person already wrote for one. */
function audiences(m: Base & { audiences: { name: string; fallback: boolean }[] }): Edits {
  if (!/^en/i.test(m.lang)) return { edits: m.copy.map((c) => edit('rewrite', c.ref, c.current, 'Unchanged.')), cannot: ['The built-in sample writer writes audience versions in English only. Add a model under Connections > Draft writer for other languages.'] };
  return { edits: m.copy.map((c) => {
    const n = m.audiences.findIndex((a) => a.name === c.audience), text = `${OPENERS[n % OPENERS.length]} ${c.current}`, own = c.base !== undefined && c.base !== c.current;
    return m.audiences[n]?.fallback || own || c.kind !== 'text' || !/[.!?]$/.test(c.current) || /\n|^(?:Hello|Hi|Dear)\b/.test(c.current) || (c.maxChars && text.length > c.maxChars) ? edit('rewrite', c.ref, c.current, 'Unchanged.') : edit('rewrite', c.ref, text, 'A different opening sentence. Facts unchanged.');
  }), cannot: ['The built-in sample writer adds an opening sentence only, and leaves copy already written for an audience. It does not tailor the message to who the audience is. Add a model under Connections > Draft writer for that.'] };
}

function guidelines(text: string): GuidelineItems {
  const items: GuidelineItems['items'] = [], add = (field: GuidelineItems['items'][number]['field'], quote: string, value: string, name = '', detail = '') => items.push({ field, quote, value: value.trim(), name: name.trim(), detail: detail.trim() });
  for (const raw of text.split('\n')) {
    const line = raw.replace(/^[\s>*#-]+/, '').trim(), q = '["“]([^"”]{2,80})["”]'; if (!line) continue;
    for (const m of line.matchAll(/([\p{L}][\p{L} ]{1,30}?)?\s*[:(–-]?\s*#([0-9a-f]{6})\b/giu)) add('palette', line, `#${m[2]}`, m[1] ?? '');
    const use = new RegExp(`\\b(?:say|use|write)\\s+${q}\\s+(?:instead of|not|rather than)\\s+${q}`, 'i').exec(line), never = /\b(?:never|do not|don['’]t|avoid)\b.*?\b(?:use|say|write|using|saying)?\b/i.test(line);
    if (use) add('preferred', line, use[1]!, use[2]!);
    else if (never && !/exclamation|capital|caps\b/i.test(line)) {
      // Words after "say" or "use" in a later clause are the replacement, never something to ban.
      const instead = new RegExp(`[.;:,–—-]\\s*(?:please\\s+|instead,?\\s+)?(?:say|use|write|try|choose|prefer)\\s+(?:instead\\s+)?${q}`, 'i').exec(line), banned = [...line.slice(0, instead?.index).matchAll(new RegExp(q, 'g'))];
      for (const m of banned) add('prohibited', line, m[1]!, '', instead?.[1]);
    }
    if (/exclamation/i.test(line)) { const n = /\b(\d+)\b/.exec(line)?.[1] ?? (/\b(?:no|never|avoid|don['’]t|do not)\b/i.test(line) ? '0' : null); if (n) add('voice_max_exclamations', line, n); }
    const words = /\b(\d{1,2}) words\b/i.exec(line); if (words && /sentence/i.test(line)) add('voice_max_sentence_words', line, words[1]!);
    if (/\b(?:all[- ]caps|all capitals|capital letters)\b/i.test(line) && /\b(?:no|never|avoid|don['’]t|do not)\b/i.test(line)) add('voice_avoid_all_caps', line, 'true');
    const pair = /^(voice|tone|tone of voice|headings?(?: font)?|heading typeface|body(?: font| text| copy)?|disclaimer|legal|disclosure)(?:\s*\(([^)]+)\))?\s*:\s*(.+)$/i.exec(line);
    if (pair) { const k = pair[1]!.toLowerCase(), v = pair[3]!; if (/voice|tone/.test(k)) add('voice_description', line, v); else if (/^head/.test(k)) add('font_heading', line, v.split(/[,.(]/)[0]!); else if (/^body/.test(k)) add('font_body', line, v.split(/[,.(]/)[0]!); else add('disclaimer', line, v, pair[2] ?? k); }
  }
  return { items };
}
export function sampleAnswer(meta: unknown): unknown {
  const m = meta as { task: string; text: string };
  switch (m.task) { case 'propose': return propose(meta as ProposeMeta); case 'fix': return fix(meta as Base); case 'audiences': return audiences(meta as Parameters<typeof audiences>[0]); case 'guidelines': return guidelines(m.text); default: return null; }
}
