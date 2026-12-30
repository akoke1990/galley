import { and, eq, gt, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { PERSON_FIELDS, isPersonField, type PersonField } from '@galley/ast';
import { GalleyError, authorize, type Actor } from '@galley/governance';
import { safeLink } from '@galley/compiler';
import { SANDBOX_ENTRA, hrConnector } from '@galley/connectors';
import type { Deps } from '../deps.js';
import { t, type Db, type Tx } from '../db/index.js';
import type { Correction, MailRule, MailSystem, Office, OutlookSettings, Source } from '../db/signatures.js';
import { hashToken, newToken } from '../crypto.js';
import type { AssetService } from './assets.js';
import { audit } from './audit.js';
import type { DirectoryActor } from './directory.js';
import { cleanFact, countryCode, hasLeft, isEmail, peopleFromCsv, personOf, planDigest, planPeople, type Change, type Incoming, type Person } from './people-plan.js';
import { loadConnection, toConfig, upstream } from './release.js';
import { workFacts } from './scim.js';
import { sandboxAllowed } from './sso.js';

export type EmployeeRow = typeof t.employees.$inferSelect;
export interface Settings { offices: Office[]; selfFields: PersonField[]; outlook: OutlookSettings | null; mailRules: MailRule[]; syncedAt: Partial<Record<Source, string>> }
/** What people may be allowed to correct themselves. The address they send from and their office belong to the company. */
export const SELF_FIELDS: readonly PersonField[] = ['name', 'pronouns', 'title', 'phone', 'mobile', 'booking', 'linkedin', 'photo', 'credentials', 'license', 'calendarLabel', 'website', 'twitter', 'github'];
/** Changes to people wait for each other, so two syncs cannot create the same person twice. */
export const lockEmployees = (tx: Tx, tenantId: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`employees:${tenantId}`}, 0))`);
export async function settingsOf(db: Db | Tx, tenantId: string): Promise<Settings> {
  const [s] = await db.select().from(t.signatureSettings).where(eq(t.signatureSettings.tenantId, tenantId));
  return { offices: s?.offices ?? [], selfFields: s?.selfFields ?? [], outlook: s?.outlook ?? null, mailRules: s?.mailRules ?? [], syncedAt: s?.syncedAt ?? {} };
}
/** Everyone, as signatures show them. Directory groups are read live, so a change there needs no sync here. */
export async function loadPeople(db: Db | Tx, tenantId: string, ids?: string[]): Promise<{ row: EmployeeRow; person: Person }[]> {
  if (ids && !ids.length) return [];
  const { offices, mailRules } = await settingsOf(db, tenantId), rows = await db.select().from(t.employees).where(and(eq(t.employees.tenantId, tenantId), ...(ids ? [inArray(t.employees.id, ids)] : [])));
  const groups = new Map<string, string[]>();
  for (const g of await db.select({ email: t.users.email, name: t.scimGroups.displayName }).from(t.scimMembers).innerJoin(t.scimGroups, eq(t.scimGroups.id, t.scimMembers.groupId)).innerJoin(t.users, eq(t.users.id, t.scimMembers.userId)).where(eq(t.scimGroups.tenantId, tenantId))) groups.set(g.email, [...(groups.get(g.email) ?? []), g.name]);
  return rows.map((row) => ({ row, person: personOf(row, offices, groups.get(row.email), mailRules) })).sort((a, b) => (a.person.facts.name || a.row.email).localeCompare(b.person.facts.name || b.row.email));
}
const SCOPE = (actor: Pick<Actor, 'tenantId'>, id: string) => and(eq(t.employees.id, id), eq(t.employees.tenantId, actor.tenantId));
export const LINK_DAYS = 30;

export class EmployeeService {
  constructor(private d: Deps, private assets: AssetService) {}

  async one(db: Db | Tx, tenantId: string, id: string) { const [x] = await loadPeople(db, tenantId, [id]); if (!x) throw new GalleyError('NOT_FOUND', 'Person not found.'); return x; }

  // ---------- Bringing people in ----------
  /** The one place that turns a plan into rows. */
  private async apply(tx: Tx, who: DirectoryActor | Actor, source: Source, plan: Change[], how: Record<string, unknown> = {}): Promise<Record<string, number>> {
    const rows = new Map((await tx.select().from(t.employees).where(eq(t.employees.tenantId, who.tenantId))).map((r) => [r.id, r])), count: Record<string, number> = {}, fields = new Set<string>();
    for (const c of plan) {
      count[c.kind] = (count[c.kind] ?? 0) + 1;
      if (!c.next || c.kind === 'same') continue;
      for (const f of c.fields) fields.add(f.field);
      const row = c.id ? rows.get(c.id) : undefined, sources = { ...row?.sources, [source]: c.next.record }, left = hasLeft(sources);
      if (!row) { await tx.insert(t.employees).values({ tenantId: who.tenantId, email: c.next.email, sources, leftAt: left ? new Date() : null }); continue; }
      // Someone who left keeps their row, so their old signature can still be put back, but their personal page closes.
      await tx.update(t.employees).set({ email: c.next.email, sources, leftAt: left ? row.leftAt ?? new Date() : null, ...(left ? { pilot: false, linkHash: null, linkExpiresAt: null } : {}), updatedAt: new Date() }).where(eq(t.employees.id, row.id));
    }
    // Counts and field names only. The audit log can never be erased, so people's details stay out of it.
    if (plan.some((c) => !['same', 'problem'].includes(c.kind))) await audit(tx, who, 'people.imported', { type: 'people', id: source }, { ...how, ...count, fields: [...fields].sort() });
    return count;
  }
  /** Works out what an import would do and keeps the input for an hour. Nothing about anyone changes. */
  private async stage(actor: Actor, source: Source, people: Incoming[], options: { complete: boolean; missingLeft: boolean }) {
    return this.d.db.transaction(async (tx) => {
      const rows = await tx.select().from(t.employees).where(eq(t.employees.tenantId, actor.tenantId)), plan = planPeople(rows, people, source, options, new Date().toISOString());
      await tx.delete(t.peopleImports).where(and(eq(t.peopleImports.tenantId, actor.tenantId), eq(t.peopleImports.source, source))); await tx.delete(t.peopleImports).where(lt(t.peopleImports.expiresAt, new Date()));
      const [x] = await tx.insert(t.peopleImports).values({ tenantId: actor.tenantId, source, rows: people, options, digest: planDigest(plan), createdBy: actor.userId, expiresAt: new Date(Date.now() + 3600_000) }).returning();
      return { id: x!.id, changes: plan.map(({ next: _n, ...c }) => c) };
    });
  }
  async previewCsv(actor: Actor, csv: string, missingLeft: boolean) {
    authorize(actor, 'signature.people');
    let file: ReturnType<typeof peopleFromCsv>; try { file = peopleFromCsv(csv); } catch (e) { throw new GalleyError('VALIDATION', (e as Error).message); }
    return { ...(await this.stage(actor, 'csv', file.people, { complete: missingLeft, missingLeft })), used: file.used, ignored: file.ignored };
  }
  /** Reads everyone from HR, Google Workspace or Microsoft Entra ID. The connector says which of them it is. */
  private async readSystem(actor: Actor, connectionId: string) {
    const conn = await loadConnection(this.d.db, actor.tenantId, connectionId);
    try {
      const hr = hrConnector(toConfig(conn, this.d.env.SECRET_KEY)), people = (await hr.people()).map((p): Incoming => ({ key: p.key, email: p.email, active: p.active, facts: { ...Object.fromEntries(Object.entries(p.facts).map(([k, v]) => [k, cleanFact(k, v)])), ...(p.groups ? { groups: p.groups } : {}), ...(p.mail !== undefined ? { mail: p.mail } : {}) } }));
      return { hr, people, options: { complete: true, missingLeft: false } };
    } catch (e) { throw upstream(e); }
  }
  async previewSystem(actor: Actor, connectionId: string) {
    authorize(actor, 'signature.people'); const { hr, people, options } = await this.readSystem(actor, connectionId);
    return { ...(await this.stage(actor, hr.source, people, options)), used: [...hr.fields], ignored: [] };
  }
  /** How many people a system would change, by kind. Keeps nothing, so it never replaces a preview someone is still reading. */
  async compareSystem(actor: Actor, connectionId: string): Promise<Record<string, number>> {
    authorize(actor, 'signature.people'); const { hr, people, options } = await this.readSystem(actor, connectionId), rows = await this.d.db.select().from(t.employees).where(eq(t.employees.tenantId, actor.tenantId));
    return planPeople(rows, people, hr.source, options, new Date().toISOString()).reduce<Record<string, number>>((n, c) => ({ ...n, [c.kind]: (n[c.kind] ?? 0) + 1 }), {});
  }
  /** Applies exactly what was previewed. If people changed in between, the preview no longer holds and is refused. */
  async applyImport(actor: Actor, id: string) {
    authorize(actor, 'signature.people');
    return this.d.db.transaction(async (tx) => {
      await lockEmployees(tx, actor.tenantId);
      const [x] = await tx.select().from(t.peopleImports).where(and(eq(t.peopleImports.id, id), eq(t.peopleImports.tenantId, actor.tenantId), gt(t.peopleImports.expiresAt, new Date())));
      if (!x) throw new GalleyError('NOT_FOUND', 'That preview has expired or was already applied. Make a new one.');
      const plan = planPeople(await tx.select().from(t.employees).where(eq(t.employees.tenantId, actor.tenantId)), x.rows as Incoming[], x.source, x.options, new Date().toISOString());
      if (planDigest(plan) !== x.digest) throw new GalleyError('VERSION_CONFLICT', 'People changed after this preview was made. Look at a new preview first.');
      const count = await this.apply(tx, actor, x.source, plan);
      await tx.delete(t.peopleImports).where(eq(t.peopleImports.id, id));
      if (x.options.complete) { const { syncedAt: old } = await settingsOf(tx, actor.tenantId), syncedAt = { ...old, [x.source]: new Date().toISOString() }; await tx.insert(t.signatureSettings).values({ tenantId: actor.tenantId, syncedAt }).onConflictDoUpdate({ target: t.signatureSettings.tenantId, set: { syncedAt } }); }
      return count;
    });
  }
  private directoryPerson = (u: { id: string; email: string; name: string; active: boolean; work: ReturnType<typeof workFacts> }): Incoming => ({ key: u.id, email: u.email, active: u.active, facts: { ...Object.fromEntries(Object.entries({ ...u.work, name: u.name }).map(([k, v]) => [k, cleanFact(k, v)])), country: countryCode(u.work.country ?? '') } });
  /** For people the directory sent before Galley kept work details, or before signatures were used. */
  async previewDirectory(actor: Actor) {
    authorize(actor, 'signature.people');
    const rows = await this.d.db.select().from(t.scimUsers).innerJoin(t.users, eq(t.users.id, t.scimUsers.userId)).where(eq(t.scimUsers.tenantId, actor.tenantId));
    return { ...(await this.stage(actor, 'scim', rows.map(({ users: u, scim_users: x }) => this.directoryPerson({ id: u.id, email: u.email, name: u.name, active: !u.disabled && !x.deletedAt, work: workFacts(x.work) })), { complete: true, missingLeft: false })), used: ['title', 'department', 'phoneNumbers', 'addresses'], ignored: [] };
  }
  /** Follows the company directory. Runs inside the SCIM write, so both succeed or neither does. */
  async fromDirectory(tx: Tx, who: DirectoryActor, u: { id: string; email: string; name: string; active: boolean; work: ReturnType<typeof workFacts> }) {
    await lockEmployees(tx, who.tenantId);
    const old = await tx.select().from(t.employees).where(and(eq(t.employees.tenantId, who.tenantId), or(eq(t.employees.email, u.email), sql`${t.employees.sources}->'scim'->>'key' = ${u.id}`)));
    await this.apply(tx, who, 'scim', planPeople(old, [this.directoryPerson(u)], 'scim', { complete: false, missingLeft: false }, new Date().toISOString()).filter((c) => c.kind !== 'same' && c.kind !== 'problem'));
  }

  // ---------- One person at a time ----------
  async add(actor: Actor, input: { email: string; name: string }) {
    authorize(actor, 'signature.people');
    return this.d.db.transaction(async (tx) => {
      await lockEmployees(tx, actor.tenantId);
      const email = input.email.trim().toLowerCase(); if (!isEmail(email)) throw new GalleyError('VALIDATION', 'That is not a valid email address.');
      if ((await tx.select().from(t.employees).where(and(eq(t.employees.tenantId, actor.tenantId), eq(t.employees.email, email)))).length) throw new GalleyError('VALIDATION', 'This person is already on the list.');
      const [r] = await tx.insert(t.employees).values({ tenantId: actor.tenantId, email, sources: { hand: { key: null, active: true, at: new Date().toISOString(), facts: { name: cleanFact('name', input.name) } } } }).returning();
      await audit(tx, actor, 'person.added', { type: 'person', id: r!.id }); return r!.id;
    });
  }
  /** Checks one corrected value. An empty value hides the detail; null goes back to what the sources say. */
  private correction(k: PersonField, v: string, by: Correction['by']): Correction {
    let value = cleanFact(k, v);
    if ((k === 'booking' || k === 'linkedin' || k === 'website' || k === 'twitter' || k === 'github') && value) { const link = safeLink(/^[a-z]+:/i.test(value) ? value : `https://${value}`); if (!link || (k === 'linkedin' && !/^https:\/\/([a-z]+\.)?linkedin\.com\//.test(link))) throw new GalleyError('VALIDATION', k === 'linkedin' ? 'Use the address of a LinkedIn page.' : 'Use a full https address.'); value = link; }
    if (k === 'name' && !value) throw new GalleyError('VALIDATION', 'A signature needs a name.');
    return { value, by, at: new Date().toISOString() };
  }
  private async edit(tx: Tx, who: Parameters<typeof audit>[1], row: EmployeeRow, edits: Partial<Record<PersonField, string | null>>, by: Correction['by']) {
    const next = { ...row.edits }, fields = Object.keys(edits) as PersonField[];
    for (const k of fields) { const v = edits[k]; if (v === null || v === undefined) delete next[k]; else next[k] = this.correction(k, v, by); }
    await tx.update(t.employees).set({ edits: next, updatedAt: new Date() }).where(eq(t.employees.id, row.id));
    await audit(tx, who, by === 'person' ? 'person.corrected_own_details' : 'person.corrected', { type: 'person', id: row.id }, { fields });
  }
  async update(actor: Actor, id: string, input: { edits?: Partial<Record<PersonField, string | null>>; pilot?: boolean; left?: boolean; mail?: MailSystem | null }) {
    authorize(actor, 'signature.people');
    return this.d.db.transaction(async (tx) => {
      await lockEmployees(tx, actor.tenantId);
      const [row] = await tx.select().from(t.employees).where(SCOPE(actor, id)).for('update'); if (!row) throw new GalleyError('NOT_FOUND', 'Person not found.');
      if (input.edits) { const bad = Object.keys(input.edits).find((k) => !isPersonField(k) || k === 'photo' || k === 'email'); if (bad) throw new GalleyError('VALIDATION', `${bad} cannot be changed here.`); if ('pronouns' in input.edits && input.edits.pronouns) throw new GalleyError('PERMISSION_DENIED', 'Only the person can add their pronouns, on their personal page.'); await this.edit(tx, actor, row, input.edits, 'admin'); }
      if (input.left !== undefined) {
        const now = new Date(), hand = row.sources.hand, sources = { ...row.sources, hand: { key: null, facts: hand?.facts ?? {}, active: !input.left, at: now.toISOString() } };
        if (!input.left && hasLeft(sources)) throw new GalleyError('INVALID_STATE', 'HR or the directory says this person has left. Change it there.');
        await tx.update(t.employees).set({ sources, leftAt: input.left ? row.leftAt ?? now : null, ...(input.left ? { pilot: false, linkHash: null, linkExpiresAt: null } : {}), updatedAt: now }).where(eq(t.employees.id, id));
        await audit(tx, actor, input.left ? 'person.left' : 'person.returned', { type: 'person', id });
      }
      if (input.mail !== undefined) { await tx.update(t.employees).set({ mailSystem: input.mail, updatedAt: new Date() }).where(eq(t.employees.id, id)); await audit(tx, actor, 'person.mail_system', { type: 'person', id }, { mail: input.mail }); }
      if (input.pilot !== undefined) { if (input.pilot && (row.leftAt || input.left)) throw new GalleyError('INVALID_STATE', 'Someone who has left cannot be in the pilot group.'); await tx.update(t.employees).set({ pilot: input.pilot }).where(eq(t.employees.id, id)); await audit(tx, actor, 'person.pilot', { type: 'person', id }, { pilot: input.pilot }); }
      return this.one(tx, actor.tenantId, id);
    });
  }
  /** For everyone a source says nothing about, or two sources disagree about. */
  async setMail(actor: Actor, ids: string[], mail: MailSystem | null) {
    authorize(actor, 'signature.people');
    return this.d.db.transaction(async (tx) => {
      const done = await tx.update(t.employees).set({ mailSystem: mail, updatedAt: new Date() }).where(and(eq(t.employees.tenantId, actor.tenantId), inArray(t.employees.id, ids))).returning({ id: t.employees.id }); if (!done.length) throw new GalleyError('NOT_FOUND', 'Nobody to change.');
      await audit(tx, actor, 'person.mail_system', { type: 'people', id: done.length === 1 ? done[0]!.id : 'several' }, { mail, people: done.length }); return done.length;
    });
  }
  /** Removes everything Galley holds about someone, including the copy of their old signature. A later sync can bring them back. */
  async erase(actor: Actor, id: string) {
    authorize(actor, 'signature.people');
    await this.d.db.transaction(async (tx) => {
      await lockEmployees(tx, actor.tenantId);
      const [row] = await tx.delete(t.employees).where(SCOPE(actor, id)).returning(); if (!row) throw new GalleyError('NOT_FOUND', 'Person not found.');
      if (row.photoId) await tx.delete(t.assets).where(eq(t.assets.id, row.photoId));
      await audit(tx, actor, 'person.erased', { type: 'person', id });
    });
  }
  private async setPhoto(tx: Tx, who: Parameters<typeof audit>[1], row: EmployeeRow, body: Buffer | null) {
    const a = body ? await this.assets.storeFor(tx, row.tenantId, `person:${row.id}`, body) : null;
    await tx.update(t.employees).set({ photoId: a?.id ?? null, updatedAt: new Date() }).where(eq(t.employees.id, row.id));
    if (row.photoId && !a) await tx.delete(t.assets).where(eq(t.assets.id, row.photoId));
    await audit(tx, who, a ? 'person.photo_added' : 'person.photo_removed', { type: 'person', id: row.id });
  }
  async photo(actor: Actor, id: string, body: Buffer | null) {
    authorize(actor, 'signature.people');
    await this.d.db.transaction(async (tx) => { const [row] = await tx.select().from(t.employees).where(SCOPE(actor, id)).for('update'); if (!row) throw new GalleyError('NOT_FOUND', 'Person not found.'); await this.setPhoto(tx, actor, row, body); });
  }

  // ---------- A person's own page ----------
  /** A link that opens one person's page and nothing else. Making a new one ends the old one. The token goes after a #, which browsers never send to a server, so it stays out of every log. */
  async links(actor: Actor, ids: string[]) {
    authorize(actor, 'signature.people');
    return this.d.db.transaction(async (tx) => {
      const out: { id: string; email: string; name: string; url: string; expires_at: string }[] = [], expires = new Date(Date.now() + LINK_DAYS * 864e5);
      for (const { row, person } of await loadPeople(tx, actor.tenantId, ids)) {
        if (row.leftAt) continue;
        const token = newToken('sig'); await tx.update(t.employees).set({ linkHash: hashToken(token), linkExpiresAt: expires }).where(eq(t.employees.id, row.id));
        out.push({ id: row.id, email: row.email, name: person.facts.name ?? '', url: `${this.d.env.WEB_URL}/my-signature#${token}`, expires_at: expires.toISOString() });
      }
      if (!out.length) throw new GalleyError('NOT_FOUND', 'Nobody to make a link for.');
      await audit(tx, actor, 'person.link_created', { type: 'people', id: out.length === 1 ? out[0]!.id : 'several' }, { people: out.length });
      return out;
    });
  }
  async endLink(actor: Actor, id: string) {
    authorize(actor, 'signature.people');
    await this.d.db.transaction(async (tx) => { const [r] = await tx.update(t.employees).set({ linkHash: null, linkExpiresAt: null }).where(SCOPE(actor, id)).returning(); if (!r) throw new GalleyError('NOT_FOUND', 'Person not found.'); await audit(tx, actor, 'person.link_ended', { type: 'person', id }); });
  }
  async byLink(db: Db | Tx, token: string): Promise<EmployeeRow> {
    const [r] = await db.select().from(t.employees).where(and(eq(t.employees.linkHash, hashToken(token)), gt(t.employees.linkExpiresAt, new Date()), isNull(t.employees.leftAt)));
    if (!r) throw new GalleyError('NOT_FOUND', 'This link has expired or was replaced. Ask for a new one.');
    return r;
  }
  async editOwn(token: string, edits: Partial<Record<PersonField, string | null>>, photo?: Buffer | null) {
    await this.d.db.transaction(async (tx) => {
      const found = await this.byLink(tx, token), [row] = await tx.select().from(t.employees).where(eq(t.employees.id, found.id)).for('update'), { selfFields } = await settingsOf(tx, row!.tenantId);
      const no = [...Object.keys(edits), ...(photo === undefined ? [] : ['photo'])].find((k) => !selfFields.includes(k as PersonField) || !SELF_FIELDS.includes(k as PersonField));
      if (no) throw new GalleyError('PERMISSION_DENIED', `Your company does not let people change ${isPersonField(no) ? PERSON_FIELDS[no].toLowerCase() : 'that'} here.`);
      const who = { tenantId: row!.tenantId, userId: row!.id, name: 'The person themselves', via: 'service' as const, clientName: 'personal page' };
      if (Object.keys(edits).length) await this.edit(tx, who, row!, edits, 'person');
      if (photo !== undefined) await this.setPhoto(tx, who, row!, photo);
    });
  }
  async setOwnBadge(token: string, badgeKey: string | null, allowedKeys: string[]) {
    const next = badgeKey?.trim() || null;
    if (next !== null && !allowedKeys.includes(next)) {
      throw new GalleyError('VALIDATION', `Event badge "${next}" is not approved for your signature.`, { available: allowedKeys });
    }
    await this.d.db.transaction(async (tx) => {
      const found = await this.byLink(tx, token);
      const [row] = await tx.select().from(t.employees).where(eq(t.employees.id, found.id)).for('update');
      if (!row) throw new GalleyError('NOT_FOUND', 'Person not found.');
      await tx.update(t.employees).set({ eventBadge: next, updatedAt: new Date() }).where(eq(t.employees.id, row.id));
      const who = { tenantId: row.tenantId, userId: row.id, name: 'The person themselves', via: 'service' as const, clientName: 'personal page' };
      await audit(tx, who, 'employee.badge_changed', { type: 'person', id: row.id }, { from: row.eventBadge ?? null, to: next });
    });
  }

  async saveSettings(actor: Actor, input: { offices?: Office[]; selfFields?: PersonField[]; outlook?: OutlookSettings | null; mailRules?: MailRule[] }): Promise<Settings> {
    authorize(actor, 'signature.people');
    const offices = input.offices?.map((o) => ({ name: cleanFact('office', o.name), address: cleanFact('address', o.address), country: countryCode(o.country) }));
    if (offices?.some((o) => !o.name)) throw new GalleyError('VALIDATION', 'Every office needs a name.');
    if (offices && new Set(offices.map((o) => o.name.toLowerCase())).size !== offices.length) throw new GalleyError('VALIDATION', 'Two offices have the same name.');
    if (input.offices?.some((o, i) => o.country && !offices![i]!.country)) throw new GalleyError('VALIDATION', 'Use a country name in English or its two-letter code.');
    if (input.selfFields?.some((f) => !SELF_FIELDS.includes(f))) throw new GalleyError('VALIDATION', 'People cannot be allowed to change that detail.');
    if (input.outlook !== undefined) authorize(actor, 'settings.manage');
    if (input.outlook?.directoryId === SANDBOX_ENTRA.directoryId && !sandboxAllowed(this.d.env)) throw new GalleyError('VALIDATION', 'That is the sandbox’s directory. Use the directory ID of your own Microsoft 365.');
    return this.d.db.transaction(async (tx) => {
      const set = { ...(offices ? { offices } : {}), ...(input.selfFields ? { selfFields: input.selfFields } : {}), ...(input.outlook !== undefined ? { outlook: input.outlook } : {}), ...(input.mailRules ? { mailRules: input.mailRules } : {}), updatedAt: new Date() };
      await tx.insert(t.signatureSettings).values({ tenantId: actor.tenantId, ...set }).onConflictDoUpdate({ target: t.signatureSettings.tenantId, set });
      await audit(tx, actor, 'signature_settings.updated', { type: 'signature_settings', id: actor.tenantId }, { changed: Object.keys(input), ...(input.selfFields ? { selfFields: input.selfFields } : {}) });
      return settingsOf(tx, actor.tenantId);
    });
  }
}
