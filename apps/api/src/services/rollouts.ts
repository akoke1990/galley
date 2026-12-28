import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import * as cheerio from 'cheerio';
import { sha256, type Doc } from '@galley/ast';
import { GalleyError, authorize, can, type Actor } from '@galley/governance';
import { renderSignature } from '@galley/compiler';
import { ConnectorError, mailboxConnector, type MailboxConnector } from '@galley/connectors';
import type { Deps } from '../deps.js';
import { t, type Db, type Tx } from '../db/index.js';
import type { ResultStatus, RolloutAudience } from '../db/signatures.js';
import { decrypt, encrypt } from '../crypto.js';
import { audit } from './audit.js';
import { loadConnection, toConfig, type ConnectionRow } from './release.js';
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
const PARALLEL = 4, STUCK_MS = 5 * 60_000;
/** The day a dated part starts or stops falls between the two days. */
const datePassed = (doc: Doc, from: string, to: string) => doc.modules.some((m) => (m.when?.from && m.when.from > from && m.when.from <= to) || (m.when?.to && m.when.to >= from && m.when.to < to));
export type MailboxState = 'none' | 'current' | 'design' | 'details' | 'dates' | 'changed' | 'restored';

export class RolloutService {
  constructor(private d: Deps, private signatures: SignatureService) {}

  /** The sandbox may use pictures on this computer, since its mailboxes are on this computer too. Every real mail service may not. */
  private mayUseLocal = (c: ConnectionRow) => c.sandbox && new URL(c.baseUrl).origin === new URL(this.d.env.SANDBOX_URL).origin;
  private async mailbox(db: Db | Tx, tenantId: string, id: string) {
    const conn = await loadConnection(db, tenantId, id);
    try { return { conn, box: mailboxConnector(toConfig(conn, this.d.env.SECRET_KEY)) }; } catch (e) { if (e instanceof ConnectorError) throw new GalleyError('VALIDATION', e.message); throw e; }
  }

  // ---------- Before ----------
  /** Everything that would stop a rollout, and who it would reach. The same check runs again when it starts. */
  async plan(actor: Actor, connectionId: string, audience: 'pilot' | 'everyone', only?: string[]) {
    authorize(actor, 'signature.rollout');
    return this.d.db.transaction(async (tx) => { const p = await this.check(tx, actor, connectionId, audience, only, false); return { people: p.targets.length, unassigned: p.unassigned, incomplete: p.targets.filter((x) => x.missing.length).length, signatures: p.signatures, problems: p.problems }; });
  }
  private async check(tx: Tx, actor: Actor, connectionId: string, audience: 'pilot' | 'everyone', only: string[] | undefined, strict: boolean) {
    const { conn, box } = await this.mailbox(tx, actor.tenantId, connectionId), all = (await this.signatures.place(tx, actor.tenantId)).filter((x) => !x.person.left && (audience === 'everyone' || x.row.pilot)), targets = all.filter((x) => x.email && (!only?.length || only.includes(x.email.id)));
    const problems: string[] = [], releases = new Map<string, Release>(), signatures: { id: string; name: string; people: number; ready: boolean; tried: boolean }[] = [];
    if (!targets.length) problems.push(audience === 'pilot' ? 'Nobody in the pilot group has a signature assigned. Choose a few people first.' : 'Nobody has a signature assigned yet.');
    for (const [id, name] of new Map(targets.map((x) => [x.email!.id, x.email!.name]))) {
      const s = { id, name, people: targets.filter((x) => x.email!.id === id).length, ready: false, tried: false }; signatures.push(s);
      try {
        // A preview must leave nothing behind, so the check runs in a step of its own that is undone.
        const r = strict ? await this.signatures.release(tx, actor, id) : await this.dry(tx, (x) => this.signatures.release(x, actor, id)); releases.set(id, r); s.ready = true;
        s.tried = audience === 'pilot' || (await tx.select({ id: t.signatureResults.id }).from(t.signatureResults).innerJoin(t.signatureRollouts, eq(t.signatureRollouts.id, t.signatureResults.rolloutId)).innerJoin(t.signatureReleases, eq(t.signatureReleases.id, t.signatureResults.releaseId)).where(and(eq(t.signatureRollouts.tenantId, actor.tenantId), eq(t.signatureRollouts.connectionId, connectionId), eq(t.signatureRollouts.audience, 'pilot'), eq(t.signatureResults.status, 'done'), eq(t.signatureReleases.emailId, id), eq(t.signatureReleases.contentHash, r.contentHash), eq(t.signatureReleases.outputHash, r.outputHash))).limit(1)).length > 0;
        if (!s.tried) problems.push(`Try “${name}” with the pilot group first. This version has not reached a pilot mailbox yet.`);
      } catch (e) { if (!(e instanceof GalleyError)) throw e; problems.push(`“${name}” cannot be rolled out. ${e.message}`); }
    }
    const drawn = targets.flatMap((x) => { const r = releases.get(x.email!.id); return r ? [{ x, html: renderSignature(r.doc, asSigner(x.person), today(), releaseOptions(r, this.d.env.API_URL)).html }] : []; });
    if (!this.mayUseLocal(conn) && drawn.some((x) => localImages(x.html, this.d.env.API_URL))) problems.push(localRefusal().message);
    const long = drawn.filter((x) => x.html.length > box.maxChars); if (long.length) problems.push(`${long.length === 1 ? 'One person’s signature is' : `The signatures of ${long.length} people are`} longer than the ${box.maxChars.toLocaleString('en-US')} characters this mail service accepts.`);
    return { conn, targets, releases, signatures, problems, unassigned: all.filter((x) => !x.email).length };
  }
  private async dry<T>(tx: Tx, f: (x: Tx) => Promise<T>): Promise<T> {
    let out: T | undefined; const undo = new Error('undo');
    await tx.transaction(async (x) => { out = await f(x as Tx); throw undo; }).catch((e: unknown) => { if (e !== undo) throw e; });
    return out!;
  }

  // ---------- Starting ----------
  async start(actor: Actor, connectionId: string, audience: 'pilot' | 'everyone', only?: string[]): Promise<Rollout> {
    authorize(actor, 'signature.rollout');
    return this.begin(actor, connectionId, audience, async (tx) => {
      const p = await this.check(tx, actor, connectionId, audience, only, true); if (p.problems.length) throw new GalleyError('RELEASE_BLOCKED', p.problems[0]!, { reasons: p.problems });
      return p.targets.map((x) => ({ employeeId: x.row.id, releaseId: p.releases.get(x.email!.id)!.id }));
    });
  }
  /** Puts back what was in each mailbox before Galley first changed it. Works for people who have left too. */
  async restore(actor: Actor, connectionId: string, ids: string[] | 'everyone'): Promise<Rollout> {
    authorize(actor, 'signature.rollout');
    return this.begin(actor, connectionId, 'restore', async (tx) => {
      const rows = await tx.select().from(t.signatureMailboxes).where(and(eq(t.signatureMailboxes.tenantId, actor.tenantId), eq(t.signatureMailboxes.service, serviceOf(await loadConnection(tx, actor.tenantId, connectionId))), isNotNull(t.signatureMailboxes.original), ...(ids === 'everyone' ? [] : [inArray(t.signatureMailboxes.employeeId, ids)])));
      if (!rows.length) throw new GalleyError('VALIDATION', 'There is no earlier signature to put back.');
      return rows.map((r) => ({ employeeId: r.employeeId, releaseId: null }));
    });
  }
  /** Reads mailboxes and says where someone has changed their signature since. Writes to none of them. */
  async lookForChanges(actor: Actor, connectionId: string): Promise<Rollout> {
    authorize(actor, 'signature.rollout');
    return this.begin(actor, connectionId, 'check', async (tx) => {
      const rows = await tx.select({ id: t.signatureMailboxes.employeeId, release: t.signatureMailboxes.releaseId }).from(t.signatureMailboxes).innerJoin(t.employees, eq(t.employees.id, t.signatureMailboxes.employeeId)).where(and(eq(t.signatureMailboxes.tenantId, actor.tenantId), eq(t.signatureMailboxes.service, serviceOf(await loadConnection(tx, actor.tenantId, connectionId))), isNotNull(t.signatureMailboxes.storedPrint), isNull(t.employees.leftAt)));
      if (!rows.length) throw new GalleyError('VALIDATION', 'Galley has not set any signatures here yet.');
      return rows.map((r) => ({ employeeId: r.id, releaseId: r.release }));
    });
  }
  private async begin(actor: Actor, connectionId: string, audience: RolloutAudience, choose: (tx: Tx) => Promise<{ employeeId: string; releaseId: string | null }[]>): Promise<Rollout> {
    const r = await this.d.db.transaction(async (tx) => {
      // One at a time per company, so two rollouts cannot write to the same mailbox in turns.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`rollout:${actor.tenantId}`}, 0))`); await this.mailbox(tx, actor.tenantId, connectionId);
      if ((await tx.select({ id: t.signatureRollouts.id }).from(t.signatureRollouts).where(and(eq(t.signatureRollouts.tenantId, actor.tenantId), eq(t.signatureRollouts.status, 'running')))).length) throw new GalleyError('INVALID_STATE', 'Another rollout is still running. Wait until it has finished.');
      const people = await choose(tx), [row] = await tx.insert(t.signatureRollouts).values({ tenantId: actor.tenantId, connectionId, audience, createdBy: actor.userId }).returning();
      for (let i = 0; i < people.length; i += 1000) await tx.insert(t.signatureResults).values(people.slice(i, i + 1000).map((p) => ({ rolloutId: row!.id, ...p })));
      await audit(tx, actor, `signature.${audience === 'restore' ? 'restore_started' : audience === 'check' ? 'check_started' : 'rollout_started'}`, { type: 'rollout', id: row!.id }, { audience, connectionId, people: people.length, releases: [...new Set(people.map((p) => p.releaseId).filter(Boolean))] });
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
        // Read before every mailbox: losing the role or the connection stops the run, not just the next one.
        const [by] = await db.select().from(t.users).where(eq(t.users.id, r.createdBy)); if (!by || by.disabled || !can(by.role, 'signature.rollout')) return stop('Stopped: the person who started this may no longer roll out signatures.');
        let box: MailboxConnector, conn: ConnectionRow; try { ({ box, conn } = await this.mailbox(db, r.tenantId, r.connectionId)); } catch { return stop('Stopped: the connection was removed.'); }
        const [x] = await db.update(t.signatureResults).set({ status: 'working', attempts: sql`${t.signatureResults.attempts} + 1`, updatedAt: new Date() }).where(and(eq(t.signatureResults.status, 'waiting'), eq(t.signatureResults.id, sql`(select id from signature_results where rollout_id = ${id} and status = 'waiting' order by id limit 1 for update skip locked)`))).returning();
        if (!x) return;
        const release = x.releaseId ? releases.get(x.releaseId) ?? (await db.select().from(t.signatureReleases).where(eq(t.signatureReleases.id, x.releaseId)))[0] : undefined; if (release) releases.set(release.id, release);
        let out: { status: ResultStatus; message: string | null };
        try { out = await this.one(r, conn, box, x.employeeId, release); } catch (e) { if (!(e instanceof ConnectorError)) { await db.update(t.signatureResults).set({ status: 'failed', message: 'Something went wrong in Galley. Try again.', updatedAt: new Date() }).where(eq(t.signatureResults.id, x.id)); continue; } out = { status: 'failed', message: e.message }; }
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
  private async one(r: Rollout, conn: ConnectionRow, box: MailboxConnector, employeeId: string, release: Release | undefined): Promise<{ status: ResultStatus; message: string | null }> {
    const { db, env } = this.d, [x] = await this.signatures.place(db, r.tenantId, [employeeId]), mine = and(eq(t.signatureMailboxes.employeeId, employeeId), eq(t.signatureMailboxes.service, serviceOf(conn))), skip = (message: string) => ({ status: 'skipped' as const, message });
    if (!x) return skip('This person was removed.');
    const [have] = await db.select().from(t.signatureMailboxes).where(mine), now = new Date();
    if (r.audience === 'restore') {
      if (!have || have.original === null) return skip('There is no earlier signature to put back.');
      const original = decrypt(have.original, env.SECRET_KEY); await box.write(x.row.email, original);
      // The mailbox holds it again, so Galley has no reason to keep a copy. The next rollout makes a fresh one.
      await db.update(t.signatureMailboxes).set({ original: null, originalAt: null, releaseId: null, sentHash: null, storedPrint: null, appliedAt: null, drifted: false, restoredAt: now }).where(mine);
      return { status: 'done', message: null };
    }
    if (r.audience === 'check') {
      if (!have?.storedPrint) return skip('Galley has not set a signature here.');
      const drifted = fingerprint((await box.read(x.row.email)).html) !== have.storedPrint; await db.update(t.signatureMailboxes).set({ drifted, checkedAt: now }).where(mine);
      return { status: 'done', message: drifted ? 'The signature was changed in the mailbox.' : null };
    }
    if (x.person.left) return skip('This person has left.');
    if (r.audience === 'pilot' && !x.row.pilot) return skip('No longer in the pilot group.');
    if (!release || x.email?.id !== release.emailId) return skip('The assignment changed after this rollout started.');
    const s = renderSignature(release.doc, asSigner(x.person), today(), releaseOptions(release, env.API_URL)); if (!s.html) return skip('Nothing to show for this person.');
    if (!this.mayUseLocal(conn) && localImages(s.html, env.API_URL)) return { status: 'failed', message: localRefusal().message };
    if (s.html.length > box.maxChars) return { status: 'failed', message: `This signature is longer than ${box.maxChars.toLocaleString('en-US')} characters. Shorten this person’s details or the design.` };
    if (!have || have.original === null) {
      // Kept, and committed, before anything is written. Never replaced: on a retry the mailbox may already hold Galley's own signature.
      const original = encrypt((await box.read(x.row.email)).html, env.SECRET_KEY);
      await db.insert(t.signatureMailboxes).values({ tenantId: r.tenantId, employeeId, service: serviceOf(conn), original, originalAt: now }).onConflictDoUpdate({ target: [t.signatureMailboxes.employeeId, t.signatureMailboxes.service], set: { original, originalAt: now }, setWhere: isNull(t.signatureMailboxes.original) });
    }
    const stored = await box.write(x.row.email, s.html), storedPrint = fingerprint(stored.html), same = storedPrint === fingerprint(s.html);
    await db.update(t.signatureMailboxes).set({ releaseId: release.id, sentHash: sha256(s.html), storedPrint, appliedAt: now, checkedAt: now, drifted: false, restoredAt: null }).where(mine);
    return { status: 'done', message: same ? null : 'The mail service changed what the signature says. Open this mailbox and look.' };
  }

  // ---------- After ----------
  private async own(db: Db | Tx, actor: Actor, id: string, lock = false): Promise<Rollout> { const q = db.select().from(t.signatureRollouts).where(and(eq(t.signatureRollouts.id, id), eq(t.signatureRollouts.tenantId, actor.tenantId))), [r] = lock ? await q.for('update') : await q; if (!r) throw new GalleyError('NOT_FOUND', 'Rollout not found.'); return r; }
  async list(actor: Actor) {
    authorize(actor, 'signature.rollout');
    const rows = await this.d.db.select({ r: t.signatureRollouts, by: t.users.name }).from(t.signatureRollouts).leftJoin(t.users, eq(t.users.id, t.signatureRollouts.createdBy)).where(eq(t.signatureRollouts.tenantId, actor.tenantId)).orderBy(desc(t.signatureRollouts.createdAt)).limit(20); if (!rows.length) return [];
    const counts = await this.d.db.select({ id: t.signatureResults.rolloutId, status: t.signatureResults.status, n: sql<number>`count(*)::int` }).from(t.signatureResults).where(inArray(t.signatureResults.rolloutId, rows.map((x) => x.r.id))).groupBy(t.signatureResults.rolloutId, t.signatureResults.status);
    return rows.map(({ r, by }) => ({ ...r, by, count: Object.fromEntries(counts.filter((c) => c.id === r.id).map((c) => [c.status, c.n])) as Partial<Record<ResultStatus, number>> }));
  }
  async results(actor: Actor, id: string) {
    authorize(actor, 'signature.rollout'); const r = await this.own(this.d.db, actor, id);
    const rows = await this.d.db.select().from(t.signatureResults).where(eq(t.signatureResults.rolloutId, id)).orderBy(asc(t.signatureResults.id)), people = new Map((await this.signatures.place(this.d.db, actor.tenantId, rows.map((x) => x.employeeId))).map((x) => [x.row.id, x.person])), rank: Record<ResultStatus, number> = { failed: 0, working: 1, waiting: 2, skipped: 3, done: 4 };
    return { ...r, results: rows.map((x) => ({ id: x.id, person: { id: x.employeeId, name: people.get(x.employeeId)?.facts.name || people.get(x.employeeId)?.email || 'Removed', email: people.get(x.employeeId)?.email ?? '' }, status: x.status, message: x.message, attempts: x.attempts })).sort((a, b) => rank[a.status] - rank[b.status] || Number(!a.message) - Number(!b.message) || a.person.name.localeCompare(b.person.name)) };
  }
  /** How each mailbox compares with what its owner should have today. An ended banner stays in a mailbox until the next rollout, so it is named here. */
  async states(actor: Actor, connectionId: string, placed: Placed[]): Promise<Map<string, { state: MailboxState; at: Date | null; restorable: boolean }>> {
    const conn = await loadConnection(this.d.db, actor.tenantId, connectionId), rows = new Map((await this.d.db.select().from(t.signatureMailboxes).where(and(eq(t.signatureMailboxes.tenantId, actor.tenantId), eq(t.signatureMailboxes.service, serviceOf(conn))))).map((m) => [m.employeeId, m])), releases = new Map<string, Release | undefined>(), day = today();
    const load = async (id: string) => { if (!releases.has(id)) releases.set(id, (await this.d.db.select().from(t.signatureReleases).where(eq(t.signatureReleases.id, id)))[0]); return releases.get(id); };
    const out = new Map<string, { state: MailboxState; at: Date | null; restorable: boolean }>();
    for (const x of placed) {
      const m = rows.get(x.row.id), put = (state: MailboxState) => out.set(x.row.id, { state, at: m?.appliedAt ?? m?.restoredAt ?? null, restorable: !!m && m.original !== null });
      if (!m?.releaseId) { put(m?.restoredAt ? 'restored' : 'none'); continue; }
      const r = await load(m.releaseId); if (!r) { put('none'); continue; }
      if (m.drifted) put('changed');
      else if (r.emailId !== x.email?.id || r.contentHash !== x.email.contentHash) put('design');
      else if (sha256(renderSignature(r.doc, asSigner(x.person), day, releaseOptions(r, this.d.env.API_URL)).html) !== m.sentHash) put(datePassed(r.doc, m.appliedAt!.toISOString().slice(0, 10), day) ? 'dates' : 'details');
      else put('current');
    }
    return out;
  }
}
