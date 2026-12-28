import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { canonicalJson, sha256 } from '@galley/ast';
import { GalleyError, authorize, runQa, stripAnnotations, type Actor, type QaReport } from '@galley/governance';
import { compileVariants } from '@galley/compiler';
import type { Deps } from '../deps.js';
import { t, type Db, type Tx } from '../db/index.js';
import { audit } from './audit.js';
import { loadEmail, renderOptions, type EmailRow } from './documents.js';
import { loadLibrary } from './library.js';

export type Stage = typeof t.reviewStages.$inferSelect;
export interface ReviewView { id: string; status: string; contentHash: string; outputHash: string; saveVersion: number; requestedBy: string; createdAt: Date; stages: (Stage & { decidedByName: string | null; overdue: boolean })[] }

export async function currentReview(db: Db | Tx, emailId: string): Promise<ReviewView | null> {
  const [r] = await db.select().from(t.reviews).where(eq(t.reviews.emailId, emailId)).orderBy(desc(t.reviews.createdAt)).limit(1);
  if (!r) return null;
  const stages = await db.select({ s: t.reviewStages, n: t.users.name }).from(t.reviewStages).leftJoin(t.users, eq(t.users.id, t.reviewStages.decidedBy)).where(eq(t.reviewStages.reviewId, r.id)).orderBy(asc(t.reviewStages.position));
  return { ...r, stages: stages.map(({ s, n }) => ({ ...s, decidedByName: n, overdue: !s.decision && r.status === 'open' && s.dueAt < new Date() })) };
}
async function freshQa(tx: Tx, actor: Actor, row: EmailRow, api: string): Promise<{ qa: QaReport; outputHash: string }> {
  const ctx = await loadLibrary(tx, actor, row.libraryId);
  const variants = compileVariants(row.doc, renderOptions(ctx, api, true));
  // Covers what the document alone does not: fonts, tracking rules and anything else the Brand Book or library adds.
  return { qa: runQa(variants, ctx), outputHash: sha256(canonicalJson(variants.map((v) => [v.key, stripAnnotations(v.html)]))) };
}
const blocking = (r: QaReport) => r.issues.filter((i) => i.severity === 'block').map(({ rule, message, location, variants }) => ({ rule, message, location, variants }));

export class ReviewService {
  constructor(private d: Deps) {}

  async request(actor: Actor, emailId: string, saveVersion: number): Promise<ReviewView> {
    authorize(actor, 'review.request');
    return this.d.db.transaction(async (tx) => {
      const row = await loadEmail(tx, actor, emailId, true);
      if (saveVersion !== row.saveVersion) throw new GalleyError('VERSION_CONFLICT', 'Someone saved a newer version. Check it before you request review.', { current: row.saveVersion });
      const { qa, outputHash } = await freshQa(tx, actor, row, this.d.env.API_URL), last = await currentReview(tx, emailId);
      // The same content can need new signatures when brand or library rules now draw it differently.
      const redrawn = row.status === 'approved' && !!last && last.outputHash !== outputHash;
      if (row.status !== 'draft' && !redrawn) throw new GalleyError('INVALID_STATE', `This ${row.channel === 'signature' ? 'signature' : 'email'} is already ${row.status.replace('_', ' ')}.`);
      if (!qa.passed) throw new GalleyError('RELEASE_BLOCKED', 'Fix the blocking quality issues before you request review.', { issues: blocking(qa) });
      const { library } = await loadLibrary(tx, actor, row.libraryId);
      await tx.update(t.reviews).set({ status: 'superseded' }).where(and(eq(t.reviews.emailId, emailId), eq(t.reviews.status, 'open')));
      const [r] = await tx.insert(t.reviews).values({ tenantId: actor.tenantId, emailId, contentHash: row.contentHash, outputHash, saveVersion: row.saveVersion, requestedBy: actor.userId }).returning();
      let days = 0;
      await tx.insert(t.reviewStages).values(library.approvalChain.map((s, i) => ({ reviewId: r!.id, position: i, key: s.key, name: s.name, role: s.role as Stage['role'], dueAt: new Date(Date.now() + (days += s.dueDays) * 864e5) })));
      await tx.update(t.emails).set({ status: 'in_review' }).where(eq(t.emails.id, emailId));
      await audit(tx, actor, 'review.requested', { type: 'email', id: emailId }, { reviewId: r!.id, contentHash: row.contentHash, outputHash, saveVersion: row.saveVersion, stages: library.approvalChain.map((s) => s.name) });
      return (await currentReview(tx, emailId))!;
    });
  }

  /** `contentHash` is what the reviewer was looking at. If it moved, the decision is refused. */
  async decide(actor: Actor, emailId: string, input: { decision: 'approved' | 'changes_requested'; contentHash: string; note?: string }): Promise<ReviewView> {
    authorize(actor, 'review.decide');
    return this.d.db.transaction(async (tx) => {
      const row = await loadEmail(tx, actor, emailId, true), review = await currentReview(tx, emailId);
      if (!review || review.status !== 'open') throw new GalleyError('INVALID_STATE', 'There is no open review for this email.');
      if (input.contentHash !== row.contentHash || review.contentHash !== row.contentHash) throw new GalleyError('VERSION_CONFLICT', 'The content changed since you opened it. Review the current version.');
      if ((await freshQa(tx, actor, row, this.d.env.API_URL)).outputHash !== review.outputHash) throw new GalleyError('VERSION_CONFLICT', `The Brand Book or library rules changed how this ${row.channel === 'signature' ? 'signature' : 'email'} renders. Ask for a new review.`);
      const stage = review.stages.find((s) => !s.decision)!;
      if (stage.role !== actor.role) throw new GalleyError('PERMISSION_DENIED', `${stage.name} must be decided by someone with the ${stage.role.replace(/_/g, ' ')} role.`, { stage: stage.name, role: stage.role });
      if (review.requestedBy === actor.userId) throw new GalleyError('PERMISSION_DENIED', 'You requested this review, so someone else must decide it.');
      if (input.decision === 'changes_requested' && !input.note?.trim()) throw new GalleyError('VALIDATION', 'Say what needs to change.');
      await tx.update(t.reviewStages).set({ decision: input.decision, note: input.note ?? null, decidedBy: actor.userId, decidedAt: new Date() }).where(eq(t.reviewStages.id, stage.id));
      const last = stage.position === review.stages.length - 1, status = input.decision === 'changes_requested' ? 'changes_requested' : last ? 'approved' : 'open';
      if (status !== 'open') {
        await tx.update(t.reviews).set({ status }).where(eq(t.reviews.id, review.id));
        await tx.update(t.emails).set({ status: status === 'approved' ? 'approved' : 'draft' }).where(eq(t.emails.id, emailId));
      }
      await audit(tx, actor, `review.${input.decision}`, { type: 'email', id: emailId }, { reviewId: review.id, stage: stage.name, contentHash: row.contentHash, note: input.note ?? null });
      return (await currentReview(tx, emailId))!;
    });
  }

  /** Everything that must be true to deploy, recomputed now rather than trusted from a status field. */
  async assertReleasable(tx: Tx, actor: Actor, row: EmailRow): Promise<QaReport> {
    const review = await currentReview(tx, row.id), why: string[] = [], { qa, outputHash } = await freshQa(tx, actor, row, this.d.env.API_URL);
    if (row.status !== 'approved' && row.status !== 'deployed') why.push('It is not approved.');
    if (!review || review.status !== 'approved' || review.stages.some((s) => s.decision !== 'approved')) why.push('Not every approval stage has signed off.');
    else if (review.contentHash !== row.contentHash) why.push('The approval covers an earlier version.');
    else if (review.outputHash !== outputHash) why.push(`The Brand Book or library rules changed how this ${row.channel === 'signature' ? 'signature' : 'email'} renders after it was approved. Request review again.`);
    if (!qa.passed) why.push('Blocking quality issues remain.');
    if (why.length) throw new GalleyError('RELEASE_BLOCKED', why.join(' '), { reasons: why, issues: blocking(qa) });
    return qa;
  }

  async comment(actor: Actor, emailId: string, c: { body: string; moduleId?: number; elementId?: number; variant?: string; parentId?: string }) {
    authorize(actor, 'comment.write');
    return this.d.db.transaction(async (tx) => {
      const row = await loadEmail(tx, actor, emailId);
      if (c.moduleId !== undefined && !row.doc.modules.some((m) => m.id === c.moduleId)) throw new GalleyError('NOT_FOUND', 'That module is no longer in this email.');
      if (c.parentId && !(await tx.select().from(t.comments).where(and(eq(t.comments.id, c.parentId), eq(t.comments.emailId, emailId)))).length) throw new GalleyError('NOT_FOUND', 'That thread no longer exists.');
      const [x] = await tx.insert(t.comments).values({ tenantId: actor.tenantId, emailId, authorId: actor.userId, saveVersion: row.saveVersion, ...c }).returning();
      await audit(tx, actor, 'comment.added', { type: 'email', id: emailId }, { commentId: x!.id, moduleId: c.moduleId ?? null, elementId: c.elementId ?? null });
      return x!;
    });
  }
  async resolve(actor: Actor, emailId: string, commentId: string, resolved: boolean) {
    authorize(actor, 'comment.write');
    return this.d.db.transaction(async (tx) => {
      await loadEmail(tx, actor, emailId);
      const [x] = await tx.update(t.comments).set({ resolvedAt: resolved ? new Date() : null, resolvedBy: resolved ? actor.userId : null }).where(and(eq(t.comments.id, commentId), eq(t.comments.emailId, emailId))).returning();
      if (!x) throw new GalleyError('NOT_FOUND', 'Comment not found.');
      await audit(tx, actor, resolved ? 'comment.resolved' : 'comment.reopened', { type: 'email', id: emailId }, { commentId });
      return x;
    });
  }
  async comments(actor: Actor, emailId: string) {
    authorize(actor, 'email.read', 'emails:read');
    await loadEmail(this.d.db, actor, emailId);
    return (await this.d.db.select({ c: t.comments, author: t.users.name }).from(t.comments).leftJoin(t.users, eq(t.users.id, t.comments.authorId)).where(eq(t.comments.emailId, emailId)).orderBy(asc(t.comments.createdAt))).map(({ c, author }) => ({ ...c, author }));
  }
  /** Reviews waiting on this person's role. */
  async inbox(actor: Actor) {
    const rows = await this.d.db.select({ e: { id: t.emails.id, name: t.emails.name, libraryId: t.emails.libraryId, lang: t.emails.lang, channel: t.emails.channel }, r: t.reviews }).from(t.reviews).innerJoin(t.emails, eq(t.emails.id, t.reviews.emailId)).where(and(eq(t.reviews.tenantId, actor.tenantId), eq(t.reviews.status, 'open'), ...(actor.libraryIds.length ? [inArray(t.emails.libraryId, actor.libraryIds)] : []))).orderBy(asc(t.reviews.createdAt));
    const out = [];
    for (const x of rows) { const rv = await currentReview(this.d.db, x.e.id), stage = rv?.stages.find((s) => !s.decision); if (stage) out.push({ email: x.e, stage: { name: stage.name, role: stage.role, dueAt: stage.dueAt, overdue: stage.overdue }, yours: stage.role === actor.role && x.r.requestedBy !== actor.userId, requestedAt: x.r.createdAt }); }
    return out;
  }
}
