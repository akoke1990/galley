/** Finds figures, dates, prices and strong claims in copy, so new ones can be pointed out. English words, any-language digits. */
export type FactKind = 'number' | 'percentage' | 'price' | 'date' | 'claim' | 'name';
export interface Fact { kind: FactKind; text: string; keys: string[] }
/** `added`: in the new copy but in no source. `dropped`: in the old copy but not the new. */
export interface Flag { type: 'added' | 'dropped'; kind: FactKind; text: string; message: string }

const UNITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'], TENS = ['twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const SCALE: Record<string, number> = { k: 1e3, thousand: 1e3, m: 1e6, mn: 1e6, million: 1e6, bn: 1e9, b: 1e9, billion: 1e9 };
const WORD = `(?:${[...UNITS, ...TENS, 'hundred', 'thousand', 'million', 'billion'].join('|')})`, NUM = `(?:\\d[\\d,]*(?:\\.\\d+)?|\\b${WORD}(?:(?:[\\s-]+and)?[\\s-]+${WORD})*\\b)`, SUFFIX = '(?:\\s?(?:k|m|mn|bn|b|thousand|million|billion)\\b)';
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'], MONTH = '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\b\\.?';
const month = (s: string) => MONTHS.indexOf(s.slice(0, 3).toLowerCase()) + 1;
function value(s: string): number {
  const suffix = new RegExp(`${SUFFIX}$`, 'i').exec(s), digits = /^\d[\d,]*(?:\.\d+)?/.exec(s);
  if (digits) return Number(digits[0].replace(/,/g, '')) * (suffix ? SCALE[suffix[0].trim().toLowerCase()]! : 1);
  let total = 0, cur = 0;
  for (const w of s.toLowerCase().split(/[\s-]+/)) {
    if (UNITS.includes(w)) cur += UNITS.indexOf(w); else if (TENS.includes(w)) cur += (TENS.indexOf(w) + 2) * 10;
    else if (w === 'hundred') cur = (cur || 1) * 100; else if (SCALE[w]) { total += (cur || 1) * SCALE[w]!; cur = 0; }
  }
  return total + cur;
}
const CLAIMS = /#1\b|\bno\. ?1\b|\bnumber one\b|\b(?:award[- ]winning|awards?|best|leading|top[- ]rated|lowest|highest|fastest|largest|safest|guarantee[ds]?|risk[- ]free|free|exclusive|proven|certified|endorsed|always|never|instant(?:ly)?|unlimited|double|triple|twice|half|limited time|today only|last chance|ends soon|act now|no (?:fees?|costs?|obligation|risk)|waived|bonus|discount|refund(?:able)?)\b/gi;

export function factsIn(source: string, lang = 'en'): Fact[] {
  let text = source.replace(/\{\{[^}]*\}\}|https?:\/\/[^\s)]+/g, ' ');
  const out: Fact[] = [];
  const take = (re: RegExp, kind: FactKind, keys: (m: RegExpMatchArray) => string[] | null) => { text = text.replace(re, (...a) => { const g = typeof a.at(-1) === 'object' ? a.slice(0, -3) : a.slice(0, -2), k = keys(g as unknown as RegExpMatchArray); if (!k) return a[0] as string; out.push({ kind, text: (a[0] as string).trim(), keys: k }); return ' ¦ '; }); };
  const year = (y?: string) => (y ? [`n:${Number(y)}`] : []);
  take(/\b(\d{4})-(\d{2})-(\d{2})\b/g, 'date', (m) => [`d:${Number(m[2])}-${Number(m[3])}`, `m:${Number(m[2])}`, ...year(m[1])]);
  take(new RegExp(`\\b(${MONTH})\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(\\d{4})\\b)?`, 'g'), 'date', (m) => [`d:${month(m[1]!)}-${Number(m[2])}`, `m:${month(m[1]!)}`, ...year(m[3])]);
  take(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH})(?:,?\\s+(\\d{4})\\b)?`, 'g'), 'date', (m) => [`d:${month(m[2]!)}-${Number(m[1])}`, `m:${month(m[2]!)}`, ...year(m[3])]);
  take(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/g, 'date', (m) => [`d:${Number(m[1])}-${Number(m[2])}`, ...year(m[3])]);
  take(new RegExp(`\\b(${MONTH})(?:\\s+(\\d{4})\\b)?`, 'g'), 'date', (m) => (/^(?:May|March?)$/.test(m[1]!) && !m[2] && !new RegExp(`\\b(?:in|by|until|this|next|since|of|before|after|during|from|to)\\s+${m[1]}\\b`).test(text) ? null : [`m:${month(m[1]!)}`, ...year(m[2])]));
  take(/\b(Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)days?\b/g, 'date', (m) => [`w:${m[1]}`]);
  take(CLAIMS, 'claim', (m) => [`c:${m[0]!.toLowerCase().replace(/^(?:no\. ?1|number one)$/, '#1').replace(/-/g, ' ').replace(/^guarantee[ds]?$/, 'guarantee').replace(/^awards?$/, 'award')}`]);
  take(new RegExp(`[$€£¥]\\s?\\d[\\d,]*(?:\\.\\d+)?${SUFFIX}?|${NUM}${SUFFIX}?\\s(?:dollars|euros|pounds|USD|EUR|GBP)\\b`, 'gi'), 'price', (m) => [`p:${value(m[0]!.replace(/^[$€£¥]\s?/, '').replace(/\s(?:dollars|euros|pounds|USD|EUR|GBP)$/i, ''))}`]);
  take(new RegExp(`(${NUM})\\s?(?:%|percent\\b|per cent\\b)`, 'gi'), 'percentage', (m) => [`%:${value(m[1]!)}`]);
  take(new RegExp(`${NUM}${SUFFIX}?`, 'gi'), 'number', (m) => (/^one$/i.test(m[0]!) ? null : [`n:${value(m[0]!)}`]));
  // Names: capitalized words inside a sentence. German capitalizes every noun, so it is left out.
  if (!/^de/i.test(lang)) for (const line of text.split('\n')) {
    const words = line.match(/[\p{L}][\p{L}'’&-]*/gu) ?? [];
    if (words.length > 2 && words.filter((w) => /^\p{Lu}/u.test(w)).length > words.length * 0.6) continue;
    for (const m of line.matchAll(/(?<=[\p{Ll},;:¦]\s+)\p{Lu}[\p{L}'’&-]+(?:\s+\p{Lu}[\p{L}'’&-]+)*/gu)) out.push({ kind: 'name', text: m[0], keys: m[0].split(/\s+/).map((w) => `t:${bare(w)}`) });
  }
  return out;
}
const bare = (w: string) => w.toLowerCase().replace(/['’]s?$/, '');
/** Facts in `text` that no source supports. */
export function newFacts(text: string, sources: string[], lang?: string): Fact[] {
  const known = new Set(sources.flatMap((s) => [...factsIn(s, lang).flatMap((f) => f.keys), ...(s.match(/[\p{L}][\p{L}'’&-]*/gu) ?? []).map((w) => `t:${bare(w)}`)])), seen = new Set<string>();
  return factsIn(text, lang).filter((f) => f.keys.some((k) => !known.has(k)) && !seen.has(f.keys.join()) && !!seen.add(f.keys.join()));
}
export function flagsFor(before: string, after: string, sources: string[], lang?: string): Flag[] {
  return [
    ...newFacts(after, sources, lang).map((f): Flag => ({ type: 'added', kind: f.kind, text: f.text, message: `"${f.text}" is not in the original copy or the brief. Check it before you accept.` })),
    ...newFacts(before, [after], lang).filter((f) => f.kind !== 'name').map((f): Flag => ({ type: 'dropped', kind: f.kind, text: f.text, message: `The new version leaves out "${f.text}".` })),
  ];
}

/** Figures by value, each with how it was written. The marks between digits differ by language, so 1,250.50 and 1.250,50 are both 1250.5 here. Dates and times come apart into their numbers. */
function figures(source: string): Map<string, string> {
  const out = new Map<string, string>(), text = source.replace(/\{\{[^}]*\}\}|https?:\/\/[^\s)]+/g, ' ').normalize('NFKC').replace(/[٫٬]/g, ',')
    // Every script keeps its ten digits in order, so a digit's place in its run is its value.
    .replace(/\p{Nd}/gu, (c) => { const at = c.codePointAt(0)!; let zero = at; while (/\p{Nd}/u.test(String.fromCodePoint(zero - 1))) zero--; return String((at - zero) % 10); })
    .replace(/(?<=\d)[ '’](?=\d{3}(?!\d))/g, '');
  for (const [t] of text.matchAll(/\d(?:[\d.,:]*\d)?/g)) {
    const n = t.replace(/(?<=\d)[.,](?=\d{3}(?!\d))/g, ''), decimal = /^(\d+)[.,](\d+)$/.exec(n);
    for (const d of decimal ? [`${decimal[1]}.${decimal[2]}`.replace(/\.?0+$/, '')] : n.replace(/:00(?!\d)/g, '').split(/\D+/)) out.set(d.replace(/^0+(?=\d)/, ''), t);
  }
  return out;
}
/** Figures a translation adds or leaves out. The facts above are read from English words, so across languages only digits can be compared. */
export function figureFlags(before: string, after: string): Flag[] {
  const was = figures(before), now = figures(after), facts = factsIn(before), values = (f: Fact) => f.keys.flatMap((k) => k.slice(2).split('-')), parts = (d: string) => d.split('.').map((x) => String(Number(x)));
  // "April 15" may become 15.04., "two" may become 2 and "$5k" may become 5.000 without anything being added or lost.
  const known = (d: string) => was.has(d) || facts.some((f) => parts(d).every((x) => values(f).includes(x)) || values(f).includes(d));
  const kept = (d: string) => now.has(d) || facts.some((f) => figures(f.text).has(d) && (f.kind === 'date' ? f.keys.some((k) => k.startsWith(`d:${d}-`)) || [...now.keys()].some((n) => parts(n).includes(d)) : values(f).some((v) => now.has(v))));
  const written = (all: Map<string, string>, fine: (d: string) => boolean) => [...new Set([...all].filter(([d]) => !fine(d)).map(([, t]) => t))];
  return [
    ...written(now, known).map((text): Flag => ({ type: 'added', kind: 'number', text, message: `"${text}" is not in the source. Check it before you accept.` })),
    ...written(was, kept).map((text): Flag => ({ type: 'dropped', kind: 'number', text, message: `The translation may have dropped "${text}".` })),
  ];
}
