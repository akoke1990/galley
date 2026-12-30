import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, sql, type SQL } from 'drizzle-orm';
import * as cheerio from 'cheerio';
import { sha256, type Doc } from '@galley/ast';
import { GalleyError, authorize, can, type Actor } from '@galley/governance';
import { renderSignature } from '@galley/compiler';
import { ConnectorError, SANDBOX_ENTRA, mailboxConnector, type MailboxConnector } from '@galley/connectors';
import type { Deps } from '../deps.js';
import { t, type Db, type Tx } from '../db/index.js';
import type { MailSystem, OutlookSettings, ResultStatus, RolloutAudience, SavedAlias } from '../db/signatures.js';
import { decrypt, encrypt } from '../crypto.js';
import { audit } from './audit.js';
import { settingsOf } from './employees.js';
import { loadConnection, toConfig, type ConnectionRow } from './release.js';
import { sandboxAllowed } from './sso.js';
import { asSigner, localImages, localRefusal, releaseOptions, today, type Placed, type Release, type SignatureService } from './signatures.js';

export type Rollout = typeof t.signatureRollouts.$inferSelect;
export type MailboxRow = typeof t.signatureMailboxes.$inferSelect;
/**
 * What a signature says and links to, without how it is written. Mail services rewrite the HTML they store, so comparing
 * text would report a change on every mailbox, every time.
 */
export function fingerprint(html: string): string {
  const $ = cheerio.load(html), squash = (s: string) => s.replace(/[\s\u00a0\u200b]+/g, ' ').trim(), link = (h = '') => { try { const u = new URL(h); return u.hostname.endsWith('google.com') && u.pathname === '/url' ? u.searchParams.get('q') ?? h : u.href; } catch { return h.trim(); } };
  return sha256(JSON.stringify([$.root().text().replace(/[\s\u00a0\u200b]+/g, ''), $('a').map((_, a) => link($(a).attr('href'))).get(), $('img').map((_, i) => squash($(i).attr('alt') ?? '')).get()]));
}
const serviceOf = (c: ConnectionRow) => (c.sandbox ? `${c.provider}:sandbox` : c.provider);
export const isSandboxOutlook = (env: Deps['env'], o: OutlookSettings) => o.directoryId === SANDBOX_ENTRA.directoryId && sandboxAllowed(env);
/** Like a mailbox, Outlook in the sandbox is kept apart from the real one. */
export const outlookService = (o: OutlookSettings) => (o.directoryId === SANDBOX_ENTRA.directoryId ? 'outlook:sandbox' : 'outlook');
/** The longest signature Outlook's setSignatureAsync takes. */
export const OUTLOOK_MAX_CHARS = 30_000;
export const SYSTEM_NAME: Record<MailSystem, string> = { google: 'Gmail', microsoft: 'Outlook' };
const PARALLEL = 4, STUCK_MS = 5 * 60_000;
/** The day a dated part starts or stops falls between the two days. */
const datePassed = (doc: Doc, from: string, to: string) => doc.modules.some((m) => (m.when?.from && m.when.from > from && m.when.from <= to) || (m.when?.to && m.when.to >= from && m.when.to < to));
export type MailboxState = 'none' | 'current' | 'design' | 'details' | 'dates' | 'changed' | 'restored';
/** `ready`: offered, and Outlook has not asked yet. `fetched`: Outlook has had this design. `older`: it has only had an earlier one. */
export type OutlookState = 'none' | 'ready' | 'fetched' | 'older' | 'design' | 'stopped';
export interface GmailStatus { state: MailboxState; written_at: Date | null; restorable: boolean }
export interface OutlookStatus { state: OutlookState; offered_at: Date | null; fetched_at: Date | null; fetched_with: string | null; offered: boolean }
export interface Held { reason: string; people: number; system: MailSystem | null; signature: string | null }
type Send = 'pilot' | 'everyone' | 'scheduled';
/** What a schedule may replace: nothing yet, or Galley's own signature gone out of date. Never one that was undone, stopped or changed by its owner. */
export const isLate = (gmail: GmailStatus | null, outlook: OutlookStatus | null): boolean => (!!gmail && ['none', 'design', 'details', 'dates'].includes(gmail.state)) || (!!outlook && ['none', 'design'].includes(outlook.state));
interface Systems { google: { conn: ConnectionRow; box: MailboxConnector } | null; google_problem: string | null; microsoft: OutlookSettings | null }

export class RolloutService {
  constructor(private d: Deps, private signatures: SignatureService) {}

  /** The sandbox may use pictures on this computer, since its mailboxes are on this computer too. Every real mail service may not. */
  private mayUseLocal = (c: ConnectionRow) => c.sandbox && new URL(c.baseUrl).origin === new URL(this.d.env.SANDBOX_URL).origin;
  private async mailbox(db: Db | Tx, tenantId: string, id: string) {
    const conn = await loadConnection(db, tenantId, id);
    try { return { conn, box: mailboxConnector(toConfig(conn, this.d.env.SECRET_KEY)) }; } catch (e) { if (e instanceof ConnectorError) throw new GalleyError('VALIDATION', e.message); throw e; }
  }

  /** What is set up. One Google connection is found by itself; with several, someone has to say which. */
  private async systems(db: Db | Tx, tenantId: string, connectionId?: string | null): Promise<Systems> {
    const { outlook } = await settingsOf(db, tenantId), rows = await db.select({ id: t.connections.id, name: t.connections.name }).from(t.connections).where(and(eq(t.connections.tenantId, tenantId), eq(t.connections.provider, 'gmail'), isNull(t.connections.disconnectedAt))), id = connectionId ?? (rows.length === 1 ? rows[0]!.id : undefined);
    return { google: id ? await this.mailbox(db, tenantId, id) : null, google_problem: id ? null : rows.length ? 'Choose which Gmail connection to use.' : 'Gmail is not connected yet.', microsoft: outlook };
  }

  // ---------- Before ----------
  /** Who a rollout would reach and who has to wait, with the reason. The same check runs again when it starts. */
  async plan(actor: Actor, audience: 'pilot' | 'everyone', o: { connectionId?: string | undefined; only?: string[] | undefined } = {}) {
    authorize(actor, 'signature.rollout');
    return this.d.db.transaction(async (tx) => { const p = await this.check(tx, actor, audience, o, false); return { people: p.go.length, google: p.go.filter((x) => x.system === 'google').length, microsoft: p.go.filter((x) => x.system === 'microsoft').length, incomplete: p.go.filter((x) => x.x.missing.length).length, unassigned: p.unassigned, held: p.held }; });
  }
  /**
   * Each signature is judged once per mail system, so a pilot that worked in Gmail says nothing about Outlook, and a problem
   * in one does not stop the other. Whoever cannot be reached is held back by name of the reason, never dropped quietly.
   */
  private async check(tx: Tx, actor: Actor, audience: Send, o: { connectionId?: string | undefined; only?: string[] | undefined }, strict: boolean) {
    const sys = await this.systems(tx, actor.tenantId, o.connectionId), all = (await this.signatures.place(tx, actor.tenantId)).filter((x) => !x.person.left && (audience !== 'pilot' || x.row.pilot));
    const late = audience === 'scheduled' ? new Set((await this.states(actor, all, o.connectionId, tx)).people.filter((p) => (p.x.person.mail.system === 'google' ? isLate(p.gmail, null) : isLate(null, p.outlook))).map((p) => p.x.row.id)) : null, targets = all.filter((x) => x.email && (!o.only?.length || o.only.includes(x.email.id)) && (!late || late.has(x.row.id)));
    const held: Held[] = [], go: { x: Placed; system: MailSystem; release: Release }[] = [], releases = new Map<string, Release | string>(), hold = (people: number, reason: string, system: MailSystem | null = null, signature: string | null = null) => { if (people) held.push({ reason, people, system, signature }); };
    const unknown = targets.filter((x) => !x.person.mail.system); hold(unknown.length, 'Galley does not know whether they use Google or Microsoft 365.');
    for (const system of ['google', 'microsoft'] as const) {
      const here = targets.filter((x) => x.person.mail.system === system); if (!here.length) continue;
      if (system === 'google' ? !sys.google : !sys.microsoft) { hold(here.length, system === 'google' ? sys.google_problem! : 'The Outlook add-in is not set up yet.', system); continue; }
      for (const [id, name] of new Map(here.map((x) => [x.email!.id, x.email!.name]))) {
        const people = here.filter((x) => x.email!.id === id);
        // A preview must leave nothing behind, so the check runs in a step of its own that is undone.
        if (!releases.has(id)) try { releases.set(id, strict ? await this.signatures.release(tx, actor, id) : await this.dry(tx, (x) => this.signatures.release(x, actor, id))); } catch (e) { if (!(e instanceof GalleyError)) throw e; releases.set(id, e.message); }
        const r = releases.get(id)!; if (typeof r === 'string') { hold(people.length, r, system, name); continue; }
        if (audience !== 'pilot') { const why = await this.untried(tx, actor, system, r, sys, all); if (why) { hold(people.length, why, system, name); continue; } }
        const max = system === 'google' ? sys.google!.box.maxChars : OUTLOOK_MAX_CHARS, drawn = people.map((x) => ({ x, html: renderSignature(r.doc, asSigner(x.person), today(), releaseOptions(r, this.d.env.API_URL)).html }));
        if (!(system === 'google' ? this.mayUseLocal(sys.google!.conn) : isSandboxOutlook(this.d.env, sys.microsoft!)) && drawn.some((x) => localImages(x.html, this.d.env.API_URL))) { hold(people.length, localRefusal().message, system, name); continue; }
        const long = drawn.filter((x) => x.html.length > max); hold(long.length, `Longer than the ${max.toLocaleString('en-US')} characters ${SYSTEM_NAME[system]} accepts. Shorten their details or the design.`, system, name);
        go.push(...drawn.filter((x) => x.html.length <= max).map(({ x }) => ({ x, system, release: r })));
      }
    }
    return { sys, go, held, targets, unassigned: all.filter((x) => !x.email).length };
  }
  /** Why everyone has to wait for the pilot group in this mail system. Null once this exact version has arrived there. */
  private async untried(tx: Tx, actor: Actor, system: MailSystem, r: Release, sys: Systems, all: Placed[]): Promise<string | null> {
    const pilot = and(eq(t.signatureRollouts.tenantId, actor.tenantId), eq(t.signatureRollouts.audience, 'pilot'), eq(t.signatureResults.system, system), eq(t.signatureResults.status, 'done'), eq(t.signatureResults.releaseId, r.id));
    const got = await tx.select({ id: t.signatureResults.employeeId }).from(t.signatureResults).innerJoin(t.signatureRollouts, eq(t.signatureRollouts.id, t.signatureResults.rolloutId)).where(system === 'google' ? and(pilot, eq(t.signatureRollouts.connectionId, sys.google!.conn.id)) : pilot);
    if (system === 'google' ? got.length : got.length && (await tx.select({ id: t.signatureMailboxes.id }).from(t.signatureMailboxes).where(and(inArray(t.signatureMailboxes.employeeId, got.map((x) => x.id)), eq(t.signatureMailboxes.service, outlookService(sys.microsoft!)), eq(t.signatureMailboxes.fetchedReleaseId, r.id))).limit(1)).length) return null;
    if (got.length) return 'Waiting for someone in the pilot group to start a message in Outlook with this version.';
    return all.some((x) => x.row.pilot && x.email?.id === r.emailId && x.person.mail.system === system) ? `Send this version to the pilot group in ${SYSTEM_NAME[system]} first.` : `Nobody in the pilot group uses ${SYSTEM_NAME[system]} with this signature. Add someone who does.`;
  }
  private async dry<T>(tx: Tx, f: (x: Tx) => Promise<T>): Promise<T> {
    let out: T | undefined; const undo = new Error('undo');
    await tx.transaction(async (x) => { out = await f(x as Tx); throw undo; }).catch((e: unknown) => { if (e !== undo) throw e; });
    return out!;
  }

  // ---------- Starting ----------
  async start(actor: Actor, audience: Send, o: { connectionId?: string | undefined; only?: string[] | undefined; includeAliases?: boolean | undefined } = {}): Promise<Rollout & { held: Held[] }> {
    authorize(actor, 'signature.rollout'); let held: Held[] = [];
    const r = await this.begin(actor, audience, async (tx) => {
      const p = await this.check(tx, actor, audience, o, true); held = p.held;
      const why = p.held.find((h) => h.signature) ?? p.held[0];
      if (!p.go.length) throw new GalleyError('RELEASE_BLOCKED', why ? `${why.signature ? `${why.signature}: ` : ''}${why.reason}` : audience === 'pilot' ? 'Nobody in the pilot group has a signature assigned. Choose a few people first.' : audience === 'scheduled' ? 'Everyone is up to date.' : 'Nobody has a signature assigned yet.', { reasons: p.held });
      return { connectionId: p.go.some((x) => x.system === 'google') ? p.sys.google!.conn.id : null, includeAliases: Boolean(o.includeAliases), people: p.go.map((x) => ({ employeeId: x.x.row.id, system: x.system, releaseId: x.release.id })) };
    });
    return { ...r, held };
  }
  /**
   * Undoes what Galley did. In Gmail that writes back what the person last had themselves, also for people who have
   * left, and leaves alone whoever has changed their signature since. In Outlook nothing was ever written, so Galley only stops handing the signature out.
   */
  async restore(actor: Actor, system: MailSystem, ids: string[] | 'everyone', connectionId?: string): Promise<Rollout> {
    authorize(actor, 'signature.rollout');
    return this.begin(actor, 'restore', async (tx) => {
      const { sys, service } = await this.service(tx, actor, system, connectionId), rows = await tx.select().from(t.signatureMailboxes).where(and(eq(t.signatureMailboxes.tenantId, actor.tenantId), eq(t.signatureMailboxes.service, service), isNotNull(system === 'google' ? t.signatureMailboxes.original : t.signatureMailboxes.releaseId), ...(ids === 'everyone' ? [] : [inArray(t.signatureMailboxes.employeeId, ids)])));
      if (!rows.length) throw new GalleyError('VALIDATION', system === 'google' ? 'There is no earlier signature to put back.' : 'Outlook is not being offered a signature for them.');
      return { connectionId: system === 'google' ? sys.google!.conn.id : null, people: rows.map((r) => ({ employeeId: r.employeeId, system, releaseId: null })) };
    });
  }
  /** Reads Gmail mailboxes and says where someone has changed their signature since. Writes to none of them. */
  async lookForChanges(actor: Actor, connectionId?: string): Promise<Rollout> {
    authorize(actor, 'signature.rollout');
    return this.begin(actor, 'check', async (tx) => {
      const { sys, service } = await this.service(tx, actor, 'google', connectionId), rows = await tx.select({ id: t.signatureMailboxes.employeeId, release: t.signatureMailboxes.releaseId }).from(t.signatureMailboxes).innerJoin(t.employees, eq(t.employees.id, t.signatureMailboxes.employeeId)).where(and(eq(t.signatureMailboxes.tenantId, actor.tenantId), eq(t.signatureMailboxes.service, service), isNotNull(t.signatureMailboxes.storedPrint), isNull(t.employees.leftAt)));
      if (!rows.length) throw new GalleyError('VALIDATION', 'Galley has not set any signatures here yet.');
      return { connectionId: sys.google!.conn.id, people: rows.map((r) => ({ employeeId: r.id, system: 'google' as const, releaseId: r.release })) };
    });
  }
  private async service(tx: Tx, actor: Actor, system: MailSystem, connectionId?: string) {
    const sys = await this.systems(tx, actor.tenantId, connectionId);
    if (system === 'google' ? !sys.google : !sys.microsoft) throw new GalleyError('INVALID_STATE', system === 'google' ? sys.google_problem! : 'The Outlook add-in is not set up yet.');
    return { sys, service: system === 'google' ? serviceOf(sys.google!.conn) : outlookService(sys.microsoft!) };
  }
  private async begin(actor: Actor, audience: RolloutAudience, choose: (tx: Tx) => Promise<{ connectionId: string | null; includeAliases?: boolean; people: { employeeId: string; system: MailSystem; releaseId: string | null }[] }>): Promise<Rollout> {
    const r = await this.d.db.transaction(async (tx) => {
      // One at a time per company, so two rollouts cannot write to the same mailbox in turns.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`rollout:${actor.tenantId}`}, 0))`);
      if ((await tx.select({ id: t.signatureRollouts.id }).from(t.signatureRollouts).where(and(eq(t.signatureRollouts.tenantId, actor.tenantId), eq(t.signatureRollouts.status, 'running')))).length) throw new GalleyError('INVALID_STATE', 'Another rollout is still running. Wait until it has finished.');
      const { connectionId, includeAliases = false, people } = await choose(tx), [row] = await tx.insert(t.signatureRollouts).values({ tenantId: actor.tenantId, connectionId, audience, includeAliases, createdBy: actor.userId }).returning();
      for (let i = 0; i < people.length; i += 1000) await tx.insert(t.signatureResults).values(people.slice(i, i + 1000).map((p) => ({ rolloutId: row!.id, ...p })));
      // The log says when it was the schedule and not the person whose schedule it is.
      await audit(tx, audience === 'scheduled' ? { ...actor, via: 'service', clientName: 'signature schedule' } : actor, `signature.${audience === 'restore' ? 'restore_started' : audience === 'check' ? 'check_started' : 'rollout_started'}`, { type: 'rollout', id: row!.id }, { audience, connectionId, ...(includeAliases ? { includeAliases: true } : {}), google: people.filter((p) => p.system === 'google').length, microsoft: people.filter((p) => p.system === 'microsoft').length, releases: [...new Set(people.map((p) => p.releaseId).filter(Boolean))] });
      return row!;
    });
    await this.queue(r.id); return r;
  }
  private queue = (id: string) => this.d.queue.add('signatures', { id }, { attempts: 3, backoff: { type: 'exponential', delay: 10_000 }, removeOnComplete: 200, removeOnFail: 200 });
  /** Tries again for the people it did not work for, with the same released design. */
  async retry(actor: Actor, id: string): Promise<void> {
    authorize(actor, 'signature.rollout');
    await this.d.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`rollout:${actor.tenantId}`}, 0))`);
      const r = await this.own(tx, actor, id, true); if (r.status === 'running') throw new GalleyError('INVALID_STATE', 'This rollout is still running.');
      const [newer] = await tx.select({ id: t.signatureRollouts.id }).from(t.signatureRollouts).where(and(eq(t.signatureRollouts.tenantId, actor.tenantId), sql`${t.signatureRollouts.createdAt} > (select x.created_at from signature_rollouts x where x.id = ${id})`, sql`${t.signatureRollouts.audience} <> 'check'`));
      if (newer) throw new GalleyError('INVALID_STATE', 'A newer rollout has started since. Retry that one, or start again.');
      const again = await tx.update(t.signatureResults).set({ status: 'waiting', message: null, updatedAt: new Date() }).where(and(eq(t.signatureResults.rolloutId, id), eq(t.signatureResults.status, 'failed'))).returning({ id: t.signatureResults.id }); if (!again.length) throw new GalleyError('INVALID_STATE', 'Nothing failed, so there is nothing to retry.');
      // The person who retries answers for the rest of the run.
      await tx.update(t.signatureRollouts).set({ status: 'running', finishedAt: null, createdBy: actor.userId }).where(eq(t.signatureRollouts.id, id)); await audit(tx, actor, 'signature.rollout_retried', { type: 'rollout', id }, { people: again.length });
    });
    await this.queue(id);
  }

  // ---------- In the worker ----------
  /** Picks up where a stopped server left off. */
  async resume(): Promise<void> { for (const r of await this.d.db.select({ id: t.signatureRollouts.id }).from(t.signatureRollouts).where(eq(t.signatureRollouts.status, 'running'))) await this.queue(r.id); }
  async process(id: string): Promise<void> {
    const { db } = this.d, [r] = await db.select().from(t.signatureRollouts).where(eq(t.signatureRollouts.id, id)); if (!r || r.status !== 'running') return;
    await db.update(t.signatureResults).set({ status: 'waiting' }).where(and(eq(t.signatureResults.rolloutId, id), eq(t.signatureResults.status, 'working'), lt(t.signatureResults.updatedAt, new Date(Date.now() - STUCK_MS))));
    const releases = new Map<string, Release>();
    const stop = async (message: string) => { await db.update(t.signatureResults).set({ status: 'skipped', message, updatedAt: new Date() }).where(and(eq(t.signatureResults.rolloutId, id), eq(t.signatureResults.status, 'waiting'))); };
    const lane = async () => {
      for (;;) {
        // Read before every person: losing the role stops the run, not just the next one.
        const [by] = await db.select().from(t.users).where(eq(t.users.id, r.createdBy)); if (!by || by.disabled || !can(by.role, 'signature.rollout')) return stop('Stopped: the person who started this may no longer roll out signatures.');
        const [x] = await db.update(t.signatureResults).set({ status: 'working', attempts: sql`${t.signatureResults.attempts} + 1`, updatedAt: new Date() }).where(and(eq(t.signatureResults.status, 'waiting'), eq(t.signatureResults.id, sql`(select id from signature_results where rollout_id = ${id} and status = 'waiting' order by id limit 1 for update skip locked)`))).returning();
        if (!x) return;
        const release = x.releaseId ? releases.get(x.releaseId) ?? (await db.select().from(t.signatureReleases).where(eq(t.signatureReleases.id, x.releaseId)))[0] : undefined; if (release) releases.set(release.id, release);
        let out: { status: ResultStatus; message: string | null };
        try { out = x.system === 'google' ? await this.gmail(r, x.employeeId, release) : await this.outlook(r, x.employeeId, release); } catch (e) { if (!(e instanceof ConnectorError)) { await db.update(t.signatureResults).set({ status: 'failed', message: 'Something went wrong in Galley. Try again.', updatedAt: new Date() }).where(eq(t.signatureResults.id, x.id)); continue; } out = { status: 'failed', message: e.message }; }
        await db.update(t.signatureResults).set({ ...out, updatedAt: new Date() }).where(eq(t.signatureResults.id, x.id));
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, lane));
    const left = await db.transaction(async (tx) => {
      const [now] = await tx.select().from(t.signatureRollouts).where(eq(t.signatureRollouts.id, id)).for('update'); if (now?.status !== 'running') return false;
      const rows = await tx.select({ status: t.signatureResults.status, n: sql<number>`count(*)::int` }).from(t.signatureResults).where(eq(t.signatureResults.rolloutId, id)).groupBy(t.signatureResults.status), count = Object.fromEntries(rows.map((x) => [x.status, x.n]));
      if (count.waiting || count.working) return true;
      await tx.update(t.signatureRollouts).set({ status: 'done', finishedAt: new Date() }).where(eq(t.signatureRollouts.id, id)); const [by] = await tx.select({ name: t.users.name }).from(t.users).where(eq(t.users.id, r.createdBy));
      await audit(tx, { tenantId: r.tenantId, userId: r.createdBy, name: by?.name ?? 'Unknown', via: 'service', clientName: 'signature rollout' }, `signature.${r.audience === 'restore' ? 'restored' : r.audience === 'check' ? 'checked' : 'rolled_out'}`, { type: 'rollout', id }, { audience: r.audience, connectionId: r.connectionId, ...count });
      return false;
    });
    // A server that stopped mid-write leaves someone marked as in progress. Come back once that is certain.
    if (left) await this.d.queue.add('signatures', { id }, { delay: STUCK_MS + 5000, removeOnComplete: 200, removeOnFail: 200 });
  }
  /** Why this person should not get what was planned for them a moment ago. */
  private changed(r: Rollout, x: Placed, release: Release | undefined, system: MailSystem): string | null {
    if (x.person.left) return 'This person has left.';
    if (r.audience === 'pilot' && !x.row.pilot) return 'No longer in the pilot group.';
    if (!release || x.email?.id !== release.emailId) return 'The assignment changed after this rollout started.';
    return x.person.mail.system === system ? null : 'Their mail system changed after this rollout started.';
  }
  /** Gmail keeps the signature, so it is written to the mailbox. */
  private async gmail(r: Rollout, employeeId: string, release: Release | undefined): Promise<{ status: ResultStatus; message: string | null }> {
    let found; try { found = r.connectionId ? await this.mailbox(this.d.db, r.tenantId, r.connectionId) : null; } catch { found = null; } if (!found) return { status: 'skipped', message: 'Stopped: the connection was removed.' };
    const { box, conn } = found, { db, env } = this.d, [x] = await this.signatures.place(db, r.tenantId, [employeeId]), mine = and(eq(t.signatureMailboxes.employeeId, employeeId), eq(t.signatureMailboxes.service, serviceOf(conn))), skip = (message: string) => ({ status: 'skipped' as const, message });
    if (!x) return skip('This person was removed.');
    const [have] = await db.select().from(t.signatureMailboxes).where(mine), now = new Date();
    if (r.audience === 'restore') {
      if (!have || have.original === null) return skip('There is no earlier signature to put back.');
      const note = await this.restoreAliases(box, x.row.email, have), original = decrypt(have.original, env.SECRET_KEY), there = fingerprint((await box.read(x.row.email)).html);
      // Someone who has written their own since keeps it. Putting the older one back would destroy the only copy of the newer.
      if (there !== have.storedPrint && there !== fingerprint(original)) { await db.update(t.signatureMailboxes).set({ drifted: true, checkedAt: now }).where(mine); return skip(['Left alone: this signature was changed in the mailbox after Galley wrote it.', note].filter(Boolean).join(' ')); }
      await box.write(x.row.email, original);
      // The mailbox holds it again, so Galley has no reason to keep a copy. The next rollout makes a fresh one.
      await db.update(t.signatureMailboxes).set({ original: null, originalAt: null, releaseId: null, sentHash: null, storedPrint: null, appliedAt: null, drifted: false, restoredAt: now }).where(mine);
      return { status: 'done', message: note };
    }
    if (r.audience === 'check') {
      if (!have?.storedPrint) return skip('Galley has not set a signature here.');
      const drifted = fingerprint((await box.read(x.row.email)).html) !== have.storedPrint; await db.update(t.signatureMailboxes).set({ drifted, checkedAt: now }).where(mine);
      return { status: 'done', message: drifted ? 'The signature was changed in the mailbox.' : null };
    }
    const why = this.changed(r, x, release, 'google'); if (why || !release) return skip(why ?? 'Nothing to send.');
    const s = renderSignature(release.doc, asSigner(x.person), today(), releaseOptions(release, env.API_URL)); if (!s.html) return skip('Nothing to show for this person.');
    if (!this.mayUseLocal(conn) && localImages(s.html, env.API_URL)) return { status: 'failed', message: localRefusal().message };
    if (s.html.length > box.maxChars) return { status: 'failed', message: `This signature is longer than ${box.maxChars.toLocaleString('en-US')} characters. Shorten this person’s details or the design.` };
    if (!have || have.original === null) {
      // Kept, and committed, before anything is written.
      const original = encrypt((await box.read(x.row.email)).html, env.SECRET_KEY);
      await db.insert(t.signatureMailboxes).values({ tenantId: r.tenantId, employeeId, service: serviceOf(conn), original, originalAt: now }).onConflictDoUpdate({ target: [t.signatureMailboxes.employeeId, t.signatureMailboxes.service], set: { original, originalAt: now }, setWhere: isNull(t.signatureMailboxes.original) });
    } else {
      // Someone may have written their own since. That is what they would want back, so it is kept in place of the older one.
      // Galley's own signature is never taken for theirs, also when a server stopped after writing and before noting it.
      const { html } = await box.read(x.row.email), there = fingerprint(html);
      if (![have.storedPrint, fingerprint(s.html), fingerprint(decrypt(have.original, env.SECRET_KEY))].includes(there)) {
        // Nobody is watching a schedule, so it never replaces what someone wrote.
        if (r.audience === 'scheduled') { await db.update(t.signatureMailboxes).set({ drifted: true, checkedAt: now }).where(mine); return skip('Left alone: this signature was changed in the mailbox after Galley wrote it.'); }
        await db.update(t.signatureMailboxes).set({ original: encrypt(html, env.SECRET_KEY), originalAt: now }).where(mine);
      }
    }
    const stored = await box.write(x.row.email, s.html), storedPrint = fingerprint(stored.html), same = storedPrint === fingerprint(s.html);
    await db.update(t.signatureMailboxes).set({ releaseId: release.id, sentHash: sha256(s.html), storedPrint, appliedAt: now, checkedAt: now, drifted: false, restoredAt: null }).where(mine);
    const notes = [same ? '' : 'The mail service changed what the signature says. Open this mailbox and look.', await this.writeAliases(r, box, x.row.email, s.html, have?.aliases ?? [], mine)].filter(Boolean);
    return { status: 'done', message: notes.length ? notes.join(' ') : null };
  }

  /**
   * The same signature on the other addresses someone sends as: every verified one when the rollout says so, and otherwise
   * the ones Galley has written before. What was there is kept first, exactly as for the main address.
   */
  private async writeAliases(r: Rollout, box: MailboxConnector, email: string, html: string, kept: SavedAlias[], mine: SQL | undefined): Promise<string> {
    if (!box.listAliases || !box.writeAlias || !(r.includeAliases || kept.length)) return '';
    const key = this.d.env.SECRET_KEY, saved = new Map(kept.map((a) => [a.address, a])), save = (a: SavedAlias) => { saved.set(a.address, a); return this.d.db.update(t.signatureMailboxes).set({ aliases: [...saved.values()] }).where(mine); };
    let wrote = 0, left = 0, failed = 0;
    for (const al of (await box.listAliases(email)).filter((a) => !a.isPrimary && a.verified && (r.includeAliases || saved.has(a.address)))) try {
      const was = saved.get(al.address), there = fingerprint(al.html), ours = !!was && [was.print, fingerprint(html), fingerprint(decrypt(was.original, key))].includes(there);
      if (was && !ours && r.audience === 'scheduled') { left++; continue; }
      const original = ours ? was.original : encrypt(al.html, key); await save({ address: al.address, original, print: was?.print ?? '' });
      await save({ address: al.address, original, print: fingerprint((await box.writeAlias(email, al.address, html)).html) }); wrote++;
    } catch (e) { if (!(e instanceof ConnectorError)) throw e; failed++; }
    const n = (x: number) => `${x} other ${x === 1 ? 'address' : 'addresses'}`;
    return [wrote && `Also set on ${n(wrote)} they send from.`, left && `${n(left)} left alone, because the signature there was changed by hand.`, failed && `${n(failed)} could not be changed.`].filter(Boolean).join(' ');
  }
  /** Puts back what each of those addresses had. An address that is gone, or was changed since, is left alone. */
  private async restoreAliases(box: MailboxConnector, email: string, have: MailboxRow): Promise<string | null> {
    if (!have.aliases.length || !box.listAliases || !box.writeAlias) return null;
    const now = new Map((await box.listAliases(email)).map((a) => [a.address, a])), rest = new Map(have.aliases.map((a) => [a.address, a])); let changed = 0;
    for (const a of have.aliases) {
      const there = now.get(a.address), original = decrypt(a.original, this.d.env.SECRET_KEY);
      if (there) { if ([a.print, fingerprint(original)].includes(fingerprint(there.html))) await box.writeAlias(email, a.address, original); else changed++; }
      rest.delete(a.address); await this.d.db.update(t.signatureMailboxes).set({ aliases: [...rest.values()] }).where(eq(t.signatureMailboxes.id, have.id));
    }
    return changed ? `${changed} other ${changed === 1 ? 'address was' : 'addresses were'} left alone, because the signature there was changed by hand.` : null;
  }

  /** Outlook keeps nothing Galley could write to. This records what the add-in may have when it next asks. */
  private async outlook(r: Rollout, employeeId: string, release: Release | undefined): Promise<{ status: ResultStatus; message: string | null }> {
    const { db, env } = this.d, [x] = await this.signatures.place(db, r.tenantId, [employeeId]), { outlook } = await settingsOf(db, r.tenantId), skip = (message: string) => ({ status: 'skipped' as const, message }), now = new Date();
    if (!x) return skip('This person was removed.'); if (!outlook) return skip('Stopped: the Outlook add-in is not set up any more.');
    const service = outlookService(outlook);
    if (r.audience === 'restore') { await db.update(t.signatureMailboxes).set({ releaseId: null, appliedAt: null, restoredAt: now }).where(and(eq(t.signatureMailboxes.employeeId, employeeId), eq(t.signatureMailboxes.service, service))); return { status: 'done', message: null }; }
    const why = this.changed(r, x, release, 'microsoft'); if (why || !release) return skip(why ?? 'Nothing to send.');
    const s = renderSignature(release.doc, asSigner(x.person), today(), releaseOptions(release, env.API_URL)); if (!s.html) return skip('Nothing to show for this person.');
    if (!isSandboxOutlook(env, outlook) && localImages(s.html, env.API_URL)) return { status: 'failed', message: localRefusal().message };
    if (s.html.length > OUTLOOK_MAX_CHARS) return { status: 'failed', message: `This signature is longer than ${OUTLOOK_MAX_CHARS.toLocaleString('en-US')} characters. Shorten this person’s details or the design.` };
    const set = { releaseId: release.id, appliedAt: now, restoredAt: null };
    await db.insert(t.signatureMailboxes).values({ tenantId: r.tenantId, employeeId, service, ...set }).onConflictDoUpdate({ target: [t.signatureMailboxes.employeeId, t.signatureMailboxes.service], set });
    return { status: 'done', message: null };
  }

  // ---------- After ----------
  private async own(db: Db | Tx, actor: Actor, id: string, lock = false): Promise<Rollout> { const q = db.select().from(t.signatureRollouts).where(and(eq(t.signatureRollouts.id, id), eq(t.signatureRollouts.tenantId, actor.tenantId))), [r] = lock ? await q.for('update') : await q; if (!r) throw new GalleyError('NOT_FOUND', 'Rollout not found.'); return r; }
  async list(actor: Actor) {
    authorize(actor, 'signature.rollout');
    const rows = await this.d.db.select({ r: t.signatureRollouts, by: t.users.name }).from(t.signatureRollouts).leftJoin(t.users, eq(t.users.id, t.signatureRollouts.createdBy)).where(eq(t.signatureRollouts.tenantId, actor.tenantId)).orderBy(desc(t.signatureRollouts.createdAt)).limit(20); if (!rows.length) return [];
    const counts = await this.d.db.select({ id: t.signatureResults.rolloutId, system: t.signatureResults.system, status: t.signatureResults.status, n: sql<number>`count(*)::int` }).from(t.signatureResults).where(inArray(t.signatureResults.rolloutId, rows.map((x) => x.r.id))).groupBy(t.signatureResults.rolloutId, t.signatureResults.system, t.signatureResults.status);
    return rows.map(({ r, by }) => ({ ...r, by, systems: [...new Set(counts.filter((c) => c.id === r.id).map((c) => c.system))].sort(), count: counts.filter((c) => c.id === r.id).reduce<Partial<Record<ResultStatus, number>>>((m, c) => ({ ...m, [c.status]: (m[c.status] ?? 0) + c.n }), {}) }));
  }
  async results(actor: Actor, id: string) {
    authorize(actor, 'signature.rollout'); const r = await this.own(this.d.db, actor, id);
    const rows = await this.d.db.select().from(t.signatureResults).where(eq(t.signatureResults.rolloutId, id)).orderBy(asc(t.signatureResults.id)), people = new Map((await this.signatures.place(this.d.db, actor.tenantId, rows.map((x) => x.employeeId))).map((x) => [x.row.id, x.person])), rank: Record<ResultStatus, number> = { failed: 0, working: 1, waiting: 2, skipped: 3, done: 4 };
    return { ...r, results: rows.map((x) => ({ id: x.id, person: { id: x.employeeId, name: people.get(x.employeeId)?.facts.name || people.get(x.employeeId)?.email || 'Removed', email: people.get(x.employeeId)?.email ?? '' }, system: x.system, status: x.status, message: x.message, attempts: x.attempts })).sort((a, b) => rank[a.status] - rank[b.status] || Number(!a.message) - Number(!b.message) || a.person.name.localeCompare(b.person.name)) };
  }
  /**
   * How things stand for each person, in each mail system Galley has touched for them. Gmail says what was written to the
   * mailbox, Outlook what its add-in last fetched. An ended banner stays in a mailbox until the next rollout, so it is named.
   */
  async states(actor: Actor, placed: Placed[], connectionId?: string, db: Db | Tx = this.d.db) {
    authorize(actor, 'signature.rollout');
    const { env } = this.d, sys = await this.systems(db, actor.tenantId, connectionId), rows = await db.select().from(t.signatureMailboxes).where(eq(t.signatureMailboxes.tenantId, actor.tenantId)), of = (service: string | null) => new Map(rows.filter((m) => m.service === service).map((m) => [m.employeeId, m]));
    const inGmail = of(sys.google && serviceOf(sys.google.conn)), inOutlook = of(sys.microsoft && outlookService(sys.microsoft)), ids = [...new Set(rows.map((m) => m.releaseId).filter((x) => x !== null))], releases = new Map((ids.length ? await db.select().from(t.signatureReleases).where(inArray(t.signatureReleases.id, ids)) : []).map((r) => [r.id, r])), day = today();
    const stale = (r: Release, x: Placed) => r.emailId !== x.email?.id || r.contentHash !== x.email.contentHash;
    const gmail = (x: Placed): GmailStatus | null => {
      const m = inGmail.get(x.row.id); if (!m) return x.person.mail.system === 'google' && !x.person.left ? { state: 'none', written_at: null, restorable: false } : null;
      const r = m.releaseId ? releases.get(m.releaseId) : undefined, put = (state: MailboxState): GmailStatus => ({ state, written_at: m.appliedAt, restorable: m.original !== null });
      if (!r) return put(m.restoredAt ? 'restored' : 'none'); if (m.drifted) return put('changed'); if (stale(r, x)) return put('design');
      return put(sha256(renderSignature(r.doc, asSigner(x.person), day, releaseOptions(r, env.API_URL)).html) === m.sentHash ? 'current' : datePassed(r.doc, m.appliedAt!.toISOString().slice(0, 10), day) ? 'dates' : 'details');
    };
    const outlook = (x: Placed): OutlookStatus | null => {
      const m = inOutlook.get(x.row.id); if (!m) return x.person.mail.system === 'microsoft' && !x.person.left ? { state: 'none', offered_at: null, fetched_at: null, fetched_with: null, offered: false } : null;
      const r = m.releaseId ? releases.get(m.releaseId) : undefined, put = (state: OutlookState): OutlookStatus => ({ state, offered_at: m.appliedAt, fetched_at: m.fetchedAt, fetched_with: m.fetchedWith, offered: !!r });
      if (!r) return put('stopped'); if (stale(r, x)) return put('design');
      return put(m.fetchedReleaseId === r.id ? 'fetched' : m.fetchedAt ? 'older' : 'ready');
    };
    return { google: !!sys.google, google_problem: sys.google_problem, microsoft: !!sys.microsoft, sandbox: { google: !!sys.google?.conn.sandbox, microsoft: !!sys.microsoft && isSandboxOutlook(env, sys.microsoft) }, people: placed.map((x) => ({ x, gmail: gmail(x), outlook: outlook(x) })) };
  }
}
