import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { PERSON_FIELDS, personFieldsIn, type Doc, type EventBadge, type PersonField, type SignaturePerson } from '@galley/ast';
import { GMAIL_SIGNATURE_CHARS, GalleyError, authorize, type Actor } from '@galley/governance';
import { renderSignature, renderSignatureForContext, renderVcard, safeLink, signaturePage, type RenderOptions, type Signature } from '@galley/compiler';
import type { Deps } from '../deps.js';
import { t, type Db, type Tx } from '../db/index.js';
import type { RuleMatch } from '../db/signatures.js';
import { audit } from './audit.js';
import { loadEmail, renderOptions, type EmailRow } from './documents.js';
import { loadPeople, type EmployeeRow } from './employees.js';
import { loadLibrary } from './library.js';
import { matches, type Person } from './people-plan.js';
import { currentReview, type ReviewService } from './reviews.js';

export type Rule = typeof t.signatureRules.$inferSelect;
export type Release = typeof t.signatureReleases.$inferSelect;
export const today = () => new Date().toISOString().slice(0, 10);
/** What a mail reader gets where there is no banner to show. */
export const TRANSPARENT_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVQI12NgAAIAAAUAAeImBZsAAAAASUVORK5CYII=', 'base64');
/** The whole signature, or what a reply or mail to colleagues carries. */
export const SIGNATURE_VERSIONS = ['full', 'reply', 'inside', 'reply_inside'] as const;
export type SignatureVersion = (typeof SIGNATURE_VERSIONS)[number];
/** Details many people do not have, so doing without them is not a mistake. */
const OPTIONAL = new Set<PersonField>(['pronouns', 'mobile', 'booking', 'linkedin', 'photo', 'credentials', 'license', 'calendarLabel', 'website', 'twitter', 'github']);
export const missingFor = (doc: Doc, p: Person): PersonField[] => personFieldsIn(doc).filter((f) => !OPTIONAL.has(f) && !p.facts[f]);
export const asSigner = (p: Person): SignaturePerson => ({
  ...p.facts,
  ...(p.country ? { country: p.country } : {}),
  ...(p.eventBadge ? { eventBadge: p.eventBadge } : {}),
});
/** Rules are read from the top and the first match wins. */
export const ruleFor = (rules: Rule[], p: Person) => (p.left ? undefined : rules.find((r) => matches(r.match, p)));
export const releaseOptions = (r: Release, apiUrl: string): Omit<RenderOptions, 'dialect'> => ({ brand: r.brand, library: r.library, resolveAsset: (s) => (s.startsWith('asset:') ? `${apiUrl}/a/${s.slice(6)}` : s) });

/** Builds a compact vCard payload guaranteed to fit within QR v10 byte mode (271 UTF-8 bytes). */
export function qrPayloadFor(person: SignaturePerson, company?: string): string {
  const MAX_BYTES = 271;
  const attempts: (() => string)[] = [
    () => renderVcard({ name: person.name, title: person.title, company, email: person.email, phone: person.phone, mobile: person.mobile, booking: person.booking }),
    () => renderVcard({ name: person.name, title: person.title, company, email: person.email, phone: person.phone || person.mobile }),
    () => renderVcard({ name: person.name, email: person.email, phone: person.phone || person.mobile }),
    () => renderVcard({ name: person.name, email: person.email }),
    () => (person.booking && safeLink(person.booking)) || (person.email ? `mailto:${person.email}` : (person.name ?? 'contact')),
  ];
  for (const build of attempts) {
    const payload = build();
    if (payload && Buffer.byteLength(payload, 'utf8') <= MAX_BYTES) return payload;
  }
  return (person.email ? `mailto:${person.email}` : 'contact').slice(0, 120);
}

export interface Placed { row: EmployeeRow; person: Person; rule: Rule | undefined; email: EmailRow | undefined; missing: PersonField[] }

export class SignatureService {
  constructor(private d: Deps, private reviews: ReviewService) {}

  async rules(db: Db | Tx, tenantId: string): Promise<Rule[]> { return db.select().from(t.signatureRules).where(eq(t.signatureRules.tenantId, tenantId)).orderBy(asc(t.signatureRules.position)); }
  /** Who gets what, worked out now from current details and rules. Nothing about it is stored, so it cannot go stale. */
  async place(db: Db | Tx, tenantId: string, ids?: string[], rules?: Rule[]): Promise<Placed[]> {
    const list = rules ?? (await this.rules(db, tenantId)), emails = new Map((list.length ? await db.select().from(t.emails).where(and(eq(t.emails.tenantId, tenantId), inArray(t.emails.id, list.map((r) => r.emailId)), eq(t.emails.archived, false))) : []).map((e) => [e.id, e])), live = list.filter((r) => emails.has(r.emailId));
    return (await loadPeople(db, tenantId, ids)).map(({ row, person }) => { const rule = ruleFor(live, person), email = rule && emails.get(rule.emailId); return { row, person, rule, email, missing: email ? missingFor(email.doc, person) : [] }; });
  }
  private async checkRules(tx: Db | Tx, actor: Actor, rules: { emailId: string }[]) {
    for (const id of new Set(rules.map((r) => r.emailId))) { const e = await loadEmail(tx, actor, id); if (e.channel !== 'signature' || e.archived) throw new GalleyError('VALIDATION', `${e.name} is not a signature that can be assigned.`); }
  }
  async saveRules(actor: Actor, rules: { emailId: string; match: RuleMatch }[]) {
    authorize(actor, 'signature.people');
    await this.d.db.transaction(async (tx) => {
      await this.checkRules(tx, actor, rules);
      await tx.delete(t.signatureRules).where(eq(t.signatureRules.tenantId, actor.tenantId));
      if (rules.length) await tx.insert(t.signatureRules).values(rules.map((r, position) => ({ tenantId: actor.tenantId, position, emailId: r.emailId, match: r.match })));
      await audit(tx, actor, 'signature_rules.updated', { type: 'signature_rules', id: actor.tenantId }, { rules: rules.map((r) => ({ signature: r.emailId, match: r.match })) });
    });
  }
  /** Tries rules without saving them. */
  async tryRules(actor: Actor, rules: { emailId: string; match: RuleMatch }[]) {
    authorize(actor, 'signature.people'); await this.checkRules(this.d.db, actor, rules);
    return this.place(this.d.db, actor.tenantId, undefined, rules.map((r, position) => ({ ...r, id: `try-${position}`, tenantId: actor.tenantId, position, createdAt: new Date() })));
  }

  // ---------- Looking ----------
  /** The working draft filled in for real people, a page at a time. Everything is rendered up front so the screen can flip through them without waiting. */
  async preview(actor: Actor, emailId: string, q: { q?: string; ids?: string[]; limit: number; offset: number; day: string; version?: SignatureVersion }) {
    authorize(actor, 'signature.preview');
    const row = await loadEmail(this.d.db, actor, emailId); if (row.channel !== 'signature') throw new GalleyError('VALIDATION', 'That is not a signature.');
    const lib = await loadLibrary(this.d.db, actor, row.libraryId), opt = renderOptions(lib, this.d.env.API_URL, true), bare = renderOptions(lib, this.d.env.API_URL, false), placed = (await this.place(this.d.db, actor.tenantId, q.ids)).filter((x) => !x.person.left);
    // People this design is meant for come first.
    const mine = [...placed.filter((x) => x.email?.id === emailId), ...placed.filter((x) => x.email?.id !== emailId)], term = q.q?.trim().toLowerCase(), found = term ? mine.filter((x) => [x.person.facts.name, x.person.facts.title, x.person.facts.department, x.person.facts.office].some((v) => v?.toLowerCase().includes(term))) : mine;
    return { total: found.length, save_version: row.saveVersion, people: found.slice(q.offset, q.offset + q.limit).map(({ person, email }) => { const v = q.version ?? 'full', s = v === 'full' ? renderSignature(row.doc, asSigner(person), q.day, opt) : /* Parts that may not be in the design itself, so nothing on this page can be picked and edited. */ renderSignatureForContext(row.doc, asSigner(person), q.day, { ...bare, mode: v === 'inside' ? 'full' : 'compact', internal: v !== 'reply' }); return { id: person.id, name: person.facts.name || person.email, title: person.facts.title ?? '', office: person.facts.office ?? '', country: person.country, assigned: email?.id === emailId, missing: missingFor(row.doc, person), without: personFieldsIn(row.doc).filter((f) => !person.facts[f]), html: signaturePage(row.doc, s), text: s.text, /** As it would be sent, without the marks the editor needs. */ chars: renderSignature(row.doc, asSigner(person), q.day, bare).html.length }; }) };
  }
  /** One finished signature to copy or download. Only an approved design leaves Galley. */
  async copyFor(actor: Actor, employeeId: string): Promise<Signature & { name: string; missing: PersonField[] }> {
    authorize(actor, 'signature.people');
    return this.d.db.transaction(async (tx) => {
      const [x] = await this.place(tx, actor.tenantId, [employeeId]); if (!x || x.person.left) throw new GalleyError('NOT_FOUND', 'Person not found.');
      if (!x.email) throw new GalleyError('INVALID_STATE', 'No signature is assigned to this person yet.');
      const release = await this.release(tx, actor, x.email.id), s = renderSignature(release.doc, asSigner(x.person), today(), releaseOptions(release, this.d.env.API_URL));
      await audit(tx, actor, 'signature.copied', { type: 'person', id: employeeId }, { signature: x.email.id, contentHash: release.contentHash });
      return { ...s, name: x.person.facts.name || x.person.email, missing: missingFor(release.doc, x.person) };
    });
  }
  /** Active and upcoming admin-approved event badges available on this person's assigned signature. */
  async availableBadgesFor(tenantId: string, employeeId: string): Promise<EventBadge[]> {
    const [x] = await this.place(this.d.db, tenantId, [employeeId]);
    if (!x?.email || x.person.left) return [];
    const release = await this.latest(this.d.db, x.email.id);
    const doc = x.email.status === 'approved' || x.email.status === 'deployed' ? x.email.doc : release?.doc;
    if (!doc) return [];
    const day = today();
    return (doc.signatureMeta?.eventBadges ?? []).filter((b) => !b.to || b.to >= day);
  }
  /** What someone sees on their own page: the newest released design for them. A draft is never shown there. */
  async ownFor(tenantId: string, employeeId: string): Promise<(Signature & { missing: PersonField[] }) | null> {
    const [x] = await this.place(this.d.db, tenantId, [employeeId]); if (!x?.email || x.person.left) return null;
    const release = await this.latest(this.d.db, x.email.id); if (!release) return null;
    return { ...renderSignature(release.doc, asSigner(x.person), today(), releaseOptions(release, this.d.env.API_URL)), missing: missingFor(release.doc, x.person) };
  }

  // ---------- Releasing ----------
  /** Takes the approved design as it is now and keeps it. Refused unless every approval still covers exactly this content. */
  async release(tx: Tx, actor: Actor, emailId: string): Promise<Release> {
    const row = await loadEmail(tx, actor, emailId, true); if (row.channel !== 'signature') throw new GalleyError('VALIDATION', 'That is not a signature.');
    await this.reviews.assertReleasable(tx, actor, row);
    const { outputHash } = (await currentReview(tx, emailId))!, where = and(eq(t.signatureReleases.emailId, emailId), eq(t.signatureReleases.contentHash, row.contentHash), eq(t.signatureReleases.outputHash, outputHash)), [have] = await tx.select().from(t.signatureReleases).where(where);
    if (have) return have;
    const { brand, library } = await loadLibrary(tx, actor, row.libraryId), [r] = await tx.insert(t.signatureReleases).values({ tenantId: actor.tenantId, emailId, contentHash: row.contentHash, outputHash, name: row.name, doc: row.doc, brand, library, createdBy: actor.userId }).returning();
    await audit(tx, actor, 'signature.released', { type: 'email', id: emailId }, { releaseId: r!.id, contentHash: row.contentHash, outputHash });
    return r!;
  }
  /** Why an approved signature still cannot go out, such as a Brand Book that changed since. Null when it can. */
  async blocked(actor: Actor, emailId: string): Promise<string | null> {
    return this.d.db.transaction(async (tx) => { try { await this.reviews.assertReleasable(tx, actor, await loadEmail(tx, actor, emailId)); return null; } catch (e) { if (e instanceof GalleyError && e.code === 'RELEASE_BLOCKED') return e.message; throw e; } });
  }
  async latest(db: Db | Tx, emailId: string): Promise<Release | undefined> { return (await db.select().from(t.signatureReleases).where(eq(t.signatureReleases.emailId, emailId)).orderBy(desc(t.signatureReleases.createdAt)).limit(1))[0]; }
}

/** True when a picture, or the address new pictures would get, can only be opened on this computer or network. */
export function localImages(html: string, apiUrl: string): boolean {
  const local = (raw: string) => { try { const u = new URL(raw); return u.protocol !== 'https:' || !u.hostname.includes('.') || /^(\d+\.){3}\d+$|^\[|\.(local|localhost|internal|test)$/i.test(u.hostname); } catch { return true; } };
  return local(apiUrl) || [...html.matchAll(/<img[^>]*?\ssrc="([^"]*)"/g)].some((m) => local(m[1]!.replace(/&amp;/g, '&')));
}
export const localRefusal = () => new GalleyError('RELEASE_BLOCKED', 'Pictures in signatures would not load for anyone else, because this Galley runs at an address only this computer can open. Set API_URL to a public https address first.');
export const fieldNames = (f: PersonField[]) => f.map((x) => PERSON_FIELDS[x].toLowerCase()).join(', ');
export { GMAIL_SIGNATURE_CHARS };
