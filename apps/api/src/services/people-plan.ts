import { PERSON_FIELDS, canonicalJson, sha256, type PersonField } from '@galley/ast';
import { tidy } from '@galley/compiler';
import { SOURCES, type Correction, type MailRule, type MailSystem, type Office, type RuleMatch, type Source, type SourceFacts, type SourceRecord } from '../db/signatures.js';

/** How facts from HR, a directory and files become one person. Pure, so a preview and the change it previews cannot disagree. */
export interface PersonRow { id: string; email: string; sources: Partial<Record<Source, SourceRecord>>; edits: Partial<Record<PersonField, Correction>>; photoId: string | null; mailSystem?: MailSystem | null; eventBadge?: string | null; leftAt: Date | null }
/** One person as a source describes them. A fact left out is unknown and changes nothing; an empty one clears it. */
export interface Incoming { key: string | null; email: string; /** null when the source did not say. */ active: boolean | null; facts: SourceFacts }
export type ChangeKind = 'new' | 'update' | /** The source now vouches for this person, but nothing anyone would see changes. */ 'link' | 'left' | 'back' | 'missing' | 'same' | 'problem';
export interface Change { kind: ChangeKind; id: string | null; email: string; name: string; fields: { field: string; from: string; to: string }[]; note?: string; next?: { email: string; record: SourceRecord } }

export const isEmail = (v: string) => v.length <= 254 && /^[^\s@<>"',;:\\()[\]]+@(?:[a-z0-9-]+\.)+[a-z0-9-]{2,}$/i.test(v);
const LIMITS: Partial<Record<string, number>> = { address: 240, booking: 500, linkedin: 500, website: 500, twitter: 500, github: 500, title: 120, department: 120, phone: 60, mobile: 60, pronouns: 40, credentials: 80, license: 80, calendarLabel: 60 };
export const cleanFact = (k: string, v: string) => tidy(v, LIMITS[k] ?? 160);

const REGION = new Intl.DisplayNames(['en'], { type: 'region' }), CODES = new Map<string, string>();
for (const a of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') for (const b of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') { const n = REGION.of(a + b); if (n && n !== a + b && /* An old code such as DD shares its name with the one in use. */ new Intl.Locale(`und-${a}${b}`).region === a + b && !/^Unknown/.test(n)) CODES.set(n.toLowerCase(), a + b); }
for (const [n, c] of [['usa', 'US'], ['united states of america', 'US'], ['uk', 'GB'], ['great britain', 'GB'], ['england', 'GB'], ['deutschland', 'DE']] as const) CODES.set(n, c);
/** "Germany", "germany" and "DE" all become "DE". Anything else is not a country. */
export function countryCode(v: string): string { const s = v.trim(); return CODES.get(s.toLowerCase()) ?? (/^[a-z]{2}$/i.test(s) && [...CODES.values()].includes(s.toUpperCase()) ? s.toUpperCase() : ''); }
export const countryName = (c: string) => { try { return REGION.of(c) ?? c; } catch { return c; } };

export interface Person { id: string; email: string; facts: Partial<Record<PersonField, string>>; country: string; groups: string[]; /** Which source each detail came from, for the screen. */ from: Partial<Record<PersonField | 'country', Source | 'person' | 'admin'>>; eventBadge: string | null; left: boolean; missing: boolean; mail: Mail }
/** `clash` means two sources name different systems, so someone has to choose. */
export interface Mail { system: MailSystem | null; from: 'hand' | 'rule' | Source | null; clash: boolean }
const has = (list: string[] | undefined, v: string | undefined) => !list?.length || (!!v && list.some((x) => x.toLowerCase() === v.toLowerCase()));
/** Every filled-in list must match; within a list, any one entry is enough. */
export const matches = (m: RuleMatch, p: Pick<Person, 'facts' | 'country' | 'groups'>) => has(m.departments, p.facts.department) && has(m.offices, p.facts.office) && has(m.countries, p.country) && (!m.groups?.length || p.groups.some((g) => has(m.groups, g)));
/** Chosen by hand first, then the first rule that matches, then what the sources say. An account that is switched off says nothing: it may be the one someone moved away from. */
export function mailOf(r: Pick<PersonRow, 'email' | 'sources' | 'mailSystem'>, p: Pick<Person, 'facts' | 'country' | 'groups'>, rules: MailRule[]): Mail {
  if (r.mailSystem) return { system: r.mailSystem, from: 'hand', clash: false };
  const rule = rules.find((x) => matches(x.match, p) && has(x.match.domains, r.email.split('@')[1])); if (rule) return { system: rule.system, from: 'rule', clash: false };
  const said = SOURCES.flatMap((s) => { const x = r.sources[s], m = x?.active && !x.missing ? x.facts.mail : undefined; return m === 'google' || m === 'microsoft' ? [[s, m] as const] : []; }), first = said[0];
  if (!first) return { system: null, from: null, clash: false };
  return said.some(([, m]) => m !== first[1]) ? { system: null, from: null, clash: true } : { system: first[1], from: first[0], clash: false };
}
/** The person as a signature shows them: corrections first, then each source in the order of SOURCES. */
export function personOf(r: PersonRow, offices: Office[], scimGroups: string[] = [], mailRules: MailRule[] = []): Person {
  const facts: Person['facts'] = {}, from: Person['from'] = {}; let country = '';
  const list = SOURCES.flatMap((s) => (r.sources[s] ? [[s, r.sources[s]] as const] : []));
  for (const [s, rec] of list) for (const [k, v] of Object.entries(rec.facts)) { if (k === 'groups' || k === 'mail' || !v) continue; if (k === 'country') { if (!country) { country = v as string; from.country = s; } } else if (!facts[k as PersonField]) { facts[k as PersonField] = v as string; from[k as PersonField] = s; } }
  for (const [k, e] of Object.entries(r.edits)) if (e) { if (e.value) facts[k as PersonField] = e.value; else delete facts[k as PersonField]; from[k as PersonField] = e.by; }
  // The office list is kept by an admin, so it decides the address and country for everyone in that office.
  const office = facts.office ? offices.find((o) => o.name.toLowerCase() === facts.office!.toLowerCase()) : undefined;
  if (office) { if (office.address && !r.edits.address) facts.address = office.address; if (office.country) country = office.country; }
  facts.email = r.email; if (r.photoId) facts.photo = `asset:${r.photoId}`;
  if (!facts.name) facts.name = '';
  const groups = [...new Set([...scimGroups, ...list.flatMap(([, x]) => x.facts.groups ?? [])])].sort((a, b) => a.localeCompare(b));
  return { id: r.id, email: r.email, facts, country, groups, from, eventBadge: r.eventBadge ?? null, left: !!r.leftAt, missing: !r.leftAt && isMissing(r.sources), mail: mailOf(r, { facts, country, groups }, mailRules) };
}

/** The database keeps facts in an order of its own, so changes are always listed in this one. */
const ORDER = [...Object.keys(PERSON_FIELDS), 'country', 'groups', 'mail'];
/** What a signature would use, in the same words an import speaks in. */
const seen = (r: PersonRow): Record<string, unknown> => { const p = personOf(r, []); return { ...p.facts, country: p.country, groups: p.groups, mail: p.mail.system ?? '' }; };
const show = (v: unknown) => (Array.isArray(v) ? v.join(', ') : typeof v === 'string' ? v : '');
const ACCOUNTS: Source[] = ['entra', 'google', 'scim'];
/**
 * Someone has left once HR, a file or an admin says so. An account that was switched off is weaker proof: a person who moved
 * from Google to Microsoft has one of each. So accounts count only when HR does not say the person still works here, and
 * every directory that knows them agrees.
 */
export function hasLeft(s: PersonRow['sources']): boolean {
  const accounts = ACCOUNTS.flatMap((k) => (s[k] ? [s[k]] : []));
  return [s.hr, s.csv, s.hand].some((x) => x && !x.active) || (!(s.hr && !s.hr.missing) && accounts.length > 0 && accounts.every((x) => !x.active));
}
/** Absent from HR is always worth a look. Absent from one directory is not, while another still lists the person. */
function isMissing(s: PersonRow['sources']): boolean {
  return Object.entries(s).some(([k, x]) => x?.missing && !(ACCOUNTS.includes(k as Source) && ACCOUNTS.some((o) => s[o]?.active && !s[o].missing)));
}

/**
 * Compares one source with what Galley has. People are matched by the source's own ID first and by address second, so a new
 * surname and address do not turn one person into two.
 */
export function planPeople(rows: PersonRow[], incoming: Incoming[], source: Source, opt: { /** The source listed everyone, so absence means something. */ complete: boolean; /** Treat absence as having left, which only a person may decide. */ missingLeft: boolean }, now: string): Change[] {
  const byKey = new Map(rows.flatMap((r) => (r.sources[source]?.key ? [[r.sources[source].key, r] as const] : []))), byEmail = new Map(rows.map((r) => [r.email, r])), taken = new Set<string>(), used = new Set<string>(), out: Change[] = [];
  for (const p of incoming) {
    const email = p.email.trim().toLowerCase(), name = show(p.facts.name) || email, problem = (note: string) => { out.push({ kind: 'problem', id: null, email, name, fields: [], note }); };
    const known = p.key ? byKey.get(p.key) : undefined;
    if (!email && !known) { problem('No work email address, so there is no mailbox to put a signature in.'); continue; }
    if (email && !isEmail(email)) { problem('That is not a valid email address.'); continue; }
    const row = known ?? byEmail.get(email), address = email || row!.email;
    if (row) used.add(row.id);
    if (taken.has(address)) { problem('Two entries have this email address. Only the first one is used.'); continue; }
    if (row && address !== row.email && byEmail.has(address)) { problem('Someone else already has this email address.'); continue; }
    if (row && !known && p.key && row.sources[source]?.key && row.sources[source].key !== p.key) { problem('This address now belongs to a different person at the source. Remove the old entry first.'); continue; }
    taken.add(address);
    const old = row?.sources[source], facts: SourceFacts = { ...old?.facts };
    for (const [k, v] of Object.entries(p.facts)) { if (Array.isArray(v) ? !v.length : !v) delete (facts as Record<string, unknown>)[k]; else (facts as Record<string, unknown>)[k] = v; }
    const active = p.active ?? old?.active ?? true, record: SourceRecord = { key: p.key ?? old?.key ?? null, active, at: now, facts }, sources = { ...row?.sources, [source]: record };
    // Compared as a signature would show them, so a value that a stronger source overrules is not announced as a change.
    const before: Record<string, unknown> = row ? seen(row) : {}, after = seen({ id: '', email: address, edits: {}, photoId: null, leftAt: null, ...row, sources }), fields = [...new Set([...Object.keys(old?.facts ?? {}), ...Object.keys(facts)])].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b)).flatMap((k) => { const a = show(before[k]), b = show(after[k]); return a === b ? [] : [{ field: k, from: a, to: b }]; });
    const differs = !old || old.missing || !!old.key !== !!record.key || canonicalJson(old.facts) !== canonicalJson(facts);
    if (row && address !== row.email) fields.unshift({ field: 'email', from: row.email, to: address });
    const was = !!row?.leftAt, will = hasLeft(sources);
    if (!row && !active) continue; // Never had a signature here, and will not need one.
    out.push({ kind: !row ? 'new' : will && !was ? 'left' : was && !will ? 'back' : fields.length || old?.missing ? 'update' : differs || old.active !== active ? 'link' : 'same', id: row?.id ?? null, email: address, name, fields, next: { email: address, record } });
  }
  if (opt.complete) for (const r of rows) {
    const s = r.sources[source]; if (!s || used.has(r.id) || r.leftAt || (s.missing && !opt.missingLeft)) continue;
    out.push({ kind: opt.missingLeft ? 'left' : 'missing', id: r.id, email: r.email, name: r.edits.name?.value || s.facts.name || r.email, fields: [], note: opt.missingLeft ? 'Not in the list any more.' : 'Not in the list any more. Check whether they left.', next: { email: r.email, record: opt.missingLeft ? { ...s, active: false, at: now } : { ...s, missing: true, at: now } } });
  }
  return out;
}
/** Two plans are the same when they would change the same people in the same way. */
export const planDigest = (c: Change[]) => sha256(c.map(({ next, ...x }) => canonicalJson({ ...x, next: next ? { ...next, record: { ...next.record, at: '' } } : null })).sort().join('\n'));

// ---------- Files ----------
const COLUMNS: Record<string, string[]> = {
  key: ['employee id', 'employee number', 'id'], email: ['email', 'work email', 'email address', 'work email address', 'e-mail'], name: ['name', 'full name', 'display name'], first: ['first name', 'given name'], last: ['last name', 'surname', 'family name'],
  title: ['title', 'job title', 'position', 'role'], department: ['department', 'team'], phone: ['phone', 'work phone', 'telephone', 'office phone', 'business phone'], mobile: ['mobile', 'mobile phone', 'cell', 'cell phone', 'work mobile'],
  office: ['office', 'location', 'office location', 'work location'], address: ['office address', 'work address'], country: ['office country', 'country', 'work country'], booking: ['booking link', 'calendar link'], linkedin: ['linkedin', 'linkedin page', 'linkedin url'], groups: ['groups', 'group'], mail: ['mail system', 'email system', 'mailbox'], status: ['status', 'employment status'],
};
export const CSV_COLUMNS = ['Employee ID', 'Email', 'Name', 'Job title', 'Department', 'Phone', 'Mobile', 'Office', 'Office address', 'Office country', 'Booking link', 'LinkedIn', 'Groups', 'Mail system', 'Status'];
/** What people write for the two systems, in a file. */
export const mailSystem = (v: string): MailSystem | '' => (/^(google|gmail|google workspace|g suite)$/i.test(v.trim()) ? 'google' : /^(microsoft|outlook|microsoft 365|office 365|m365|o365|exchange|exchange online)$/i.test(v.trim()) ? 'microsoft' : '');
export const MAX_CSV_ROWS = 20_000;
/** RFC 4180, plus the semicolons that spreadsheets write in much of Europe. */
export function parseCsv(input: string): string[][] {
  const s = input.replace(/^\ufeff/, ''), first = s.slice(0, s.search(/\r?\n|$/)), sep = (first.match(/;/g)?.length ?? 0) > (first.match(/,/g)?.length ?? 0) ? ';' : first.includes('\t') && !first.includes(',') ? '\t' : ',';
  const rows: string[][] = []; let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quoted) { if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += c; }
    else if (c === '"' && !cell) quoted = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (quoted) throw new Error('A quotation mark is never closed.');
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim()));
}
export interface CsvPeople { people: Incoming[]; used: string[]; ignored: string[] }
/** Reads the columns Galley knows and drops the rest unread, so a full HR export can be used without storing what it holds. */
export function peopleFromCsv(input: string): CsvPeople {
  const [head, ...rows] = parseCsv(input); if (!head) throw new Error('The file is empty.');
  if (rows.length > MAX_CSV_ROWS) throw new Error(`The file has ${rows.length.toLocaleString('en-US')} rows. The limit is ${MAX_CSV_ROWS.toLocaleString('en-US')}.`);
  const at: Record<string, number> = {}, used: string[] = [], ignored: string[] = [];
  head.forEach((h, i) => { const n = h.trim().toLowerCase().replace(/[_\s]+/g, ' '), k = Object.keys(COLUMNS).find((x) => COLUMNS[x]!.includes(n)); if (k && at[k] === undefined) { at[k] = i; used.push(h.trim()); } else if (h.trim()) ignored.push(h.trim().slice(0, 60)); });
  if (at.email === undefined) throw new Error('The file needs a column named Email.');
  const people = rows.map((r): Incoming => {
    const get = (k: string) => (at[k] === undefined ? undefined : (r[at[k]] ?? '').trim()), facts: SourceFacts = {};
    for (const k of ['title', 'department', 'phone', 'mobile', 'office', 'address', 'booking', 'linkedin'] as const) { const v = get(k); if (v !== undefined) facts[k] = cleanFact(k, v); }
    const name = get('name') || [get('first'), get('last')].filter(Boolean).join(' '), country = get('country'), groups = get('groups'), status = get('status')?.toLowerCase();
    if (at.name !== undefined || at.first !== undefined || at.last !== undefined) facts.name = cleanFact('name', name);
    if (country !== undefined) facts.country = countryCode(country);
    const mail = get('mail'); if (mail !== undefined) facts.mail = mailSystem(mail);
    if (groups !== undefined) facts.groups = groups.split(/[;|]/).map((g) => tidy(g, 100)).filter(Boolean).slice(0, 50);
    return { key: get('key') || null, email: get('email')!, active: status === undefined || status === '' ? null : !/^(inactive|left|leaver|terminated|former|false|no|0)$/.test(status), facts };
  });
  return { people, used, ignored };
}
