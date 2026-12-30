import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Queue } from 'bullmq';
import { PROVIDERS } from '@galley/connectors';
import { GalleyError, can, type Actor } from '@galley/governance';
import type { Deps } from '../deps.js';
import { t } from '../db/index.js';
import { audit } from './audit.js';
import type { EmployeeService } from './employees.js';
import { dispatchNotification } from './notifications.js';
import type { RolloutService } from './rollouts.js';
import { today } from './signatures.js';

export interface OverdueStageSummary {
  reviewId: string;
  emailId: string;
  emailName: string;
  stageKey: string;
  stageName: string;
  role: string;
  dueAt: string;
}

export interface SlaCheckResult {
  checked: number;
  notified: number;
  overdueStages: OverdueStageSummary[];
}

type Schedule = typeof t.signatureSyncSchedules.$inferSelect;
/** What one run found. It stays with the schedule and is shown on the Rollout page. */
export type SyncSummary = {
  ran_at: string; scheduled: boolean;
  checked_connections: number; total_changes: number;
  /** Gmail signatures their owners had changed when Galley last looked in the mailboxes. */
  drift_count: number; looked_at: string | null;
  auto_rollout: { enabled: boolean; started: boolean; rollout_id?: string; reason?: string };
  results: { connection_id: string; name: string; provider: string; counts: Record<string, number>; error?: string }[];
  /** Why the whole run was called off. */
  error?: string;
};
export interface ScheduledSignatureSyncResult { checked: number; ran: number; results: (SyncSummary & { tenantId: string })[] }

export class SchedulerService {
  constructor(
    private d: Deps,
    private employees: EmployeeService,
    private rollouts: RolloutService,
  ) {}

  /**
   * Scans open review stages where `decision IS NULL` and `dueAt < now()`,
   * deduplicates against `sla_reminder_log` for today (YYYY-MM-DD), and dispatches
   * Slack / Microsoft Teams overdue reminders.
   */
  async runSlaCheck(tenantId?: string): Promise<SlaCheckResult> {
    const { db, env } = this.d;
    const now = new Date();
    const day = today();

    const rows = await db
      .select({
        stageId: t.reviewStages.id,
        stageKey: t.reviewStages.key,
        stageName: t.reviewStages.name,
        role: t.reviewStages.role,
        dueAt: t.reviewStages.dueAt,
        reviewId: t.reviews.id,
        tenantId: t.reviews.tenantId,
        emailId: t.emails.id,
        emailName: t.emails.name,
        channel: t.emails.channel,
      })
      .from(t.reviewStages)
      .innerJoin(t.reviews, eq(t.reviews.id, t.reviewStages.reviewId))
      .innerJoin(t.emails, eq(t.emails.id, t.reviews.emailId))
      .where(and(
        eq(t.reviews.status, 'open'),
        eq(t.emails.archived, false),
        isNull(t.reviewStages.decision),
        ...(tenantId ? [eq(t.reviews.tenantId, tenantId)] : []),
      ))
      .orderBy(asc(t.reviewStages.dueAt));

    const overdue = rows.filter((r) => r.dueAt < now);
    const overdueStages: OverdueStageSummary[] = overdue.map((r) => ({
      reviewId: r.reviewId,
      emailId: r.emailId,
      emailName: r.emailName,
      stageKey: r.stageKey,
      stageName: r.stageName,
      role: r.role,
      dueAt: r.dueAt.toISOString(),
    }));

    if (!overdue.length) {
      return { checked: rows.length, notified: 0, overdueStages: [] };
    }

    const already = await db
      .select({ stageId: t.slaReminderLog.stageId })
      .from(t.slaReminderLog)
      .where(and(
        inArray(t.slaReminderLog.stageId, overdue.map((r) => r.stageId)),
        eq(t.slaReminderLog.remindedDay, day),
      ));
    const remindedToday = new Set(already.map((r) => r.stageId));

    let notified = 0;
    for (const r of overdue) {
      if (remindedToday.has(r.stageId)) continue;
      const path = r.channel === 'signature' ? 'signatures' : 'emails';
      await dispatchNotification(this.d, r.tenantId, {
        kind: 'review_requested',
        title: `SLA overdue: ${r.emailName}`,
        summary: `Review stage "${r.stageName}" (${r.role.replace(/_/g, ' ')}) on "${r.emailName}" is past its due date (${r.dueAt.toISOString().slice(0, 10)}).`,
        url: `${env.WEB_URL}/${path}/${r.emailId}/review`,
        fields: [
          { label: 'Stage', value: r.stageName },
          { label: 'Role', value: r.role.replace(/_/g, ' ') },
          { label: 'Due', value: r.dueAt.toISOString() },
          { label: 'Status', value: 'Overdue' },
        ],
      }).catch(() => undefined);

      await db
        .insert(t.slaReminderLog)
        .values({ stageId: r.stageId, tenantId: r.tenantId, remindedDay: day, sentAt: now })
        .onConflictDoUpdate({
          target: t.slaReminderLog.stageId,
          set: { remindedDay: day, sentAt: now },
        });
      notified++;
    }

    return { checked: rows.length, notified, overdueStages };
  }

  /** Runs every schedule that is due. A problem in one company never holds up the others. */
  async runScheduledSignatureSyncs(): Promise<ScheduledSignatureSyncResult> {
    const { db } = this.d, now = new Date(), all = await db.select().from(t.signatureSyncSchedules).where(eq(t.signatureSyncSchedules.enabled, true)), results: ScheduledSignatureSyncResult['results'] = [];
    for (const x of all.filter((s) => !s.lastRunAt || now.getTime() - s.lastRunAt.getTime() >= s.intervalMinutes * 60_000)) {
      let found: SyncSummary;
      try {
        const who = await this.responsible(x);
        found = typeof who === 'string' ? await this.calledOff(x, who) : await this.syncOnce(who, x, true);
      } catch (e) { found = await this.calledOff(x, e instanceof GalleyError ? e.message : 'Something went wrong in Galley.'); }
      results.push({ tenantId: x.tenantId, ...found });
    }
    return { checked: all.length, ran: results.length, results };
  }
  /** Whoever last saved the schedule answers for what it does, so it stops when they leave or lose that job. */
  private async responsible(x: Schedule): Promise<Actor | string> {
    const [u] = x.updatedBy ? await this.d.db.select().from(t.users).where(and(eq(t.users.id, x.updatedBy), eq(t.users.tenantId, x.tenantId))) : [];
    if (!u) return 'Nobody is responsible for this schedule yet. Save it again.';
    if (u.disabled || !can(u.role, 'signature.people')) return `${u.name} set this up and no longer manages signatures. Someone who does has to save it again.`;
    return { tenantId: u.tenantId, userId: u.id, name: u.name, role: u.role, libraryIds: u.libraryIds, via: 'session', scopes: [] };
  }
  private async calledOff(x: Schedule, error: string): Promise<SyncSummary> {
    const found: SyncSummary = { ran_at: new Date().toISOString(), scheduled: true, checked_connections: 0, total_changes: 0, drift_count: 0, looked_at: null, auto_rollout: { enabled: x.autoRollout, started: false }, results: [], error };
    await this.d.db.update(t.signatureSyncSchedules).set({ lastRunAt: new Date(), lastSummary: found }).where(eq(t.signatureSyncSchedules.tenantId, x.tenantId)); return found;
  }

  /**
   * Compares the people systems with what Galley knows, and changes no one: someone still looks at an import before it is
   * applied. A schedule also sends approved signatures to people whose own is out of date, if that is switched on, and
   * otherwise looks once a day for signatures their owners changed in Gmail.
   */
  async syncOnce(actor: Actor, x: Schedule | undefined, scheduled: boolean): Promise<SyncSummary> {
    const { db, env } = this.d, { tenantId } = actor, now = new Date(), chosen = x?.connectionIds ?? [], results: SyncSummary['results'] = [];
    const systems = (await db.select().from(t.connections).where(and(eq(t.connections.tenantId, tenantId), isNull(t.connections.disconnectedAt)))).filter((c) => (chosen.length ? chosen.includes(c.id) : PROVIDERS[c.provider as keyof typeof PROVIDERS]?.kind === 'people'));
    for (const c of systems) {
      const at = { connection_id: c.id, name: c.name, provider: c.provider };
      try { results.push({ ...at, counts: await this.employees.compareSystem(actor, c.id) }); } catch (e) { results.push({ ...at, counts: {}, error: e instanceof GalleyError ? e.message : 'This system could not be read.' }); }
    }
    const auto: SyncSummary['auto_rollout'] = { enabled: !!x?.autoRollout, started: false };
    if (scheduled && x?.autoRollout) { const r = await this.attempt(() => this.rollouts.start(actor, 'scheduled')); if (typeof r === 'string') auto.reason = r; else { auto.started = true; auto.rollout_id = r.id; } }
    const [last] = await db.select({ at: t.signatureRollouts.createdAt }).from(t.signatureRollouts).where(and(eq(t.signatureRollouts.tenantId, tenantId), eq(t.signatureRollouts.audience, 'check'))).orderBy(desc(t.signatureRollouts.createdAt)).limit(1);
    if (scheduled && !auto.started && (!last || now.getTime() - last.at.getTime() > 23 * 3600_000)) await this.attempt(() => this.rollouts.lookForChanges(actor));
    const [drift] = await db.select({ n: sql<number>`count(*)::int` }).from(t.signatureMailboxes).where(and(eq(t.signatureMailboxes.tenantId, tenantId), eq(t.signatureMailboxes.drifted, true)));
    const found: SyncSummary = { ran_at: now.toISOString(), scheduled, checked_connections: results.length, total_changes: results.reduce((n, r) => n + Object.entries(r.counts).reduce((m, [k, v]) => (k === 'same' || k === 'problem' ? m : m + v), 0), 0), drift_count: drift?.n ?? 0, looked_at: last?.at.toISOString() ?? null, auto_rollout: auto, results };
    await db.transaction(async (tx) => {
      const set = { lastRunAt: now, lastSummary: found };
      await tx.insert(t.signatureSyncSchedules).values({ tenantId, ...set }).onConflictDoUpdate({ target: t.signatureSyncSchedules.tenantId, set });
      await audit(tx, scheduled ? { ...actor, via: 'service', clientName: 'signature schedule' } : actor, 'signature_sync.ran', { type: 'signature_sync_schedule', id: tenantId }, { checked: found.checked_connections, changes: found.total_changes, changedInGmail: found.drift_count, ...(auto.rollout_id ? { rollout: auto.rollout_id } : {}) });
    });
    // The same news once, not every hour until someone acts on it.
    const before = x?.lastSummary as Partial<SyncSummary> | null | undefined, news = (found.total_changes && found.total_changes !== before?.total_changes) || (found.drift_count && found.drift_count !== before?.drift_count);
    if (scheduled && news) {
      const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
      await dispatchNotification(this.d, tenantId, {
        kind: 'signature_drift', title: 'Signatures: something changed',
        summary: [found.total_changes && `${n(found.total_changes, 'difference', 'differences')} from your people systems. Look at the import and apply it.`, found.drift_count && `${n(found.drift_count, 'person has', 'people have')} changed their signature in Gmail.`].filter(Boolean).join(' '),
        url: `${env.WEB_URL}/signatures/${found.total_changes ? 'people' : 'rollout'}`, fields: [],
      }).catch(() => undefined);
    }
    return found;
  }

  /** A refusal belongs in the report. Anything else is a fault and ends the run. */
  private async attempt<T>(f: () => Promise<T>): Promise<T | string> { try { return await f(); } catch (e) { if (e instanceof GalleyError) return e.message; throw e; } }

  /** Asks the queue to run both jobs from now on. Asking again changes nothing. */
  async registerRepeatableJobs(queue: Pick<Queue, 'add'> & Partial<Pick<Queue, 'upsertJobScheduler'>>): Promise<{ registered: string[] }> {
    const registered: string[] = [];
    for (const [name, minutes] of [['scheduler:sla', 15], ['scheduler:signature-sync', 5]] as const) if (queue.upsertJobScheduler) { await queue.upsertJobScheduler(name, { every: minutes * 60_000 }, { name, data: {} }); registered.push(name); }
    return { registered };
  }
}
