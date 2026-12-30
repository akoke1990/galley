import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { canonicalJson, sha256 } from '@galley/ast';
import { GalleyError, authorize, can, runQa, stripAnnotations, type Actor, type QaReport } from '@galley/governance';
import { compileVariants } from '@galley/compiler';
import type { Deps } from '../deps.js';
import { t, type Db, type Tx } from '../db/index.js';
import { hashToken, newToken } from '../crypto.js';
import { audit } from './audit.js';
import { loadEmail, renderOptions, type EmailRow } from './documents.js';
import { loadLibrary } from './library.js';
import { dispatchNotification } from './notifications.js';

export type Stage = typeof t.reviewStages.$inferSelect;
export type GuestLink = typeof t.externalReviewLinks.$inferSelect;
export interface ReviewView { id: string; status: string; contentHash: string; outputHash: string; saveVersion: number; requestedBy: string; createdAt: Date; stages: (Stage & { decidedByName: string | null; overdue: boolean })[] }
export interface MentionedUser { id: string; name: string; email: string }

/** Extracts `@Name`, `@"First Last"`, or `@email` mentions matched against active workspace users. */
export function parseMentions(body: string, users: MentionedUser[]): MentionedUser[] {
  if (!body.includes('@') || !users.length) return [];
  const found = new Map<string, MentionedUser>();
  const add = (u: MentionedUser) => {
    if (!found.has(u.id)) found.set(u.id, { id: u.id, name: u.name, email: u.email });
  };

  // 1. Quoted full name or email: @"First Last"
  for (const m of body.matchAll(/(?:^|[\s([{"',;:!?])@"([^"]{1,100})"/g)) {
    const q = m[1]!.trim().toLowerCase();
    const hit = users.find((u) => u.name.toLowerCase() === q || u.email.toLowerCase() === q);
    if (hit) add(hit);
  }

  // 2. Email mentions: @user@domain.tld
  for (const m of body.matchAll(/(?:^|[\s([{"',;:!?])@([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/g)) {
    const em = m[1]!.trim().toLowerCase();
    const hit = users.find((u) => u.email.toLowerCase() === em);
    if (hit) add(hit);
  }

  // 3. Unquoted full name matches (@First Last) — longest name first
  const byLen = [...users].sort((a, b) => b.name.length - a.name.length);
  for (const u of byLen) {
    const esc = u.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(?:^|[\\s([{"',;:!?])@${esc}(?=$|[\\s.,;:!?)\\]"'])`, 'i').test(body)) {
      add(u);
    }
  }

  // 4. Single-token @Name (full name, first name, or email local part)
  for (const m of body.matchAll(/(?:^|[\s([{"',;:!?])@([A-Za-z0-9._-]{2,80})(?!@)/g)) {
    const tok = m[1]!.toLowerCase();
    const hit = users.find(
      (u) =>
        u.name.toLowerCase() === tok
        || u.name.trim().split(/\s+/)[0]?.toLowerCase() === tok
        || u.email.split('@')[0]?.toLowerCase() === tok,
    );
    if (hit) add(hit);
  }

  return [...found.values()];
}

export async function currentReview(db: Db | Tx, emailId: string): Promise<ReviewView | null> {
  const [r] = await db.select().from(t.reviews).where(eq(t.reviews.emailId, emailId)).orderBy(desc(t.reviews.createdAt)).limit(1);
  if (!r) return null;
  const stages = await db.select({ s: t.reviewStages, n: t.users.name }).from(t.reviewStages).leftJoin(t.users, eq(t.users.id, t.reviewStages.decidedBy)).where(eq(t.reviewStages.reviewId, r.id)).orderBy(asc(t.reviewStages.position));
  const extIds = stages.map(({ s }) => s.decidedBy).filter((x): x is string => !!x?.startsWith('ext:')).map((x) => x.slice(4));
  const extNames = new Map(extIds.length ? (await db.select({ id: t.externalReviewLinks.id, name: t.externalReviewLinks.reviewerName }).from(t.externalReviewLinks).where(inArray(t.externalReviewLinks.id, extIds))).map((x) => [`ext:${x.id}`, `${x.name} (External)`]) : []);
  return { ...r, stages: stages.map(({ s, n }) => ({ ...s, decidedByName: n ?? (s.decidedBy ? (extNames.get(s.decidedBy) ?? null) : null), overdue: !s.decision && r.status === 'open' && s.dueAt < new Date() })) };
}
/** Every version exactly as it comes out now. Covers what the document alone does not: fonts, tracking rules and anything else the Brand Book, the library or Galley itself adds. */
const drawing = (variants: ReturnType<typeof compileVariants>) => sha256(canonicalJson(variants.map((v) => [v.key, stripAnnotations(v.html)])));
/** Whether the version under review comes out differently now, although nobody edited it. Its sign-offs don't cover what would be released. */
export const redrawn = (row: EmailRow, ctx: Awaited<ReturnType<typeof loadLibrary>>, review: ReviewView | null, api: string) => !!review && (review.status === 'open' || review.status === 'approved') && review.contentHash === row.contentHash && review.outputHash !== drawing(compileVariants(row.doc, renderOptions(ctx, api, true)));
export async function freshQa(tx: Db | Tx, actor: Pick<Actor, 'tenantId'> & Partial<Actor>, row: EmailRow, api: string): Promise<{ qa: QaReport; outputHash: string }> {
  const ctx = await loadLibrary(tx, actor, row.libraryId);
  const variants = compileVariants(row.doc, renderOptions(ctx, api, true));
  return { qa: runQa(variants, ctx), outputHash: drawing(variants) };
}
const blocking = (r: QaReport) => r.issues.filter((i) => i.severity === 'block').map(({ rule, message, location, variants }) => ({ rule, message, location, variants }));

/** Whether this person may sign this stage themselves, and so whether they may ask someone outside to sign it for them. */
export function maySign(who: { id: string; role: Actor['role'] }, review: Pick<ReviewView, 'requestedBy'>, stage: Pick<Stage, 'name' | 'role'>): void {
  if (stage.role !== who.role) throw new GalleyError('PERMISSION_DENIED', `${stage.name} must be decided by someone with the ${stage.role.replace(/_/g, ' ')} role.`, { stage: stage.name, role: stage.role });
  if (review.requestedBy === who.id) throw new GalleyError('PERMISSION_DENIED', 'You requested this review, so someone else must decide it.');
}

export class ReviewService {
  constructor(private d: Deps) {}

  async request(actor: Actor, emailId: string, saveVersion: number): Promise<ReviewView> {
    authorize(actor, 'review.request');
    const out = await this.d.db.transaction(async (tx) => {
      const row = await loadEmail(tx, actor, emailId, true);
      if (saveVersion !== row.saveVersion) throw new GalleyError('VERSION_CONFLICT', 'Someone saved a newer version. Check it before you request review.', { current: row.saveVersion });
      const { qa, outputHash } = await freshQa(tx, actor, row, this.d.env.API_URL), last = await currentReview(tx, emailId);
      // The same content needs new signatures once the Brand Book, the library's rules or a new version of Galley draws it differently, even in the middle of a review.
      const again = last?.contentHash === row.contentHash && last.outputHash !== outputHash;
      if (row.status !== 'draft' && !again) throw new GalleyError('INVALID_STATE', `This ${row.channel === 'signature' ? 'signature' : 'email'} is already ${row.status.replace('_', ' ')}.`);
      if (!qa.passed) throw new GalleyError('RELEASE_BLOCKED', 'Fix the blocking quality issues before you request review.', { issues: blocking(qa) });
      const { library } = await loadLibrary(tx, actor, row.libraryId);
      await tx.update(t.reviews).set({ status: 'superseded' }).where(and(eq(t.reviews.emailId, emailId), eq(t.reviews.status, 'open')));
      const [r] = await tx.insert(t.reviews).values({ tenantId: actor.tenantId, emailId, contentHash: row.contentHash, outputHash, saveVersion: row.saveVersion, requestedBy: actor.userId }).returning();
      let days = 0;
      await tx.insert(t.reviewStages).values(library.approvalChain.map((s, i) => ({ reviewId: r!.id, position: i, key: s.key, name: s.name, role: s.role as Stage['role'], dueAt: new Date(Date.now() + (days += s.dueDays) * 864e5) })));
      await tx.update(t.emails).set({ status: 'in_review' }).where(eq(t.emails.id, emailId));
      await audit(tx, actor, 'review.requested', { type: 'email', id: emailId }, { reviewId: r!.id, contentHash: row.contentHash, outputHash, saveVersion: row.saveVersion, stages: library.approvalChain.map((s) => s.name) });
      return { view: (await currentReview(tx, emailId))!, row };
    });
    const firstStage = out.view.stages[0]?.name ?? 'Review';
    const path = out.row.channel === 'signature' ? 'signatures' : 'emails';
    void dispatchNotification(this.d, actor.tenantId, {
      kind: 'review_requested',
      title: `Review requested: ${out.row.name}`,
      summary: `${actor.name} requested review for "${out.row.name}". Next stage: ${firstStage}.`,
      url: `${this.d.env.WEB_URL}/${path}/${emailId}/review`,
      fields: [{ label: 'Requested by', value: actor.name }, { label: 'Stage', value: firstStage }],
    }).catch(() => undefined);
    return out.view;
  }

  /** The stage whose turn it is, once the content and the way it renders are both still what was put up for review. */
  private async waiting(tx: Tx, actor: Pick<Actor, 'tenantId'> & Partial<Actor>, row: EmailRow, contentHash: string): Promise<{ review: ReviewView; stage: ReviewView['stages'][number] }> {
    const review = await currentReview(tx, row.id);
    if (!review || review.status !== 'open') throw new GalleyError('INVALID_STATE', 'There is no open review for this email.');
    if (contentHash !== row.contentHash || review.contentHash !== row.contentHash) throw new GalleyError('VERSION_CONFLICT', 'The content changed since you opened it. Review the current version.');
    if ((await freshQa(tx, actor, row, this.d.env.API_URL)).outputHash !== review.outputHash) throw new GalleyError('VERSION_CONFLICT', `The Brand Book, the library rules or a Galley update changed how this ${row.channel === 'signature' ? 'signature' : 'email'} renders. Ask for a new review.`);
    return { review, stage: review.stages.find((s) => !s.decision)! };
  }

  /** Writes one decision. Every signature in Galley goes through here, whoever holds the pen. */
  private async sign(tx: Tx, who: Parameters<typeof audit>[1], row: EmailRow, { review, stage }: { review: ReviewView; stage: Stage }, input: { decision: 'approved' | 'changes_requested'; note?: string }, detail: Record<string, unknown> = {}): Promise<void> {
    if (input.decision === 'changes_requested' && !input.note?.trim()) throw new GalleyError('VALIDATION', 'Say what needs to change.');
    await tx.update(t.reviewStages).set({ decision: input.decision, note: input.note ?? null, decidedBy: who.userId, decidedAt: new Date() }).where(eq(t.reviewStages.id, stage.id));
    const last = stage.position === review.stages.length - 1, status = input.decision === 'changes_requested' ? 'changes_requested' : last ? 'approved' : 'open';
    if (status !== 'open') {
      await tx.update(t.reviews).set({ status }).where(eq(t.reviews.id, review.id));
      await tx.update(t.emails).set({ status: status === 'approved' ? 'approved' : 'draft' }).where(eq(t.emails.id, row.id));
    }
    await audit(tx, who, `review.${input.decision}`, { type: 'email', id: row.id }, { reviewId: review.id, stage: stage.name, contentHash: row.contentHash, note: input.note ?? null, ...detail });
  }

  private announce(row: EmailRow, tenantId: string, stage: Stage, by: string, input: { decision: 'approved' | 'changes_requested'; note?: string }): void {
    const path = row.channel === 'signature' ? 'signatures' : 'emails', approved = input.decision === 'approved';
    void dispatchNotification(this.d, tenantId, {
      kind: approved ? 'review_approved' : 'changes_requested',
      title: `${approved ? 'Approved' : 'Changes requested'}: ${row.name}`,
      summary: approved ? `${by} approved stage "${stage.name}" on "${row.name}".` : `${by} requested changes on "${row.name}": ${input.note ?? ''}`,
      url: `${this.d.env.WEB_URL}/${path}/${row.id}/review`,
      fields: [{ label: 'Reviewer', value: by }, { label: 'Stage', value: stage.name }],
    }).catch(() => undefined);
  }

  /** `contentHash` is what the reviewer was looking at. If it moved, the decision is refused. */
  async decide(actor: Actor, emailId: string, input: { decision: 'approved' | 'changes_requested'; contentHash: string; note?: string }): Promise<ReviewView> {
    authorize(actor, 'review.decide');
    const out = await this.d.db.transaction(async (tx) => {
      const row = await loadEmail(tx, actor, emailId, true), now = await this.waiting(tx, actor, row, input.contentHash);
      maySign({ id: actor.userId, role: actor.role }, now.review, now.stage);
      await this.sign(tx, actor, row, now, input);
      return { view: (await currentReview(tx, emailId))!, row, stage: now.stage };
    });
    this.announce(out.row, actor.tenantId, out.stage, actor.name, input);
    return out.view;
  }

  /**
   * Makes a link for someone without an account. Anyone who edits or reviews can share a proof for comments.
   * Only a reviewer can pass on a signature: their own, for the review that is open now, and never on work they asked to have reviewed.
   */
  async inviteGuest(actor: Actor, emailId: string, b: { name: string; email: string; stageKey?: string | null; canComment: boolean; canApprove: boolean; days: number }): Promise<{ link: GuestLink; token: string }> {
    if (actor.via !== 'session') throw new GalleyError('INSUFFICIENT_SCOPE', 'External review links must be created by a signed-in person in Galley.');
    if (!can(actor.role, 'email.edit') && !can(actor.role, 'review.decide')) throw new GalleyError('PERMISSION_DENIED', 'Your role cannot create external review links.');
    const token = newToken('xrv'), address = b.email.trim().toLowerCase();
    return this.d.db.transaction(async (tx) => {
      const row = await loadEmail(tx, actor, emailId, true);
      let review: ReviewView | null = null, stage: Stage | undefined;
      if (b.canApprove) {
        authorize(actor, 'review.decide');
        const { library } = await loadLibrary(tx, actor, row.libraryId), step = library.approvalChain.find((s) => s.key === b.stageKey);
        if (!step) throw new GalleyError('VALIDATION', 'Choose which approval stage this person signs.', { stages: library.approvalChain.map((s) => s.key) });
        maySign({ id: actor.userId, role: actor.role }, { requestedBy: '' }, { name: step.name, role: step.role as Stage['role'] });
        review = await currentReview(tx, row.id); stage = review?.stages.find((s) => s.key === step.key);
        if (review?.status !== 'open' || !stage || review.contentHash !== row.contentHash) throw new GalleyError('INVALID_STATE', 'Request review first. A link that can sign belongs to one open review.');
        if (stage.decision) throw new GalleyError('INVALID_STATE', `${stage.name} has already been decided.`);
        maySign({ id: actor.userId, role: actor.role }, review, stage);
        const [colleague] = await tx.select({ name: t.users.name }).from(t.users).where(and(eq(t.users.tenantId, actor.tenantId), eq(sql`lower(${t.users.email})`, address)));
        if (colleague) throw new GalleyError('VALIDATION', `${colleague.name} has an account here, so they should sign in to review.`);
      }
      const [link] = await tx.insert(t.externalReviewLinks).values({
        tenantId: actor.tenantId, emailId: row.id, tokenHash: hashToken(token), reviewerName: b.name, reviewerEmail: address,
        stageKey: stage?.key ?? null, canComment: b.canComment, canApprove: b.canApprove, reviewId: review?.id ?? null, contentHash: review ? row.contentHash : null,
        expiresAt: new Date(Date.now() + b.days * 864e5), createdBy: actor.userId,
      }).returning();
      await audit(tx, actor, 'review.external_link_created', { type: 'email', id: row.id }, { linkId: link!.id, reviewer: b.name, reviewerEmail: address, stage: stage?.name ?? null, reviewId: review?.id ?? null, canComment: b.canComment, canApprove: b.canApprove, expiresAt: link!.expiresAt.toISOString() });
      return { link: link!, token };
    });
  }

  /** Why a guest link can or can't sign right now. The page shows it, and signing checks it again under a lock. */
  async guestStanding(db: Db | Tx, link: GuestLink, row: EmailRow, review: ReviewView | null): Promise<{ state: 'comment_only' | 'signed' | 'outdated' | 'withdrawn' | 'not_yet' | 'ready'; host: { id: string; name: string } | null; stage: ReviewView['stages'][number] | null }> {
    const [host] = await db.select({ id: t.users.id, name: t.users.name, role: t.users.role, disabled: t.users.disabled, libraryIds: t.users.libraryIds }).from(t.users).where(and(eq(t.users.id, link.createdBy), eq(t.users.tenantId, link.tenantId)));
    const who = host ? { id: host.id, name: host.name } : null, stage = review?.stages.find((s) => s.key === link.stageKey) ?? null;
    if (!link.canApprove || !link.reviewId || !link.stageKey) return { state: 'comment_only', host: who, stage: null };
    if (link.decidedAt) return { state: 'signed', host: who, stage };
    if (!review || !stage || review.id !== link.reviewId || review.status !== 'open' || link.contentHash !== row.contentHash || stage.decision) return { state: 'outdated', host: who, stage };
    // The guest signs with the host's authority, so it lasts only as long as the host has it.
    if (!host || host.disabled || host.role !== stage.role || review.requestedBy === host.id || (host.libraryIds.length && !host.libraryIds.includes(row.libraryId))) return { state: 'withdrawn', host: who, stage };
    return { state: review.stages.find((s) => !s.decision)?.id === stage.id ? 'ready' : 'not_yet', host: who, stage };
  }

  async decideAsGuest(link: GuestLink, input: { decision: 'approved' | 'changes_requested'; contentHash: string; note?: string }) {
    const guest = { tenantId: link.tenantId, userId: `ext:${link.id}`, name: link.reviewerName, via: 'service' as const, clientName: 'external-review' };
    const out = await this.d.db.transaction(async (tx) => {
      const [row] = await tx.select().from(t.emails).where(and(eq(t.emails.id, link.emailId), eq(t.emails.tenantId, link.tenantId))).for('update');
      if (!row || row.archived) throw new GalleyError('NOT_FOUND', 'This review link is no longer available.');
      const [live] = await tx.select().from(t.externalReviewLinks).where(eq(t.externalReviewLinks.id, link.id)).for('update');
      if (!live || live.revokedAt || live.expiresAt <= new Date()) throw new GalleyError('NOT_FOUND', 'This review link is invalid, expired, or has been revoked.');
      const at = await this.guestStanding(tx, live, row, await currentReview(tx, row.id)), ask = at.host ? `Ask ${at.host.name} for a new one.` : 'Ask for a new one.';
      if (at.state === 'comment_only') throw new GalleyError('PERMISSION_DENIED', 'This review link does not allow approving or requesting changes.');
      if (at.state === 'signed') throw new GalleyError('INVALID_STATE', `This link has already been used to sign. ${ask}`);
      if (at.state === 'outdated') throw new GalleyError('VERSION_CONFLICT', `This link was made for an earlier version or review. ${ask}`);
      if (at.state === 'withdrawn') throw new GalleyError('PERMISSION_DENIED', `${at.host?.name ?? 'The person who sent this link'} can no longer sign this stage, so this link can't either.`);
      if (at.state === 'not_yet') throw new GalleyError('INVALID_STATE', `It is not ${at.stage!.name}'s turn yet. An earlier stage has to sign first.`);
      const now = await this.waiting(tx, { tenantId: link.tenantId }, row, input.contentHash);
      await this.sign(tx, guest, row, now, input, { externalReviewer: true, linkId: live.id, reviewerEmail: live.reviewerEmail, onBehalfOf: at.host!.name, onBehalfOfId: at.host!.id });
      await tx.update(t.externalReviewLinks).set({ decidedAt: new Date() }).where(eq(t.externalReviewLinks.id, live.id));
      const [after] = await tx.select({ status: t.emails.status }).from(t.emails).where(eq(t.emails.id, row.id));
      return { row, stage: now.stage, host: at.host!, review: (await currentReview(tx, row.id))!, status: after!.status };
    });
    this.announce(out.row, link.tenantId, out.stage, `${link.reviewerName} (external, for ${out.host.name})`, input);
    return out;
  }

  /** Everything that must be true to deploy, recomputed now rather than trusted from a status field. */
  async assertReleasable(tx: Tx, actor: Actor, row: EmailRow): Promise<QaReport> {
    const review = await currentReview(tx, row.id), why: string[] = [], { qa, outputHash } = await freshQa(tx, actor, row, this.d.env.API_URL);
    if (row.status !== 'approved' && row.status !== 'deployed') why.push('It is not approved.');
    if (!review || review.status !== 'approved' || review.stages.some((s) => s.decision !== 'approved')) why.push('Not every approval stage has signed off.');
    else if (review.contentHash !== row.contentHash) why.push('The approval covers an earlier version.');
    else if (review.outputHash !== outputHash) why.push(`The Brand Book, the library rules or a Galley update changed how this ${row.channel === 'signature' ? 'signature' : 'email'} renders after it was approved. Request review again.`);
    if (!qa.passed) { const [first, ...rest] = blocking(qa); why.push(`A check blocks this: ${first?.message ?? 'open Checks to see it.'}${rest.length ? ` ${rest.length} more ${rest.length === 1 ? 'is' : 'are'} listed in Checks.` : ''}`); }
    if (why.length) throw new GalleyError('RELEASE_BLOCKED', why.join(' '), { reasons: why, issues: blocking(qa) });
    return qa;
  }

  async comment(actor: Actor, emailId: string, c: { body: string; moduleId?: number; elementId?: number; variant?: string; parentId?: string }) {
    authorize(actor, 'comment.write');
    const out = await this.d.db.transaction(async (tx) => {
      const row = await loadEmail(tx, actor, emailId);
      if (c.moduleId !== undefined && !row.doc.modules.some((m) => m.id === c.moduleId)) throw new GalleyError('NOT_FOUND', 'That module is no longer in this email.');
      if (c.parentId && !(await tx.select().from(t.comments).where(and(eq(t.comments.id, c.parentId), eq(t.comments.emailId, emailId)))).length) throw new GalleyError('NOT_FOUND', 'That thread no longer exists.');
      const activeUsers = c.body.includes('@')
        ? await tx.select({ id: t.users.id, name: t.users.name, email: t.users.email }).from(t.users).where(and(eq(t.users.tenantId, actor.tenantId), eq(t.users.disabled, false)))
        : [];
      const mentions = parseMentions(c.body, activeUsers);
      const [x] = await tx.insert(t.comments).values({ tenantId: actor.tenantId, emailId, authorId: actor.userId, saveVersion: row.saveVersion, ...c }).returning();
      await audit(tx, actor, 'comment.added', { type: 'email', id: emailId }, {
        commentId: x!.id,
        moduleId: c.moduleId ?? null,
        elementId: c.elementId ?? null,
        ...(mentions.length ? { mentions } : {}),
      });
      return { comment: x!, row, mentions };
    });
    if (out.mentions.length) {
      const path = out.row.channel === 'signature' ? 'signatures' : 'emails';
      void dispatchNotification(this.d, actor.tenantId, {
        kind: 'comment_mention',
        title: `${actor.name} mentioned ${out.mentions.map((m) => m.name).join(', ')} on ${out.row.name}`,
        summary: c.body.slice(0, 300),
        url: `${this.d.env.WEB_URL}/${path}/${emailId}`,
        fields: [
          { label: 'Author', value: actor.name },
          { label: 'Mentioned', value: out.mentions.map((m) => m.name).join(', ') },
        ],
      }).catch(() => undefined);
    }
    return { ...out.comment, mentions: out.mentions };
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
    const rows = await this.d.db.select({ c: t.comments, author: t.users.name }).from(t.comments).leftJoin(t.users, eq(t.users.id, t.comments.authorId)).where(eq(t.comments.emailId, emailId)).orderBy(asc(t.comments.createdAt));
    const extIds = rows.map(({ c }) => c.authorId).filter((x) => x.startsWith('ext:')).map((x) => x.slice(4));
    const extNames = new Map(extIds.length ? (await this.d.db.select({ id: t.externalReviewLinks.id, name: t.externalReviewLinks.reviewerName }).from(t.externalReviewLinks).where(inArray(t.externalReviewLinks.id, extIds))).map((x) => [`ext:${x.id}`, `${x.name} (External)`]) : []);
    return rows.map(({ c, author }) => ({ ...c, author: author ?? extNames.get(c.authorId) ?? null }));
  }
  /** Reviews waiting on this person's role. */
  async inbox(actor: Actor) {
    const rows = await this.d.db.select({ e: { id: t.emails.id, name: t.emails.name, libraryId: t.emails.libraryId, lang: t.emails.lang, channel: t.emails.channel }, r: t.reviews }).from(t.reviews).innerJoin(t.emails, eq(t.emails.id, t.reviews.emailId)).where(and(eq(t.reviews.tenantId, actor.tenantId), eq(t.reviews.status, 'open'), ...(actor.libraryIds.length ? [inArray(t.emails.libraryId, actor.libraryIds)] : []))).orderBy(asc(t.reviews.createdAt));
    const out = [];
    for (const x of rows) { const rv = await currentReview(this.d.db, x.e.id), stage = rv?.stages.find((s) => !s.decision); if (stage) out.push({ email: x.e, stage: { name: stage.name, role: stage.role, dueAt: stage.dueAt, overdue: stage.overdue }, yours: stage.role === actor.role && x.r.requestedBy !== actor.userId, requestedAt: x.r.createdAt }); }
    return out;
  }
}
